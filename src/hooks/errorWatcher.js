'use strict';
const hooks = require('../core/hooks');

/**
 * Встроенный хук: любая ошибка ядра/БД пишется в коллекцию "errors"
 * и уведомляет администраторов.
 */
module.exports = {
  name: 'error-watcher',
  setup({ db, env }) {
    const notify = async (payload) => {
      try {
        await db.insert('errors', payload);
      } catch (_) {
        console.error('[error-watcher] не удалось записать ошибку в канал:', payload.message);
      }
      for (const id of env.admins) {
        console.error(`[error-watcher] -> admin ${id}: ${payload.message}`);
      }
    };

    hooks.on('bot:error', ({ error, where }) => {
      notify({
        source: where || 'unknown',
        level: 'error',
        message: error && error.message ? error.message : String(error),
        stack: error && error.stack ? error.stack.slice(0, 3500) : undefined,
        at: new Date().toISOString(),
      });
    }, { plugin: 'error-watcher' });

    process.on('unhandledRejection', (reason) => {
      notify({ source: 'process', level: 'fatal', message: String((reason && reason.message) || reason), at: new Date().toISOString() });
    });
    process.on('uncaughtException', (e) => {
      notify({ source: 'process', level: 'fatal', message: e.message, stack: e.stack, at: new Date().toISOString() });
    });
  },
};
