'use strict';

const path = require('node:path');
const { fork } = require('node:child_process');

function parseWorkerCount(rawCount) {
  const count = Number(rawCount);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error('Worker count must be a positive integer');
  }
  return count;
}

async function startWorkers(rawCount) {
  const count = parseWorkerCount(rawCount);
  const workerPath = path.join(__dirname, 'worker.js');
  const children = [];
  let shutdownRequested = false;

  const requestShutdown = () => {
    if (shutdownRequested) {
      return;
    }
    shutdownRequested = true;
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
      }
    }
  };

  process.on('SIGINT', requestShutdown);
  process.on('SIGTERM', requestShutdown);

  for (let index = 0; index < count; index += 1) {
    // Detached process groups keep terminal Ctrl+C on the manager from killing a running job command.
    children.push(fork(workerPath, [], {
      detached: true,
      env: process.env,
      stdio: ['ignore', 'inherit', 'inherit', 'ipc']
    }));
  }

  const exits = await Promise.all(children.map((child) => new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
  })));

  process.off('SIGINT', requestShutdown);
  process.off('SIGTERM', requestShutdown);

  if (!shutdownRequested && exits.some(({ code, signal }) => code !== 0 || signal)) {
    process.exitCode = 1;
  }
}

module.exports = { parseWorkerCount, startWorkers };
