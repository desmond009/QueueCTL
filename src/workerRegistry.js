'use strict';

const { activeWorkerCutoff } = require('./recovery');
const { nowIso } = require('./utils');

function registerWorker(db, id) {
  const timestamp = nowIso();
  db.prepare(`
    INSERT INTO workers (id, pid, started_at, heartbeat_at, stop_requested)
    VALUES (?, ?, ?, ?, 0)
  `).run(id, process.pid, timestamp, timestamp);
}

function updateHeartbeat(db, id) {
  db.prepare('UPDATE workers SET heartbeat_at = ? WHERE id = ?').run(nowIso(), id);
}

function isStopRequested(db, id) {
  const row = db.prepare(
    'SELECT stop_requested FROM workers WHERE id = ?'
  ).get(id);
  return !row || row.stop_requested === 1;
}

function requestActiveWorkersStop(db) {
  return db.prepare(`
    UPDATE workers SET stop_requested = 1 WHERE heartbeat_at >= ?
  `).run(activeWorkerCutoff()).changes;
}

function unregisterWorker(db, id) {
  db.prepare('DELETE FROM workers WHERE id = ?').run(id);
}

module.exports = {
  isStopRequested,
  registerWorker,
  requestActiveWorkersStop,
  unregisterWorker,
  updateHeartbeat
};
