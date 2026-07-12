'use strict';

const { spawn } = require('node:child_process');
const { getConfig } = require('./config');
const { nowIso } = require('./utils');

const JOB_STATES = ['pending', 'processing', 'completed', 'failed', 'dead'];
const MAX_CAPTURE_BYTES = 1024 * 1024;

function validateJobInput(job) {
  if (!job || typeof job !== 'object' || Array.isArray(job)) {
    throw new Error('Job must be a JSON object');
  }
  if (typeof job.id !== 'string' || job.id.trim() === '') {
    throw new Error('Job id must be a non-empty string');
  }
  if (typeof job.command !== 'string' || job.command.trim() === '') {
    throw new Error('Job command must be a non-empty string');
  }
}

function enqueueJob(db, job) {
  validateJobInput(job);
  const timestamp = nowIso();
  const maxRetries = Number(getConfig(db, 'max-retries'));

  try {
    db.prepare(`
      INSERT INTO jobs (
        id, command, state, attempts, max_retries, created_at, updated_at,
        next_run_at, locked_at, worker_id, last_error, exit_code
      ) VALUES (?, ?, 'pending', 0, ?, ?, ?, ?, NULL, NULL, NULL, NULL)
    `).run(job.id, job.command, maxRetries, timestamp, timestamp, timestamp);
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
      throw new Error(`Job with id "${job.id}" already exists`);
    }
    throw error;
  }

  return getJob(db, job.id);
}

function getJob(db, id) {
  return db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);
}

function listJobs(db, state) {
  if (!JOB_STATES.includes(state)) {
    throw new Error(`State must be one of: ${JOB_STATES.join(', ')}`);
  }
  return db.prepare(
    'SELECT * FROM jobs WHERE state = ? ORDER BY created_at ASC'
  ).all(state);
}

function listDeadJobs(db) {
  return listJobs(db, 'dead');
}

function getStatus(db, activeSince) {
  const counts = Object.fromEntries(JOB_STATES.map((state) => [state, 0]));
  for (const row of db.prepare(
    'SELECT state, COUNT(*) AS count FROM jobs GROUP BY state'
  ).all()) {
    counts[row.state] = row.count;
  }
  const activeWorkers = db.prepare(
    'SELECT COUNT(*) AS count FROM workers WHERE heartbeat_at >= ?'
  ).get(activeSince).count;
  return { counts, activeWorkers };
}

function claimNextJob(db, workerId) {
  const claimTransaction = db.transaction(() => {
    const timestamp = nowIso();

    // Atomic claim: selection and processing transition occur under one SQLite write transaction.
    const job = db.prepare(`
      SELECT * FROM jobs
      WHERE state = 'pending'
         OR (state = 'failed' AND next_run_at <= ?)
      ORDER BY created_at ASC
      LIMIT 1
    `).get(timestamp);

    if (!job) {
      return null;
    }

    const result = db.prepare(`
      UPDATE jobs
      SET state = 'processing', locked_at = ?, worker_id = ?, updated_at = ?
      WHERE id = ?
        AND (state = 'pending' OR (state = 'failed' AND next_run_at <= ?))
    `).run(timestamp, workerId, timestamp, job.id, timestamp);

    if (result.changes !== 1) {
      throw new Error(`Atomic claim failed for job ${job.id}`);
    }

    return { ...job, state: 'processing', locked_at: timestamp, worker_id: workerId };
  });

  return claimTransaction.immediate();
}

function renewJobLease(db, jobId, workerId) {
  db.prepare(`
    UPDATE jobs SET locked_at = ?, updated_at = ?
    WHERE id = ? AND state = 'processing' AND worker_id = ?
  `).run(nowIso(), nowIso(), jobId, workerId);
}

