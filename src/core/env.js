'use strict';
require('dotenv').config({ quiet: true });

/** Единая точка чтения конфигурации из окружения. */
const env = {
  // Токены ботов через запятую, если задан один BOT_TOKEN используем его как единственный
  botTokens: (process.env.BOT_TOKENS || process.env.BOT_TOKEN || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length),
  // Один токен для удобства (алиас)
  botToken: (process.env.BOT_TOKENS || process.env.BOT_TOKEN || '')?.split(',')[0] || '',

  // Канал, используемый как база данных (id вида -100... или @username)
  dbChannel: process.env.DB_CHANNEL_ID || process.env.DB_CHANNEL || '',

  // Разрешённые администраторы через запятую
  admins: (process.env.ADMIN_IDS || '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter(Number.isFinite),

  // Порт HTTP API для других программ
  port: Number(process.env.WEBHOOK_PORT || 3000),

  // Домен вебхука (опционально)
  webhookDomain: process.env.WEBHOOK_DOMAIN || '',

  // Путь вебхука
  webhookPath: process.env.WEBHOOK_PATH || '/telegram/webhook',

  // Тема (топик) для резервных копий и файлов
  backupTopic: process.env.BACKUP_TOPIC || '',

  // Токен для HTTP API (Authorization: Bearer ...)
  apiToken: process.env.API_TOKEN || '',
};

function isReady() {
  return Boolean(env.botToken && env.dbChannel);
}

module.exports = { env, isReady };