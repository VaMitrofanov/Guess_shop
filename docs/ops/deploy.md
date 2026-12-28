# Деплой

> Секреты, IP-адреса серверов, Coolify-панель и UUID сервисов — в локальном `HANDOFF.md`
> (в `.gitignore`, не в публичном репо).

## Как код попадает в прод

`git push origin main`, дальше всё само. На сервере код не собирается
([решение](../decisions/2026-12-28-images-on-github.md)).

| Шаг | Что происходит | Сколько |
|---|---|---|
| `verify` | линтер, типы, тесты сайта и ботов, сборка сайта | 4–6 минут |
| `images` | рядом с проверками: образ каждого сервиса собран, запущен на пробу и лежит в реестре GitHub | 1–3 минуты; код сервиса прежний — секунды |
| `release` | после зелёных проверок и трёх образов GitHub пишет в ветку `release`, какой образ стоит в проде | 10 секунд |
| сервер | по webhook Coolify скачивает образ и меняет контейнер — только у сервисов с новым образом | 20–40 секунд |

**Красная проверка — выкатки нет**, прод остаётся на прежней версии. Задача `audit` (`npm audit` трёх проектов) только
предупреждает: уязвимость в чужой библиотеке появляется без наших правок.

Сайт при смене контейнера около пяти секунд отвечает 503, ВК-бот меняется внахлёст, TG-бот молчит несколько секунд.

### Образы собирает GitHub

- **Где код.** `.github/workflows/ci.yml` — порядок; `scripts/release/plan.js` — что входит в образ каждого сервиса;
  `scripts/release/images.mjs` — сборка, проба и запись ветки `release`. Тест — `scripts/__tests__/release-images.test.ts`.
- **Отпечаток.** Образ ищется по содержимому файлов, которые в него попадают. Тот же отпечаток — тот же образ: правка в
  `docs/` никого не перезапускает, правка `bots/tg/` не трогает сайт. Посмотреть у себя:
  `node scripts/release/images.mjs plan`.
- **Проба.** Метку, по которой образ найдёт выкатка, он получает, только если запустился: сайт проходит проверку здоровья и
  `smoke-site`, бот загружает весь свой код и останавливается на «токен не задан». Файл, забытый в Dockerfile, ловится
  здесь, а не в проде.
- **Секретов в сборке нет.** Три открытых значения `NEXT_PUBLIC_*` лежат в `plan.js`, остальное даёт Coolify при запуске.
- **Ветка `release`** — папка на сервис, в ней `Dockerfile` из одной строки `FROM` с точным номером образа (у сайта ещё
  `HEALTHCHECK`: Coolify ищет его в тексте файла, а не в образе). Пишет её только GitHub.
- **Реестр** — `ghcr.io/vamitrofanov/guess_shop/{web,tg,vk}`. Он открыт, как и репозиторий, поэтому серверам вход не нужен.
  Если репозиторий закроют, пакеты сами не закроются: закрыть каждый и дать серверам ключ чтения (`docker login ghcr.io`).
  Минуты GitHub Actions у закрытого репозитория ограничены.

### Сервисы

| Сервис | Что это | Из чего собран | Coolify: ветка `release` |
|--------|---------|-----------|---|
| Web | Next.js: сайт, `/guide`, все `/api/*`, TWA | `Dockerfile` | `/web/Dockerfile`, следит за `web/**` |
| TG-бот | Telegraf-процесс, процесс фоновых задач и мост к Roblox и Anthropic (`bots/shared/bridge.ts`) | `bots/tg/Dockerfile` | `/tg/Dockerfile`, `tg/**` |
| ВК-бот | vk-io-процесс | `bots/vk/Dockerfile` | `/vk/Dockerfile`, `vk/**` |

Guide как отдельного контейнера нет с 02.11.2026: `/guide` отдаёт Web (история — в
[архиве](../archive/deploy-history-2026.md)).

Журнал запросов сайта — на хосте сайта, `/var/log/rb-proxy/access-ГГГГ-ММ-ДД.log`: адрес, путь без
параметров, ответ, длительность; 14 дней ([безопасность](security.md)).

## Как выкатить

1. **Переменные — в Coolify до пуша.** Контейнер читает их при запуске; добавленная позже попадёт в него только после Restart.
2. **Миграция базы** — до пуша, если она добавляет, и после, если удаляет (ниже).
3. **Один пуш** в `main`. Ничего не запускать руками ни на GitHub, ни в Coolify.
4. **`scripts/deploy-web.sh`** — ждёт ветку `release` со своим коммитом, потом сайт этой версии и гоняет оба смоука.
   Ключей не просит: версию называет заголовок `x-release` у `/api/health`.

Что стоит в проде: `git fetch origin release && git show FETCH_HEAD:release.json`, на сервере — `docker ps`. Новый push отменяет
ещё не законченную проверку прежнего: выкатится последний.

Webhook не дошёл (ветка `release` обновилась, а сервер молчит дольше пяти минут) — Deploy в Coolify: он поставит тот же
готовый образ. Адрес панели — в `HANDOFF.md`.

### Вернуть прежнюю версию

**Сразу, меньше минуты** — отменить последнюю запись в ветке `release`, сервер поставит прежние образы:

```bash
git fetch origin release
git worktree add --detach ../release-undo origin/release
git -C ../release-undo revert --no-edit HEAD
git -C ../release-undo push origin HEAD:release
git worktree remove ../release-undo
```

