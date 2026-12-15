'use strict';

/**
 * Формат документа в канале-БД.
 * Каждое сообщение в топике = документ. Первая строка — заголовок (тип/ключ),
 * далее JSON-блок между маркерами, чтобы парсер был устойчивым.
 *
 * Пример сообщения:
 *   [users] uid=123
 *   ```json
 *   {"uid":123,"name":"Ivan"}
 *   ```
 */
const OPEN = '```json';
const CLOSE = '```';
const { docHeader } = require('./indexFormat');

function serialize(collection, key, data) {
  // Двойной заголовок: #doc-якорь (для поиска по каналу) + [коллекция] ключ (для парсера).
  const anchor = docHeader(collection, key);
  const header = `[${collection}]${key ? ` ${key}` : ''}`;
  return `${anchor}\n${header}\n${OPEN}\n${JSON.stringify(data)}\n${CLOSE}`;
}

function parse(text) {
  if (!text) return null;
  const m = text.match(/^([\s\S]*?)```json\s*([\s\S]*?)\s*```/);
  if (!m) return null;
  const hm = m[1].match(/\[(.+?)\]\s*(.*)/);
  const collection = hm ? hm[1] : 'unknown';
  const key = hm ? (hm[2] || '').split('\n')[0].trim() : '';
  let data = null;
  try {
    data = JSON.parse(m[2]);
  } catch (e) {
    return null; // повреждённый документ
  }
  return { collection, key, data };
}

module.exports = { serialize, parse };
