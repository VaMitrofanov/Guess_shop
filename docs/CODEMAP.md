# Карта кода

Одна страница: из чего состоит проект, где какое правило живёт и что ещё проверить, когда
меняешь блок. Справка «как сейчас», без хроники. Утверждена 12.12.2026 (ультра-ревью,
[решение](decisions/2026-12-12-ultra-review.md)). Меняешь структуру — правь эту страницу в той же задаче.

**Перед любой правкой:** `npm run impact -- <файл>` — кто зависит от файла (два уровня, сайт,
боты, тесты), в какую связанную группу он входит и какие тесты запустить.

## Поддержка и контроль качества

- Память и повторная проверка — `bots/shared/support-autonomy.ts`, `bots/tg/support-ai-direct.ts`.
- Клиент ждёт человека — запись `bots/shared/handoff.ts`, правило 20 минут `handoff-sweep.ts`; каналы:
  `bots/tg/handoff-tg.ts` (бот и чат поддержки, кнопки карточек), `bots/vk/handoff-vk.ts`. Ночь — `quiet-hours.ts`.
- Показатели и обезличенные сценарии — `bots/shared/support-quality.ts`. Ежедневная обработка —
  `bots/tg/support-daily.ts`, утренняя сводка — `bots/tg/notice-stats-report.ts`, запуск — `bots/tg/worker-jobs.ts`.
- Экран — `src/app/admin/(protected)/support-ai/page.tsx`. Проверяй вместе с журналом `AiSupportLog`,
  `support-ai-context.ts`, `support-ai-learn.ts`, карточками WB и PA и правилами `admin-route.ts`.

## Четыре слоя

Правило: **каналы → ядро → платформа**. Каналы не знают друг о друге, рабочие места читают
ядро, надстройки только читают. Правило клиента меняется в одном месте ядра.

### 1. Каналы клиента — где клиент что-то делает

Здесь должны быть только показ и ввод. Правил здесь быть не должно, но пока они есть (это и есть главный долг).

| Канал | Файлы | Группы |
|---|---|---|
| Чат WB (DBS) | `bots/shared/wb-delivery-sync.ts` (цикл и порядок шагов), шаги — `bots/shared/wb-sync/`: `orders` (заказы и статусы), `chats` (чаты и события), `codes` (код доставки), `gates` (ссылка с кодом), `reminders`, `reviews` (отзывы и заморозка), `claims` (возвраты), `core` (потоки, замок); `wb-chat-gamepass.ts`, `wb-chat-pass-pickup.ts` (пропущенные пассы), `wb-chat-key.ts`, `wb-gate-link.ts` (тексты и ссылка `/wb/<код>`) | A D |
| Инструкция `/guide` | `src/app/guide/` — `GuideClient.tsx` (фазы intro → gate → instruction), `GamepassCheck.tsx`, `KeyCreate.tsx`, `PlaceSteps.tsx`, `WBInstructionV2.tsx`; вход `/wb/[...slug]` → `/guide?source=wb&skip=1&code=…` | A C E |
| Telegram-бот | `bots/tg/handlers.ts` (~7,6 тыс. строк), `bots/tg/session.ts` — шаги клиента; с копией в базе, переживают выкат: ключ и просьба по ключу (`key-wait.ts`), ник и показанный план (`quest-steps.ts`), шаги меню — мастер прямого заказа, ключ в нём, почта для чека, «Сменить ник» (`menu-steps.ts`) → `durable-map.ts`, форма строки — `step-shapes.ts`; в памяти — ссылка, отзыв, скрин оплаты (их поднимает база заказов) и шаги админов | A D E |
| ВК-бот | `bots/vk/handlers.ts` (~5,3 тыс.), своя память шагов (шаг ключа и просьба — с копией в базе, как в TG); лимиты клавиатуры 40 символов / 10 кнопок / 6 рядов | A D E |
| Поддержка PA и ИИ | `bots/tg/pa-*.ts`, `bots/shared/pa-ai-support.ts`, `support-workflow.ts` — пересказывают путь словами; клиент GramJS аккаунта PA — только с `gramjs-entity-cache.ts` (кэш сущностей без утечки, OOM раз в ~38 ч до 13.12) | A E |
| Витрина, касса, ЛК | `src/app/checkout`, `src/app/dashboard`, прямые заказы, коды | D E |
| Главная витрины | `src/app/page.tsx`, `storefront*.module.css`, `src/components/{hero-picks,codes-store,calculator,corridor-notice}.tsx` (первый экран телефона и форма связаны событием `PICK_CODE`), `codes-store.module.css`. Фон — `src/lib/new-year.ts`, `src/components/new-year.tsx`, `src/components/motion/vault.tsx`, `public/brand/vault-v3.{mp4,webp}` | D E |
| Аналитика витрины | `src/lib/telemetry-route.ts` маскирует пути в `site-observability.tsx`, `site-track.ts`, `client-observability.ts` и `site-visits.ts`. Отдельно проверить `src/app/api/observability/csp-report/route.ts` | D |

