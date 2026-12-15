'use strict';
const registry = require('../db/serversRegistry');
const hooks = require('../core/hooks');
const { payload, escapeHtml } = require('../core/args');

/**
 * /start — регистрация сервера.
 * "В каком сервере написало, в тот создастся под себя запись в базе данных":
 *  - serverId = id чата (группа/канал/личка), откуда пришла команда
 *  - name     = название этого чата (или заданное: /start <имя>)
 *  - Создаётся коллекция (топик) с именем сервера + служебные топики.
 */
async function start(ctx, { db }) {
  const chat = ctx.chat;
  const args = payload(ctx);

  const serverId = String(chat.id);
  const who = ctx.from || {};
  const name = (args || chat.title || who.username || who.first_name || `user-${who.id || serverId}`).slice(0, 100);

  let server = registry.findByServerId(serverId);
  const isNew = !server;

  // Топик-коллекция с названием сервера + общая коллекция servers
  const topic = await db.ensureCollection(name);
  await db.ensureCollection('servers');

  server = registry.upsert({
    serverId,
    name,
    chatType: chat.type,
    dbChannel: String(db.channel),
    topicId: topic.topicId,
    collections: ['servers', 'errors', name],
  });

  if (isNew) {
    await db.insert('servers', { ...server }, `srv:${serverId}`);
    hooks.emit('server:created', { server });
  } else {
    await db.update('servers', `srv:${serverId}`, server).catch(() => {});
  }

  await ctx.reply(
    [
      `✅ Сервер зарегистрирован в базе-канале.`,
      ``,
      `🆔 Server ID: <code>${serverId}</code>`,
      `📛 Название: <b>${escapeHtml(name)}</b>`,
      `🗂 Топик коллекции: <code>${topic.topicId || 'flat-mode'}</code>`,
      ``,
      `Команды: /help`,
    ].join('\n'),
    { parse_mode: 'HTML' }
  );
}

module.exports = { start };
