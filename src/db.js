'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function getQueueHome() {
  return process.env.QUEUECTL_HOME
    ? path.resolve(process.env.QUEUECTL_HOME)
    : path.join(process.cwd(), '.queuectl');
}

function openDatabase() {
  const queueHome = getQueueHome();
  fs.mkdirSync(queueHome, { recursive: true });

  const db = new Database(path.join(queueHome, 'queuectl.db'));
  db.pragma('busy_timeout = 5000');
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      command TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      next_run_at TEXT,
      locked_at TEXT,
      worker_id TEXT,
      last_error TEXT,
      exit_code INTEGER
    );

    CREATE INDEX IF NOT EXISTS jobs_available_idx
      ON jobs (state, next_run_at, created_at);

    CREATE INDEX IF NOT EXISTS jobs_stale_idx
      ON jobs (state, locked_at);

    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workers (
      id TEXT PRIMARY KEY,
      pid INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      heartbeat_at TEXT NOT NULL,
      stop_requested INTEGER NOT NULL DEFAULT 0
    );
  `);

  const insertDefault = db.prepare(
    'INSERT OR IGNORE INTO config (key, value) VALUES (?, ?)'
  );
  const initializeDefaults = db.transaction(() => {
    insertDefault.run('max-retries', '3');
    insertDefault.run('backoff-base', '2');
  });
  initializeDefaults();

  return db;
}

module.exports = { getQueueHome, openDatabase };
