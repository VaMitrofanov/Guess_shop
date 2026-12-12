# Страницы блоков

Одна страница на блок — «как устроено сейчас», до 300 строк, без дат сессий. При каждой правке
блока страница переписывается и остаётся правдой на сегодня; что и когда поменяли — в
[журнал](../changelog/2026.md).

## Шаблон

1. **Зачем блок** — 2–3 строки.
2. **Где код** — файлы (как в [CODEMAP](../CODEMAP.md)).
3. **С чем связан** — группа A–E и что проверить.
4. **Правила и инварианты** — со ссылками на [решения](../decisions/README.md).
5. **Что видит клиент и что видит админ.**
6. **Известные дыры** — со ссылкой на [roadmap](../roadmap.md).

## Страницы

| Блок | Страница | Пока брать из |
|---|---|---|
| Путь клиента | [client-path.md](client-path.md) | — |
| Ядро заказа (статус, заморозка, пометки) | [order-core.md](order-core.md) | заморозка — `twa-admin.md` |
| Геймпасс и ключ | [gamepass-key.md](gamepass-key.md) | история — `roblox-gamepass-autocreate.md` |
| Выкуп (руками, RBXRUBY) | — | `rbxruby-buyout.md`, `twa-admin.md` |
| WB DBS и чат WB | — | `wb-dbs-delivery-plan.md`, `corridor-and-site.md` |
| Платформа ботов (сессии, уведы, темы) | — | `bots.md` |
| Рабочие места (TWA и /admin) | — | `twa-admin.md`, `admin-console-plan.md` |
| Деньги (WB-финансы, Т-Банк, ККТ) | — | `payments-and-kkt.md`, `site-acquiring-master-plan.md` |
| Коды Roblox | — | `roblox-codes-site.md`, `roblox-codes-plan.md` |
| ИИ поддержки | — | `bots.md`, `ai-assistant-plan.md` |