### 2. Ядро — правила бизнеса

Разнесено между `src/lib` и `bots/shared`. Сайт импортирует `bots/shared` напрямую (больше
сотни мест), поэтому **новое общее правило пишем в `bots/shared`**, а в `src/lib` — только
реэкспорт или то, что нужно лишь сайту. Боты из `src/` не импортируют.

| Блок | Главные файлы |
|---|---|
| Заказ: «живой», статус, заморозка, пометки | `bots/shared/order-status.ts` (группы статусов, переходы, `moveOrder()`), `active-order.ts` (живой заказ), `order-hold.ts`, `buyout-gate.ts`, `order-*.ts` |
| Геймпасс и ключ | `bots/shared/gamepass-plan.ts` (план и разбивка; часть ≤ 1500, по ключу — стандартные 200/300/500/1000/1500), `gamepass-acceptance.ts` (правило приёма, «как разбить» — `splitStepsText`), `flows/order-passes.ts` (пассы в заказ, занятость пасса), `gp-watch-ping.ts` (вопрос «это ваш геймпасс?» и ответы — воркер, админка, оба бота), `gamepass-quest.ts` (экраны квеста в ботах), `key-album.ts` (кадры «ключ руками» по кнопке — файлы в образе ботов), `key-no-order.ts` (ключ без заказа: права сразу), `gamepass-autocreate.ts`, `key-scopes.ts` (права ключа), `key-steps.ts` (ссылка на форму ключа, шаги, правка, «почему безопасно» — одни слова на все каналы), `key-extract.ts` (ключ из любого сообщения), `key-claim.ts` (одна попытка на заказ), `parked-key.ts` (отложенный ключ и проверка прав раз в минуту), `roblox-api-key-store.ts` (ключ: `state`, `scopes`), `key-outcomes.ts` (исходы строками), `no-place.ts`, `gp-autopickup.ts` |
| Выкуп | `src/lib/rbxruby-buyout.ts` — единственный код, который тратит робуксы; очередь и её вид — `src/lib/buyout-*.ts`, «можно ли выкупать» — `assertOrderBuyable` (`bots/shared/order-hold.ts`) |
| Клиент | `bots/shared/order-contacts.ts`, `account-merge.ts`, `buyer-contact.ts`, `src/lib/capture-nick.ts`; точный поиск по коду, нику и имени — `bots/shared/search-keys.ts` ([правило](ops/database.md)) |
| Деньги | `src/lib/wb-api.ts`, `src/lib/tinkoff.ts`, `bots/shared/payment-outbox.ts`; новость банка — `src/lib/payment-apply.ts` (геймпассы) и `src/lib/codes/webhook.ts` (коды), вопрос банку — `src/lib/payment-ask-bank.ts` ([правила](payments-and-kkt.md)); баланс клиента меняют только `bonus-ledger.ts` и `order-benefits.ts` |
| Коды Roblox | `src/lib/codes/*`, модель `CodeOrder` — изолированы, связей мало; правило «проверка кода — 24 часа» (оферта, п. 6.5) — одна константа и строка в `bots/shared/codes-claim-policy.ts`: её показывают кабинет, оплата, подарок, письмо, чат бота и ИИ поддержки |
| Чистые модули без базы (образец) | `src/lib/buyer-journey.ts`, `bots/shared/gamepass-quest.ts`, `buyer-step.ts`, `active-order.ts`, `admin-order-card.ts`, `buyer-reminders.ts` (расписание напоминаний — его читают крон TG и «Следующий шаг») |

