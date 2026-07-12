'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(PROJECT_ROOT, 'src', 'cli.js');

function createTestHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'queuectl-test-'));
}

function environment(home, overrides = {}) {
  return { ...process.env, QUEUECTL_HOME: home, ...overrides };
}

function runCli(home, args, overrides = {}) {
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: PROJECT_ROOT,
    env: environment(home, overrides),
    encoding: 'utf8'
  });
  if (result.status !== 0) {
    throw new Error(
      `CLI failed (${args.join(' ')}): ${result.stderr || result.stdout}`
    );
  }
  return result.stdout;
}

function enqueue(home, job, overrides = {}) {
  return runCli(home, ['enqueue', JSON.stringify(job)], overrides);
}

function listJobs(home, state, overrides = {}) {
  return JSON.parse(runCli(home, ['list', '--state', state, '--json'], overrides));
}

function startManager(home, count = 1, overrides = {}) {
  return spawn(
    process.execPath,
    [CLI_PATH, 'worker', 'start', '--count', String(count)],
    {
      cwd: PROJECT_ROOT,
      env: environment(home, overrides),
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
}

function waitForExit(child, timeoutMs = 5_000) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Process ${child.pid} did not exit within ${timeoutMs}ms`));
    }, timeoutMs);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
  });
}

async function stopManager(home, manager, overrides = {}) {
  if (manager.exitCode !== null || manager.signalCode !== null) {
    return;
  }
  runCli(home, ['worker', 'stop'], overrides);
  await waitForExit(manager);
}

async function waitFor(check, options = {}) {
  const timeoutMs = options.timeoutMs || 10_000;
  const intervalMs = options.intervalMs || 50;
  const deadline = Date.now() + timeoutMs;
  let lastError;

  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) {
        return value;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  throw lastError || new Error(`Condition not met within ${timeoutMs}ms`);
}

module.exports = {
  PROJECT_ROOT,
  createTestHome,
  enqueue,
  environment,
  listJobs,
  runCli,
  startManager,
  stopManager,
  waitFor,
  waitForExit
};
