'use strict';
require('dotenv').config({ quiet: true });

/** Единая точка чтения конфигурации из окружения. */
const env = {
  botToken: process.env.BOT_TOKEN || '',
  // Канал, используемый как база данных (id вида -100... или @username)
  dbChannel: process.env.DB_CHANNEL_ID || process.env.DB_CHANNEL || '',
  // Разрешённые администраторы через запятую
  admins: (process.env.ADMIN_IDS || '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter(Number.isFinite),
  port: Number(process.env.WEBHOOK_PORT || 3000),
  webhookDomain: process.env.WEBHOOK_DOMAIN || '',
  webhookPath: process.env.WEBHOOK_PATH || '/telegram/webhook',
};

function isReady() {
  return Boolean(env.botToken && env.dbChannel);
}

module.exports = { env, isReady };