### 3. Рабочие места — админы

| Место | Файлы | Группы |
|---|---|---|
| TWA (телефон) | `src/app/twa/_components/screens/OrdersScreen.tsx`, `OrderSheet.tsx` + ещё 13 экранов; блоки «У клиента сейчас» и «Робуксы у клиента» (`BuyerSnapshotPanel`, `RobuxPanel`) — одни и те же в TWA и досье, проверка активного пасса — `src/lib/use-order-price.ts` и `gp-live-key.ts`, кольца — `src/components/wait-ring.tsx` | B D |
| `/admin` сайта | `src/components/admin/orders/orders-workspace.tsx`, `order-dossier.tsx` | B D |
| API заказов | `src/app/api/twa/orders/route.ts` — чтение и выбор действия, сами действия — `_actions/*` рядом; всё, что меняет заказ, зовёт команды ядра `bots/shared/commands/*`; `/api/admin/orders` — тот же обработчик | B D |
| Уведомления в беседы | WB — `bots/shared/wb-ai-cards.ts`, `bots/tg/wb-reply.ts`, проверки в `bots/tg/__tests__/wb-reply.test.ts`. Отправка одна — `bots/shared/admin-notice.ts` (`sendAdminNotice`), вид — `notify-format.ts`, кнопки — `notice-buttons.ts`, кому и в какую тему — `admin-route.ts`; карточка «ждёт выкупа» — `admin-order-card.ts` (текст) и `order-card-live.ts` (отправка, правка вслед за заказом); тексты — `key-notices.ts`, `order-notices.ts` ([блок](blocks/admin-notices.md)); строка 🧾 «у клиента сейчас» — `loadSnapshotNoticeLine` из `buyer-snapshot.ts` | B E |

Бэкенд у TWA и `/admin` общий — это правильно. Интерфейсы остаются своими, но логику экрана
выносим в `src/lib/*` (как `buyer-journey.ts`), чтобы пара компонентов только рисовала.

### 4. Платформа — внешние системы

| Система | Где |
|---|---|
| База | `prisma/schema.prisma` (60 моделей); `WbOrder.readyAt` ставит триггер БД; `WbSyncCursor` — 43 потока JSON (курсоры вперемешку со счётчиками). Счётчик или список, который пишут несколько процессов, правим только `updateCursorJson()` (`bots/shared/cursor-json.ts`, замок на поток) — так уже уведы, примеры ИИ, карта «ответ на увед», оценки PA, очередь идей |
| Roblox | чтения — `bots/shared/roblox-reads.ts` (адреса и разбор, общие); транспорт ботов — `bots/shared/roblox.ts`, сайта — `src/lib/roblox.ts` (мост `roblox-bridge.ts` первым) |
| WB API | `src/lib/wb-api.ts`, `bots/shared/wb-delivery-*.ts` |
| Транспорт TG и ВК | Telegraf, vk-io, GramJS (аккаунт поддержки); вызовы мимо них — `bots/shared/telegram-api.ts`, `bots/shared/vk-api.ts` |
| Запросы наружу | только `bots/shared/http.ts` (предел, повтор, замер в `service-stats.ts`) — на сайте и в ботах ([блок](blocks/platform.md)) |
| Фоновые задачи | исполнитель `bots/shared/jobs.ts`, списки `bots/tg/worker-jobs.ts`, `bots/tg/bot-jobs.ts`, `bots/vk/jobs.ts`; процесс задач `bots/tg/worker.ts`, остановка `bots/shared/shutdown.ts` ([блок](blocks/platform.md)) |
| Платежи и таблицы | Т-Банк, ККТ, Google Sheets |
| Anthropic | ИИ поддержки, судья, учитель ([блок](blocks/support-ai.md)) |
| Серверы: Москва (VDSina) и Амстердам | когда платить — `bots/shared/hosting-billing.ts`, монитор `bots/tg/admin/hub-system.ts` (токен только у TG-бота), экран «Система» в TWA читает поток `hosting-billing`; площадка молчит — `bots/shared/outage-alarm.ts` ([блок](blocks/platform.md)) |