**Насовсем** — `git revert` в `main` и push. Отпечаток совпадёт с прежним, образ уже собран, ждать только проверок. Без этого
следующий push вернёт отменённое. Миграцию базы откат не отменяет.

### Миграции

Web-фичи, которые меняют Prisma-схему, требуют синхронного применения миграций на прод-БД.
Если образ обновился, а миграции не применились, TWA/API могут падать на новых колонках.
Для партнёрского режима `Антон` это диагностируется как `503 PARTNER_SCHEMA_NOT_READY`
от `/api/twa/partners/anton/tasks`.

Порядок для таких случаев: сначала read-only `npx prisma migrate status`, затем аудит SQL на
destructive changes/существующие таблицы, только после этого `npx prisma migrate deploy`.
После применения проверять `migrate status` и сам API. 2026-07-09 этот порядок использован для
трёх partner-миграций; прод-БД после этого показывает `Database schema is up to date`.

### WB DBS production shadow (12.08.2026)

Для `20260811_wb_dbs_delivery` порядок строгий: backup → `migrate status` → аудит additive
SQL → `migrate deploy` → Web/TG/VK. Один и тот же 32-byte `WB_DELIVERY_ENCRYPTION_KEY`
должен быть в Web и TG, но значение никогда не выводится. TG запускает только read-only
sync через `WB_DBS_SYNC_ENABLED=true`. Marketplace и Chat должны
получить отдельные scoped tokens до включения live mutations; legacy `WB_API_TOKEN` —
только временный fallback shadow-периода.

### WB DBS live-режим (16.08.2026)

Shadow закрыт: на первом реальном заказе `WB_CHAT_SEND_ENABLED=true` и
`WB_DBS_MUTATIONS_ENABLED=true` заведены **и на Web, и на TG** (Web обслуживает кнопки
админки и TWA, TG — worker и авто-гейт). Значения читаются в рантайме, поэтому после
правки env нужен redeploy сервиса, а не только рестарт контейнера.

| Флаг | Где | Что ломается при `false` |
|------|-----|--------------------------|
| `WB_CHAT_SEND_ENABLED` | Web + TG | Любая отправка в чат WB: запрос кода, гейт, свободное сообщение (409 `..._OFF`) |
| `WB_DBS_MUTATIONS_ENABLED` | Web + TG | `confirm` / `deliver` / `receive` (409 `..._OFF`) |
| `WB_DBS_AUTO_REPLY` | TG | Не задан ⇒ на первое сообщение покупателя никто не отвечает автоматически |
| `WB_DBS_AUTO_RECEIVE` | TG | Не задан ⇒ доставку на WB закрывает оператор вручную (окно ~1 час!), и до её закрытия покупателю не уходит гейт. Даже включённым он действует только на заказы моложе четырёх часов — см. ниже |
| `WB_DBS_AUTO_GATE` | TG | Не задан ⇒ ручной режим: код ловится сам, гейт выпускает оператор |
| `WB_CHAT_COURIER_REPLY` | TG | `off` ⇒ на «где курьер?» в чате WB бот не отвечает (15.11.2026) |
| `WB_MORNING_DIGEST` | TG | `off` ⇒ нет сводки WB в 10:00 МСК (15.11.2026) |
| `PA_PIN` | TG | `off` ⇒ воркер @RobloxBank_PA не ставит и не правит закреп заказа в диалогах (15.11.2026) |

С 21.08.2026 автозакрытие ограничено возрастом заказа: код, пришедший позже **четырёх
часов** с момента оформления, доставку не закрывает — в админку уходит сообщение с самим
кодом, решение принимает человек. **С 21.11.2026 — только при тревожном сигнале** (открыта
заявка WB или покупатель просил отмену/возврат; `wbAutoReceiveAllowed`); заказ коридора без
сигналов закрывается сам в любом возрасте, у 800code остались прежние 4 ч (`WB_AUTO_RECEIVE_ORDER_AGE_MS`, разбор — в
[wb-dbs-delivery-plan.md](../wb-dbs-delivery-plan.md)). Правило живёт в коде и флагом не
регулируется; выключенный `WB_DBS_AUTO_RECEIVE` просто распространяет это поведение на
все заказы.

С 21.08.2026 гейт уходит покупателю **только за закрытой доставкой** — и автоматом, и
кнопкой в консоли. Практическое следствие для `WB_DBS_AUTO_RECEIVE=false`: покупатель
получит свой код не в момент присылки кода доставки, а после того, как оператор закроет
заказ (своей кнопкой «Завершить» или в кабинете WB — тогда выдачу подхватит проход
`auto-gate` на следующем цикле после опроса статусов). Подробности —
[wb-dbs-delivery-plan.md](../wb-dbs-delivery-plan.md).

Оба флага не действуют на `isTest`-заказы — демо-сценарий работает в обход них, поэтому
зелёный демо-прогон **не доказывает**, что реальный заказ поедет. Проверять только на
реальной карточке или сверкой env.

После любого WB DBS release дождаться всех трёх сервисов и прогнать `smoke-site` +
`node scripts/smoke-corridor.mjs`.
Дополнительные acceptance-гейты: anonymous `401` новых API, свежий `wb-dbs-sync`
heartbeat, `wb-dbs-statuses`/chat cursors без error и synthetic `isTest` flow без WB writes.

