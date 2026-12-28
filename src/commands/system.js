'use strict';
const registry = require('../db/serversRegistry');
const { payload, words, escapeHtml } = require('../core/args');

/** /help — справка */
async function help(ctx) {
  await ctx.reply(
    [
      '🤖 База-канал Bot. Команды:',
      '',
      '/start [имя] — зарегистрировать этот сервер (создаст топик-коллекцию)',
      '/servers — список зарегистрированных серверов',
      '/set <коллекция> <ключ> <json> — записать документ',
      '/get <коллекция> <ключ> — прочитать документ',
      '/find <коллекция> <текст> — поиск по коллекции (+как найти в Telegram)',
      '/del <коллекция> <ключ> — удалить документ',
      '/index <коллекция> — карточки индекса #idx (сообщения для поиска TG)',
      '/reindex all | /reindex <коллекция> [--scan] — пересоздать карточки #idx',
      '/collections — список коллекций (топиков)',
      '/errors — последние ошибки, присланные другими программами',
      '/backup — снимок версии кода в топик Versions',
      '/versions — список сохранённых версий',
      '',
      'HTTP API для других программ:',
      'POST /api/error | POST /api/insert | POST /api/update | POST /api/upload',
      'GET /api/find?collection=&q= | GET /api/get?collection=&key=',
      'Веб-панель: http://localhost:<WEBHOOK_PORT>/ui',
    ].join('\n')
  );
}

/** /servers — список серверов из servers.json */
async function servers(ctx) {
  const list = registry.all();
  if (!list.length) return ctx.reply('Пока нет ни одного сервера. Напишите /start.');
  await ctx.reply(
    list
      .map((s, i) => `${i + 1}. ${escapeHtml(s.name)}\n   id: <code>${s.serverId}</code> topic: ${s.topicId}`)
      .join('\n\n'),
    { parse_mode: 'HTML' }
  );
}

/** /collections — список топиков-коллекций */
async function collections(ctx, { db }) {
  const c = db.collections();
  await ctx.reply(c.length ? `🗂 Коллекции:\n${c.join(', ')}` : 'Коллекций пока нет.');
}

/** /index <collection> — показать карточки #idx (что именно найдется поиском Telegram) */
async function showIndex(ctx, { db }) {
  const [collection] = words(ctx);
  if (!collection) return ctx.reply('Формат: /index <коллекция>');
  const docs = await db.readAll(collection);
  if (!docs.length) return ctx.reply(`Коллекция «${collection}» пуста или не найдена.`);
  const { serializeIndex } = require('../db/indexFormat');
  const out = docs.slice(0, 15).map((d) => serializeIndex(collection, d)).join('\n\n');
  await ctx.reply(`📑 Индекс «${collection}» (${docs.length} доков). Эти строки ищутся в канале:\n\n${out}`);
}

/**
 * /reindex all | /reindex <collection> [--scan]
 * Пересоздаёт индексные карточки #idx для всех документов коллекции.
 * --scan: если у канала есть публичная ссылка t.me/c/... и бот видит историю —
 * попытаться восстановить индексы из сообщений канала (обычно недоступно Bot API).
 */
async function reindex(ctx, { db }) {
  const text = payload(ctx);
  const scan = text.includes('--scan');
  const target = text.replace('--scan', '').trim();
  if (!target) return ctx.reply('Формат: /reindex all | /reindex <коллекция> [--scan]');
  const list = target === 'all' ? db.collections() : [target];
  let total = 0;
  const notes = [];
  for (const coll of list) {
    if (coll === '__proto__') continue;
    if (scan) {
      notes.push(`• ${coll}: --scan требует userbot-API (история канала недоступна Bot API), пропускаю`);
      continue;
    }
    const docs = await db.readAll(coll);
    const threadId = db.topicId(coll);
    for (const d of docs) {
      try {
        await db.writeIndexCard(coll, threadId, d);
        total++;
      } catch (e) {
        notes.push(`• ${coll}/${d.key}: ${e.description || e.message}`);
      }
    }
  }
  await ctx.reply(
    `♻️ Карточек #idx обновлено: ${total}` + (notes.length ? `\nЗамечания:\n${notes.join('\n')}` : '')
  );
}

module.exports = { help, servers, collections, showIndex, reindex };
