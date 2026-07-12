'use strict';

const crypto = require('node:crypto');

function nowIso() {
  return new Date().toISOString();
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function makeWorkerId() {
  return `worker-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
}

module.exports = { makeWorkerId, nowIso, sleep };
