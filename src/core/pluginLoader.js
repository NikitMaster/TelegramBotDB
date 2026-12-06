'use strict';
const fs = require('fs');
const path = require('path');

/**
 * Загрузчик плагинов ("подгрузка для остальных").
 * Каждый плагин — JS-файл в plugins/, экспортирующий:
 *   module.exports = { name, setup(ctx) }
 * ctx = { bot, db, hooks, env, registerCommand(name, handler) }
 */
const PLUGIN_DIR = process.env.PLUGINS_DIR || path.join(__dirname, '..', '..', 'plugins');
const registry = [];

function loadPlugins(ctx) {
  if (!fs.existsSync(PLUGIN_DIR)) return registry;
  for (const f of fs.readdirSync(PLUGIN_DIR).filter((x) => x.endsWith('.js'))) {
    try {
      const p = require(path.join(PLUGIN_DIR, f));
      if (p && typeof p.setup === 'function') {
        p.setup(ctx);
        registry.push({ file: f, name: p.name || f });
        console.log(`[plugins] загружен: ${p.name || f}`);
      }
    } catch (e) {
      console.error(`[plugins] ошибка загрузки ${f}:`, e.message);
      ctx.hooks.emit('bot:error', { error: e, where: 'plugin.load', file: f });
    }
  }
  return registry;
}

module.exports = { loadPlugins, PLUGIN_DIR };