**Надстройки** (читают ядро, правил не задают): ИИ поддержки, аналитика сайта, B2B-партнёры,
апдейты и посты (`bots/shared/release-notes.ts`), розыгрыши и лояльность, сводки.

## Связанные группы: меняешь X — проверь Y

Тронул файл группы — проверь все места той же группы. Точные шаблоны путей —
`scripts/codemap-groups.json` (их читает `npm run impact`).

| | Понятие | Где живёт сейчас | Проверь ещё | Цель — один дом |
|---|---|---|---|---|
| **A** | Путь клиента: шаги, тексты, кнопки | инструкция, TG, ВК, чат WB, ИИ. Сценарии ботов — `bots/shared/flows/*` (с 14.12): чужой код, ключ вне шага и без заказа, «игры нет», разбор аккаунта → план, пасс с сайта, приём пасса, код доставки WB, ввод ника, шаг ключа (присланный и сохранённый ключ, смена владельца), сверка шага с базой (15.12); экран — `FlowScreen`, пузырь «Ищу…» — `FlowBubble` (`flows/screen.ts`), TG рисует HTML и кнопки, ВК — тот же текст без тегов | все пять каналов; лимиты: кнопка ВК ≤ 40, сообщение WB ≤ 1000, HTML Telegram без голых `< >` | новые шаги — сразу в `flows/*`; путь ник → ключ → пасс в ботах сведён, остались меню, прямой заказ, поддержка (25 пар, `scripts/bot-copy-pairs.py`) |
| **A** | Вид сообщений клиенту | экран — текст, раскрывающиеся подробности, картинка, кнопки: `bots/shared/screen-look.ts`, `flows/screen.ts`; картинки — `screen-pictures.ts` (рисует `scripts/render-brand-cards.mjs`); слова — `flows/*`: `welcome`, `subscribe`, `site-login`, `second-account`, `order-start`, `key-answers`, `gamepass-answers`, `pending`, `faq`, `support`, `direct-order`, `direct-pay`, `review`, `reminders`, `replies`, статус — `order-status-screen.ts`, уведомления — `client-notices.ts`; отправка вне разговора — `client-screen.ts` (Telegram, не дошло — ВК) | TG рисует `bots/tg/screen.ts`, ВК — `bots/vk/handlers.ts`, с сайта — `src/lib/twa-notify.ts`; новый экран — сразу в каталог `bots/shared/testing/client-screens.ts` ([решение](decisions/2026-12-27-client-messages.md)) | ✓ слова одни |
| **A** | Права ключа, шаги «как сделать» и «как поправить» | права — `key-scopes.ts` (`GAMEPASS_WRITE`, `UNIVERSE_WRITE`), слова и ссылка на форму (`KEY_FORM_URL`) — `key-steps.ts`; копии ловит тест `key-scopes-source` | сайт, ЛК, оба бота, чат WB, @RobloxBank_PA, база ИИ; схема прав — `scripts/render-key-rights.mjs` (сайт и альбом ботов) | ✓ источник один |
| **B** | Карточка заказа в TWA и на сайте | 9 пар: BuyerJourney ↔ buyer-journey-panel, GamepassTools ↔ gamepass-tools, OrderSheet ↔ order-editor, NickGamepasses ↔ order-detail-tools, FirstInLineBlock ↔ first-in-line-panel, HomeV3Twa ↔ home-v3, RbxrubyTwa ↔ rbxruby-panel, Dashboard ↔ overview-screen, WbDeliveryScreen ↔ wb-delivery-client | парный компонент | логика в `src/lib/*-view.ts` |
| **B** | Карточка «ждёт выкупа» в беседе | `bots/shared/admin-order-card.ts` (текст), `bots/shared/order-card-live.ts` (отправка и правка вслед за статусом); `src/lib/admin-card.ts` — вход для сайта | новый статус или причина заказа — `cardNow()` | ✓ |
| **C** | Запросы к Roblox | `bots/shared/roblox-reads.ts` (ник, профиль, аватар, карточка пасса); транспорты — `bots/shared/roblox.ts`, `src/lib/roblox.ts` + мост | тесты обоих транспортов (`roblox-reads`, `roblox-bridge-egress`, `gamepass-details-source`) | ✓ чтения сведены 12.12; поиск игр — `roblox-owned-games.ts` |
| **D** | Статус заказа | `bots/shared/order-status.ts`: группы, таблица переходов, `moveOrder()` (статус + событие). С 13.12 через неё пишут TWA, `/admin`, TG и ВК, RBXRUBY, чат WB, свипы WB и оплата сайта (Т-Банк, повтор оплаты, выбор пасса, цена-стоп); прямая запись осталась в 3 местах внутри транзакций с журналом рядом — две в `order-benefits.ts`, одна в приёме пасса `flows/gamepass-submit.ts` (сторож `order-status-writers.test.ts`); ручные действия админа и отмена клиентом — команды `bots/shared/commands/*`, одни на TWA, `/admin`, TG и ВК; пассы на заказ (ключ, набор из чата, разбиение) — `flows/order-passes.ts`, списки — база `scripts/status-lists-baseline.json`; `readyAt` — триггер. Строгий режим — `order-status-strict.ts`: с 21.12.2026 сам, если неделя без неожиданных переходов; отказ — `ORDER_STATUS_REFUSED` и карточка в «Сделать» (`order-status-refused.ts`, крон TG) | кнопки TWA и сайта, живой заказ, свипы и гейт, RBXRUBY, оплата, счётчики вкладок | `planOrderMove` в пачках строгость не проверяет — по мере правки на `moveOrder` |
| **D** | Живой заказ | `bots/shared/active-order.ts` (боты и сайт) | строка заказа в ЛК (`ActiveOrderBar`) | ✓ (сведено 12.12) |
| **E** | Ник и аккаунт клиента | `WbOrder.robloxUsername`, `probableNick`, `WbCode.robloxNick`, `UserRobloxAccount`, `RobloxApiKey.robloxUsername`, события `AUDIT_NICK_ENTERED`; одно чтение всего этого — `bots/shared/buyer-snapshot.ts` («У клиента сейчас», `/api/twa/order-snapshot`, `BuyerSnapshotPanel`; строка «у клиента» в лентах — `loadSnapshotFocusMany`, три запроса на страницу) | все чтения ника: карточки, уведы (строка 🧾), ИИ, выкуп, ЛК | ✓ чтение одно с 13.12; хранение — в пяти местах, как было |
| **F** | Платформа: фоновые задачи, остановка, запросы наружу | `bots/shared/{jobs,shutdown,http,service-stats}.ts`, списки задач в `bots/tg` и `bots/vk` ([блок](blocks/platform.md)) | оба бота: шаги клиентов, ответы ИИ в работе; экран «Система» — TWA и `/admin`, подписи `src/lib/system-view.ts` | ✓ |
| — | Возраст заказа | `bots/shared/order-age.ts` (сайт — реэкспорт) | — | ✓ (сведено 12.12) |
| — | Сколько прошло и сколько ждать | `bots/shared/span.ts`: `spanRu` — «2 ч 14 мин», `spanShort` — «47 ч» | внутри колец — своя короткая запись (`order-presentation.ts`) | ✓ (сведено 28.12) |
| **B** | Деньги очереди выкупа | `src/lib/queue-money.ts`: «спишется N R$ · клиентам M R$» и та же сумма в SQL | главная, «Заказы», «Выкуп», «Приоритет», RBXRUBY — в TWA и `/admin` | ✓ (сведено 28.12) |
| — | Ссылки на инструкцию | `wb-gate-link.ts`, `guideUrlFor`, `bot-links` ×2 | вторая копия | один файл |

