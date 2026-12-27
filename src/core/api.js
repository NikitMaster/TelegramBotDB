'use strict';

/**
 * HTTP API + веб-панель.
 *
 * JSON-эндпоинты (Authorization: Bearer <API_TOKEN> или ?token=):
 *   GET  /health
 *   GET  /api/collections
 *   GET  /api/find?collection=&q=
 *   GET  /api/get?collection=&key=
 *   GET  /api/files
 *   GET  /api/file?name=...            (скачать сохранённый файл)
 *   GET  /api/logs?limit=100
 *   GET  /api/servers
 *   POST /api/insert    { collection, key?, data }
 *   POST /api/update    { collection, key, patch }
 *   POST /api/remove    { collection, key }
 *   POST /api/error     { source, level, message, stack?, meta? }
 *   POST /api/upload?name=file.bin     (тело — сам файл, потоково, до MAX_UPLOAD_MB)
 *   POST /api/backup                   (снимок кода в топик Versions)
 *
 * Веб-панель: /  и  /ui  (public/index.html)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ROOT, DATA_DIR } = require('./paths');
const logger = require('./logger');
const files = require('./files');

const PUBLIC_DIR = path.join(ROOT, 'public');

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function createApiServer({ db, token, intercept, backup }) {
  const json = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };

  function auth(req, url) {
    if (!token) return true;
    const h = req.headers.authorization || '';
    const q = url.searchParams.get('token') || '';
    return safeEqual(h, `Bearer ${token}`) || safeEqual(q, token);
  }

  function readBody(req, limit = 1_048_576) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) {
          const e = new Error('body too large');
          e.status = 413;
          reject(e);
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw) return resolve({});
        try {
          resolve(JSON.parse(raw));
        } catch (e) {
          e.status = 400;
          reject(e);
        }
      });
      req.on('error', reject);
    });
  }

  function serveStatic(res, file) {
    const full = path.resolve(PUBLIC_DIR, file);
    if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full)) return false;
    const ext = path.extname(full).toLowerCase();
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
    };
    res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    try {
      if (intercept && intercept(req, res)) return;

      if (p === '/health') return json(res, 200, { ok: true });

      // веб-панель (статику отдаём без токена; сам API всё равно требует токен)
      if (req.method === 'GET' && (p === '/' || p === '/ui' || p === '/ui/')) {
        if (serveStatic(res, 'index.html')) return;
        return json(res, 404, { ok: false, error: 'public/index.html not found' });
      }
      if (req.method === 'GET' && p.startsWith('/public/')) {
        if (serveStatic(res, p.slice('/public/'.length))) return;
        return json(res, 404, { ok: false, error: 'not found' });
      }

      if (!auth(req, url)) return json(res, 401, { ok: false, error: 'unauthorized' });

      // ---------- GET ----------
      if (req.method === 'GET') {
        if (p === '/api/collections') {
          return json(res, 200, { ok: true, collections: db.collections() });
        }
        if (p === '/api/find') {
          const coll = url.searchParams.get('collection') || 'errors';
          const q = url.searchParams.get('q') || '';
          const docs = q ? await db.find(coll, q) : await db.readAll(coll);
          const threadId = db.topicId(coll);
          const withLinks = docs.map((d) => ({ ...d, tgLink: db.link(d.mid, threadId) }));
          const tgSearch = `#idx ${coll} ${q.split(/\s+/)[0] || ''}`.trim();
          return json(res, 200, { ok: true, collection: coll, count: docs.length, docs: withLinks, tgSearch });
        }
        if (p === '/api/get') {
          const coll = url.searchParams.get('collection') || '';
          const key = url.searchParams.get('key') || '';
          if (!coll || !key) return json(res, 400, { ok: false, error: 'collection & key required' });
          const doc = await db.findOne(coll, key);
          if (!doc) return json(res, 404, { ok: false, error: 'not found' });
          return json(res, 200, { ok: true, doc: { ...doc, tgLink: db.link(doc.mid, db.topicId(coll)) } });
        }
        if (p === '/api/files') {
          const docs = await db.readAll('files');
          const out = docs.map((d) => ({
            ...d,
            tgLink: db.link(d.mid, db.topicId('files')),
            download: `/api/file?name=${encodeURIComponent(d.data.localName || '')}`,
          }));
          return json(res, 200, { ok: true, count: out.length, docs: out });
        }
        if (p === '/api/file') {
          const name = url.searchParams.get('name') || '';
          const full = files.localPath({ localName: name });
          if (!full || !fs.existsSync(full)) return json(res, 404, { ok: false, error: 'not found' });
          const stat = fs.statSync(full);
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': stat.size,
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name.split('__').pop())}`,
          });
          fs.createReadStream(full).pipe(res);
          return;
        }
        if (p === '/api/logs') {
          const limit = Number(url.searchParams.get('limit') || 100);
          return json(res, 200, { ok: true, logs: logger.recent(limit) });
        }
        if (p === '/api/servers') {
          const registry = require('../db/serversRegistry');
          return json(res, 200, { ok: true, servers: registry.all() });
        }
        return json(res, 404, { ok: false, error: 'not found' });
      }

      // ---------- POST ----------
      if (req.method === 'POST') {
        if (p === '/api/upload') {
          const name = url.searchParams.get('name') || 'file.bin';
          const mime = req.headers['content-type'] || 'application/octet-stream';
          const doc = await files.saveStream({ db, req, name, mime, source: 'api' });
          logger.info('api.upload', { name: doc.data && doc.data.name, size: doc.data && doc.data.size, key: doc.key });
          return json(res, 200, { ok: true, key: doc.key, mid: doc.mid, data: doc.data });
        }
        if (p === '/api/backup') {
          let result = null;
          if (backup && typeof backup.saveSnapshot === 'function') {
            result = await backup.saveSnapshot();
          }
          return json(res, 200, { ok: true, result });
        }
        if (p === '/api/error') {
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
        if (p === '/api/insert') {
          const body = await readBody(req);
          const doc = await db.insert(String(body.collection || 'data'), body.data, body.key || '');
          return json(res, 200, { ok: true, mid: doc.mid, key: doc.key });
        }
        if (p === '/api/update') {
          const body = await readBody(req);
          const doc = await db.update(String(body.collection), String(body.key), body.patch);
          return json(res, 200, { ok: true, mid: doc.mid });
        }
        if (p === '/api/remove') {
          const body = await readBody(req);
          const ok = await db.remove(String(body.collection), String(body.key));
          return json(res, 200, { ok });
        }
        return json(res, 404, { ok: false, error: 'not found' });
      }

      return json(res, 405, { ok: false, error: 'method not allowed' });
    } catch (e) {
      logger.error('api.error', { path: p, message: e.message });
      return json(res, e.status || 500, { ok: false, error: e.message });
    }
  });

  return server;
}

module.exports = { createApiServer, PUBLIC_DIR };
