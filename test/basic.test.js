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
  waitFor,
  waitForExit
} = require('./helpers');

test('a basic job is executed and completed through the real CLI', async (t) => {
  const home = createTestHome();
  const manager = startManager(home);
  t.after(async () => {
    await stopManager(home, manager);
    fs.rmSync(home, { recursive: true, force: true });
  });

  enqueue(home, { id: 'basic1', command: 'echo hello' });
  const job = await waitFor(() => listJobs(home, 'completed')[0]);

  assert.equal(job.id, 'basic1');
  assert.equal(job.exit_code, 0);
  assert.equal(job.attempts, 0);
});

test('worker stop finishes the current job before the manager exits', async (t) => {
  const home = createTestHome();
  enqueue(home, {
    id: 'graceful1',
    command: `${process.execPath} -e "setTimeout(() => {}, 600)"`
  });
  const manager = startManager(home);
  t.after(async () => {
    await stopManager(home, manager);
    fs.rmSync(home, { recursive: true, force: true });
  });

  await waitFor(() => listJobs(home, 'processing').length === 1);
  runCli(home, ['worker', 'stop']);
  const exit = await waitForExit(manager, 3_000);

  assert.equal(exit.code, 0);
  assert.equal(listJobs(home, 'completed')[0].id, 'graceful1');
  assert.equal(listJobs(home, 'processing').length, 0);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`${signal} on the manager finishes the current job`, async (t) => {
    const home = createTestHome();
    const id = `signal-${signal.toLowerCase()}`;
    enqueue(home, {
      id,
      command: `${process.execPath} -e "setTimeout(() => {}, 400)"`
    });
    const manager = startManager(home);
    t.after(async () => {
      await stopManager(home, manager);
      fs.rmSync(home, { recursive: true, force: true });
    });

    await waitFor(() => listJobs(home, 'processing').length === 1);
    manager.kill(signal);
    const exit = await waitForExit(manager, 3_000);

    assert.equal(exit.code, 0);
    assert.equal(listJobs(home, 'completed')[0].id, id);
  });
}
