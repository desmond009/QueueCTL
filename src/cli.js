#!/usr/bin/env node
'use strict';

const { Command } = require('commander');
const { setConfig } = require('./config');
const { openDatabase } = require('./db');
const {
  enqueueJob,
  getStatus,
  listDeadJobs,
  listJobs,
  retryDeadJob
} = require('./jobService');
const { activeWorkerCutoff } = require('./recovery');
const { requestActiveWorkersStop } = require('./workerRegistry');
const { startWorkers } = require('./workerManager');

const program = new Command();

program
  .name('queuectl')
  .description('SQLite-backed background job queue')
  .version('1.0.0');

function withDatabase(action) {
  const db = openDatabase();
  try {
    return action(db);
  } finally {
    db.close();
  }
}

function printJobs(jobs) {
  if (jobs.length === 0) {
    process.stdout.write('No jobs found.\n');
    return;
  }
  for (const job of jobs) {
    process.stdout.write(
      `${job.id}\t${job.state}\tattempts=${job.attempts}/${job.max_retries}\t${job.command}\n`
    );
  }
}

program
  .command('enqueue <job-json>')
  .description('Enqueue a JSON job')
  .action((jobJson) => withDatabase((db) => {
    let input;
    try {
      input = JSON.parse(jobJson);
    } catch {
      throw new Error('Job must be valid JSON');
    }
    const job = enqueueJob(db, input);
    process.stdout.write(`Enqueued job ${job.id}\n`);
  }));

const worker = program.command('worker').description('Manage workers');

worker
  .command('start')
  .option('--count <count>', 'number of worker processes', '1')
  .action(async ({ count }) => startWorkers(count));

worker
  .command('stop')
  .action(() => withDatabase((db) => {
    const count = requestActiveWorkersStop(db);
    process.stdout.write(`Stop requested for ${count} active worker(s).\n`);
  }));

program
  .command('status')
  .action(() => withDatabase((db) => {
    const { counts, activeWorkers } = getStatus(db, activeWorkerCutoff());
    process.stdout.write(
      `QueueCTL Status\n\nJobs:\n`
      + `  pending: ${counts.pending}\n`
      + `  processing: ${counts.processing}\n`
      + `  completed: ${counts.completed}\n`
      + `  failed: ${counts.failed}\n`
      + `  dead: ${counts.dead}\n\n`
      + `Active workers: ${activeWorkers}\n`
    );
  }));

program
  .command('list')
  .requiredOption('--state <state>', 'job state')
  .option('--json', 'print only a JSON array')
  .action(({ state, json }) => withDatabase((db) => {
    const jobs = listJobs(db, state);
    if (json) {
      process.stdout.write(JSON.stringify(jobs));
    } else {
      printJobs(jobs);
    }
  }));

const dlq = program.command('dlq').description('Manage dead-letter jobs');

dlq
  .command('list')
  .action(() => withDatabase((db) => printJobs(listDeadJobs(db))));

dlq
  .command('retry <job-id>')
  .action((jobId) => withDatabase((db) => {
    retryDeadJob(db, jobId);
    process.stdout.write(`Retried dead job ${jobId}\n`);
  }));

const config = program.command('config').description('Manage configuration');

config
  .command('set <key> <value>')
  .action((key, value) => withDatabase((db) => {
    const saved = setConfig(db, key, value);
    process.stdout.write(`${key}=${saved}\n`);
  }));

program.parseAsync(process.argv).catch((error) => {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exitCode = 1;
});