> ⚠️ Миграция `20260712_identity_quote_foundation` должна быть применена **до** деплоя Web,
> содержащего `src/auth.ts` с `UserIdentity`: иначе VK-вход fail-closed, а `/api/pricing/quote`
> отдаёт `503`. Она additive: создаёт identity/ledger/policy/quote-таблицы, backfill-ит только
> legacy идентификаторы и opening-строки ненулевых бонусов; перед применением всё равно нужен
> обычный `migrate status` и backup/reconciliation из master plan.

> ⚠️ Миграция `20260713_canonical_web_order_foundation` должна идти до Web-кода нового
> checkout/webhook. Она additive для исторических заказов и добавляет `SITE/WEB`,
> `PaymentAttempt`, `OrderEvent`, `OutboxMessage`. После migration оставить
> `SITE_ACQUIRING_ENABLED=false`: включение требует отдельной staging test matrix,
> согласованных ККТ-параметров и всех launch-gates master plan.

### ⚠️ `NEXT_PUBLIC_*` — build-time (28.07.2026)

Эти переменные запекаются в клиентский бандл на сборке. Значения — в `scripts/release/plan.js`, новая переменная
добавляется туда и строкой `ARG` в `Dockerfile`; у сайта в Coolify они ни на что не влияют. Из этого следует:

1. **Менять их — значит пушить.** Рестарт контейнера ничего не изменит: в статике
   останется старое значение.
2. **Неверное значение не видно ни по health, ни по рестарту.** 28.07 в проде стоял чужой `NEXT_PUBLIC_VK_APP_ID` — вход через VK был сломан для всех, а
   смоук оставался зелёным, потому что проверял только наличие бандла VK ID.
   Разбор — [security.md](security.md) риск №34.

Теперь `smoke-corridor` сверяет `VK app id в сборке гейта` с ожидаемым
(`EXPECTED_VK_APP_ID`, по умолчанию `54539012`) — то есть проверяет значение, реально
уехавшее в прод, а не то, что записано в настройках.

### Боты показывали `running:unknown` — у них не было пробы живости (07.09.2026)

Coolify держал у `TG_bot` и `VK_bot` `health_check_enabled: false`, поэтому статус
обоих был `running:unknown`: панель не знала о них ничего, кроме того, что
контейнер запущен. Проверять было и нечем — все роуты моста закрыты
`VALIDATOR_KEY` и на GET без него отвечают 401/404, а для healthcheck это такой же
«нездоров», как мёртвый процесс.

Оба бота поднимают общий мост (`startBridgeServer`, порт 3000, `VALIDATOR_KEY`
задан у обоих), поэтому проба добавлена туда одна на двоих: `GET /healthz` → 200,
**до** проверки ключа. Она доказывает ровно одно — процесс жив и цикл событий
отвечает; что бот действительно разгребает очередь Telegram или VK, она не
доказывает и не притворяется.

**Порядок важен и нарушает обычное правило «конфиг до пуша»:** healthcheck в
Coolify включается ПОСЛЕ выкатки кода с `/healthz`. Включённая проба на старом
образе пометила бы контейнер нездоровым.

**И ещё две грабли, обе поймались на живом включении:**
- `PATCH health_check_enabled` меняет только запись приложения. У уже запущенного
  контейнера `Config.Healthcheck` остаётся пустым, статус висит `running:unknown`
  — проба попадает в контейнер **только при следующем деплое**.
- Coolify собирает команду сам: `curl … || wget … || exit 1`. В образах ботов
  (`node:22-bookworm-slim` + только `openssl ca-certificates`) **нет ни curl, ни
  wget** — проба падала бы всегда. В runner-стадию обоих Dockerfile добавлен
  `curl`; проверять новый healthcheck надо не по статусу в панели, а изнутри:
  `docker exec <ctr> sh -lc "curl -sf http://localhost:3000/healthz"`.

### Russian Trusted Root CA в Docker-образе (06.08.2026)

T-Bank (`securepay.tinkoff.ru`) перешёл на сертификаты, подписанные **Russian Trusted Root CA**
(Минцифры РФ). Этот CA отсутствует в стандартном Debian CA bundle (`ca-certificates`),
поэтому Node.js `fetch` и системный `curl` внутри контейнера не могут установить TLS-соединение
с API платёжного шлюза.

Сертификаты (Root + Sub CA) лежат в `certs/russian-trusted-ca.pem` и устанавливаются в
runner-стадии `Dockerfile`:

```dockerfile
COPY certs/russian-trusted-ca.pem /usr/local/share/ca-certificates/russian-trusted-ca.crt
RUN update-ca-certificates
```

Дополнительно установлен `NODE_EXTRA_CA_CERTS` для Node.js `fetch` (undici). Если T-Bank
вернётся на глобальный CA — сертификат можно убрать, лишних side-effect от его присутствия нет.

Root CA действует до 2032-02-27, Sub CA — до 2029-07-19.

**09.08.2026:** тот же CA обязателен в `bots/tg/Dockerfile`. TG — единственный
`GetState/Cancel` reconciliation worker; без `NODE_EXTRA_CA_CERTS` он находил stale
платежи, но оставлял их fail-closed с `fetch failed`. COPY/update-ca обязаны находиться
именно в финальной `runner` stage; Docker-контракт проверяет этот участок, а не только
наличие имени сертификата в файле.

### Обязательный release-чеклист

1. `npm run lint` — с 26.07 это работающий гейт: 0 error, а рост числа warning
   ограничен `--max-warnings` (текущий потолок зафиксирован в скрипте).
