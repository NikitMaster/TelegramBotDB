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

function serialize(collection, key, data) {
  const header = `[${collection}]${key ? ` ${key}` : ''}`;
  return `${header}\n${OPEN}\n${JSON.stringify(data)}\n${CLOSE}`;
}

function parse(text) {
  if (!text) return null;
  const m = text.match(/^(.+)\n?```json\s*([\s\S]*?)\s*```/);
  if (!m) return null;
  const header = m[1].trim();
  const hm = header.match(/^\[(.+?)\]\s*(.*)$/);
  const collection = hm ? hm[1] : 'unknown';
  const key = hm ? (hm[2] || '').trim() : '';
  let data = null;
  try {
    data = JSON.parse(m[2]);
  } catch (e) {
    return null; // повреждённый документ
  }
  return { collection, key, data };
}

module.exports = { serialize, parse };
