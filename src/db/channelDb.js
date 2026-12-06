'use strict';

const hooks = require('../core/hooks');
const indexStore = require('./indexStore');
const { serialize, parse } = require('./format');
const { serializeIndex } = require('./indexFormat');

/** Ссылка на сообщение канала (для перехода прямо в Telegram). */
function msgLink(channel, mid, threadId) {
  const id = String(channel).replace(/^-100/, '');
  if (!/^\d+$/.test(id)) return null; // @username — ссылку не построить
  const base = `https://t.me/c/${id}/${mid}`;
  return threadId ? `https://t.me/c/${id}/${threadId}/${mid}` : base;
}

/**
 * ChannelDatabase — Telegram-канал как полноценная БД.
 *
 * Модель данных:
 *  - Канал с включёнными Topics (message_thread_id).
 *  - Каждая Topic = коллекция (servers, users, errors, configs, ...).
 *  - Каждое сообщение в топике = документ (JSON между маркерами в тексте).
 *  - message_id документа сохраняется в локальном индексе (data/index/*.json),
 *    т.к. Bot API не позволяет читать историю канала. Индекс — это кэш/поисковый
 *    слой; сам канал остаётся человекочитаемым источником правды.
 *  - Insert  = sendMessage в топик коллекции
 *  - Update  = editMessageText (документ на месте)
 *  - Delete  = deleteMessage
 *  - Find    = по локальному индексу (быстро) + фильтры по полям JSON
 */
class ChannelDatabase {
  /**
   * @param {import('telegraf').Telegraf} bot
   * @param {string|number} channel - id канала (-100...) или @username
   */
  constructor(bot, channel) {
    this.bot = bot;
    this.channel = channel;
    /** collection -> { name, topicId } */
    this.topics = new Map();
    this.flatMode = false; // канал без тем: все коллекции в один поток
  }

  api() {
    return this.bot.telegram;
  }

  /** Инициализация: восстановить известные топики из индекса. */
  async init() {
    for (const coll of indexStore.list()) {
      const m = indexStore.loadCollection(coll);
      const meta = m.__meta;
      if (meta && meta.topicId != null) {
        this.topics.set(coll, { name: coll, topicId: meta.topicId });
      }
    }
    hooks.emit('db:init', { channel: this.channel, collections: [...this.topics.keys()] });
    return this;
  }

  /** Создать коллекцию (топик), если её ещё нет. */
  async ensureCollection(name) {
    if (this.topics.has(name)) return this.topics.get(name);
    let topic;
    try {
      const t = await this.api().createForumTopic(this.channel, name.slice(0, 128));
      topic = { name, topicId: t.message_thread_id };
    } catch (e) {
      // Fallback: у канала не включены темы — работаем в одном потоке,
      // имя коллекции остаётся в префиксе каждого документа.
      console.warn(`[db] topics недоступны (${e.description || e.message}), режим: flat`);
      this.flatMode = true;
      topic = { name, topicId: 0 };
    }
    this.topics.set(name, topic);
    this._saveMeta(name, topic.topicId);
    hooks.emit('db:collection', { collection: name, topicId: topic.topicId });
    return topic;
  }

  _saveMeta(collection, topicId) {
    const m = indexStore.loadCollection(collection);
    m.__meta = { topicId, updatedAt: new Date().toISOString() };
    indexStore.saveCollection(collection, m);
  }

  /** Вставить документ. key — уникальный ключ (для findOne/update). */
  async insert(collection, data, key = '') {
    const topic = await this.ensureCollection(collection);
    const text = serialize(collection, key, data);
    const res = await this.api().sendMessage(this.channel, text, {
      message_thread_id: topic.topicId || undefined,
      disable_notification: true,
    });
    const doc = { mid: res.message_id, key: key || String(res.message_id), data, date: res.date };
    indexStore.put(collection, doc.key, doc);
    hooks.emit('db:write', { collection, docId: doc.key, msgId: doc.mid, data });
    // Индексная карточка #idx — чтобы документ искался в поиске Telegram по каналу.
    if (process.env.INDEX_MESSAGES === 'on') {
      try {
        await this.writeIndexCard(collection, topic.topicId, doc);
      } catch (e) {
        hooks.emit('bot:error', { error: e, where: 'db.insert.indexCard', collection, key });
      }
    }
    return doc;
  }

