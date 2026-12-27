'use strict';
const { Telegraf } = require('telegraf');

const { env, isReady } = require('./core/env');
const hooks = require('./core/hooks');
const { withMiddleware, adminOnly, commandLogger } = require('./core/middleware');
const { ChannelDatabase } = require('./db/channelDb');
const { createApiServer } = require('./core/api');
const { loadPlugins, PLUGIN_DIR } = require('./core/pluginLoader');

const { start } = require('./commands/start');
const { help, servers, collections, showIndex, reindex } = require('./commands/system');
const { setDoc, getDoc, findDoc, delDoc, errors } = require('./commands/crud');

// error-watcher — встроенный хук (подключается как плагин)
const errorWatcher = require('./hooks/errorWatcher');

// ---- Проверка готовности ----
if (!isReady()) {
  console.error(
    'Не хватает BOT_TOKEN или DB_CHANNEL_ID. Скопируйте .env.example в .env и заполните.'
  );
  process.exit(1);
}

// --- Поддержка нескольких токенов ---
const botTokens = env.botTokens; // массив токенов из env (может быть один элемент)
// Создаем экземпляры ботов
const bots = botTokens.map((token) => new Telegraf(token));
// Выбираем основной бот для общих операций (например, долгоп polling)
const mainBot = bots[0];
// Если токенов нет, fallback на env.botToken (для обратной совместимости)
const primaryToken = env.botToken || (botTokens.length ? botTokens[0] : '');

// База данных общая для всех ботов; используем telegram из основного бота
const db = new ChannelDatabase(mainBot, env.dbChannel);

// ---- Контекст, доступный командам и плагинам ----
const ctxObj = { bot: mainBot, db, hooks, env, registerCommand };

// Глобальный обработчик ошибок -> хук bot:error
mainBot.catch((err) => {
  hooks.emit('bot:error', { error: err, where: 'telegram.update' });
});

// Регистрация команд на каждом боте (кроме особых случаев)
function registerCommand(name, handler, { admin = false } = {}) {
  const mws = [commandLogger];
  if (admin) mws.push(adminOnly);
  // применяем команду ко всем ботам
  bots.forEach((b) => {
    b.command(name, withMiddleware(async (c) => handler(c, ctxObj), mws));
  });
}

// ---- Регистрация команд ----
registerCommand('start', start);
registerCommand('help', help);
registerCommand('servers', servers);
registerCommand('collections', collections);
registerCommand('set', setDoc, { admin: true });
registerCommand('get', getDoc);
registerCommand('find', findDoc);
registerCommand('del', delDoc, { admin: true });
registerCommand('index', showIndex);
registerCommand('reindex', reindex, { admin: true });
registerCommand('errors', errors);

// Меню команд в Telegram (применяем к основному боту)
mainBot.telegram.setMyCommands(
  [
    { command: 'start', description: 'Зарегистрировать этот сервер в БД' },
    { command: 'servers', description: 'Список серверов' },
    { command: 'set', description: 'Записать документ' },
    { command: 'get', description: 'Прочитать документ' },
    { command: 'find', description: 'Поиск по коллекции' },
    { command: 'index', description: 'Карточки индекса #idx' },
    { command: 'del', description: 'Удалить документ' },
    { command: 'collections', description: 'Список коллекций' },
    { command: 'errors', description: 'Последние ошибки программ' },
    { command: 'help', description: 'Справка' },
  ]
).catch(() => {});

// ---- Хуки / плагины ----
errorWatcher.setup(ctxObj);
loadPlugins(ctxObj); // подгружает всё из plugins/

// Прочие встроенные подписки
hooks.on('server:created', ({ server }) =>
  console.log(`[hook] создан сервер: ${server.name} (${server.serverId})`)
);
hooks.on('db:write', ({ collection, docId }) =>
  console.log(`[hook] запись: ${collection}/${docId}`)
);

// ---- HTTP API для других программ + опциональный webhook ----
let webhookHandler = null; // заполняется в webhook-режиме
const apiServer = createApiServer({
  db,
  token: env.apiToken || '',
  intercept: (req, res) => {
    if (!webhookHandler) return false;
    if (req.method !== 'POST' || (req.url || '').split('?')[0] !== env.webhookPath)
      return false;
    webhookHandler(req, res);
    return true;
  },
});

if (!process.env.API_TOKEN && env.apiToken) {
  console.warn(
    '[api] API_TOKEN не задан в .env через API_TOKEN env var — HTTP API открыт без авторизации!'
  );
}

// Округло-раундRobin индекс дляdispatch обновлений
let updateIndex = 0;

function dispatchUpdate(update) {
  // Выбираем бота по раунду
  const bot = bots[updateIndex % bots.length];
  updateIndex++;
  // Telegraf handleUpdate method
  bot.handleUpdate(update).catch((err) => {
    hooks.emit('bot:error', { error: err, where: 'dispatch' });
  });
}

// Long polling для основного бота, но также обрабатываем обновления от других ботов
// Если задано несколько токенов, запускаем polling у каждого бота, но используем общую базу.
// Для простоты запускаем polling только у первого бота, остальные ожидают dispatch вручную.
// В реальности можно запустить bot.launch для каждого.

// Запуск long polling для основного бота
await mainBot.telegram.deleteWebhook({ drop_pending_updates: false }).catch(() => {});
mainBot.launch({ dropPendingUpdates: true }).catch((e) => {
  console.error('Fatal: polling остановлен:', e.message);
  process.exit(1);
});

// Для остальных ботов просто регистрируем обработчик обновлений (если нужно)
// Можно раскомментировать при необходимости:
// bots.slice(1).forEach((b) => {
//   b.on('update', (update) => dispatchUpdate(update));
// });

// Сообщение о запуске
console.log(`Боты запущены: ${botTokens.length} токен(ов). БД-канал: ${env.dbChannel}. Плагины: ${PLUGIN_DIR}`);

// Graceful shutdown
function shutdown(signal) {
  try {
    mainBot.stop(signal);
  } catch (_) {
    /* бот мог ещё не запуститься */
  }
  apiServer.close();
  // О optionally остановить других ботов
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));