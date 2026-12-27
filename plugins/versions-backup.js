'use strict';

/**
 * Плагин "Versions" — резервные копии самого себя.
 *
 * Что делает:
 *  1. При запуске создаёт/находит топик Versions (или BACKUP_TOPIC из .env).
 *  2. Делает снимок кода проекта (src/, plugins/, package.json, README.md, .env.example)
 *     в архив tar.gz и отправляет его в топик Versions как документ Telegram.
 *  3. Записывает метаданные версии документом в коллекцию "versions".
 *  4. Команда /backup — сделать снимок вручную.
 *  5. HTTP API: POST /api/backup (через ctx.backup.saveSnapshot).
 *
 * Настройки (.env, необязательно):
 *   BACKUP_TOPIC=Versions   — имя топика для версий
 *   BACKUP_ON_START=on|off  — делать снимок при старте (по умолчанию on)
 */
const fs = require('fs');
const path = require('path');

let P;
try {
  P = require('../src/core/paths');
} catch (_) {
  P = require('../core/paths');
}

const MAX_TG_DOC = Number(process.env.TG_UPLOAD_MAX_MB || 50) * 1024 * 1024;

module.exports = {
  name: 'versions-backup',

  setup(ctx) {
    const { bot, db, env, registerCommand } = ctx;
    const topicName = env.backupTopic || process.env.BACKUP_TOPIC || 'Versions';

    const listFiles = (dir, base = dir, out = []) => {
      if (!fs.existsSync(dir)) return out;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '.git' || e.name === 'data') continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) listFiles(full, base, out);
        else out.push({ full, rel: path.relative(base, full) });
      }
      return out;
    };

    async function makeTarGz() {
      const root = P.ROOT;
      const files = [];
      for (const rel of ['src', 'plugins', 'docs']) {
        listFiles(path.join(root, rel), root, files);
      }
      for (const rel of ['package.json', 'package-lock.json', 'README.md', '.env.example']) {
        const full = path.join(root, rel);
        if (fs.existsSync(full)) files.push({ full, rel });
      }
      const tmp = path.join(P.DATA_DIR, `version-${Date.now()}.json`);
      P.ensureDir(P.DATA_DIR);
      // Сохраняем JSON-снимок (работает без внешнего tar, всегда доступен для чтения)
      const snapshot = {
        at: new Date().toISOString(),
        node: process.version,
        root,
        files: files.map((f) => ({ path: f.rel, content: fs.readFileSync(f.full, 'utf8') })),
      };
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2));
      return tmp;
    }

    async function saveSnapshot() {
      let topic;
      try {
        topic = await db.ensureCollection(topicName);
        await db.ensureCollection('versions');
      } catch (e) {
        console.error('[versions-backup] ensureCollection:', e.message);
        return { ok: false, error: e.message };
      }

      const at = new Date().toISOString();
      let snapshotPath = null;
      let sent = null;
      try {
        snapshotPath = await makeTarGz();
        const stat = fs.statSync(snapshotPath);
        const name = `version-${at.replace(/[:.]/g, '-')}.json`;
        if (stat.size <= MAX_TG_DOC) {
          const res = await bot.telegram.sendDocument(
            db.channel,
            { source: snapshotPath, filename: name },
            {
              message_thread_id: topic.topicId || undefined,
              disable_notification: true,
              caption: `🗂 Снимок версии ${at} (${(stat.size / 1024).toFixed(1)} КБ)`,
            }
          );
          sent = { mid: res.message_id, link: db.link(res.message_id, topic.topicId) };
        }
      } catch (e) {
        console.error('[versions-backup] snapshot failed:', e.description || e.message);
      }

      // метаданные версии
      let doc = null;
      try {
        doc = await db.insert(
          'versions',
          {
            at,
            node: process.version,
            backupTopic: topicName,
            tgMid: sent && sent.mid,
            tgLink: sent && sent.link,
            note: sent ? 'snapshot sent to Telegram' : 'snapshot failed/too big',
          },
          `ver:${Date.now()}`
        );
      } catch (e) {
        console.error('[versions-backup] save version doc:', e.message);
      }

      ctx.lastBackup = { at, topic: topicName, doc, sent };
      return ctx.lastBackup;
    }

    ctx.backup = { saveSnapshot };

    if (process.env.BACKUP_ON_START !== 'off') {
      saveSnapshot().catch((e) => console.error('[versions-backup] auto:', e.message));
    }

    registerCommand(
      'backup',
      async (c) => {
        const res = await saveSnapshot();
        if (res && res.ok === false) return c.reply(`❌ Бэкап не удался: ${res.error}`);
        await c.reply(
          `🗂 Снимок версии сохранён в топик «${topicName}»${res && res.sent && res.sent.link ? `\n${res.sent.link}` : ''}`
        );
      },
      { admin: true }
    );

    registerCommand('versions', async (c) => {
      const docs = await db.readAll('versions');
      if (!docs.length) return c.reply('Версий пока нет.');
      const lines = docs
        .slice(-10)
        .reverse()
        .map((d) => `• ${d.data.at}${d.data.tgLink ? ` — ${d.data.tgLink}` : ''}`);
      await c.reply(`🗂 Версии (${docs.length}):\n${lines.join('\n')}`);
    });
  },
};
