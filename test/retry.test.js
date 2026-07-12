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

test('failed jobs back off and enter the DLQ after max_retries failures', async (t) => {
  const home = createTestHome();
  runCli(home, ['config', 'set', 'max-retries', '3']);
  runCli(home, ['config', 'set', 'backoff-base', '2']);
  enqueue(home, { id: 'retry1', command: "sh -c 'exit 1'" });

  const manager = startManager(home);
  t.after(async () => {
    await stopManager(home, manager);
    fs.rmSync(home, { recursive: true, force: true });
  });

  const seenFailedAttempts = new Set();
  const startedAt = Date.now();
  const deadJob = await waitFor(() => {
    for (const job of listJobs(home, 'failed')) {
      seenFailedAttempts.add(job.attempts);
    }
    return listJobs(home, 'dead')[0];
  }, { timeoutMs: 12_000 });

  assert.equal(deadJob.attempts, 3);
  assert.equal(deadJob.exit_code, 1);
  assert.deepEqual([...seenFailedAttempts].sort(), [1, 2]);
  assert.ok(Date.now() - startedAt >= 5_500, '2s and 4s retry delays should elapse');
  assert.match(runCli(home, ['dlq', 'list']), /retry1/);

  await stopManager(home, manager);
  runCli(home, ['dlq', 'retry', 'retry1']);
  const retriedJob = listJobs(home, 'pending')[0];
  assert.equal(retriedJob.attempts, 0);
  assert.equal(retriedJob.last_error, null);
  assert.equal(retriedJob.exit_code, null);
});
