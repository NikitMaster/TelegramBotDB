'use strict';

/** /set <collection> <key> <json|text> — создать или обновить документ */
async function setDoc(ctx, { db }) {
  const text = (ctx.message.text || '').replace(/^\/set\s+/, '');
  const m = text.match(/^(\S+)\s+(\S+)\s+([\s\S]+)$/);
  if (!m) return ctx.reply('Формат: /set <коллекция> <ключ> <json или текст>');
  const [, collection, key, raw] = m;
  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    data = { value: raw };
  }
  const existing = await db.findOne(collection, key);
  const doc = existing ? await db.update(collection, key, data) : await db.insert(collection, data, key);
  await ctx.reply(`${existing ? '🔄 Обновлено' : '✅ Записано'}: ${collection}/${doc.key} (msg #${doc.mid})`);
}

/** /get <collection> <key> */
async function getDoc(ctx, { db }) {
  const [, collection, key] = (ctx.message.text || '').split(/\s+/);
  if (!collection || !key) return ctx.reply('Формат: /get <коллекция> <ключ>');
  const doc = await db.findOne(collection, key);
  if (!doc) return ctx.reply('❌ Не найдено.');
  await ctx.reply(
    `📄 ${collection}/${doc.key} (msg #${doc.mid})\n\`\`\`json\n${JSON.stringify(doc.data, null, 2)}\n\`\`\``
  );
}

/** /find <collection> <query> */
async function findDoc(ctx, { db }) {
  const text = (ctx.message.text || '').replace(/^\/find\s+/, '');
  const m = text.match(/^(\S+)\s+([\s\S]+)$/);
  if (!m) return ctx.reply('Формат: /find <коллекция> <поисковый текст>');
  const docs = await db.find(m[1], m[2]);
  if (!docs.length) return ctx.reply('Ничего не найдено.');
  const out = docs
    .slice(0, 10)
    .map((d) => `• ${d.key} (msg #${d.mid}): ${JSON.stringify(d.data).slice(0, 200)}`)
    .join('\n');
  await ctx.reply(`🔎 Найдено: ${docs.length}\n${out}`);
}

/** /del <collection> <key> */
async function delDoc(ctx, { db }) {
  const [, collection, key] = (ctx.message.text || '').split(/\s+/);
  if (!collection || !key) return ctx.reply('Формат: /del <коллекция> <ключ>');
  const ok = await db.remove(collection, key);
  await ctx.reply(ok ? '🗑 Удалено.' : '❌ Не найдено.');
}

/** /errors — последние ошибки из коллекции errors */
async function errors(ctx, { db }) {
  const docs = await db.readAll('errors');
  if (!docs.length) return ctx.reply('Ошибок нет 🎉');
  const last = docs.slice(-5).reverse();
  await ctx.reply(
    `⚠️ Последние ошибки (${docs.length} всего):\n\n` +
      last.map((d) => `[${d.data.at}] ${d.data.source}: ${String(d.data.message).slice(0, 150)}`).join('\n')
  );
}

module.exports = { setDoc, getDoc, findDoc, delDoc, errors };
