'use strict';

/**
 * Хранилище файлов.
 * Файлы кладутся в data/files/, а метаданные — документом в коллекцию "files"
 * (топик files в канале-БД). Если размер позволяет Bot API (<= 50 МБ) —
 * файл дополнительно отправляется в топик как документ Telegram и получает file_id.
 * Большие файлы (до MAX_UPLOAD_MB, по умолчанию 1024 МБ) остаются на диске
 * и доступны через /api/file?id=... (и через веб-панель).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ensureDir } = require('./paths');

const FILES_DIR = ensureDir(path.join(DATA_DIR, 'files'));
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || 1024);
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
const TG_MAX_BYTES = Number(process.env.TG_UPLOAD_MAX_MB || 50) * 1024 * 1024;

function safeName(name) {
  const base = path.basename(String(name || 'file.bin')).replace(/[^\p{L}\p{N}._\-]+/gu, '_');
  return base.slice(0, 120) || 'file.bin';
}

function localPath(doc) {
  const p = path.resolve(FILES_DIR, path.basename(String(doc.localName || '')));
  return p.startsWith(FILES_DIR) ? p : null;
}

async function persist({ db, tmpPath, name, mime, source }) {
  const id = crypto.randomBytes(6).toString('hex');
  const clean = safeName(name);
  const localName = `${id}__${clean}`;
  const target = path.join(FILES_DIR, localName);
  await fs.promises.rename(tmpPath, target);
  const stat = await fs.promises.stat(target);
  const docData = {
    id,
    name: clean,
    size: stat.size,
    mime: mime || 'application/octet-stream',
    source: source || 'api',
    localName,
    at: new Date().toISOString(),
  };
  let doc = await db.insert('files', docData, `file:${id}`);
  // пробуем отправить в Telegram-топик files, если размер позволяет Bot API
  if (stat.size <= TG_MAX_BYTES) {
    try {
      const res = await db.api().sendDocument(
        db.channel,
        { source: target, filename: clean },
        {
          message_thread_id: db.topicId('files') || undefined,
          disable_notification: true,
          caption: `📎 ${clean} (${(stat.size / 1024).toFixed(1)} КБ)`,
        }
      );
      const filed = res.document || {};
      await db
        .update('files', `file:${id}`, {
          tgMessageId: res.message_id,
          fileId: filed.file_id || null,
          tgLink: db.link(res.message_id, db.topicId('files')),
        })
        .catch(() => {});
      doc = (await db.findOne('files', `file:${id}`)) || doc;
    } catch (e) {
      console.error('[files] sendDocument failed:', e.description || e.message);
    }
  }
  return doc;
}

/** Сохранить буфер (нужен для небольших файлов / base64). */
async function saveBuffer({ db, buffer, name, mime, source }) {
  if (buffer.length > MAX_UPLOAD_BYTES) {
    const e = new Error(`file too large (max ${MAX_UPLOAD_MB} MB)`);
    e.status = 413;
    throw e;
  }
  const tmp = path.join(FILES_DIR, `.tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.promises.writeFile(tmp, buffer);
  return persist({ db, tmpPath: tmp, name, mime, source });
}

/** Сохранить поток (для больших файлов: до MAX_UPLOAD_MB, без буферизации в память). */
function saveStream({ db, req, name, mime, source }) {
  return new Promise((resolve, reject) => {
    const tmp = path.join(FILES_DIR, `.tmp-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const out = fs.createWriteStream(tmp);
    let size = 0;
    let aborted = false;
    const fail = (e) => {
      if (aborted) return;
      aborted = true;
      out.destroy();
      fs.promises.unlink(tmp).catch(() => {});
      reject(e);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) {
        const e = new Error(`file too large (max ${MAX_UPLOAD_MB} MB)`);
        e.status = 413;
        fail(e);
        return;
      }
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });
    req.on('end', () => {
      if (aborted) return;
      out.end(() => {
        persist({ db, tmpPath: tmp, name, mime, source }).then(resolve, fail);
      });
    });
    req.on('error', fail);
    out.on('error', fail);
  });
}

module.exports = { FILES_DIR, MAX_UPLOAD_MB, MAX_UPLOAD_BYTES, safeName, localPath, saveBuffer, saveStream };