## Копии, о которых надо знать

- **Сайт ↔ боты:** копий без общего источника не осталось. Клиент Roblox: чтения —
  `roblox-reads.ts`, у сайта свой короткий транспорт и мост первым. Остальные одноимённые
  файлы в `src/lib` импортируют `bots/shared` (реэкспорт или тонкая обёртка).
- **TG ↔ ВК:** 25 пар похожих функций, ~700 строк на меньшей стороне — замер
  `python3 scripts/bot-copy-pairs.py` (сходство ≥ 30 %); тем же скриптом до 15.12 было 33 и ~1050
  (разовый замер 13–14.12 давал 41 → 31, с этими числами не сравнивать). Сведены в `bots/shared/flows/*`:
  чужой код, ключ вне шага и без заказа, «игры нет», план квеста, пасс с сайта, приём пасса, код
  доставки WB, ввод ника, шаг ключа, сверка шага с базой; общие помощники — `resolveWorkingOrder`
  (`active-order.ts`), `pendingStage` (`order-age.ts`). Остались: меню покупателя, прямой заказ и его
  ключ, приём в поддержку, опросы «где робуксы», оплата в боте. Правка поведения в одном боте —
  проверь второй ([roadmap](roadmap.md)).
- **TWA ↔ `/admin`:** 9 пар компонентов (таблица выше, группа B).

