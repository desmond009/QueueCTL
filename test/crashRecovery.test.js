'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
const {
  createTestHome,
  enqueue,
  listJobs,
  startManager,
  stopManager,
  waitFor,
  waitForExit
} = require('./helpers');

const FAST_LEASES = {
  QUEUECTL_HEARTBEAT_INTERVAL_MS: '200',
  QUEUECTL_PROCESSING_LEASE_MS: '800',
  QUEUECTL_RECOVERY_SCAN_INTERVAL_MS: '200',
  QUEUECTL_ACTIVE_WORKER_THRESHOLD_MS: '600'
};

test('a SIGKILLed worker leaves a lease that another worker recovers', async (t) => {
  const home = createTestHome();
  for (let index = 0; index < 3; index += 1) {
    enqueue(home, {
      id: `crash-${index}`,
      command: `${process.execPath} -e "setTimeout(() => {}, 800)"`
    }, FAST_LEASES);
  }

  const firstManager = startManager(home, 1, FAST_LEASES);
  let secondManager;
  t.after(async () => {
    await stopManager(home, firstManager, FAST_LEASES);
    if (secondManager) {
      await stopManager(home, secondManager, FAST_LEASES);
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  await waitFor(() => listJobs(home, 'processing', FAST_LEASES).length === 1);
  const db = new Database(path.join(home, 'queuectl.db'), { readonly: true });
  const worker = db.prepare('SELECT pid FROM workers ORDER BY started_at LIMIT 1').get();
  db.close();
  assert.ok(worker && worker.pid, 'worker PID should be registered');

  process.kill(worker.pid, 'SIGKILL');
  await waitForExit(firstManager);

  secondManager = startManager(home, 2, FAST_LEASES);
  await waitFor(
    () => listJobs(home, 'completed', FAST_LEASES).length === 3,
    { timeoutMs: 10_000 }
  );

  assert.equal(listJobs(home, 'processing', FAST_LEASES).length, 0);
  for (const job of listJobs(home, 'completed', FAST_LEASES)) {
    assert.equal(job.attempts, 0, 'crash recovery must not count a failed attempt');
  }
});