  /** Опубликовать/обновить индексную карточку документа в топике коллекции. */
  async writeIndexCard(collection, threadId, doc) {
    const text = serializeIndex(collection, doc);
    if (doc.idxMid) {
      try {
        await this.api().editMessageText(this.channel, doc.idxMid, text);
        return doc.idxMid;
      } catch (_) {
        /* карточку удалили — создадим новую */
      }
    }
    const res = await this.api().sendMessage(this.channel, text, {
      message_thread_id: threadId || undefined,
      disable_notification: true,
    });
    indexStore.setIdxMid(collection, doc.key, res.message_id);
    hooks.emit('db:index', { collection, docId: doc.key, idxMid: res.message_id });
    return res.message_id;
  }

  /** Найти один документ по ключу или "#messageId". */
  async findOne(collection, key) {
    const m = indexStore.loadCollection(collection);
    if (m[key]) return m[key];
    return Object.values(m).find((d) => d.mid === Number(String(key).replace('#', ''))) || null;
  }

  /** Прочитать все документы коллекции (из индекса). */
  async readAll(collection) {
    const m = indexStore.loadCollection(collection);
    const docs = Object.entries(m)
      .filter(([k]) => k !== '__meta')
      .map(([, v]) => v);
    hooks.emit('db:read', { collection, count: docs.length });
    return docs;
  }

  /** Поиск по предикату или по подстроке в JSON/ключе. */
  async find(collection, predicateOrText) {
    const docs = await this.readAll(collection);
    if (typeof predicateOrText === 'function') return docs.filter(predicateOrText);
    const q = String(predicateOrText).toLowerCase();
    return docs.filter(
      (d) => JSON.stringify(d.data).toLowerCase().includes(q) || d.key.toLowerCase().includes(q)
    );
  }

  /** Обновить документ (editMessageText). patch — объект (слияние) или замена. */
  async update(collection, key, patch) {
    const doc = await this.findOne(collection, key);
    if (!doc) throw new Error(`Document not found: ${collection}/${key}`);
    const prev = doc.data;
    const next = typeof patch === 'object' && !Array.isArray(patch) ? { ...prev, ...patch } : patch;
    await this.api().editMessageText(this.channel, doc.mid, serialize(collection, doc.key, next));
    const updated = { ...doc, data: next, updatedAt: new Date().toISOString() };
    indexStore.put(collection, doc.key, updated);
    hooks.emit('db:update', { collection, docId: doc.key, msgId: doc.mid, prev, next });
    // карточка #idx обновляется вместе с документом, чтобы поиск не устаревал
    if (process.env.INDEX_MESSAGES === 'on') {
      const topic = this.topics.get(collection);
      try {
        await this.writeIndexCard(collection, topic ? topic.topicId : 0, updated);
      } catch (e) {
        hooks.emit('bot:error', { error: e, where: 'db.update.indexCard', collection, key });
      }
    }
    return updated;
  }

  /** Удалить документ. */
  async remove(collection, key) {
    const doc = await this.findOne(collection, key);
    if (!doc) return false;
    try {
      await this.api().deleteMessage(this.channel, doc.mid);
    } catch (e) {
      hooks.emit('bot:error', { error: e, where: 'db.remove', collection, key });
    }
    // удалить и индексную карточку, чтобы в поиске канала не оставалось мусора
    if (doc.idxMid) {
      try {
        await this.api().deleteMessage(this.channel, doc.idxMid);
      } catch (_) {}
    }
    indexStore.removeByMid(collection, doc.mid);
    hooks.emit('db:delete', { collection, docId: doc.key, msgId: doc.mid });
    return true;
  }

  /** Список известных коллекций. */
  collections() {
    return indexStore.list();
  }

  topicId(collection) {
    const t = this.topics.get(collection);
    return t ? t.topicId : 0;
  }

  link(mid, threadId) {
    return msgLink(this.channel, mid, threadId);
  }
}

module.exports = { ChannelDatabase, parse };
