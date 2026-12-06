'use strict';
const registry = require('../db/serversRegistry');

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
      '/find <коллекция> <текст> — поиск по коллекции',
      '/del <коллекция> <ключ> — удалить документ',
      '/collections — список коллекций (топиков)',
      '/errors — последние ошибки, присланные другими программами',
      '',
      'HTTP API для других программ:',
      'POST /api/error | POST /api/insert | GET /api/find?collection=&q=',
    ].join('\n')
  );
}

/** /servers — список серверов из servers.json */
async function servers(ctx) {
  const list = registry.all();
  if (!list.length) return ctx.reply('Пока нет ни одного сервера. Напишите /start.');
  await ctx.reply(
    list
      .map((s, i) => `${i + 1}. ${s.name}\n   id: <code>${s.serverId}</code> topic: ${s.topicId}`)
      .join('\n\n'),
    { parse_mode: 'HTML' }
  );
}

/** /collections — список топиков-коллекций */
async function collections(ctx, { db }) {
  const c = db.collections();
  await ctx.reply(c.length ? `🗂 Коллекции:\n${c.join(', ')}` : 'Коллекций пока нет.');
}

module.exports = { help, servers, collections };