2. `npx tsc --noEmit`
3. `npm run bots:tsc` — **новое**: до 26.07 код ботов вообще не проверялся типами.
4. `npm test` и `npm run test:bots`
5. `npm run build`
6. Миграции: аддитивные — **до** деплоя, разрушительные (`DROP TABLE`) — **после**.
7. Пуш одной волной; `scripts/deploy-web.sh` ждёт GitHub и сервер и гоняет `smoke-site` и `smoke-corridor`.

Одной командой шаги 1–4: `npm run gates`. То же самое GitHub проверяет ещё раз до выкатки.

Read-only smoke основной витрины:

```bash
npm run smoke:site                                      # production: 200 или штатный 503 root
npm run smoke:site -- --base=http://127.0.0.1:3000 --expect-public
npm run smoke:site -- --expect-maintenance
```

### Release email lifecycle (18.07.2026)

Migration `20260718_email_account_lifecycle` аддитивная, но новый Web обращается к новым
колонкам/таблицам. Порядок не менять:

1. fresh backup и checksum;
2. `npx prisma migrate status` и ручная сверка SQL;
3. `npx prisma migrate deploy`;
4. только затем push/deploy Web;
5. smoke `/login`, `/register`, `/forgot-password`, `/email/verified?status=invalid`, ЛК;
6. без SMTP проверить fail-closed copy; после SMTP — живые verify/reset и отзыв старой сессии.

Переменные SMTP и DNS acceptance описаны в `docs/email-setup.md`. Отсутствие SMTP не должно
ронять Web, но означает, что email recovery нельзя объявлять запущенным. Первый релиз
намеренно завершит legacy JWT без `sessionVersion`: это одноразовый безопасный logout для
старых web-сессий.

Он не пишет в БД: проверяет health и security headers, 404, robots/sitemap, SITE guide,
OpenGraph и корректный maintenance-ответ.

Dockerfile ботов копируют `bots/shared` целиком и все `*.ts` верхнего уровня своей папки (TG — ещё
`bots/tg/admin`). Файл из новой подпапки в образ сам не попадёт: tsx ищет импорты только при запуске. Поймает это
проба образа на GitHub, до прода не дойдёт.

**Что происходит при обновлении бота** ([как устроено](../blocks/platform.md)). TG-бот: старый контейнер
заканчивает начатое и выходит, потом стартует новый — несколько секунд без бота, сообщения Telegram отдаст
новому. ВК-бот: контейнеры живут внахлёст, слушает один. Фоновые задачи TG-бота идут в процессе рядом с ним и
останавливаются вместе с ним, расписание — в базе. Отдельно ничего не выкатывать.

| Переменная | Где | Зачем |
|---|---|---|
| `JOBS_IN_BOT` | TG-бот, по умолчанию пусто | `true` — фоновые задачи в самом боте, без отдельного процесса |
| `WORKER_DB_POOL_MAX`, `DB_POOL_MAX` | боты, по умолчанию 5 и 3 | соединений с базой у процесса задач и у бота |

Оба bot-образа копируют собственные `package-lock.json` и устанавливают зависимости через
`npm ci`; обновление bot `package.json` без соответствующего lockfile должно ломать сборку,
а не тихо собирать другой transitive graph.

## Env-переменные (имена, без значений)

Добавлены 14.11.2026 (коды активации, `docs/roblox-codes-site.md`):

| Переменная | Где | Зачем |
|---|---|---|
| `ACTIVATION_CODE_ENCRYPTION_KEY` | Web (и машина, где запускают `scripts/codes-import.ts`) | 32 байта (base64 или 64 hex) — шифрование склада кодов; без неё продажа закрыта |
| `CODES_SALES_ENABLED` | Web | `true` открывает продажу кодов (поверх `SITE_ACQUIRING_ENABLED`); по умолчанию закрыто |
| `TINKOFF_API_BASE` | только локальные тесты | подставной банк; в проде НЕ задавать |

Добавлены 26.07.2026 (ultra-review):

| Переменная | Где | Зачем |
|---|---|---|
| `TWA_LINK_SECRET` | Web + TG-бот (значения обязаны совпадать) | подпись токена запуска TWA в web_app-ссылке; без неё запасной вход отключён и админка открывается только там, где Telegram отдаёт `initData` (U1) |
| `TRUSTED_PROXY_MODE` | Web | `direct` (по умолчанию и в проде) или `cloudflare` — как определять IP клиента для лимитов (U2) |
| `CLOUDFLARE_IP_RANGES` | Web, опционально | переопределение списка CIDR Cloudflare для режима `cloudflare` |

Удалены как мёртвые: `BOT_API_TOKEN`, `INTERNAL_WEBHOOK_SECRET`, `LOCAL_BOT_URL` —
обслуживавшие их роуты удалены вместе с legacy-слоем магазина (U13); в рабочем окружении
их и не было, поэтому роуты всегда отвечали 401.

