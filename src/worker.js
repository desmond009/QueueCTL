#!/usr/bin/env node
'use strict';

const { openDatabase } = require('./db');
const {
  claimNextJob,
  executeCommand,
  markJobCompleted,
  markJobFailed,
  renewJobLease
} = require('./jobService');
const {
  HEARTBEAT_INTERVAL_MS,
  RECOVERY_SCAN_INTERVAL_MS,
  recoverStaleJobs
} = require('./recovery');
const { makeWorkerId, sleep } = require('./utils');
const {
  isStopRequested,
  registerWorker,
  unregisterWorker,
  updateHeartbeat
} = require('./workerRegistry');

const IDLE_POLL_MS = 250;

async function runWorker() {
  const db = openDatabase();
  const workerId = makeWorkerId();
  let shutdownRequested = false;
  let currentJobId = null;

  const requestShutdown = () => {
    shutdownRequested = true;
  };
  process.on('SIGINT', requestShutdown);
  process.on('SIGTERM', requestShutdown);

  registerWorker(db, workerId);
  const heartbeatTimer = setInterval(() => {
    try {
      updateHeartbeat(db, workerId);
      // Renewing the job lease prevents recovery from duplicating a long-running live job.
      if (currentJobId) {
        renewJobLease(db, currentJobId, workerId);
      }
    } catch {
      // A later heartbeat retries transient SQLite contention.
    }
  }, HEARTBEAT_INTERVAL_MS);
  recoverStaleJobs(db);
  const recoveryTimer = setInterval(() => {
    try {
      recoverStaleJobs(db);
    } catch {
      // A later scan retries transient SQLite contention.
    }
  }, RECOVERY_SCAN_INTERVAL_MS);

  try {
    while (!shutdownRequested) {
      if (isStopRequested(db, workerId)) {
        break;
      }

      const job = claimNextJob(db, workerId);
      if (!job) {
        await sleep(IDLE_POLL_MS);
        continue;
      }

      currentJobId = job.id;
      const result = await executeCommand(job.command);
      if (result.exitCode === 0) {
        markJobCompleted(db, job.id, workerId);
      } else {
        markJobFailed(db, job, workerId, result);
      }
      currentJobId = null;
    }
  } finally {
    clearInterval(heartbeatTimer);
    clearInterval(recoveryTimer);
    unregisterWorker(db, workerId);
    db.close();
  }
}

if (require.main === module) {
  runWorker().catch((error) => {
    process.stderr.write(`Worker error: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { runWorker };
