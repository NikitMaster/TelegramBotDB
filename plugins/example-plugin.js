'use strict';
/**
 * Пример плагина: на каждую новую коллекцию пишет приветственный документ.
 * Подключается автоматически (src/core/pluginLoader.js читает папку plugins/).
 */
module.exports = {
  name: 'example-welcome',
  setup({ hooks }) {
    const skip = new Set(['servers', 'errors', '_index']);
    hooks.on('db:collection', async ({ collection }) => {
      if (skip.has(collection)) return;
      console.log(`[example-plugin] создана коллекция: ${collection}`);
    }, { plugin: 'example-welcome' });
  },
};
