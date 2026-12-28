'use strict';

/**
 * Логгер с кольцевым буфером (для веб-панели /api/logs) и полным выводом в консоль.
 * Каждая запись: { ts, level, event, ...data }.
 */
const MAX = 500;
const ring = [];

function push(level, event, data) {
  const entry = { ts: new Date().toISOString(), level, event, ...(data || {}) };
  ring.push(entry);
  if (ring.length > MAX) ring.shift();

  let line = `[${entry.ts}] ${level.toUpperCase()} ${event}`;
  try {
    const extra = { ...entry };
    delete extra.ts; delete extra.level; delete extra.event;
    if (Object.keys(extra).length) line += ' ' + JSON.stringify(extra);
  } catch (_) {}
  if (level === 'error') console.error(line);
  else console.log(line);
  return entry;
}

function info(event, data) { return push('info', event, data); }
function warn(event, data) { return push('warn', event, data); }
function error(event, data) { return push('error', event, data); }
function recent(limit = 100) { return ring.slice(-Math.min(Number(limit) || 100, MAX)); }

module.exports = { info, warn, error, log: push, recent };
