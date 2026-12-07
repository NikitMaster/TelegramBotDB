'use strict';
const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDir, readJsonSafe, writeJsonAtomic } = require('../core/paths');

/**
 * Локальный реестр серверов — servers.json.
 * Хранит: serverId (chat id сервера/группы или id пользователя),
 * название сервера, канал-БД, topicId коллекции "servers".
 */
let dir = null;
let FILE = path.join(DATA_DIR, 'servers.json');

const fresh = () => ({ servers: [], meta: { createdAt: new Date().toISOString() } });

function ensure() {
  if (!dir) {
    dir = ensureDir(DATA_DIR);
    FILE = path.join(dir, 'servers.json');
  }
  if (!fs.existsSync(FILE)) writeJsonAtomic(FILE, fresh());
}

function load() {
  ensure();
  const db = readJsonSafe(FILE, null);
  if (!db || !Array.isArray(db.servers)) {
    const f = fresh();
    writeJsonAtomic(FILE, f);
    return f;
  }
  return db;
}

function save(db) {
  ensure();
  writeJsonAtomic(FILE, db);
}

function all() {
  return load().servers;
}

function findByServerId(serverId) {
  return load().servers.find((s) => String(s.serverId) === String(serverId)) || null;
}

function findByName(name) {
  const n = String(name).toLowerCase();
  return load().servers.find((s) => String(s.name).toLowerCase() === n) || null;
}

function upsert(server) {
  const db = load();
  const i = db.servers.findIndex((s) => String(s.serverId) === String(server.serverId));
  if (i >= 0) db.servers[i] = { ...db.servers[i], ...server, updatedAt: new Date().toISOString() };
  else db.servers.push({ ...server, createdAt: new Date().toISOString() });
  db.meta = db.meta || {};
  db.meta.updatedAt = new Date().toISOString();
  save(db);
  return i >= 0 ? db.servers[i] : server;
}

module.exports = { get FILE() { return FILE; }, load, save, all, findByServerId, findByName, upsert };
