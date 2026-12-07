'use strict';
/**
 * Плагин «rate-limit-queue» (один файл, подхватывается автоматически из plugins/).
 *
 * Что делает:
 *  1. Видит ВСЕ запросы бота к Telegram Bot API (sendMessage, editMessageText, ...),
 *     пишет их в журнал data/rate-limit/requests.log (строка = JSON) и шлёт хук 'tg:request'.
 *  2. Если Telegram отвечает 429 (Too Many Requests / лимит):
 *       - ПОЛНЫЙ запрос (метод + параметры) записывается в data/rate-limit/queue.json;
 *       - плагин ждёт retry_after секунд, потом повторяет запрос сам;
 *       - вызывающий код получает настоящий результат (как будто лимита не было);
 *       - админам в Telegram приходит сообщение «✅ выполнено» (пачкой, без спама);
 *       - итог пишется в data/rate-limit/history.jsonl.
 *     Пока действует лимит, остальные запросы в тот же чат не отправляются (ставятся в очередь
 *     по одному), чтобы не получить ещё больший бан.
 *  3. Если бот перезапустили во время ожидания, незавершённые запросы из queue.json
 *     выполняются заново при старте (кроме запросов в канал-БД: их вызывающий код уже
 *     получил ошибку, повтор создал бы «осиротевший» документ без записи в индексе).
 *
 * Команды (только админы):  /requests [N]  — последние N запросов,  /queue — очередь лимитов.
 *
 * Настройки (необязательно, в .env):
 *   RL_LOG_REQUESTS=on|off     журнал всех запросов (по умолчанию on)
 *   RL_MAX_ATTEMPTS=5          максимум повторов одного запроса
 *   RL_MAX_WAIT_SEC=600        если Telegram просит ждать дольше — не ждём, отдаём ошибку
 *   RL_SKIP_METHODS=getUpdates какие методы не логировать/не перехватывать (через запятую)
 *   RL_NOTIFY_ADMINS=on|off    уведомления админам о выполненных запросах
 */
const fs = require('fs');
const path = require('path');

// Плагин работает и в раскладке src/…, и в плоской (core/… рядом с plugins/)
let P;
try {
  P = require('../src/core/paths');
} catch (_) {
  P = require('../core/paths');
}

