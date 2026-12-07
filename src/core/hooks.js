'use strict';
/**
 * Простейшая шина событий (хуки).
 * Любой модуль/плагин может подписаться на событие до/после операции БД.
 *
 * События:
 *  'db:init'        { server }
 *  'db:write'       { collection, docId, msgId, data }
 *  'db:update'      { collection, docId, msgId, prev, next }
 *  'db:delete'      { collection, docId, msgId }
 *  'db:read'        { collection, docs }
 *  'bot:error'      { error, ctx }
 *  'server:created' { server }
 */
const { EventEmitter } = require('events');

class HookBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
  }

  /** Зарегистрировать обработчик с понятным именем (для загрузки плагинов). */
  on(name, fn, meta = {}) {
    const wrapped = async (...args) => {
      try {
        await fn(...args);
      } catch (e) {
        // Хук не должен ронять ядро
        // eslint-disable-next-line no-console
        console.error(`[hooks:${name}]`, e && e.message ? e.message : e);
      }
    };
    wrapped.__meta = meta;
    super.on(name, wrapped);
    return () => super.off(name, wrapped);
  }

  list() {
    const out = {};
    for (const k of this.eventNames()) out[k] = this.listeners(k).length;
    return out;
  }
}

module.exports = new HookBus();