**Web:** `DATABASE_URL`, `AUTH_SECRET` (или `NEXTAUTH_SECRET`), `NEXTAUTH_URL`,
`NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_VK_APP_ID`, `TG_TOKEN`, `TG_CHAT_ID`, `ADMIN_IDS`,
`ADMIN_BREAKGLASS_EMAILS` (опц., запасной вход владельца — см. ниже),
`ADMIN_SECRET`, `WB_API_TOKEN`, `MAINTENANCE_MODE` (опц., см. ниже), `SITE_UNLOCK_SECRET`
(опц., байпас техработ), `NEXT_PUBLIC_VK_AUTH_ENABLED` (опц.; fail-closed, VK ID виден
только при точном `true` после живого acceptance), `NEXT_PUBLIC_VK_COMMUNITY_SUBSCRIBE`
(опц., build-time; `1` — окно подписки на сообщество после VK-входа, только
после включения доступа «Сообщества» в кабинете VK ID); B2B «Антон»:
`ANTON_GOOGLE_SHEETS_SPREADSHEET_ID`,
`GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON`, `GOOGLE_SHEETS_PROTECTED_EDITORS` (email владельца
таблицы для защиты выполненных строк, Этап 5.8). SITE-эквайринг (по умолчанию выключен):
`SITE_ACQUIRING_ENABLED`, `SITE_ACQUIRING_MODE`, `SITE_ACQUIRING_ALLOWLIST_USER_IDS`,
`SITE_ACQUIRING_ROLLOUT_PERCENT`, `TINKOFF_TERMINAL_KEY`, `TINKOFF_SECRET_KEY`, `TINKOFF_TAXATION`,
`TINKOFF_ITEM_TAX`, `TINKOFF_PAYMENT_METHOD`, `TINKOFF_PAYMENT_OBJECT`; временная диагностика
поддержки — `TBANK_DIAGNOSTIC_JSON_LOGS` (включается только exact `true` на один controlled
E2E и сразу выключается). Классификаторы чека не имеют default: их значения подтверждают
бухгалтер/ККТ-оператор. Legacy automation:
`LOCAL_BOT_URL`, `INTERNAL_WEBHOOK_SECRET`, `BOT_API_TOKEN`.

Checkout читает per-session runtime-состояние эквайринга из `GET /api/acquiring/status`.
Master flag разрешает только exact `true`; mode принимает только `off`, `allowlist`,
`percentage`, `on` и fail-closed в `off`. При любом ответе кроме `{ enabled: true }` UI не
активирует платёжный CTA; серверный `POST /api/orders/create` независимо повторяет auth и
eligibility. Allowlist — comma-separated internal `User.id`; percentage — целое `0..100`.
Сначала задаётся mode/allowlist при master `false`, затем один последовательный deploy;
master включается отдельным изменением только перед allowlist E2E.

При `TBANK_DIAGNOSTIC_JSON_LOGS=true` канонический `Init` пишет в stderr одну JSON-строку;
email, provider Token, PaymentURL и bearer query `token` в ней маскируются. Флаг всё равно
разрешён только на controlled E2E. Запись `event=tbank.init.exchange` сохраняет URL, headers,
структуру request и HTTP response без чувствительных значений. После controlled E2E
переменную удалить/переключить в `false` и перезапустить Web.

`BOOTSTRAP_ADMIN_EMAIL` + `BOOTSTRAP_ADMIN_PASSWORD` — опциональная **одноразовая** пара
только для `prisma db seed` на новом окружении. Обе задаются вместе, пароль — от 16 символов,
после первого входа меняется. Без пары seed не создаёт admin; значения нельзя добавлять в
`.env.example`, docs или commit.

`SEED_DEMO_CONTENT=true` разрешён только локально: он добавляет непроверенные демонстрационные
отзывы. В production его не задавать — реальные отзывы приходят только из проверяемого
операционного потока.

**TG-бот:** `DATABASE_URL`, `TG_TOKEN`, `TG_CHANNEL_ID` (опц., гейт подписки), `ADMIN_IDS`,
`NEXT_PUBLIC_APP_URL` (или server-only `WEB_BASE_URL`) для callback bot-assisted web-login,
`VALIDATOR_SOURCE_URL`, `VALIDATOR_KEY`, оплата хостинга РФ (`VDSINA_API_TOKEN`, `VDSINA_ALERT_DAYS` —
`bots/shared/hosting-billing.ts`). `HETZNER_API_TOKEN`, `VDSINA_EMAIL/PASSWORD/LOW_BALANCE/MONTHLY_COST`
больше не читаются (с 13.12.2026) — из Coolify можно убрать.
Для payment reconciliation worker обязательны те же `TINKOFF_TERMINAL_KEY` и
`TINKOFF_SECRET_KEY`, что у Web; без них sweep fail-closed и не меняет заказ/льготы.

**VK-бот:** `DATABASE_URL`, `VK_TOKEN`, `VK_GROUP_ID`, `ADMIN_IDS`, `VALIDATOR_SOURCE_URL`,
`VALIDATOR_KEY`, `TG_TOKEN` (уведомления менеджерам идут через Telegram).

**`VALIDATOR_SOURCE_URL` обязателен и для Web.** С 28.08.2026 через мост идёт весь
Roblox-трафик, а не только проверка одного пасса: без него поиск по нику на сайте
выбирает бюджет ретраев впустую и отвечает «пользователь не найден». Мост живёт в TG-боте, а
сервисы обновляются в одну минуту без порядка: новый эндпоинт моста выкатывать на волну раньше,
чем в него начнут ходить сайт и ВК.

`ADMIN_IDS` должен быть одинаково задан в Web и TG-контейнере: Web рассылает всем
администраторам подтверждения ручных TWA-выкупов, TG — ручных покупок и auto-worker.
Значение — список Telegram ID через запятую; cookie и токены в эти уведомления не входят.

TG-сервис также является единственным payment outbox/reconciliation worker. После deploy в логах обязательна
строка `[PaymentOutbox] Worker started`; `DATABASE_URL`, `TG_TOKEN` и `ADMIN_IDS` нужны ему для
claim/delivery/dead-letter alerts, а T‑Bank credentials — для `GetState`/`Cancel`. Не запускай второй polling TG instance без отдельной проверки
atomic claim и Telegram polling topology.