const cfg = {
  logRequests: (process.env.RL_LOG_REQUESTS || 'on') !== 'off',
  maxAttempts: Math.max(1, Number(process.env.RL_MAX_ATTEMPTS || 5)),
  maxWaitSec: Number(process.env.RL_MAX_WAIT_SEC || 600),
  skip: new Set((process.env.RL_SKIP_METHODS || 'getUpdates').split(',').map((s) => s.trim()).filter(Boolean)),
  notify: (process.env.RL_NOTIFY_ADMINS || 'on') !== 'off',
  logMaxBytes: 5 * 1024 * 1024,
  gapMs: 1100, // пауза между повторами запросов в один чат
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Секунды ожидания, если это ошибка лимита (429), иначе null. */
function getRetryAfter(e) {
  const r = e && e.response;
  if (!r || r.error_code !== 429) return null;
  const n = Number(r.parameters && r.parameters.retry_after);
  return Number.isFinite(n) && n >= 0 ? n : 5;
}

/** Можно ли сохранить запрос в JSON и повторить позже (без файлов/потоков). */
function isReplayable(payload) {
  try {
    const walk = (v) => {
      if (v == null || typeof v !== 'object') return true;
      if (Buffer.isBuffer(v) || typeof v.pipe === 'function' || 'source' in v) return false;
      return Object.values(v).every(walk);
    };
    return walk(payload);
  } catch (_) {
    return false;
  }
}

module.exports = {
  name: 'rate-limit-queue',
  setup({ bot, env, hooks, registerCommand }) {
    const tg0 = bot.telegram;

    // callApi лежит в прототипе клиента Telegraf: патчим его, а не экземпляр, потому что
    // для каждого обновления Telegraf может создавать свой экземпляр Telegram.
    let proto = Object.getPrototypeOf(tg0);
    while (proto && !Object.prototype.hasOwnProperty.call(proto, 'callApi')) proto = Object.getPrototypeOf(proto);
    if (!proto) {
      console.error('[rate-limit-queue] callApi не найден — плагин отключён');
      return;
    }
    if (proto.__rateLimitPatched) return; // повторная загрузка
    const orig = proto.callApi;

    // ---- файлы ----
    const dir = P.ensureDir(path.join(P.DATA_DIR, 'rate-limit'));
    const LOG = path.join(dir, 'requests.log');
    const QUEUE = path.join(dir, 'queue.json');
    const HISTORY = path.join(dir, 'history.jsonl');

    const state = P.readJsonSafe(QUEUE, { entries: [] });
    if (!Array.isArray(state.entries)) state.entries = [];
    const persist = () => {
      try {
        P.writeJsonAtomic(QUEUE, state);
      } catch (e) {
        console.error('[rate-limit-queue] не удалось записать queue.json:', e.message);
      }
    };

    let writes = 0;
    function append(file, obj) {
      fs.appendFile(file, JSON.stringify(obj) + '\n', () => {});
      if (file === LOG && ++writes % 200 === 0) {
        try {
          if (fs.statSync(LOG).size > cfg.logMaxBytes) fs.renameSync(LOG, LOG + '.1');
        } catch (_) {}
      }
    }

    const preview = (payload) => {
      const t = payload && (payload.text || payload.caption);
      return t ? String(t).replace(/\s+/g, ' ').slice(0, 80) : undefined;
    };
    const logReq = (rec) => {
      if (cfg.logRequests) append(LOG, { t: new Date().toISOString(), ...rec });
      hooks.emit('tg:request', rec);
    };

    // ---- уведомления админам (пачкой, в обход перехватчика, чтобы не было петли) ----
    let notices = [];
    let timer = null;
    function notice(text) {
      if (!cfg.notify || !env.admins.length) return;
      notices.push(text);
      if (timer) return;
      timer = setTimeout(async () => {
        const msg = notices.join('\n').slice(0, 4000);
        notices = [];
        timer = null;
        for (const id of env.admins) {
          try {
            await orig.call(tg0, 'sendMessage', { chat_id: id, text: msg });
          } catch (e) {
            console.error(`[rate-limit-queue] уведомление админу ${id}: ${e.description || e.message}`);
          }
        }
      }, 3000);
    }

    // ---- очередь лимитов ----
    const blockedUntil = new Map(); // ключ чата -> время (ms), до которого нельзя слать
    const chains = new Map(); // ключ чата -> промис: повторы идут по одному
    const keyOf = (payload) => String((payload && payload.chat_id) || 'global');
    const dbChannel = String(env.dbChannel || '');

    function finish(entry, status, extra = {}) {
      state.entries = state.entries.filter((x) => x.id !== entry.id);
      persist();
      append(HISTORY, {
        id: entry.id,
        method: entry.method,
        chat: entry.payload && entry.payload.chat_id,
        status,
        attempts: entry.attempts,
        createdAt: entry.createdAt,
        finishedAt: new Date().toISOString(),
        ...extra,
      });
    }

    /** Ждёт лимит, повторяет запрос, пока не получится. Возвращает результат Telegram. */
    async function drain(tg, entry, opts, waitMs) {
      const key = keyOf(entry.payload);
      for (;;) {
        entry.state = 'waiting';
        entry.runAt = new Date(Date.now() + waitMs).toISOString();
        persist();
        await sleep(waitMs);
        if (opts && opts.signal && opts.signal.aborted) {
          finish(entry, 'aborted');
          throw new Error('request aborted');
        }
        entry.state = 'retrying';
        entry.attempts++;
        persist();
        try {
          const res = await orig.call(tg, entry.method, entry.payload, opts);
          finish(entry, 'done');
          logReq({ method: entry.method, chat: entry.payload && entry.payload.chat_id, ok: true, retried: entry.attempts, queued: entry.id });
          hooks.emit('tg:ratelimit:done', { id: entry.id, method: entry.method, attempts: entry.attempts });
          notice(`✅ Выполнен запрос после лимита: ${entry.method}${entry.payload.chat_id ? ` (чат ${entry.payload.chat_id})` : ''}, попыток: ${entry.attempts}`);
          return res;
        } catch (e) {
          const ra = getRetryAfter(e);
          if (ra == null || entry.attempts >= cfg.maxAttempts || ra > cfg.maxWaitSec) {
            finish(entry, 'failed', { error: e.message });
            hooks.emit('tg:ratelimit:failed', { id: entry.id, method: entry.method, error: e });
            notice(`❌ Запрос не выполнен: ${entry.method} — ${e.description || e.message}`);
            throw e;
          }
          waitMs = ra * 1000 + 500;
          blockedUntil.set(key, Date.now() + waitMs);
        }
      }
    }

    /** Поставить запрос в очередь (запись в queue.json) и выполнить, когда снимется лимит. */
    function enqueue(tg, method, payload, opts, retryAfterSec, firstError) {
      const key = keyOf(payload);
      const entry = {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        method,
        payload,
        replayable: isReplayable(payload),
        attempts: 0,
        retryAfter: retryAfterSec,
        createdAt: new Date().toISOString(),
        state: 'queued',
        firstError: firstError ? firstError.description || firstError.message : 'ожидание: чат уже под лимитом',
      };
      state.entries.push(entry);
      persist();
      blockedUntil.set(key, Math.max(blockedUntil.get(key) || 0, Date.now() + retryAfterSec * 1000));
      logReq({ method, chat: payload && payload.chat_id, ok: false, code: 429, retryAfter: retryAfterSec, queued: entry.id });
      hooks.emit('tg:ratelimit', { id: entry.id, method, retryAfter: retryAfterSec });
      console.warn(`[rate-limit-queue] лимит: ${method} → очередь (${entry.id}), ждём ${retryAfterSec}с`);
      notice(`⏳ Лимит Telegram: ${method}${payload && payload.chat_id ? ` (чат ${payload.chat_id})` : ''} отложен на ${retryAfterSec}с, запрос сохранён (${entry.id})`);

      const prev = chains.get(key) || Promise.resolve();
      const run = prev
        .then(() => sleep(cfg.gapMs))
        .then(() => drain(tg, entry, opts, Math.max(0, (blockedUntil.get(key) || 0) - Date.now()) + 300));
      chains.set(key, run.catch(() => {}));
      return run;
    }

    // ---- перехватчик ВСЕХ запросов ----
    proto.__rateLimitPatched = true;
    proto.callApi = async function patchedCallApi(method, payload, opts) {
      if (cfg.skip.has(method)) return orig.call(this, method, payload, opts);

      // Чат уже под лимитом — не бьёмся в API, сразу в очередь
      const left = (blockedUntil.get(keyOf(payload)) || 0) - Date.now();
      if (left > 0 && left / 1000 <= cfg.maxWaitSec) {
        return enqueue(this, method, payload, opts, Math.ceil(left / 1000), null);
      }

      const t0 = Date.now();
      try {
        const res = await orig.call(this, method, payload, opts);
        logReq({ method, chat: payload && payload.chat_id, ok: true, ms: Date.now() - t0, text: preview(payload) });
        return res;
      } catch (e) {
        const ra = getRetryAfter(e);
        if (ra == null) {
          logReq({ method, chat: payload && payload.chat_id, ok: false, ms: Date.now() - t0, code: e.code || e.response?.error_code, error: (e.description || e.message || '').slice(0, 200) });
          throw e;
        }
        if (ra > cfg.maxWaitSec) {
          logReq({ method, chat: payload && payload.chat_id, ok: false, code: 429, retryAfter: ra, error: 'ожидание слишком долгое, запрос не ставится в очередь' });
          throw e;
        }
        return enqueue(this, method, payload, opts, ra, e);
      }
    };

    // ---- восстановление после перезапуска ----
    const leftover = state.entries.splice(0, state.entries.length);
    persist();
    for (const old of leftover) {
      const toDb = dbChannel && String(old.payload && old.payload.chat_id) === dbChannel;
      if (!old.replayable || toDb) {
        append(HISTORY, { id: old.id, method: old.method, status: 'abandoned', reason: toDb ? 'запрос в канал-БД: вызывающий код уже получил ошибку' : 'запрос с файлом/потоком', finishedAt: new Date().toISOString() });
        notice(`⚠️ Незавершённый запрос ${old.method} (${old.id}) не повторён после перезапуска (${toDb ? 'канал-БД' : 'нельзя сериализовать'})`);
        continue;
      }
      old.attempts = 0;
      state.entries.push(old);
      persist();
      drain(tg0, old, undefined, 1000).catch((e) => console.error(`[rate-limit-queue] восстановленный запрос ${old.id}:`, e.message));
    }
    if (leftover.length) console.log(`[rate-limit-queue] найдено незавершённых запросов после перезапуска: ${leftover.length}`);

    // ---- команды для админов ----
    const tail = (n) => {
      try {
        const buf = fs.readFileSync(LOG, 'utf8').trim().split('\n');
        return buf.slice(-n);
      } catch (_) {
        return [];
      }
    };
    registerCommand('requests', async (ctx) => {
      const n = Math.min(30, Math.max(1, Number((ctx.message.text.split(/\s+/)[1]) || 10)));
      const lines = tail(n).map((l) => {
        try {
          const r = JSON.parse(l);
          return `${r.t.slice(11, 19)} ${r.ok ? '✓' : '✗'} ${r.method}${r.chat ? ` ${r.chat}` : ''}${r.ms != null ? ` ${r.ms}ms` : ''}${r.code ? ` [${r.code}]` : ''}${r.queued ? ' ⏳' : ''}`;
        } catch (_) {
          return l;
        }
      });
      await ctx.reply(lines.length ? `📡 Последние запросы:\n${lines.join('\n')}` : 'Журнал пуст.');
    }, { admin: true });

    registerCommand('queue', async (ctx) => {
      if (!state.entries.length) return ctx.reply('Очередь лимитов пуста ✅');
      const lines = state.entries.map((e) => `• ${e.id} ${e.method} чат ${e.payload && e.payload.chat_id} — ${e.state}${e.runAt ? `, повтор в ${e.runAt.slice(11, 19)}` : ''}, попыток ${e.attempts}`);
      await ctx.reply(`⏳ В очереди (${state.entries.length}):\n${lines.join('\n')}`);
    }, { admin: true });

    console.log(`[rate-limit-queue] активен. Журнал: ${LOG}`);
  },
};
