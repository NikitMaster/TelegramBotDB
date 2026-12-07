'use strict';
const fs = require('fs');
const path = require('path');

/**
 * Локальный индекс (кэш) для коллекций канала-БД.
 * Bot API НЕ умеет читать историю канала, поэтому поиск и восстановление
 * состояния выполняются по этому индексу. Сам канал — источник правды
 * (человек видит все документы в топиках).
 *
 * data/index/<collection>.json  ->  { key: { mid, key, data, date } }
 */
const INDEX_DIR = process.env.INDEX_DIR || path.join(__dirname, '..', '..', 'data', 'index');

function fileFor(collection) {
  if (!fs.existsSync(INDEX_DIR)) fs.mkdirSync(INDEX_DIR, { recursive: true });
  return path.join(INDEX_DIR, `${collection.replace(/[^a-z0-9_\-]/gi, '_')}.json`);
}

function loadCollection(collection) {
  try {
    return JSON.parse(fs.readFileSync(fileFor(collection), 'utf8'));
  } catch (_) {
    return {};
  }
}

function saveCollection(collection, map) {
  const f = fileFor(collection);
  fs.writeFileSync(f + '.tmp', JSON.stringify(map, null, 2));
  fs.renameSync(f + '.tmp', f);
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
  if (!fs.existsSync(INDEX_DIR)) return [];
  return fs
    .readdirSync(INDEX_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''));
}

module.exports = { loadCollection, saveCollection, put, setIdxMid, removeByMid, list };
