'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  createTestHome,
  enqueue,
  listJobs,
  startManager,
  stopManager,
  waitFor
} = require('./helpers');

test('multiple OS workers claim each job only once', async (t) => {
  const home = createTestHome();
  const markerDirectory = path.join(home, 'markers');
  fs.mkdirSync(markerDirectory);

  for (let index = 0; index < 20; index += 1) {
    const id = `concurrent-${index}`;
    const marker = path.join(markerDirectory, id);
    const script = `require('fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid), {flag:'wx'})`;
    enqueue(home, { id, command: `${process.execPath} -e ${JSON.stringify(script)}` });
  }

  const manager = startManager(home, 4);
  t.after(async () => {
    await stopManager(home, manager);
    fs.rmSync(home, { recursive: true, force: true });
  });

  await waitFor(() => listJobs(home, 'completed').length === 20, { timeoutMs: 15_000 });

  assert.equal(fs.readdirSync(markerDirectory).length, 20);
  assert.equal(listJobs(home, 'pending').length, 0);
  assert.equal(listJobs(home, 'processing').length, 0);
  assert.equal(listJobs(home, 'failed').length, 0);
  assert.equal(listJobs(home, 'dead').length, 0);
});
