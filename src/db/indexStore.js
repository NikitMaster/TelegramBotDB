'use strict';
const fs = require('fs');
const path = require('path');
const { INDEX_DIR: CONF_INDEX_DIR, ensureDir, readJsonSafe, writeJsonAtomic } = require('../core/paths');

/**
 * Локальный индекс (кэш) для коллекций канала-БД.
 * Bot API НЕ умеет читать историю канала, поэтому поиск и восстановление
 * состояния выполняются по этому индексу. Сам канал — источник правды
 * (человек видит все документы в топиках).
 *
 * data/index/<collection>.json  ->  { key: { mid, key, data, date } }
 */
let INDEX_DIR = null;
function dir() {
  if (!INDEX_DIR) INDEX_DIR = ensureDir(CONF_INDEX_DIR);
  return INDEX_DIR;
}

function fileFor(collection) {
  // Юникод-буквы (кириллица и т.д.) сохраняем, иначе разные названия сливаются в один файл "___.json".
  const safe = String(collection).replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 100) || '_';
  return path.join(dir(), `${safe}.json`);
}

function loadCollection(collection) {
  return readJsonSafe(fileFor(collection), {});
}

function saveCollection(collection, map) {
  writeJsonAtomic(fileFor(collection), map);
}

function put(collection, key, doc) {
  const m = loadCollection(collection);
  m[key] = doc;
  saveCollection(collection, m);
}

/** Установить message_id индексной карточки (#idx ...) для документа. */
function setIdxMid(collection, key, idxMid) {
  const m = loadCollection(collection);
  if (m[key]) {
    m[key].idxMid = idxMid;
    saveCollection(collection, m);
  }
}

function removeByMid(collection, mid) {
  const m = loadCollection(collection);
  for (const [k, v] of Object.entries(m)) {
    if (v.mid === mid) {
      delete m[k];
      saveCollection(collection, m);
      return k;
    }
  }
  return null;
}

function list() {
  return fs
    .readdirSync(dir())
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''));
}

module.exports = { loadCollection, saveCollection, put, setIdxMid, removeByMid, list };