function markJobCompleted(db, jobId, workerId) {
  const result = db.prepare(`
    UPDATE jobs
    SET state = 'completed', updated_at = ?, next_run_at = NULL,
        locked_at = NULL, worker_id = NULL, last_error = NULL, exit_code = 0
    WHERE id = ? AND state = 'processing' AND worker_id = ?
  `).run(nowIso(), jobId, workerId);
  if (result.changes !== 1) {
    throw new Error(`Could not complete owned job ${jobId}`);
  }
}

function markJobFailed(db, job, workerId, executionResult) {
  const attempts = job.attempts + 1;
  const timestamp = nowIso();
  const errorMessage = executionResult.stderr.trim()
    || executionResult.error
    || `Command exited with code ${executionResult.exitCode}`;

  if (attempts >= job.max_retries) {
    const result = db.prepare(`
      UPDATE jobs
      SET state = 'dead', attempts = ?, updated_at = ?, next_run_at = NULL,
          locked_at = NULL, worker_id = NULL, last_error = ?, exit_code = ?
      WHERE id = ? AND state = 'processing' AND worker_id = ?
    `).run(
      attempts, timestamp, errorMessage, executionResult.exitCode, job.id, workerId
    );
    if (result.changes !== 1) {
      throw new Error(`Could not dead-letter owned job ${job.id}`);
    }
    return { state: 'dead', attempts, nextRunAt: null };
  }

  const backoffBase = Number(getConfig(db, 'backoff-base'));
  const delaySeconds = backoffBase ** attempts;
  const nextRunAt = new Date(Date.now() + delaySeconds * 1000).toISOString();
  const result = db.prepare(`
    UPDATE jobs
    SET state = 'failed', attempts = ?, updated_at = ?, next_run_at = ?,
        locked_at = NULL, worker_id = NULL, last_error = ?, exit_code = ?
    WHERE id = ? AND state = 'processing' AND worker_id = ?
  `).run(
    attempts, timestamp, nextRunAt, errorMessage, executionResult.exitCode,
    job.id, workerId
  );
  if (result.changes !== 1) {
    throw new Error(`Could not fail owned job ${job.id}`);
  }
  return { state: 'failed', attempts, nextRunAt };
}

function retryDeadJob(db, id) {
  const timestamp = nowIso();
  const result = db.prepare(`
    UPDATE jobs
    SET state = 'pending', attempts = 0, next_run_at = ?, updated_at = ?,
        locked_at = NULL, worker_id = NULL, last_error = NULL, exit_code = NULL
    WHERE id = ? AND state = 'dead'
  `).run(timestamp, timestamp, id);
  if (result.changes !== 1) {
    throw new Error(`Dead job "${id}" was not found`);
  }
  return getJob(db, id);
}

function captureOutput(stream) {
  const chunks = [];
  let bytes = 0;
  let truncated = false;
  stream.on('data', (chunk) => {
    const remaining = MAX_CAPTURE_BYTES - bytes;
    if (remaining <= 0) {
      truncated = true;
      return;
    }
    const portion = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    chunks.push(portion);
    bytes += portion.length;
    truncated ||= chunk.length > remaining;
  });
  return () => {
    const output = Buffer.concat(chunks).toString('utf8');
    return truncated ? `${output}\n[output truncated]` : output;
  };
}

function executeCommand(command) {
  return new Promise((resolve) => {
    const child = spawn(command, {
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const readStdout = captureOutput(child.stdout);
    const readStderr = captureOutput(child.stderr);
    let spawnError = null;

    child.on('error', (error) => {
      spawnError = error.message;
    });
    child.on('close', (code, signal) => {
      resolve({
        exitCode: code,
        stdout: readStdout(),
        stderr: readStderr(),
        error: spawnError || (signal ? `Command terminated by signal ${signal}` : null)
      });
    });
  });
}

module.exports = {
  JOB_STATES,
  claimNextJob,
  enqueueJob,
  executeCommand,
  getJob,
  getStatus,
  listDeadJobs,
  listJobs,
  markJobCompleted,
  markJobFailed,
  renewJobLease,
  retryDeadJob
};
