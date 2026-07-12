'use strict';

const ALLOWED_CONFIG = new Set(['max-retries', 'backoff-base']);

function getConfig(db, key) {
  const row = db.prepare('SELECT value FROM config WHERE key = ?').get(key);
  if (!row) {
    throw new Error(`Unknown configuration key: ${key}`);
  }
  return row.value;
}

function setConfig(db, key, rawValue) {
  if (!ALLOWED_CONFIG.has(key)) {
    throw new Error('Config key must be max-retries or backoff-base');
  }

  const value = Number(rawValue);
  if (key === 'max-retries' && (!Number.isInteger(value) || value < 1)) {
    throw new Error('max-retries must be an integer greater than or equal to 1');
  }
  if (key === 'backoff-base' && (!Number.isFinite(value) || value <= 1)) {
    throw new Error('backoff-base must be a number greater than 1');
  }

  db.prepare('UPDATE config SET value = ? WHERE key = ?').run(String(value), key);
  return value;
}

module.exports = { getConfig, setConfig };
