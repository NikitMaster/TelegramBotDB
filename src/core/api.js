'use strict';
const http = require('http');

/**
 * HTTP API для других программ: запись ошибок и данных в канал-БД.
 *
 * POST /api/error   { source, level, message, stack?, meta? }
 * POST /api/insert  { collection, key?, data }
 * POST /api/update  { collection, key, patch }
 * POST /api/remove  { collection, key }
 * GET  /api/find?collection=errors&q=text
 * GET  /api/collections
 * GET  /health
 */
const crypto = require('crypto');
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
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

  const server = http.createServer(async (req, res) => {
    try {
      // webhook Telegram (если включён) обрабатывается тем же портом
      if (intercept && intercept(req, res)) return;
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/health') return json(res, 200, { ok: true });
      if (!auth(req)) return json(res, 401, { ok: false, error: 'unauthorized' });

      if (req.method === 'POST') {
        const body = await readBody(req);
        switch (url.pathname) {
          case '/api/error': {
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
          case '/api/insert': {
            const doc = await db.insert(String(body.collection || 'data'), body.data, body.key || '');
            return json(res, 200, { ok: true, mid: doc.mid, key: doc.key });
          }
          case '/api/update': {
            const doc = await db.update(String(body.collection), String(body.key), body.patch);
            return json(res, 200, { ok: true, mid: doc.mid });
          }
          case '/api/remove': {
            const ok = await db.remove(String(body.collection), String(body.key));
            return json(res, 200, { ok });
          }
          default:
            return json(res, 404, { ok: false, error: 'not found' });
        }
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
          // строка для поиска прямо в Telegram-клиенте
          const tgSearch = `#idx ${coll} ${q.split(/\s+/)[0]}`;
          return json(res, 200, { ok: true, collection: coll, count: docs.length, docs: withLinks, tgSearch });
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
