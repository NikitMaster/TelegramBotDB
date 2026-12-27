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
  const { id, first_name, username } = ctx.from || {};
  hooks.emit('bot:command', {
    name: ctx.message && ctx.message.text ? ctx.message.text.split(' ')[0] : '?',
    userId: id,
    userName: first_name || username || String(id),
    chatId: ctx.chat && ctx.chat.id,
  });
  return true;
}

module.exports = { withMiddleware, adminOnly, commandLogger };
