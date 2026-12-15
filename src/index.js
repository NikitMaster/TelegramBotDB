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

if (!isReady()) {
  console.error(
    'Не хватает BOT_TOKEN или DB_CHANNEL_ID. Скопируйте .env.example в .env и заполните.'
  );
  process.exit(1);
}

const bot = new Telegraf(env.botToken);
const db = new ChannelDatabase(bot, env.dbChannel);

// ---- Контекст, доступный командам и плагинам ----
const ctxObj = { bot, db, hooks, env, registerCommand };

// Глобальный обработчик ошибок -> хук bot:error
bot.catch((err) => {
  hooks.emit('bot:error', { error: err, where: 'telegram.update' });
});

// ---- Регистрация команд ----
function registerCommand(name, handler, { admin = false } = {}) {
  const mws = [commandLogger];
  if (admin) mws.push(adminOnly);
  bot.command(name, withMiddleware(async (c) => handler(c, ctxObj), mws));
}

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

// Меню команд в Telegram
bot.telegram.setMyCommands([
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
]).catch(() => {});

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
  token: process.env.API_TOKEN || '',
  intercept: (req, res) => {
    if (!webhookHandler) return false;
    if (req.method !== 'POST' || (req.url || '').split('?')[0] !== env.webhookPath) return false;
    webhookHandler(req, res);
    return true;
  },
});

if (!process.env.API_TOKEN) {
  console.warn('[api] API_TOKEN не задан — HTTP API открыт без авторизации! Задайте API_TOKEN в .env');
}

async function main() {
  await db.init();

  if (env.webhookDomain) {
    // Webhook-режим: тот же HTTP-сервер принимает и обновления Telegram.
    // (У Telegraf createWebhook сам сервер не поднимает и принимает secret_token, а не secretToken.)
    const secret = process.env.WEBHOOK_SECRET || require('crypto').randomBytes(16).toString('hex');
    webhookHandler = await bot.createWebhook({
      domain: env.webhookDomain,
      path: env.webhookPath,
      secret_token: secret,
    });
    apiServer.listen(env.port, () =>
      console.log(`webhook: https://${env.webhookDomain.replace(/^https?:\/\//, '')}${env.webhookPath} | HTTP API: порт ${env.port}`)
    );
  } else {
    // Long polling + отдельный HTTP API-сервер.
    await bot.telegram.deleteWebhook({ drop_pending_updates: false }).catch(() => {});
    bot.launch({ dropPendingUpdates: true }).catch((e) => {
      // например 409 Conflict, если бот уже запущен в другом месте
      console.error('Fatal: polling остановлен:', e.message);
      process.exit(1);
    });
    apiServer.listen(env.port, () =>
      console.log(`HTTP API: http://localhost:${env.port} (коллекции: /api/collections)`)
    );
    console.log('long polling запущен');
  }

  console.log(`БД-канал: ${env.dbChannel}. Плагины: ${PLUGIN_DIR}`);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});

// Graceful shutdown
function shutdown(signal) {
  try {
    bot.stop(signal);
  } catch (_) {
    /* бот мог ещё не запуститься */
  }
  apiServer.close();
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
