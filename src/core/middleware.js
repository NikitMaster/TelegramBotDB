'use strict';
const { env } = require('../core/env');
const hooks = require('../core/hooks');

/** middy-подобная обёртка: цепочка middleware перед обработчиком команды. */
function withMiddleware(handler, middlewares = []) {
  return async (ctx) => {
    for (const mw of middlewares) {
      const stop = await mw(ctx);
      if (stop === false) return;
    }
    return handler(ctx);
  };
}

/** Защита: только администраторы (если список задан). */
async function adminOnly(ctx) {
  // Безопасно по умолчанию: если ADMIN_IDS не задан — админ-команды закрыты для всех.
  if (!env.admins.length) {
    await ctx.reply('⛔ ADMIN_IDS не настроен в .env — админ-команды отключены.');
    return false;
  }
  const id = ctx.from && ctx.from.id;
  if (!env.admins.includes(id)) {
    await ctx.reply('⛔ Недостаточно прав.');
    return false;
  }
  return true;
}

/** Логирование каждой команды в хуки. Включает имя пользователя для отслеживания. */
async function commandLogger(ctx) {
  const u = ctx.from || {};
  const chat = ctx.chat || {};
  const text = (ctx.message && ctx.message.text) || '';
  hooks.emit('bot:command', {
    name: text ? text.split(' ')[0] : '?',
    userId: u.id,
    userName: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id || ''),
    username: u.username || null,
    chatId: chat.id,
    chatType: chat.type || null,
    chatTitle: chat.title || null,
    text: text.slice(0, 500),
    at: new Date().toISOString(),
  });
  return true;
}

module.exports = { withMiddleware, adminOnly, commandLogger };