## Инварианты, которые легко сломать

- Пасс принимаем, если он **в продаже и цена совпадает**; закрытая игра роли не играет —
  `gamepass-acceptance.ts`, одна проверка на все входы.
- Цена пасса = номинал ÷ 0,7 (вверх), считает только `gamepass-plan.ts` (сторож `price-formula-guard.test.ts`).
  Один пасс — не больше 1500 на руки: заказ крупнее просим, создаём и принимаем только набором
  (`needsSplit`, [решение](decisions/2026-12-27-no-pass-over-1500.md)); по ключу — стандартные
  200/300/500/1000/1500, минимум штук.
- Шаг клиента, который должен пережить выкат, — `DurableMap` (`durable-map.ts`, строка `WbSyncCursor` на
  человека): обычный `Map` в памяти забывается при каждом деплое. Шаг, который роутер правит «на месте»
  (`flow.step = …`), попадает в базу через `sync()` — боты зовут его раз в 5 с и перед остановкой.
- Ключ — ровно две строки прав: `game-pass:write` и `universe:write` (`key-scopes.ts`). Просим его первым,
  делать пасс и игру руками не учим.
- Пассы по ключу создаём только внутри `withKeyClaim` (`key-claim.ts`): создание не идемпотентно, а
  процессов три.
- Брошенная оплата старше 2 ч — не живой заказ (`active-order.ts`).
- После отказа (REJECTED) покупатель может сменить пасс; после выкупа — нет (`CHANGEABLE_ORDER_STATUSES`).
- Статус меняет только `moveOrder()` (или `planOrderMove()` в пакете транзакции) — без него переход не попадёт в журнал заказа.
  С 21.12.2026 неожиданный переход `moveOrder()` может отказать (строгий режим): новый законный путь — сразу в `ORDER_TRANSITIONS`.
- Игру, созданную ключом, ищем в `RobloxCreatedUniverse` до создания новой (24 ч) — иначе вторая игра на аккаунте клиента.
- Все уведы админам — через `sendAdminNotice` (`formatAdminNotice` + `orderRef`); кому можно слать мимо — список в
  тесте `admin-notice-style`. Имя и текст клиента — только через `escapeHtml` (тест `notice-html`).
- С клиентом все на «вы»: боты и сайт (сторож `formal-address.test.ts`). «Ты» — только там, где пишет друг: открытка
  и приглашение.
- `NEXT_PUBLIC_*` вшиваются при сборке, их значения — в `scripts/release/plan.js`; остальные env — в Coolify до пуша
  (`docs/ops/deploy.md`).
- Новый файл или папка для бота — проверить `COPY` в его Dockerfile; что входит в образ, считает `scripts/release/plan.js`.
- `prisma/migrations/*` применённых миграций не править — сломается сверка миграций.

