# Документация RobloxBank

Справка «как устроено сейчас». Хроника — в [журнале](changelog/2026.md). Репозиторий публичный:
секреты, IP, UUID Coolify и токены — только в локальном `HANDOFF.md` или env (проверка ниже это
сторожит).

## Начать отсюда

- [CODEMAP.md](CODEMAP.md) — слои, блоки, связанные группы A–E, «меняешь X — проверь Y».
  Перед правкой: `npm run impact -- <файл>`.
- [roadmap.md](roadmap.md) — что делаем дальше.
- [decisions/](decisions/README.md) — решения владельца с датой и причиной.
- [blocks/](blocks/README.md) — страницы блоков: одна страница на блок, до 300 строк.

## Блоки

| Блок | Страница | Подробности (ещё не разложены по блокам) |
|---|---|---|
| Путь клиента, сайт, инструкция | [blocks/client-path.md](blocks/client-path.md) | [corridor-and-site.md](corridor-and-site.md) |
| Ядро заказа (статус, заморозка, пометки) | [blocks/order-core.md](blocks/order-core.md) | [twa-admin.md](twa-admin.md) — заморозка |
| Геймпасс и ключ Roblox | [blocks/gamepass-key.md](blocks/gamepass-key.md) | [roblox-gamepass-autocreate.md](roblox-gamepass-autocreate.md) — история |
| ИИ поддержки, «Фичи и баги» | [blocks/support-ai.md](blocks/support-ai.md) | [bots.md](bots.md) |
| Выкуп (руками, RBXRUBY) | — | [rbxruby-buyout.md](rbxruby-buyout.md), [twa-admin.md](twa-admin.md) |
| WB DBS и чат WB | [blocks/wb-sync.md](blocks/wb-sync.md) | история — [wb-dbs-delivery-plan.md](wb-dbs-delivery-plan.md) |
| Уведы админам | [blocks/admin-notices.md](blocks/admin-notices.md) | [bots.md](bots.md) — темы беседы |
| Платформа: процессы, фоновые задачи, внешние сервисы | [blocks/platform.md](blocks/platform.md) | [bots.md](bots.md) — сессии, темы |
| Рабочие места (TWA и /admin) | — | [twa-admin.md](twa-admin.md) |
| Деньги (WB-финансы, Т-Банк, ККТ) | — | [payments-and-kkt.md](payments-and-kkt.md) |
| Коды Roblox | — | [roblox-codes-site.md](roblox-codes-site.md) |
| B2B-партнёры | — | [b2b-saas.md](b2b-saas.md) |
| Как всё связано | — | [architecture.md](architecture.md), [ecosystem.md](ecosystem.md) |
| Сайт: аналитика, почта | — | [site-analytics.md](site-analytics.md), [email-setup.md](email-setup.md) |

## Эксплуатация

- [ops/deploy.md](ops/deploy.md) — выкатка: образы с GitHub, порядок, откат, запасной путь.
- [ops/security.md](ops/security.md) — риски и защита; новый риск — сюда.
- [ops/database.md](ops/database.md) — база, бэкапы, схема, миграции, триггеры.

## Архив

[archive/](archive/) — выполненные, заменённые и замороженные планы, старые ревью, аудиты и мокапы.
Не справка: факты там могли устареть. Нужное из архивного плана — в страницу блока или в roadmap.

## Проверка документации

Тест `scripts/__tests__/docs-integrity.test.ts` входит в `npm test`, а значит и в `npm run gates`.
Отдельно: `npx jest scripts/__tests__/docs-integrity.test.ts`. Что он проверяет:

- ссылки между страницами (кроме архива) ведут на существующие файлы;
- пути к коду в обратных кавычках в CODEMAP, блоках, решениях, ops и оглавлении существуют;
- пути в `scripts/codemap-groups.json` существуют;
- страница блока — до 300 строк и по шаблону из [blocks/README](blocks/README.md);
- каждое решение из `decisions/` есть в его оглавлении;
- в `docs/` нет IP-адресов, UUID Coolify и токенов (репозиторий публичный).
