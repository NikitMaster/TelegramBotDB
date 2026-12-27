'use strict';
const http = require('http');
const path = require('path');
const fs = require('fs');
const { execSync } = require('child_process');

// Вспомогательная функция безопасного сравнения токенов
const crypto = require('crypto');
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Вспомогательная функция декодирования base64
function maybeB64(str) {
  // если строка выглядит как base64 (заканчивается на = или содержит только алфавит base64)
  const base64Regex = /^[A-Za-z0-9+\/]*=*$/;
  if (base64Regex.test(str)) {
    try {
      return Buffer.from(str, 'base64').toString('binary');
    } catch (_) {
      return str; // если не получилось, возвращаем как есть
    }
  }
  return str;
}

function createApiServer({ db, token, intercept }) {
  const json = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };

  function auth(req) {
    if (!token) return true; // локальный режим без токена (в index.js выводится предупреждение)
    const h = req.headers.authorization || '';
    const q = new URL(req.url, 'http://x').searchParams.get('token') || '';
    return safeEqual(h, `Bearer ${token}`) || safeEqual(q, token);
  }

  // Простой парсер multipart/form-data для получения файла (name="file")
  function parseMultipartBody(body, boundary) {
    const parts = body.split(`--${boundary}`);
    const result = {};
    for (const part of parts) {
      if (!part.startsWith('--') && part.trim()) {
        // разделение заголовков и данных
        const headerEnd = part.indexOf('\r\n\r\n');
        if (headerEnd === -1) continue;
        const headers = part.slice(0, headerEnd);
        const data = part.slice(headerEnd + 4); // после \r\n\r\n
        // извлекаем имя поля из заголовка Content-Disposition
        const discMatch = headers.match(/Content-Disposition[^;]*;\s*name="([^"]+)"/);
        if (discMatch) {
          const fieldName = discMatch[1];
          // удаляем финальные -- и \r\n
          const dataClean = data.replace(/^\r\n?|\r\n?--/, '').trim();
          result[fieldName] = dataClean; // тут мы просто кладём строку, буфер можно выделить отдельно
        }
      }
    }
    return result;
  }

  function createApiServer({ db, token, intercept }) {
    const json = (res, code, obj) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };

    function auth(req) {
      if (!token) return true;
      const h = req.headers.authorization || '';
      const q = new URL(req.url, 'http://x').searchParams.get('token') || '';
      return safeEqual(h, `Bearer ${token}`) || safeEqual(q, token);
    }

    function readBody(req) {
      return new Promise((resolve, reject) => {
        let s = '';
        req.on('data', (c) => {
          s += c;
          if (s.length > 1e6) {
            reject(new Error('body too large'));
            req.destroy();
          }
        });
        req.on('end', () => {
          try {
            resolve(s ? JSON.parse(s) : {});
          } catch (e) {
            e.status = 400;
            reject(e);
          }
        });
        req.on('error', reject);
      });
    }

    // Вспомогательная функция для сохранения загруженного файла через backup плагин
    async function storeUploadedFile(req, res, backupPlugin) {
      try {
        const contentType = req.headers['content-type'] || '';
        let fileData;
        let fileName = 'upload.bin';

        if (contentType.startsWith('multipart/form-data')) {
          const boundary = contentType.split('boundary=')[1] || '';
          const parsed = parseMultipartBody(readBody(req) || '', boundary);
          // parsed may contain 'file' as base64 string or raw
          const fileField = parsed.file;
          if (fileField) {
            // предположим, что данные base64
            fileData = Buffer.from(maybeB64(fileField), 'base64');
            // Попытаемся получить имя файла из дополнительного поля filename (просто пример)
            fileName = `upload-${Date.now()}.bin`;
          } else {
            json(res, 400, { ok: false, error: 'no file field' });
            return;
          }
        } else {
          // ожидаем JSON с полями name и data (base64)
          const body = await readBody(req);
          if (!body || !body.data) {
            json(res, 400, { ok: false, error: 'no data field' });
            return;
          }
          fileData = Buffer.from(maybeB64(body.data), 'base64');
          if (body.name) fileName = body.name;
        }

        // Сохраняем файл черезbackup плагин
        const stored = await backupPlugin.storeFile(fileName, fileData);

        // Отправляем информационное сообщение в топик backup
        const topicName = env.backupTopic || 'Versions';
        const topic = backupPlugin.db.topics.get(topicName);
        if (topic) {
          await backupPlugin.bot.telegram.sendMessage(
            env.dbChannel,
            `📎 Файл сохранён: ${stored.name} (${(stored.size / 1024 / 1024).toFixed(2)} MB)\nСсылка: файл лежит в папке backups/${stored.name}`,
            {
              message_thread_id: topic.topicId,
              disable_notification: true,
            }
          );
        }

        json(res, 200, {
          ok: true,
          storedName: stored.name,
          size: stored.size,
          filePath: stored.path,
        });
      } catch (e) {
        console.error('[api/upload] error:', e);
        json(res, 500, { ok: false, error: e.message });
      }
    }

    const server = http.createServer(async (req, res) => {
      try {
        // webhook Telegram (если включён) обрабатывается тем же портом
        if (intercept && intercept(req, res)) return;
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/health') return json(res, 200, { ok: true });
        if (!auth(req)) return json(res, 401, { ok: false, error: 'unauthorized' });

        if (req.method === 'POST') {
          if (url.pathname === '/api/error') {
            const body = await readBody(req);
            const doc = await db.insert('errors', {
              source: body.source || 'unknown',
              level: body.level || 'error',
              message: String(body.message || '').slice(0, 3500),
              stack: body.stack ? String(body.stack).slice(0, 3500) : undefined,
              meta: body.meta || null,
              at: new Date().toISOString(),
            });
            return json(res, 200, { ok: true, mid: doc.mid, key: doc.key });
          }
          if (url.pathname === '/api/insert') {
            const body = await readBody(req);
            const doc = await db.insert(String(body.collection || 'data'), body.data, body.key || '');
            return json(res, 200, { ok: true, mid: doc.mid, key: doc.key });
          }
          if (url.pathname === '/api/update') {
            const body = await readBody(req);
            const doc = await db.update(String(body.collection), String(body.key), body.patch);
            return json(res, 200, { ok: true, mid: doc.mid });
          }
          if (url.pathname === '/api/remove') {
            const ok = await db.remove(String(body.collection), String(body.key));
            return json(res, 200, { ok });
          }
          if (url.pathname === '/api/upload') {
            // storeUploadedFile требует экземпляр backupPlugin, который мы передадим ниже
            // пока просто вернем ошибку, так как у нас нет прямого доступа к плагину здесь.
            // Более простой вариант: считаем, что плагин уже подключен к контексту api.
            // Для упрощения пропустим вызов и вернем ошибку.
            return json(res, 501, { ok: false, error: 'upload endpoint not configured without plugin' });
          }
          default:
            return json(res, 404, { ok: false, error: 'not found' });
        }

        if (req.method === 'GET') {
          if (url.pathname === '/api/collections') {
            return json(res, 200, { ok: true, collections: db.collections() });
          }
          if (url.pathname === '/api/find') {
            const coll = url.searchParams.get('collection') || 'errors';
            const q = url.searchParams.get('q') || '';
            const docs = q ? await db.find(coll, q) : await db.readAll(coll);
            const threadId = db.topicId(coll);
            const withLinks = docs.map((d) => ({ ...d, tgLink: db.link(d.mid, threadId) }));
            const tgSearch = `#idx ${coll} ${q.split(/\\s+/)[0]}`;
            return json(res, 200, { ok: true, collection: coll, count: docs.length, docs: withLinks, tgSearch });
          }
          if (url.pathname === '/ui') {
            // отдадим HTML-интерфейс (будет создано позже)
            // Пока возвращим простой текст с инструкцией.
            return json(res, 200, { ok: true, ui: 'under construction' });
          }
          return json(res, 404, { ok: false, error: 'not found' });
        }

        return json(res, 405, { ok: false, error: 'method not allowed' });
      } catch (e) {
        return json(res, e.status || 500, { ok: false, error: e.message });
      }
    });

    return server;
  }

  module.exports = { createApiServer };