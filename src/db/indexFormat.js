'use strict';

/**
 * Формат индексного сообщения.
 * Каждый документ в канале сопровождается "индексной карточкой" — отдельным
 * сообщением вида:
 *
 *   #idx users uid=123 msg=42
 *   > Ivan, ivan@mail.ru, active
 *
 * Это нужно потому, что Bot API не отдаёт историю канала, но ПОИСК по каналу
 * в клиенте Telegram работает по тексту сообщений (топик + весь чат).
 * Индексные карточки делают документы находимыми прямо в Telegram:
 *  - ищете "#idx users ivan" в поиске канала -> находите карточку;
 *  - "Ответить" на карточку или переход по msg=<id> -> читаете сам документ.
 *
 * Карточка обновляется при /reindex (<коллекция> | all) и опционально
 * при каждой записи (env INDEX_MESSAGES=on).
 */

const DOC_MARK = '#doc';
const IDX_MARK = '#idx';

/** Ключи для токенов карточки: key, ключевые поля данных, первые строки текста. */
function tokensFor(doc, maxTokens = 8, tokenLen = 60) {
  const out = [];
  const add = (t) => {
    t = String(t).trim().replace(/\s+/g, ' ').slice(0, tokenLen);
    if (t && !out.includes(t) && out.length < maxTokens) out.push(t);
  };
  if (doc.key) add(doc.key.includes('=') ? doc.key.split('=').pop() : doc.key);
  const d = doc.data;
  if (d && typeof d === 'object') {
    for (const k of ['name', 'title', 'source', 'message', 'level', 'status']) {
      if (typeof d[k] === 'string' || typeof d[k] === 'number') add(d[k]);
    }
    // значения остальных примитивных полей (до лимита токенов)
    for (const v of Object.values(d)) {
      if (typeof v === 'string' || typeof v === 'number') add(v);
    }
  } else if (typeof d === 'string') {
    add(d);
  }
  return out;
}

/** Собрать текст индексной карточки для документа. */
function serializeIndex(collection, doc) {
  const head = `${IDX_MARK} ${collection} ${doc.key}${doc.mid ? ` msg=${doc.mid}` : ''}`;
  const toks = tokensFor(doc);
  return toks.length ? `${head}\n> ${toks.join(', ')}` : head;
}

/** Разобрать текст индексной карточки (для /reindex --scan). */
function parseIndex(text) {
  if (!text || !text.startsWith(IDX_MARK)) return null;
  const first = text.split('\n')[0].trim();
  const m = first.match(/^#idx\s+(\S+)\s+(\S+)(?:\s+msg=(\d+))?/);
  if (!m) return null;
  return { collection: m[1], key: m[2], mid: m[3] ? Number(m[3]) : null };
}

/** Заголовок "якоря" документа: #doc <collection> <key> (добавляется к тексту сообщения-документа). */
function docHeader(collection, key) {
  return `${DOC_MARK} ${collection} ${key ? key : ''}`.trim();
}

/** Распознать якорь в тексте документа. */
function isDocMessage(text) {
  return typeof text === 'string' && text.trimStart().startsWith(DOC_MARK);
}

module.exports = { DOC_MARK, IDX_MARK, serializeIndex, parseIndex, docHeader, isDocMessage, tokensFor };
