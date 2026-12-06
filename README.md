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
- `/errors` — последние ошибки, присланные другими программами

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
