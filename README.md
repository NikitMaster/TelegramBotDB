# Telegram Channel-DB Bot (Node.js)

Собственный Telegram-канал используется как полноценная база данных:

| Сущность БД      | В Telegram                    |
|------------------|-------------------------------|
| База             | Канал (с включёнными Topics)  |
| Коллекция       | Топик (тема) канала           |
| Документ         | Сообщение в топике            |
| `_id` документа  | `message_id` сообщения        |
| UPDATE           | `editMessageText`             |
| DELETE           | `deleteMessage`               |

⚠️ Важно: Bot API **не умеет читать историю канала**, поэтому рядом ведётся
быстрый локальный индекс `data/index/<collection>.json` (он же — поисковый слой).
Канал остаётся человекочитаемым источником правды, а `data/servers.json` —
реестром серверов.

## Структура
```
src/
  index.js              # точка входа (polling или webhook + HTTP API)
  core/env.js           # конфигурация из .env
  core/hooks.js         # шина хуков (EventEmitter)
  core/middleware.js    # adminOnly, логгер, withMiddleware
  core/api.js           # HTTP API для других программ
  core/pluginLoader.js  # автоподгрузка плагинов из plugins/
  db/channelDb.js       # CRUD поверх канала (топики = коллекции)
  db/format.js          # формат документа ([коллекция] ключ + JSON)
  db/indexStore.js      # локальный индекс (кэш message_id)
  db/serversRegistry.js # servers.json
  commands/             # /start, /set, /get, /find, /del, /errors ...
  hooks/errorWatcher.js # ошибки ядра и процессов → коллекция errors
plugins/                # ваши плагины (подгружаются автоматически)
data/                   # servers.json + index/ (создаётся сами)
```

## Установка и запуск
```bash
npm install
cp .env.example .env   # заполнить BOT_TOKEN, DB_CHANNEL_ID, ADMIN_IDS
npm start
```
Бот должен быть **админом канала** с правом *Manage Topics*; в канале должны
быть включены темы (Topics).

## Команды
- `/start [имя]` — зарегистрировать сервер: в каком чате написали, под тот
  создаётся запись в `servers.json` + топик-коллекция с названием сервера
- `/servers`, `/collections`
- `/set <коллекция> <ключ> <json|текст>` — создать/обновить документ
- `/get <коллекция> <ключ>` , `/find <коллекция> <текст>` , `/del <коллекция> <ключ>`
- `/index <коллекция>` — показать карточки индекса `#idx` (то, что ищется поиском Telegram)
- `/reindex all` | `/reindex <коллекция>` — пересоздать карточки `#idx` по локальному индексу

## Индексы и поиск внутри Telegram
Bot API не отдаёт историю канала, но **поиск по каналу в клиенте Telegram работает
по тексту сообщений**. Поэтому каждый документ получает две точки входа:

1. **Якорь `#doc`** — первая строка самого сообщения-документа:
   `#doc users uid=123` — находится поиском канала, под ней сразу JSON документа.
2. **Карточка `#idx`** — отдельное короткое сообщение в том же топике:
   ```
   #idx users uid=123 msg=42
   > 123, Ivan, active
   ```
   По нему документ ищут по содержимому (`#idx users ivan`), а `msg=42` +
   ответ на карточку дают переход к полному документу.

Как пользоваться: откройте топик коллекции → поиск по топику/каналу →
`#idx <коллекция> <слово>`; бот в `/find` тоже печатает готовый запрос поиска
и прямую ссылку `https://t.me/c/<id>/<topic>/<msg>` на документ.
Флаг `INDEX_MESSAGES=on|off` в `.env` включает запись карточек при каждом
insert/update; `/reindex` обновляет их массово; `/del` удаляет карточку вместе
с документом. Полностью «программный» скан истории канала возможен только
через userbot-API (gramjs) — интерфейс для этого оставлен (`--scan`).
- `/errors` — последние ошибки, присланные другими программами

## Несколько ботов
В `.env` можно указать несколько токенов через запятую — `BOT_TOKENS=token1,token2`.
Все боты используют **общую** базу (канал-БД): для Telegram это разные боты,
для системы — одна база. Если задан только `BOT_TOKEN`, он используется как один.

## Файлы и веб-панель
- Веб-панель: `http://localhost:<WEBHOOK_PORT>/ui` — коллекции, документы (просмотр,
  редактирование сообщения в Telegram, удаление, создание), файлы, логи, бэкап.
- Загрузка файлов: `POST /api/upload?name=file.bin` (тело — файл, потоково, до `MAX_UPLOAD_MB`,
  по умолчанию 1024 МБ). Метаданные пишутся в коллекцию `files`, файлы хранятся в `data/files/`.
  Если файл ≤ 50 МБ (лимит Bot API) — он также отправляется документом в топик `files`.
- Плагин `plugins/versions-backup.js`: при старте (и по `/backup`) создаёт топик `Versions`
  и сохраняет снимок кода + запись версии в коллекцию `versions`.

## HTTP API (для других программ)
```bash
# сообщить об ошибке → попадёт в топик "errors"
curl -X POST http://localhost:3000/api/error \
  -H 'Content-Type: application/json' \
  -d '{"source":"my-app","level":"error","message":"DB timeout","stack":"..."}'

# произвольные данные
curl -X POST http://localhost:3000/api/insert \
  -d '{"collection":"users","key":"uid=42","data":{"name":"Ivan"}}'

curl 'http://localhost:3000/api/find?collection=users&q=Ivan'
```
Если задан `API_TOKEN` — заголовок `Authorization: Bearer <token>`.

## Хуки и подгрузка плагинов
Ядро эмитит события: `db:init`, `db:collection`, `db:write`, `db:update`,
`db:delete`, `db:read`, `server:created`, `bot:error`, `bot:command`.
Плагин = файл в `plugins/`:
```js
module.exports = { name: 'my-plugin', setup({ bot, db, hooks, env, registerCommand }) {
  hooks.on('db:write', ({ collection, data }) => console.log(collection, data));
  registerCommand('ping', async (ctx) => ctx.reply('pong'));
}};
```
Все плагины подгружаются автоматически при старте; ошибка плагина не роняет ядро.


## Документация API
Подробная инструкция по HTTP API (эндпоинты, примеры curl/Node/Python, лимиты): [`docs/API.txt`](docs/API.txt).

## Плагин rate-limit-queue
`plugins/rate-limit-queue.js` логирует все запросы к Telegram, при лимите (429) сохраняет запрос в `data/rate-limit/queue.json`, ждёт и повторяет его, затем уведомляет админов. Команды: `/requests`, `/queue`.
