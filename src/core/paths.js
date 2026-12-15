'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Единая точка путей. Корень проекта определяется НЕ через "../..", а поиском
 * package.json вверх от этого файла (иначе при плоской раскладке на хостинге,
 * например /home/container/db/..., путь уезжает в /home/data — ошибка ENOENT).
 * Можно переопределить: PROJECT_ROOT, DATA_DIR, INDEX_DIR, PLUGINS_DIR.
 */
function findRoot() {
  if (process.env.PROJECT_ROOT) return path.resolve(process.env.PROJECT_ROOT);
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return process.cwd();
}

const ROOT = findRoot();
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const INDEX_DIR = path.resolve(process.env.INDEX_DIR || path.join(DATA_DIR, 'index'));
const PLUGINS_DIR = path.resolve(process.env.PLUGINS_DIR || path.join(ROOT, 'plugins'));

const warned = new Set();

/**
 * Создать папку. Если нет прав — НЕ падаем, а используем временную папку
 * (с громким предупреждением: после перезапуска данные там могут пропасть).
 */
function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch (e) {
    const fallback = path.join(os.tmpdir(), 'telegram-db-bot', path.basename(dir));
    if (!warned.has(dir)) {
      warned.add(dir);
      console.error(`[paths] не удалось создать ${dir}: ${e.message}. Использую ${fallback} (данные могут пропасть при перезапуске!)`);
    }
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

/** Прочитать JSON; если файл повреждён — сохранить копию .bak и вернуть fallback. */
function readJsonSafe(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (_) {
    return fallback;
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    try {
      fs.renameSync(file, `${file}.corrupt-${Date.now()}.bak`);
    } catch (_) {}
    console.error(`[paths] ${file} повреждён, копия сохранена в .bak: ${e.message}`);
    return fallback;
  }
}

/** Атомарная запись JSON. */
function writeJsonAtomic(file, obj) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

module.exports = { ROOT, DATA_DIR, INDEX_DIR, PLUGINS_DIR, ensureDir, readJsonSafe, writeJsonAtomic };
