'use strict';

const { nowIso } = require('./utils');

const DEFAULT_HEARTBEAT_INTERVAL_MS = 5_000;
const DEFAULT_PROCESSING_LEASE_MS = 30_000;
const DEFAULT_RECOVERY_SCAN_INTERVAL_MS = 5_000;
const DEFAULT_ACTIVE_WORKER_THRESHOLD_MS = 15_000;

function environmentMilliseconds(name, defaultValue) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : defaultValue;
}

const HEARTBEAT_INTERVAL_MS = environmentMilliseconds(
  'QUEUECTL_HEARTBEAT_INTERVAL_MS', DEFAULT_HEARTBEAT_INTERVAL_MS
);
const PROCESSING_LEASE_MS = environmentMilliseconds(
  'QUEUECTL_PROCESSING_LEASE_MS', DEFAULT_PROCESSING_LEASE_MS
);
const RECOVERY_SCAN_INTERVAL_MS = environmentMilliseconds(
  'QUEUECTL_RECOVERY_SCAN_INTERVAL_MS', DEFAULT_RECOVERY_SCAN_INTERVAL_MS
);
const ACTIVE_WORKER_THRESHOLD_MS = environmentMilliseconds(
  'QUEUECTL_ACTIVE_WORKER_THRESHOLD_MS', DEFAULT_ACTIVE_WORKER_THRESHOLD_MS
);

function activeWorkerCutoff() {
  return new Date(Date.now() - ACTIVE_WORKER_THRESHOLD_MS).toISOString();
}

function recoverStaleJobs(db) {
  const recoverTransaction = db.transaction(() => {
    const timestamp = nowIso();
    const staleBefore = new Date(Date.now() - PROCESSING_LEASE_MS).toISOString();

    // A crash has no trustworthy exit result, so recovery requeues without counting an attempt.
    return db.prepare(`
      UPDATE jobs
      SET state = 'pending', next_run_at = ?, locked_at = NULL,
          worker_id = NULL, updated_at = ?
      WHERE state = 'processing' AND locked_at < ?
    `).run(timestamp, timestamp, staleBefore).changes;
  });

  return recoverTransaction.immediate();
}

module.exports = {
  ACTIVE_WORKER_THRESHOLD_MS,
  HEARTBEAT_INTERVAL_MS,
  PROCESSING_LEASE_MS,
  RECOVERY_SCAN_INTERVAL_MS,
  activeWorkerCutoff,
  recoverStaleJobs
};