Миграция `20260728_wave2_launch_readiness` применена к production 28.07 после проверенного
custom-format backup. С неё TG-worker пишет `ServiceHeartbeat` до и после
каждого outbox batch. Основной **независимый** watchdog запускается в VK-контейнере
(`VK_WORKER_WATCHDOG_ENABLED=true`). Сначала он отправляет тревогу через SG Telegram bridge;
если Telegram не подтвердил доставку, вызывает защищённый `POST /api/internal/worker-alert`
на Web. Web отправляет email только подтверждённым владельцам, чья TG-identity входит в
`ADMIN_IDS`; endpoint сверяет `VALIDATOR_KEY` constant-time, адреса и ключ не логирует.
Web-вариант через `src/instrumentation.ts` остаётся fallback, но в RF production должен быть
`WORKER_WATCHDOG_ENABLED=false`: controlled drill показал `fetch failed` до Telegram при
корректном stale detection. `/api/health/workers` возвращает 200 только при heartbeat моложе
5 минут и отсутствии `PENDING` старше 10 минут. Его не подставлять вместо `/api/health` в
Docker liveness. Web и VK должны иметь одинаковый `VALIDATOR_KEY`; VK и TG — одинаковые
`TG_TOKEN`, `ADMIN_IDS`, `VALIDATOR_SOURCE_URL`, `VALIDATOR_KEY`. Для email fallback в Web
должен быть настроен SMTP, а хотя бы у одного администратора — подтверждённый email.
Production acceptance 28.07: controlled stop заморозил heartbeat, после пяти минут VK
перевёл его в `STALE`, Web/SMTP подтвердил доставку и сохранил ненулевой `lastAlertAt`;
владелец подтвердил письмо скриншотом. После запуска TG heartbeat стал fresh, watchdog —
`HEALTHY`, recovery доставлен, просроченный backlog остался 0.

Hybrid checkout ботов требует отдельный `BOT_PAYMENT_API_SECRET` не короче 32 символов,
одинаковый на Web, TG и VK. TG/VK вызывают `WEB_BASE_URL/api/internal/bot-payments`; Web
единственный хранит `MANUAL_TRANSFER_BANK/RECIPIENT/PHONE/CONFIG_VERSION`. Значения
реквизитов запрещено выводить через Coolify API в лог/отчёт. После изменения secret нужно
перезапустить все три сервиса: несовпадение fail-closed даёт 401 и не потребляет intent.
Production smoke проверяет 401 без подписи и отсутствие реквизитов в публичных ответах;
живой create допускается только как неоплаченная сессия владельца и не включает списание.

Конфигурация ставится без копирования значений в терминальный вывод:

```bash
npm run rollout:bot-payments
```

Скрипт требует Coolify API URL/token и UUID Web/TG/VK, а также четыре
`MANUAL_TRANSFER_*` значения в окружении оператора. Он повторно использует уже установленный
Web secret либо генерирует новый, атомарными bulk-upsert синхронизирует Web/TG/VK, копирует
T‑Bank credentials только из Web в TG для reconciliation-worker и затем сравнивает значения
read-after-write. В stdout попадают только названия ключей и короткий fingerprint secret.
Явный `BOT_PAYMENT_API_SECRET` в окружении означает осознанную ротацию: все три сервиса нужно
после неё передеплоить вместе.

Поэтапное включение выполняется отдельными командами и с окном наблюдения между ними:

```bash
npm run rollout:site -- allowlist
npm run rollout:site -- 10 --confirm-real-money
npm run rollout:site -- 50 --confirm-real-money
npm run rollout:site -- on --confirm-real-money
```

Скрипт требует `COOLIFY_API_URL`, `COOLIFY_TOKEN`, `COOLIFY_WEB_APP_UUID`; проверяет
допустимый предыдущий этап, Web health, worker readiness и факт ротации T-Bank secret после
известного cutoff, обновляет env, инициирует deploy и сверяет публичный status. `off`
разрешён из любого состояния как аварийный rollback. Значения инфраструктуры хранятся
только в `HANDOFF.md`/env.
Три rollout-переменные обновляются одним `PATCH .../envs/bulk`: это upsert, совместимый с
production Coolify 4.0 beta, и он не создаёт дубли ключей при повторном запуске этапа.
После deploy скрипт ждёт `finished` именно у возвращённого `deployment_uuid`, а не принимает
старый ещё работающий healthy-контейнер за завершение новой сборки. Только потом проверяются
`running:healthy`, публичный acquiring status и worker readiness.
Если новый deployment завершается `failed/cancelled`, оркестратор до выхода автоматически
возвращает предыдущие master/mode/percentage в Coolify. Неудачный этап поэтому не может
«включиться позже» от случайного следующего redeploy.
После `finished` публичные status/readiness получают до 60 секунд на переключение proxy.
Если приёмка всё равно не проходит, env возвращаются и выполняется отслеживаемый
restart-only, поэтому откатывается не только конфигурация Coolify, но и runtime-контейнер.

Исключение `--accept-existing-secret-risk` разрешено только после явного решения владельца,
которому сообщён риск отсутствия ротации. Оно не изображает старый Password новым: скрипт
печатает `SECURITY EXCEPTION`, а факт принятия риска фиксируется в закрытом handoff. Обычный
запуск без флага по-прежнему fail-closed.