## Проверки

Калькулятор — `scripts/smoke-calculator.mjs` с локальным Web и Chrome. Сверять
с `src/lib/price-quote.ts`, `bots/shared/retail-pricing.ts`, `gamepass-search-view.ts` и кассой.

`npm run gates` = `lint` (критичный коридор с нулём предупреждений + гейт старого долга по файлам,
`scripts/lint-baseline.json`) → `tsc` сайта → `tsc` ботов → `jest` → `jest` ботов. С 12.12.2026
всё зелёное: **красный = новая регрессия**. Для локальной проверки боты должны иметь свои
`node_modules` (`npm ci --prefix bots/tg`, `--prefix bots/vk`). Документацию сторожит
`scripts/__tests__/docs-integrity.test.ts` (в `jest`): ссылки, пути к коду, шаблоны групп, страницы
блоков, оглавление решений, секреты в `docs/` — подробности в [оглавлении](README.md#проверка-документации).

## Правило для каждой задачи

1. `npm run impact -- <файл>` до правки.
2. Правило клиента меняется в одном месте ядра; каналы его только показывают.
3. Новый текст во всех каналах — с тестом-сторожем (длина кнопки ВК, лимит WB).
4. Документация: правь **страницу блока** (`docs/blocks/`, пока её нет — тематический файл из
   [оглавления](README.md)), новость — в [журнал](changelog/2026.md), решение владельца — в
   [decisions/](decisions/README.md).

## Точки проверки клиентских правил

- Оформление и два разрешения — bots/shared/key-scopes.ts, buyer-step.ts и flows/gamepass-submit.ts.
- Ожидание после выкупа и коды — слова: bots/shared/flows/pending.ts и robux-wait.ts; что ответить: robux-eta.ts; сообщение о выкупе: completed-messages.ts.
- Инструкция и полномочия — bots/shared/pa-ai-support.ts, support-workflow.ts, support-ai-lessons.ts, support-ai.ts и bots/tg/support-ai-direct.ts; решение на все каналы — support-ai-decide.ts.
- Повтор результата поставщика — src/lib/rbxruby-buyout.ts и src/__tests__/rbxruby-result.test.ts.

- «Выкуплено» и отметка части — `bots/shared/commands/buyout.ts`; сообщение покупателю и его очередь — `bots/shared/order-completion.ts`
  (сайт добавляет базу и картинки — `src/lib/order-completion.ts`, сверку раз в минуту запускает `src/instrumentation.ts`). Связаны `src/lib/rbxruby-buyout.ts` и кнопка «✅ Выкуплено» в `bots/tg/handlers.ts`.
- Копия события подключённым аккаунтам — `bots/shared/order-watchers.ts`, отдельно: её зовёт и ВК-бот, а в его образе нет zod.

Проверка домена витрины — метки в `src/app/page.tsx` и файл `public/.well-known/oplata-verify.txt` ([описание](blocks/client-path.md)).

- Обзор смены и значки статусов — `src/components/admin/overview/shift.tsx` и
  `shift.module.css`. Проверять вместе с Dashboard, HomeV3Twa, OrdersScreen,
  TwaApp, overview-screen, home-v3 и orders-workspace ([описание](blocks/order-core.md#обзор-смены)).

## Рабочие экраны владельцев

- Сигналы для сверки ответов — `src/lib/reply-review.ts` → `src/lib/first-in-line.ts` → Shift. Проверять `src/__tests__/reply-review.test.ts`, логи ИИ и события чатов WB.
- Тайминги заказов — `src/components/wait-ring.tsx`, списки и досье обеих панелей.
- Общая сводка — `src/components/admin/overview/shift.tsx`. Сверять с `src/app/api/twa/dashboard/route.ts` и обзором админки.
- Панели админки — `src/components/admin/overview/desk.tsx` и соседний `desk.module.css`. Системная панель также используется в `src/app/admin/(protected)/system/page.tsx`.
- Общие стили TWA — `src/app/twa/_components/workspace.css`, подключены в TwaApp.
