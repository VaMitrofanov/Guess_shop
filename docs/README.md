# Документация RobloxBank

Справка «как устроено сейчас». Хроника — в [журнале](changelog/2026.md). Репозиторий публичный:
секреты, IP, UUID Coolify и токены — только в локальном `HANDOFF.md` или env.

## Начать отсюда

- [CODEMAP.md](CODEMAP.md) — слои, блоки, связанные группы A–E, «меняешь X — проверь Y».
  Перед правкой: `npm run impact -- <файл>`.
- [roadmap.md](roadmap.md) — что делаем дальше (волны после ультра-ревью 12.12.2026).
- [decisions/](decisions/README.md) — решения владельца с датой и причиной.
- [blocks/](blocks/README.md) — страницы блоков; первая — [путь клиента](blocks/client-path.md).

## По темам (пока не разложено по blocks/)

| Тема | Файлы |
|---|---|
| Как всё связано | [architecture.md](architecture.md), [ecosystem.md](ecosystem.md) |
| Путь клиента, сайт, инструкция | [corridor-and-site.md](corridor-and-site.md), [blocks/client-path.md](blocks/client-path.md) |
| Боты TG и ВК, уведомления, ИИ | [bots.md](bots.md) |
| Геймпасс и ключ Roblox | [roblox-gamepass-autocreate.md](roblox-gamepass-autocreate.md) |
| Выкуп, RBXRUBY | [rbxruby-buyout.md](rbxruby-buyout.md), [roblox-plus-buyout-plan.md](roblox-plus-buyout-plan.md) |
| WB DBS и чат WB | [wb-dbs-delivery-plan.md](wb-dbs-delivery-plan.md), [wb-chat-opener-plan.md](wb-chat-opener-plan.md) |
| Админка: TWA и /admin | [twa-admin.md](twa-admin.md), [admin-console-plan.md](admin-console-plan.md), [twa-order-menu-plan.md](twa-order-menu-plan.md) |
| Деньги, оплата, ККТ | [payments-and-kkt.md](payments-and-kkt.md), [site-acquiring-master-plan.md](site-acquiring-master-plan.md), [bot-acquiring-plan.md](bot-acquiring-plan.md) |
| Коды Roblox | [roblox-codes-site.md](roblox-codes-site.md), [roblox-codes-plan.md](roblox-codes-plan.md) |
| B2B-партнёры | [b2b-saas.md](b2b-saas.md) |
| Сайт: аналитика, почта, вход | [site-analytics.md](site-analytics.md), [email-setup.md](email-setup.md), [auth-account-readiness-plan.md](auth-account-readiness-plan.md) |

## Эксплуатация (будущая ops/)

- [deploy.md](ops/deploy.md) — выкатка одной волной, Coolify, webhook.
- [security.md](ops/security.md) — риски и защита; новый риск — сюда.
- [database.md](ops/database.md) — схема, миграции, триггеры.

## Планы, статус которых надо сверить

Остались в корне docs/, пока не проверено, выполнены ли: `launch-roadmap.md`,
`site-launch-implementation-plan.md`, `storefront-2-plan.md`, `twa-design-redesign-plan.md`,
`admin-redesign-v2.md`, `ai-assistant-plan.md`, `wb-voice-call-plan.md`, `trello-workflow.md`.
Выполненный план — в [archive/](archive/), действующее из него — в страницу блока.

## Архив

[archive/](archive/) — старые ревью, аудиты, мокапы и выполненные планы. Не справка: факты там
могли устареть.
