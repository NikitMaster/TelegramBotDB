'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { env } = require('../core/env');
const { ChannelDatabase } = require('../db/channelDb');

module.exports = {
  name: 'backup',

  /** Вызывается при инициализации плагина (onInit). */
  async onInit({ bot, db }) {
    // Тема для резервных копий и файлов берется из env.BACKUP_TOPIC,
    // если не задана — создадим тему с именем "Versions".
    const topicName = env.backupTopic || 'Versions';
    // Проверяем, есть ли уже такая тема
    if (db.topics.has(topicName)) {
      console.log(`[backup] Topic "${topicName}" already exists, id=${db.topics.get(topicName).topicId}`);
      return;
    }
    try {
      const msg = await bot.telegram.createForumTopic(env.dbChannel, topicName.slice(0, 128));
      const topicId = msg.message_thread_id;
      db.topics.set(topicName, { name: topicName, topicId });
      // Сохраняем мета-информацию в индекс хранилища
      db._saveMeta(topicName, topicId);
      console.log(`[backup] Created topic "${topicName}" id=${topicId}`);

      // Отправляем приветственное сообщение с версией Node
      const version = process.version;
      const welcome = `🤖 Backup plugin initialized.\nNode version: ${version}\nTopic: ${topicName}`;
      await bot.telegram.sendMessage(env.dbChannel, welcome, {
        message_thread_id: topicId,
        disable_notification: true,
      });
    } catch (e) {
      console.error('[backup] Error creating topic:', e);
    }
  },

  /** Сохранить текущий исходный код основных файлов в топик как снимок. */
  async saveCodeSnapshot() {
    if (!env.backupTopic && env.backupTopic !== 'Versions') return; // если тема не задана, пропустим
    const topicName = env.backupTopic || 'Versions';
    const topic = this.db.topics.get(topicName);
    if (!topic) {
      console.log('[backup] Topic not found, cannot save snapshot.');
      return;
    }
    try {
      const rootDir = path.resolve(__dirname, '..');
      // Список файлов для индекса; используем относительные пути для читаемости.
      const files = [
        'index.js',
        'core/env.js',
        'core/api.js',
        'db/channelDb.js',
        'commands/crud.js',
        'commands/system.js',
        'plugins/example-plugin.js',
      ];
      let content = '';
      for (const f of files) {
        const full = path.join(rootDir, f);
        try {
          const txt = fs.readFileSync(full, 'utf8');
          content += `/// File: ${f}\n${txt}\n---\n`;
        } catch (_) {
          // игнорируем отсутствующие файлы
        }
      }
      // Ограничим размер сообщения Telegram (примерно 40 КБ текста)
      const snippet = content.slice(0, 40000);
      await this.bot.telegram.sendMessage(
        env.dbChannel,
        `💾 Снимок кода (обрезан до 40 KB):\n\`\`\`${snippet}\`\`\``,
        {
          message_thread_id: topic.topicId,
          disable_notification: true,
        }
      );
      console.log('[backup] Code snapshot saved to topic', topicName);
    } catch (e) {
      console.error('[backup] Error saving code snapshot:', e);
    }
  },

  /** Сохранить загруженный файл в локальную папку и записать ссылку в топик.
   *  Используется через HTTP API POST /api/upload (см. src/core/api.js).
   *  Файл сохраняется в ./backups/ (создастся при необходимости).
   *
   *  @param {string} filePath абсолютный путь где сохранить (будет уникальное имя)
   *  @param {Buffer} data данные файла
   *  @returns {Promise<{name:string, size:number}>} информация о сохраненном файле
   */
  async storeFile(filePath, data) {
    const backupDir = path.resolve(__dirname, '..', 'backups');
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    // Генерируем уникальное имя, чтобы не перезаписывать
    const uniqueName = `${Date.now()}-${path.basename(filePath)}`;
    const targetPath = path.join(backupDir, uniqueName);
    await fs.promises.writeFile(targetPath, data);
    const stats = fs.statSync(targetPath);
    return { name: uniqueName, size: stats.size, path: targetPath };
  },
};