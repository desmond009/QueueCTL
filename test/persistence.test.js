'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const {
  createTestHome,
  enqueue,
  listJobs,
  runCli,
  startManager,
  stopManager,
  waitFor
} = require('./helpers');

test('jobs persist across independent CLI and worker-manager processes', async (t) => {
  const home = createTestHome();
  runCli(home, ['config', 'set', 'max-retries', '5']);
  enqueue(home, { id: 'persist1', command: 'echo first' });
  runCli(home, ['config', 'set', 'max-retries', '3']);
  enqueue(home, { id: 'persist2', command: 'echo second' });

  const pendingJobs = listJobs(home, 'pending');
  assert.deepEqual(pendingJobs.map((job) => job.id), ['persist1', 'persist2']);
  assert.deepEqual(
    pendingJobs.map((job) => job.max_retries),
    [5, 3],
    'persisted max-retries is snapshotted when each job is enqueued'
  );

  const manager = startManager(home, 2);
  t.after(async () => {
    await stopManager(home, manager);
    fs.rmSync(home, { recursive: true, force: true });
  });

  await waitFor(() => listJobs(home, 'completed').length === 2);
  assert.deepEqual(
    listJobs(home, 'completed').map((job) => job.id),
    ['persist1', 'persist2']
  );
});
