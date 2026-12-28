'use strict';
const { Telegraf } = require('telegraf');

const { env, isReady } = require('./core/env');
const hooks = require('./core/hooks');
const logger = require('./core/logger');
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

async function main() {
  // ---- Боты: один или несколько токенов (BOT_TOKENS через запятую) ----
  const botTokens = env.botTokens;
  const bots = botTokens.map((token) => new Telegraf(token));
  const mainBot = bots[0];
  logger.info('start', { bots: botTokens.length, dbChannel: env.dbChannel, node: process.version });

  // Общая база-канал для всех ботов
  const db = new ChannelDatabase(mainBot, env.dbChannel);

  const ctxObj = {
    bot: mainBot,
    bots,
    db,
    hooks,
    env,
    logger,
    registerCommand: null,
  };

  // ---- Команды ----
  function registerCommand(name, handler, { admin = false } = {}) {
    const mws = [commandLogger];
    if (admin) mws.push(adminOnly);
    for (const b of bots) {
      b.command(name, withMiddleware(async (c) => handler(c, ctxObj), mws));
    }
  }
  ctxObj.registerCommand = registerCommand;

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

  // лог всех команд с полными данными
  hooks.on('bot:command', (e) => logger.info('command', e));

  // ---- Ошибки ----
  for (const b of bots) {
    b.catch((err) => hooks.emit('bot:error', { error: err, where: 'telegram.update' }));
  }

  // ---- Меню команд (для каждого бота) ----
  const menu = [
    { command: 'start', description: 'Зарегистрировать этот сервер в БД' },
    { command: 'servers', description: 'Список серверов' },
    { command: 'set', description: 'Записать документ' },
    { command: 'get', description: 'Прочитать документ' },
    { command: 'find', description: 'Поиск по коллекции' },
    { command: 'index', description: 'Карточки индекса #idx' },
    { command: 'del', description: 'Удалить документ' },
    { command: 'collections', description: 'Список коллекций' },
    { command: 'errors', description: 'Последние ошибки программ' },
    { command: 'backup', description: 'Снимок версии в топик Versions' },
    { command: 'help', description: 'Справка' },
  ];
  for (const b of bots) b.telegram.setMyCommands(menu).catch(() => {});

  // ---- Инициализация БД, хуки, плагины ----
  await db.init();
  errorWatcher.setup(ctxObj);
  loadPlugins(ctxObj); // plugins/*.js (в т.ч. versions-backup)

  // ---- HTTP API + веб-панель ----
  let webhookHandler = null;
  const apiServer = createApiServer({
    db,
    token: env.apiToken,
    backup: ctxObj.backup || null,
    intercept: (req, res) => {
      if (!webhookHandler) return false;
      if (req.method !== 'POST' || (req.url || '').split('?')[0] !== env.webhookPath) return false;
      webhookHandler(req, res);
      return true;
    },
  });

  await new Promise((resolve, reject) => {
    apiServer.once('error', reject);
    apiServer.listen(env.port, '0.0.0.0', resolve);
  });
  logger.info('http', {
    api: `http://localhost:${env.port}/api`,
    ui: `http://localhost:${env.port}/ui`,
    auth: env.apiToken ? 'bearer' : 'OPEN (задайте API_TOKEN!)',
  });

  // ---- Запуск Telegram ----
  if (env.webhookDomain) {
    const secret = process.env.WEBHOOK_SECRET || require('crypto').randomBytes(16).toString('hex');
    webhookHandler = await mainBot.createWebhook({
      domain: env.webhookDomain,
      path: env.webhookPath,
      secret_token: secret,
    });
    logger.info('webhook', { path: env.webhookPath, domain: env.webhookDomain });
  } else {
    for (const b of bots) {
      await b.telegram.deleteWebhook({ drop_pending_updates: false }).catch(() => {});
      b.launch({ dropPendingUpdates: true }).catch((e) => {
        logger.error('polling.stopped', { message: e.message });
        process.exit(1);
      });
    }
    logger.info('polling', { bots: bots.length });
  }

  logger.info('ready', { plugins: PLUGIN_DIR, collections: db.collections() });

  // ---- Остановка ----
  let stopping = false;
  function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    logger.info('shutdown', { signal });
    for (const b of bots) {
      try {
        b.stop(signal);
      } catch (_) {}
    }
    apiServer.close();
    setTimeout(() => process.exit(0), 500).unref();
  }
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
