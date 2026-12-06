'use strict';
const fs = require('fs');
const path = require('path');

/**
 * Локальный реестр серверов — servers.json.
 * Хранит: serverId (chat id сервера/группы или id пользователя),
 * название сервера, канал-БД, topicId коллекции "servers".
 */
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
const FILE = path.join(DATA_DIR, 'servers.json');

function ensure() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(FILE)) {
    fs.writeFileSync(FILE, JSON.stringify({ servers: [], meta: { createdAt: new Date().toISOString() } }, null, 2));
  }
}

function load() {
  ensure();
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (e) {
    console.error('[servers.json] повреждён, пересоздаю:', e.message);
    ensure();
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  }
}

function save(db) {
  ensure();
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, FILE); // атомарная запись
}

function all() {
  return load().servers;
}

function findByServerId(serverId) {
  return load().servers.find((s) => String(s.serverId) === String(serverId)) || null;
}

function findByName(name) {
  const n = String(name).toLowerCase();
  return load().servers.find((s) => s.name.toLowerCase() === n) || null;
}

function upsert(server) {
  const db = load();
  const i = db.servers.findIndex((s) => String(s.serverId) === String(server.serverId));
  if (i >= 0) db.servers[i] = { ...db.servers[i], ...server, updatedAt: new Date().toISOString() };
  else db.servers.push({ ...server, createdAt: new Date().toISOString() });
  db.meta = db.meta || {};
  db.meta.updatedAt = new Date().toISOString();
  save(db);
  return server;
}

module.exports = { FILE, load, save, all, findByServerId, findByName, upsert };
