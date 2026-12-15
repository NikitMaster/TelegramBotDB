'use strict';
const hooks = require('../core/hooks');

/**
 * Встроенный хук: любая ошибка ядра/БД пишется в коллекцию "errors"
 * и отправляется администраторам в Telegram.
 *
 * Защита от петли: если запись ошибки в канал сама падает (или порождает
 * новый bot:error), повторно мы её в канал не пишем — только в консоль.
 * Одинаковые сообщения админам шлются не чаще раза в минуту.
 */
module.exports = {
  name: 'error-watcher',
  setup({ bot, db, env }) {
    let busy = false;
    const lastSent = new Map();

    const notify = async (payload) => {
      const tag = `[error-watcher] ${payload.source}: ${payload.message}`;
      if (busy) {
        console.error(`${tag} (вложенная ошибка, только в консоль)`);
        return;
      }
      busy = true;
      try {
        try {
          await db.insert('errors', payload);
        } catch (e) {
          console.error(`[error-watcher] не удалось записать ошибку в канал: ${e.message}`);
          console.error(tag);
        }

        const now = Date.now();
        if (now - (lastSent.get(payload.message) || 0) < 60_000) return;
        lastSent.set(payload.message, now);
        if (lastSent.size > 200) lastSent.clear();

        const text = `⚠️ ${payload.level || 'error'} [${payload.source}]\n${String(payload.message).slice(0, 3000)}`;
        for (const id of env.admins) {
          try {
            await bot.telegram.sendMessage(id, text, { disable_notification: false });
          } catch (e) {
            console.error(`[error-watcher] -> admin ${id}: ${e.description || e.message}`);
          }
        }
      } finally {
        busy = false;
      }
    };

    const safeNotify = (p) => notify(p).catch((e) => console.error('[error-watcher] сбой:', e.message));

    hooks.on('bot:error', ({ error, where }) => {
      safeNotify({
        source: where || 'unknown',
        level: 'error',
        message: error && error.message ? error.message : String(error),
        stack: error && error.stack ? error.stack.slice(0, 3500) : undefined,
        at: new Date().toISOString(),
      });
    }, { plugin: 'error-watcher' });

    process.on('unhandledRejection', (reason) => {
      safeNotify({ source: 'process', level: 'fatal', message: String((reason && reason.message) || reason), stack: reason && reason.stack, at: new Date().toISOString() });
    });
    process.on('uncaughtException', (e) => {
      safeNotify({ source: 'process', level: 'fatal', message: e.message, stack: e.stack, at: new Date().toISOString() });
    });
  },
};