**Bridge:** `VALIDATOR_KEY`, `VALIDATOR_PORT`.
Launch publisher использует `VALIDATOR_SOURCE_URL` + `VALIDATOR_KEY` для Telegram, если они
заданы: прямой `api.telegram.org` из RF/operator transport может быть недоступен. Публикация
считается успешной только после `ok` bridge и ответа VK API.

## Миграция, которая удаляет

Обычная миграция добавляет, и её применяют **до** пуша. Удаляющая (колонка, таблица, значение
списка) — наоборот, **после**: Prisma перечисляет в запросе все колонки модели, и работающая старая
версия упадёт на первом же чтении таблицы без колонки.

1. Код без этих полей и таблиц — в прод, дождаться всех трёх сервисов.
2. Убедиться, что удаляемое пусто. Миграция проверяет это сама и останавливается, если нет.
3. `prisma migrate deploy`. Файл миграции может лежать в коммите из шага 1: контейнеры миграции не
   применяют.

Лишние индексы на живой таблице снимают `DROP INDEX CONCURRENTLY IF EXISTS` по одному, глядя на время
запросов в `pg_stat_statements`; в миграции остаётся `DROP INDEX IF EXISTS`.

## Проверка живости ботов из админки

**Health в TWA/боте:** `TG_BOT_HEALTH_URL`, `VK_BOT_HEALTH_URL` — **обязательны** для
health-виджета: с 2026-07-03 захардкоженных IP-фолбэков нет (репо публичный, см.
[security.md](security.md), риск #4). Без env сервис показывается как «нет данных»
(ok:false). Значения — в `HANDOFF.md`.

## Режим техработ (скрытие витрины)

`src/proxy.ts` (Next 16 Proxy, бывший middleware) гейтит **только витринные страницы**
Web-контейнера: `/`, `/faq`, `/reviews`, `/checkout`, `/dashboard`, `/login`, `/register`,
`/payment`, `/legal`, `/privacy`, `/guarantees`, `/admin`. Коридор `/guide`, `/twa`, все `/api/*` и
статика **не затрагиваются** — боты, коридор и TWA работают в любом режиме. Внутри `/guide`
режим `source=site` открыт и показывает общий Navbar; `source=wb` остаётся закрытым WB-гейтом.

> SEO-роуты `/robots.txt`, `/sitemap.xml`, `/opengraph-image` (добавлены 2026-07-08) —
> НЕ в matcher, доступны всегда (это безопасно: витрину крауллер всё равно получает как 503).
> `/privacy` с 2026-07-08 — 308-редирект на `/legal/policy` (единая политика; старая
> VK-only копия удалена), внешние ссылки на `/privacy` продолжают работать.

- **Включить:** на Web в Coolify выставить `MAINTENANCE_MODE=on` (значение ровно `on`; всё
  прочее = выключено) и `SITE_UNLOCK_SECRET=<секрет>`, затем **Restart** (env читается при
  создании контейнера). Выключить — `MAINTENANCE_MODE=off` (или удалить) + Restart.
- Посетители получают rewrite на `/maintenance` (route handler `src/app/api/../maintenance`,
  сам отдаёт HTTP 503 + `Retry-After`; кастомный статус у `rewrite()` в проде игнорируется).
- **Байпас владельца** (два способа):
  1. NextAuth-сессия с `role: ADMIN`;
  2. открыть любую страницу с `?unlock=<SITE_UNLOCK_SECRET>` → ставится подписанная
     HMAC-cookie `site_unlock` (30 дней), редирект на чистый URL — дальше браузер ходит
     свободно. Без env `SITE_UNLOCK_SECRET` этот способ выключен.

> ⚠️ **Healthcheck обязан бить в негейтируемый путь.** Docker healthcheck Web-контейнера
> ходит в `/api/health` (ungated), **не** в `/`. Если healthcheck бьёт в `/`, то при
> `MAINTENANCE_MODE=on` он получает 503 → Docker метит контейнер `unhealthy` → Traefik
> выкидывает **весь** Web из ротации (включая `/twa` и `/api`), сайт падает целиком. Это
> ровно то, что случилось при первом включении 2026-07-03; фикс — `/api/health` в `Dockerfile`.

> **Управление через Coolify API:** base URL, token и UUID Web хранятся только в локальном
> `HANDOFF.md`. Env меняется через application env endpoint, затем нужен Restart без
> пересборки (env читается при создании контейнера).
> Поле `is_build_time` API отклоняет — не передавать. После Restart проверить:
> `docker exec robloxbank-web printenv MAINTENANCE_MODE` и `docker inspect … Health.Status`.

## Запасной путь: сборка на сервере

Нужен, только если GitHub или его реестр недоступны надолго, а выкатить надо сейчас. Работающие контейнеры от них не
зависят: сбой GitHub прод не трогает, он лишь откладывает выкатку.

У приложения в Coolify вернуть три поля и нажать Deploy (через API — `PATCH /api/v1/applications/{uuid}` с `git_branch`,
`dockerfile_location`, `watch_paths`, затем `POST /api/v1/deploy?uuid=…`):

| Сервис | Ветка | Dockerfile | Watch paths |
|---|---|---|---|
| Web | `main` | `/Dockerfile` | `src/**`, `public/**`, `prisma/**`, `bots/shared/**`, `next.config.ts`, `package.json`, `package-lock.json`, `postcss.config.mjs`, `tsconfig.json`, `Dockerfile` |
| TG-бот | `main` | `/bots/tg/Dockerfile` | `bots/tg/**`, `bots/shared/**`, `prisma/**`, `package.json`, `package-lock.json` |
| ВК-бот | `main` | `/bots/vk/Dockerfile` | `bots/vk/**`, `bots/shared/**`, `prisma/**`, `package.json`, `package-lock.json` |

GitHub вернулся — поставить обратно значения из таблицы «Сервисы».

Такая сборка идёт 10–20 минут на двух ядрах и 4 ГБ, рядом с живым сайтом. Упавшая прод не трогает: старый контейнер
работает дальше. Что уже ломалось:

- **Две сборки разом.** `exit 255` на `npm ci` или `Running TypeScript` без ошибки компиляции, `lease does not exist` из кэша
  BuildKit. Поэтому `Concurrent Builds = 1` (Servers → localhost → Advanced), и Deploy руками поверх webhook не нажимать.
- **Память.** Обрыв сразу после `Creating an optimized production build`, в `journalctl` хоста — `oom`. Помогает повтор.
- **Docker Hub.** Шаг `load metadata` без движения дольше пяти минут: `docker pull node:22-bookworm-slim` на хосте, зависший
  деплой отменить. Строку `# syntax=docker/dockerfile` в Dockerfile не возвращать, она тянула оттуда разборщик.
- **Чистка Docker** на хосте сайта — раз в сутки (`0 4 * * *`). Ежечасная стирала кэш, и каждая сборка шла с нуля.

## Сеть и доступность из РФ (2026-07-04)

- **DNS:** `robloxbank.ru` — **прямой A** на RF-хост (точный IP только в `HANDOFF.md`,
  grey-cloud; NS всё ещё
  Cloudflare). Раньше запись была proxied и трафик шёл через `cloudflared`-туннель — но
  Cloudflare деградирован у российских розничных провайдеров (ТСПУ), сайт «работал только с
  VPN». Прямой A это чинит. **Переключение на прямой A делал владелец сам** (подтверждено
  06.07.2026) — инцидента доступа к Cloudflare не было, вопрос закрыт. `panel.robloxbank.ru`
  остаётся proxied (CF). Контейнер `cloudflared-new` на RF осиротел для трафика сайта
  (последняя активность туннеля 03.07) — оставлен работать для panel; трогать не нужно.
  Цепочка сейчас: клиент → Traefik (`coolify-proxy`, Let's Encrypt) → контейнер Web.
  ⚠️ Обратная сторона — IP источника публичен (docs/ops/security.md #7).
- **Внешние скрипты self-hosted** (`public/vendor/`): `telegram-web-app.js` и
  `vkid-sdk-<ver>.js` отдаются со своего домена, а не с telegram.org / unpkg.com (оба за
  Cloudflare → без VPN у RU-юзеров не грузились). SDK больше не грузятся на каждой витринной
  странице: Telegram подключён только в `src/app/twa/layout.tsx`, VK ID — в
  `VKAuthButton`. Это устраняет побочный effect/hydration mismatch обычной витрины. При
  апдейте Bot API / VK ID SDK обновлять файл в `public/vendor/` и версию в пути.
- Мониторить доступность из РФ можно через check-host.net API (ru-ноды) — датацентровые ноды
  ≠ розничные провайдеры с ТСПУ, для реальной картины просить клиентов проверить без VPN.

## Хосты и что где живёт (13.12.2026)

| Хост | Что на нём |
|---|---|
| **RF** (VDSina, Coolify-панель, 4 ГБ + своп 4 ГБ) | Web, VK_bot; копия бэкапов базы ([database](database.md#бэкапы)) |
| **AMS** (Амстердам) | Postgres 17 (прод-база), TG_bot_AMS — TG-бот (polling, все кроны, воркеры WB и автовыкупа) **и мост** `bots/shared/bridge.ts` на `:3000`; ежечасные дампы базы |

SG и HK выведены (27.10 и 26.11.2026), Neon — с 26.11.2026 не используется; история — в
[архиве](../archive/deploy-history-2026.md). Оплату RF сторожит увед VDSina
(`bots/shared/hosting-billing.ts`). Адреса — только в `HANDOFF.md` и в env. `VALIDATOR_SOURCE_URL`
(адрес моста) стоит у Web и обоих ботов.

## Заметки

- `ADMIN_IDS` — **единственный список админов** (TG user IDs). С этапа A1 (28.07.2026) из
  него выводится и доступ в веб-админку `/admin`, а не только рассылка карточек и вход в TWA.
  Роль вычисляется на каждом запросе, поэтому снятие ID действует сразу после рестарта Web —
  правки в БД не нужны и не помогут.
- `ADMIN_BREAKGLASS_EMAILS` — запасной вход владельца, если Telegram недоступен: адреса через
  запятую. Работает **только вместе** с `role = "ADMIN"` у той же записи в БД; нужны оба
  условия. ⚠️ Если переменная не задана, а у админа нет проверенной TG-личности из
  `ADMIN_IDS`, он в `/admin` не попадёт — задавать **до** деплоя A1.
- `TG_CHAT_ID` — для уведомлений из `src/auth.ts` (Next.js, не боты).
  В `bots/shared/admin.ts`: `ADMIN_IDS ?? TG_CHAT_ID`.
- Ротация TG-токена: обновить `TG_TOKEN` и на Web, и на TG-боте, **и на VK-боте**
  (VK шлёт TG-уведомления).

## Локально

```bash
npm install
npm run dev            # сайт
npm run bot:tg         # TG-бот
npm run bot:vk         # VK-бот
npm run dev:reset-test # сброс тестового кода
```
