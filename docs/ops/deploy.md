# Деплой

> Секреты, IP-адреса серверов, Coolify-панель и UUID сервисов — в локальном `HANDOFF.md`
> (в `.gitignore`, не в публичном репо).

## 🐢 27.11.2026: почему RF собирал долго — разбор

Сборки Web выросли с 5–9 мин (20–21.11) до 20–30 мин; одна висела почти сутки (1991, 25.11).
Две причины, обе не в коде приложения:

1. **Строка `# syntax=docker/dockerfile:1.7`** заставляла каждую сборку тянуть образ-разборщик
   с Docker Hub. С RF это то и дело висло ровно ~1030 с (сборки 1980, 1987, 2023 — каждая +17 мин,
   потом проходила). Строка убрана из `Dockerfile`, `bots/tg/Dockerfile`, `bots/vk/Dockerfile`:
   встроенный разборщик BuildKit v0.29 умеет `RUN --mount=type=cache` и `COPY --chown`.
2. **Coolify чистит Docker на RF КАЖДЫЙ ЧАС принудительно** (сервер `localhost`:
   `docker_cleanup_frequency = 0 * * * *`, force). Кэш сборки (32 КБ после чистки), npm-кэш
   `/root/.npm` и базовый образ `node:22-bookworm-slim` стираются — каждая сборка заново
   качает apt-пакеты и все npm-зависимости. На AMS чистка раз в сутки. Диск RF занят на 23 %.
   С 27.11.2026 на RF `0 4 * * *` (раз в сутки ночью, как на AMS) — Coolify → Servers →
   localhost → Docker Cleanup. Не возвращать ежечасную: она и делала каждую сборку «холодной».

Остальное в норме: 2 vCPU / 4 ГБ, OOM нет, swap 0,5 ГБ, CPU во время сборки ~35 %, сеть до
npm/GitHub/Docker Hub 0,3–0,5 с. Занятость памяти: Coolify-стек ~0,7 ГБ, Web 250 МБ, VK 260 МБ.

## 🧹 11.11.2026: Guide-контейнер удалён из кода

`Dockerfile.guide`, `next.config.guide.ts`, `docker-compose.yml` (эксперимент мая) и
`scripts/deploy-web-and-guide.sh` удалены. Деплой Web вручную — `scripts/deploy-web.sh`
(ждёт webhook, `--force-web` — только если он проверенно не пришёл; потом смоук). Смоук
коридора принимает чанки гейта с обычного `/_next/`. Заголовок `X-RobloxBank-Guide-Release`
оставлен как метка версии гейта (его читает сторож `drift-watch` на RF-хосте). Приложение
`RobloxBank-Guide` в Coolify остановлено — удалить в панели. Всё ниже про отдельный Guide —
история.

## 🧭 02.11.2026: Guide выведен, `/guide` отдаёт Web; Prisma собирается без сети

**Почему.** Алерт «Guide отстал от Web» приходил месяцами. Причин две, обе в сборке, а не в коде:

1. **Prisma качала движок при каждой сборке.** `prisma generate` и postinstall `@prisma/engines`
   скачивают schema-engine с `binaries.prisma.sh`, хотя для генерации клиента он не нужен
   (Prisma 7 строит запросы wasm-компилятором из самого пакета). С RF-хоста эта загрузка то
   проходит, то **висит без тайм-аута**. 01.11 так встали сборки Guide (`npm ci`, 10+ минут без
   строки лога) и VK-бота (`prisma generate`, 6 минут → exit 255). Проверено локально: с
   недоступным зеркалом `prisma generate` падает на `schema-engine.gz.sha256`.
2. **Guide — вторая тяжёлая сборка того же кода** на том же хосте, без webhook. Сторож
   (`drift-watch.sh`) ставил её сам, она висла на п. 1, через час сторож звал человека.

**Что сделано.**
- Во всех четырёх Dockerfile (Web, Guide, TG, VK) на этапах сборки
  `PRISMA_SCHEMA_ENGINE_BINARY=/bin/true` + `PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1`: путь к
  движку задан — качать нечего, генерация за секунду и без сети. В рабочий контейнер переменная
  не попадает: миграции там не запускаются (их гоняют с ноутбука), а фальшивый движок превратил
  бы `prisma migrate` в тихий «успех».
- **Guide остановлен в Coolify** (не удалён — откат кнопкой Start). Его роутеры Traefik
  (`guide-app` `/guide?source=wb`, `guide-assets` `/_next-guide`, `guide-api` `/api/wb-code`,
  `/api/wb-link`) исчезают вместе с контейнером, и всё это берёт роутер Web (`main-web`, весь
  хост). Web и так собирает страницу `/guide` и эти API целиком — та же самая страница.
- `drift-watch.sh` правки не требует: отпечаток релиза берётся с одного Web, а
  `data-served-by="RobloxBank-Guide-v2"` зашит в саму страницу — сторож видит «ok» и молчит.

**Что меняется в выкатке:** шаг «Guide после Web» больше не нужен — правки страницы
инструкции (`src/app/guide/**`, `src/app/api/wb-*`) доезжают с Web. `Dockerfile.guide`,
`next.config.guide.ts` и `deploy-web-and-guide.sh --guide-only` оставлены для отката.
Ниже — история, когда Guide был отдельным.

## Модель деплоя

Каждый сервис — отдельный Docker-контейнер в Coolify:

| Сервис | Что это | Dockerfile |
|--------|---------|-----------|
| Web | Next.js: сайт, все `/api/*`, TWA | `Dockerfile` |
| Guide | билд только гейта `/guide?source=wb` | `Dockerfile.guide` + `next.config.guide.ts` |
| TG-бот | Telegraf-процесс | `bots/tg` |
| VK-бот | vk-io-процесс | `bots/vk` |
| Bridge | HTTP-прокси к Roblox/Telegram | `bots/shared/bridge.ts` |

### Что будит какую сборку (watch paths, 13.12.2026)

| Сервис | Пути |
|---|---|
| Web | `src/**`, `public/**`, `prisma/**`, `bots/shared/**`, конфиги сборки (`next.config.ts`, `package*.json`, `postcss.config.mjs`, `tailwind.config.ts`, `tsconfig.json`, `Dockerfile`) |
| TG-бот | `bots/tg/**`, `bots/shared/**`, `prisma/**`, `package*.json` |
| VK-бот | `bots/vk/**`, `bots/shared/**`, `prisma/**`, `package*.json` |

`bots/shared/**` у Web — с 13.12.2026 (решение владельца): сайт берёт оттуда около 40 модулей, и
правка только в `bots/shared` до сайта раньше не доезжала. Цена — такая правка собирает Web вместе
с ботами (на RF рядом со сборкой VK). Сверить: `GET /api/v1/applications/{uuid}` → `watch_paths`.

### Guide собирается из урезанного `src/app`

`Dockerfile.guide` вырезает перед сборкой `src/app/admin`, `src/app/api/admin` и ещё
полтора десятка маршрутов. Всё, что осталось в `src/app` (например `/api/twa/*`), Next
компилирует целиком — и импорт вырезанного пути роняет Guide на «Module not found».
30–31.10.2026 так упали восемь выкаток Guide подряд: `/api/twa/{buyers,risks}`
реэкспортировали `@/app/api/admin/...`. Общие обработчики для `/api/admin/*` и
`/api/twa/*` кладём в `src/lib/*-route.ts` (как `wb-delivery-route.ts`,
`admin-risks-route.ts`), а не в папку admin. Инвариант —
`src/__tests__/guide-pruned-imports.test.ts`.

## Как деплоить

Coolify настроен на **автодеплой по push в `main`** (GitHub webhook). Достаточно:

```bash
git push origin main
```

Ручной re-deploy / статус — через Coolify UI или API (детали и токен — в `HANDOFF.md`).
Вручную вызывать API деплоя, вставлять записи в БД и т.п. **не нужно**.

> ⚠️ **Не запускать ручной force-deploy сразу после `git push`.** Webhook уже стартовал
> сборки Web, TG и VK: ручной `POST /api/v1/deploy?...&force=true` для любого из них
> создаёт **вторую параллельную сборку того же сервиса**, и на RF-хосте (2 vCPU / 4 GB)
> лишняя сборка может упасть на шаге
> `Running TypeScript ...` с `exit 255` **без compile-ошибки**. Так упал деплой 17.07:
> webhook-сборка `709f8e82` (11:59:30 → 12:01:46) прошла, а ручная API-сборка того же
> коммита (11:59:54 → 12:05:21) — упала. Прод при этом не пострадал: упавшая сборка не
> заменяет работающий контейнер, но в истории остаётся пугающий `failed`.
>
> Правило: после push **ждать webhook-сборку** (`GET /api/v1/deployments` — очередь пуста
> и статус `finished`), ручной deploy — только для Guide или когда webhook не сработал.
> Диагностика записи деплоя: поля `is_webhook` / `is_api` / `force_rebuild` в
> `GET /api/v1/deployments/<deployment_uuid>` показывают, кто именно её запустил.
>
> Перед выводом «деплой упал» сверять **что реально запущено**, а не только статус записи:
> `docker ps` на RF показывает тег образа с полным SHA
> (`z10ws7m1q45h281zwedmhei4:<sha>`), а `last-modified` отданных `/_next/static/chunks/*.css`
> — время сборки.

**29.07.2026 защита автоматизирована:** `deploy-web-and-guide.sh` по умолчанию больше не
делает POST для Web. Он находит webhook-запись точного `git rev-parse HEAD`, ждёт именно её
`finished`, затем запускает Guide. Если Web или Guide уже `queued`/`in_progress`, существующий
deployment переиспользуется, второй не создаётся даже в режиме `--force-web`. Если webhook
не появился за 120 секунд, скрипт падает без мутации; аварийный ручной Web deploy требует
явного `--force-web`.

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

После любого WB DBS release дождаться webhook-сборок Web/TG/VK, затем последовательно
пересобрать Guide и прогнать `smoke-site` + `node scripts/smoke-corridor.mjs`. Даже если
файлы гейта не менялись явно, общий release fingerprint Web/Guide обязан совпасть.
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

### API коридора живёт на Guide, а не на Web (проверено 08.09.2026)

У Web в `watch_paths` стоит `src/**`, но следом — **`!src/app/api/wb-**`**: маршруты
коридора (`/api/wb-code`, `/api/wb-link`, …) обслуживает контейнер Guide. Практический
вывод, доказанный живым запросом: правка в `src/app/api/wb-link/route.ts` уехала в Web
(контейнер уже стоял на новом коммите), а прод продолжал отдавать СТАРЫЙ ответ — потому
что отвечал Guide. **Починка в `src/app/api/wb-*` доезжает до покупателя только со сборкой
Guide** (сама она придёт от drift-watch в течение 15 минут либо руками
`deploy-web-and-guide.sh --guide-only`).

Проверять после такой правки надо ответ прода, а не образ Web:
`curl -s -o /dev/null -w '%{redirect_url}' https://robloxbank.ru/api/wb-link`.

### Guide теперь выкатывается сам — руками его ставить не надо (06.09.2026)

С 03.09 `drift-watch.sh` не только жалуется, но и **лечит**: увидев разошедшиеся отпечатки
Web и Guide, он ставит деплой Guide через artisan. Крон на хосте стоит на `*/15`, поэтому
Guide догоняет Web в течение 15 минут после выкатки — сам.

Практическое следствие, проверенное 06.09: запускать `deploy-web-and-guide.sh --guide-only`
сразу после push **больше не нужно и вредно** — drift-watch уже поставил свою сборку, а
скрипт ставит вторую того же коммита (деплои 1446 + 1447, второй отменён руками). Порядок
теперь такой: push → дождаться webhook-сборок Web/ботов → **дождаться тика drift-watch** →
сверить отпечатки. Ручной `--guide-only` остаётся только для случая, когда тик прошёл, а
Guide не обновился.

Токен Coolify перевыпущен 06.09 (`31|…`, старый `30|…` отдавал 401 с начала сентября) —
`deploy-web-and-guide.sh` снова работает, но по причине выше нужен редко.

> ⚠️ **Алерты drift-watch не доходят вообще.** С 27.07 в логе **3046** строк
> `alert to <id> failed`: `curl: (28) Failed to connect to api.telegram.org` — RF-хост
> Telegram не видит (ровно то, из-за чего боты живут за SG-мостом), а скрипт ходит туда
> напрямую. Лечащая часть монитора работает, **сигнальная мертва шесть недель**: если
> самолечение не справится, об этом никто не узнает. Чинится отправкой через `/tg-proxy`
> на мосту. Не сделано.

> ⚠️ **Автодеплой НЕ покрывает Guide** — его деплоить вручную (Coolify UI/API) при
> изменениях в `src/app/guide/`, `src/app/layout.tsx`, `public/`, `VKAuthButton` и
> других файлах Guide-сборки. **Запускать ПОСЛЕ завершения Web-автодеплоя**: обе
> сборки идут на одном RF-сервере, параллельный запуск роняет Guide-билд без
> compile-ошибки (exit 255 после `npm ci` — так упала первая попытка 2026-07-06;
> ретрай после Web-сборки прошёл). 2026-07-09 после partner-миграций Guide был
> force-redeploy вручную, сборка завершилась успешно, TWA-партнёрский раздел проверен рабочим.
> После деплоя Web и/или Guide прогонять `node scripts/smoke-corridor.mjs` —
> проверяет гейт, чанки `/_next-guide`, vendor SDK, CSP-хосты VK (риск №16) и
> `/api/wb-code`; «страница 200» сама по себе ничего не гарантирует. С 16.07 обе сборки
> также отдают `X-RobloxBank-Guide-Release` — детерминированный fingerprint общих guide-
> исходников и assets. Smoke сравнивает SITE-ответ Web с WB-ответом Guide и падает, если
> контейнеры собраны из разных состояний. Это обнаружение рассинхрона, а не разрешение
> запускать две тяжёлые сборки параллельно: порядок Web → Guide остаётся обязательным.

### ⚠️ `NEXT_PUBLIC_*` — build-time и обязаны совпадать на Web и Guide (28.07.2026)

Эти переменные запекаются в клиентский бандл на сборке. Из этого следует:

1. **Менять их — значит пересобирать.** Рестарт контейнера ничего не изменит: в статике
   останется старое значение.
2. **Задавать надо на обоих сервисах.** Guide — отдельное приложение со своей сборкой; если
   значение разошлось, гейт и сайт будут вести себя по-разному при одинаковом фингерпринте.
3. **Неверное значение не видно ни по health, ни по рестарту.** 28.07 в проде на обоих
   сервисах стоял чужой `NEXT_PUBLIC_VK_APP_ID` — вход через VK был сломан для всех, а
   смоук оставался зелёным, потому что проверял только наличие бандла VK ID.
   Разбор — [security.md](security.md) риск №34.

Теперь `smoke-corridor` сверяет `VK app id в сборке гейта` с ожидаемым
(`EXPECTED_VK_APP_ID`, по умолчанию `54539012`) — то есть проверяет значение, реально
уехавшее в прод, а не то, что записано в панели.

### Смоук ждёт готовности Guide (28.07.2026)

Coolify отвечает `finished`, когда собрал и запустил контейнер, но Guide ещё несколько
секунд отдаёт страницу без чанков `/_next-guide`. Смоук, запускавшийся сразу следом, падал
ложными «чанки не найдены» и «нет VK ID»: 28.07 первый прогон дал `11/2`, повторный через
полминуты — чистые `31/31`.

Ложный красный после деплоя опаснее отсутствия проверки: к нему привыкают и перестают
читать. Теперь `deploy-web-and-guide.sh` перед смоуком ждёт, пока гейт реально начнёт
отдавать свои ассеты (до 150 с, шаг 5 с, плюс 3 с на прогрев воркеров). По таймауту смоук
запускается всё равно — его вердикт и будет ответом, скрипт не пропускает проверку молча.

Проверено на следующем же выкате: `31/31` с первого прогона.

### Web-сборка падает по памяти на RF-хосте (31.07.2026)

RF-хост — 3.9 ГБ RAM + 4 ГБ swap, и `next build` в контейнере в него не всегда влезает.
31.07 деплой Web упал сразу после `Creating an optimized production build`: BuildKit не
написал ошибки, Coolify показал только `DeploymentException`. Причина видна лишь в
системном журнале хоста:

```bash
ssh root@<RF> 'journalctl --since "-25 min" | grep -i oom'
# dockerd: failed to read oom_kill event ... span="[builder 7/7] RUN npm run build"
```

Такое уже было 13.07 (тогда упали Web и VK_bot на дисково-тяжёлых шагах). **Лечение —
повторный запуск того же деплоя**: 31.07 второй заход собрался штатно, смоук `32/0`.
Диск ни при чём (67 ГБ свободно) — проверять надо именно память. Прод при этом не
страдает: старый контейнер продолжает обслуживать трафик, пока новая сборка не удалась.

Если ретраи начнут падать подряд — поднимать swap или ограничивать heap сборки, а не
гонять деплой по кругу.

**27.10.2026 — корень найден: две сборки разом.** В Coolify у RF-хоста стояло
`Concurrent Builds = 2`, и правка `src/**` + `bots/shared/**` собирала Web и VK_bot
параллельно: Web падал на `npm ci` с `exit code 255` три волны подряд (24.10, 26.10, 27.10).
Теперь `Concurrent Builds = 1` (Servers → localhost → Advanced): сборки встают в очередь,
волна дольше на несколько минут, но без падений. На HK-хосте (одно приложение) значение не
важно.

### Автодеплой по push может не сработать молча (31.07.2026)

31.07 коммит уехал в `main` на GitHub, но Coolify не создал ни одной записи деплоя за
120 с — `deploy-web-and-guide.sh` корректно отказался форсить сам и вывел инструкцию.
Прежде чем запускать `--force-web`, обязательно убедиться, что деплоя действительно нет:

```bash
git ls-remote origin main                      # коммит долетел до GitHub
curl -sS -H "Authorization: Bearer $COOLIFY_TOKEN" "$COOLIFY_URL/api/v1/deployments"
# [] — активных/очередных деплоев нет, значит webhook не сработал
```

Репозиторий и ветка в Coolify при этом были настроены верно, то есть вопрос к доставке
webhook на стороне GitHub (Settings → Webhooks → Recent Deliveries). Причина не выяснена —
если повторится, смотреть журнал доставок.

**01.08.2026 повторилось дважды подряд** (коммиты `5c12c26` и `489d519`): `git ls-remote`
показывал коммит в `origin/main`, `GET /api/v1/deployments` возвращал `[]`, скрипт корректно
отказывался форсить сам. Оба раза выкат прошёл через `--force-web` после этой проверки,
сборки Web и Guide завершились с первого раза, смоук `32 / 0`. То есть это уже не разовый
сбой: пока webhook не починен, **штатный путь выката — сначала проверка `ls-remote` +
пустой список деплоев, потом `--force-web`**, а не ожидание автодеплоя.

### 🔴 Причина «молчащего webhook» найдена: watch-paths (07.09.2026)

Записи выше («автодеплой не сработал», `--force-web` как штатный путь) описывали
симптом. Причина — не доставка webhook, а **фильтр путей у самого приложения**.

Проверено через `GET /api/v1/applications/{uuid}` → поле `watch_paths`:

| Приложение | Что стоит | Что это значит |
|---|---|---|
| `RobloxBankWeb` | `src/**`, затем **`!src/app/guide/**`** и `!src/app/api/wb-**`, плюс `public/**`, `prisma/**`, конфиги | коммит, который трогает ТОЛЬКО инструкцию, Web не будит |
| `RobloxBank-Guide` | `src/app/guide/, src/app/api/wb-` + `next.config.guide.ts, Dockerfile.guide` — **через запятую в одну строку** | Coolify ждёт по глобу на строку, поэтому Guide не будит ничего |

Вместе: **guide-правка не поднимала ни Web, ни Guide.** Отсюда «webhook молчит»
после `dafe969`, `ad0bde7` и вечный `--force-web` после guide-коммитов.
Маскировало это то, что в коммите обычно оказывался ещё какой-нибудь файл под
`src/**` — тогда Web собирался «сам».

**Кто что отдаёт — перемерено 07.09 по `x-robloxbank-guide-release`** (отпечаток
Web и Guide различается, это надёжнее догадок о правиле Traefik):

| Адрес | Контейнер |
|---|---|
| `/` | Web |
| `/guide?source=site&amount=…` (покупка на сайте) | **Web** |
| `/guide?source=wb` | Guide |
| `/guide?source=wb&skip=1&code=…` (личная ссылка WB и ботов) | **Guide** |
| `/guide?source=wb&preview=1&…` | Guide |

То есть `Query(source, wb)` совпадает по НАЛИЧИЮ параметра, а не по точному
запросу: все ссылки с `source=wb` уходят в Guide. Прежняя запись в заметках
(«ссылки с `code`/`skip` уходят в Web») **неверна** — проверять надо отпечатком.

**Почему исключение у Web всё равно вредно.** Гейт с `source=wb` Web не отдаёт,
зато отдаёт `/guide?source=site` — экран проверки аккаунта в покупке на сайте, и
это тот же код под `src/app/guide/**`. С исключением правка инструкции не
поднимала Web, и покупка на сайте продолжала работать на старой сборке, пока в
коммит случайно не попадал другой файл. **07.09 исключение `!src/app/guide/**`
снято.** `!src/app/api/wb-**` оставлено: эти роуты обслуживает Guide.

**Guide намеренно остаётся без автодеплоя** — не «сломан», а так задумано: две
параллельные сборки на RF-хосте (3.9 ГБ) валят друг друга на `npm ci`. Его
поднимает `scripts/deploy-web-and-guide.sh --guide-only` после Web и лечит
`drift-watch`. Строку `watch_paths` у Guide не трогали: сейчас она не работает
по синтаксису, и это совпадает с намерением, но полагаться на опечатку нельзя —
начни Coolify её разбирать, Guide пойдёт собираться параллельно с Web.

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

### Один скрипт вместо ручного шага (26.07.2026, ultra-review U5)

Ручной шаг «не забудь Guide» регулярно забывался: 25.07 прод обслуживал точку входа с
Wildberries сборкой на несколько коммитов старше сайта, и видно это было только по смоуку.
Теперь есть:

```bash
scripts/deploy-web.sh              # ждём webhook Web → smoke (с 11.11; Guide-шаг удалён)
scripts/deploy-web.sh --force-web  # только если webhook проверенно не сработал
```

Скрипт читает `COOLIFY_URL`, `COOLIFY_TOKEN`, `COOLIFY_WEB_UUID`, `COOLIFY_GUIDE_UUID` из
окружения/локального `.env` (секретов в репозитории нет), по умолчанию присоединяется к
webhook-deploy Web текущего commit, соблюдает порядок Web → Guide и сам гоняет
`smoke-corridor` в конце. `--guide-only` нужен, если Web уже принят до запуска скрипта.

Для постоянного контроля — лёгкий режим смоука под cron раз в 15 минут:

```bash
node scripts/smoke-corridor.mjs --drift-only --alert
```

Он проверяет только страницу гейта и совпадение `X-RobloxBank-Guide-Release` у Web и Guide
(8 проверок вместо 30) и шлёт алерт админам в TG при расхождении.

### Guide чинится сам (03.09.2026)

Coolify по push в main поднимает Web и обоих ботов, а Guide — **нет**: у него намеренно нет
webhook, потому что две параллельные сборки на RF-хосте валят друг друга (резолв
`docker.io/docker/dockerfile:1.7`, инцидент 1396). Значит после каждой выкатки Web точка входа
с Wildberries остаётся на старом коде, пока человек не запустит `--guide-only`. За месяц это
дало **765 одинаковых алертов** в логе `drift-watch`: монитор превратился в шум, а гейт
неделями обслуживался чужим кодом.

`scripts/drift-watch.sh` теперь не только жалуется, но и лечит — с двумя ограничителями,
ради которых Guide и держали на ручном управлении:

- деплой ставится **только при пустой очереди Coolify** (`application_deployment_queues`);
  занятая очередь — это обычно как раз выкатка Web, и тогда монитор молча ждёт следующего
  тика, без алерта;
- повторно лечить не раньше `DRIFT_HEAL_COOLDOWN_SEC` (по умолчанию час) — **но только под
  тот же релиз Web**. Первый же боевой прогон (03.09, 11:15) показал, зачем эта оговорка: в
  10:15 монитор вылечил Guide сам, а через час приехал новый коммит — и пауза отказалась его
  лечить словами «прошлая выкатка не помогла», хотя та как раз помогла. Признак «не
  помогла» — это ТОТ ЖЕ отпечаток `X-RobloxBank-Guide-Release`, под который уже выкатывались;
  в файле состояния лежит `<время> <отпечаток>`.

**Алерты с RF-хоста доходят не всегда:** в логе регулярно `Failed to connect to
api.telegram.org` — лечение от этого не зависит (отправка best effort), но полагаться на
«мне не писали, значит всё хорошо» нельзя. Правда — в `/var/log/drift-watch.log`.

Токен Coolify для этого не нужен (он и просрочен): деплой ставится через `php artisan tinker`
внутри контейнера панели — тот же путь, которым деплоит её кнопка. UUID приложения ищется по
имени в `coolify-db`, поэтому в репозитории нет ни токенов, ни UUID.

Установка на хосте (крон переведён на 5 минут — раньше частота ничего не решала, потому что
проверка только жаловалась, а теперь она задаёт, сколько гейт живёт на чужом коде):

```
*/5 * * * * /root/drift-watch.sh >> /var/log/drift-watch.log 2>&1
```

Выключается одним env: `DRIFT_HEAL=0` — тогда скрипт ведёт себя как раньше.

### Обязательный release-чеклист

1. `npm run lint` — с 26.07 это работающий гейт: 0 error, а рост числа warning
   ограничен `--max-warnings` (текущий потолок зафиксирован в скрипте).
2. `npx tsc --noEmit`
3. `npm run bots:tsc` — **новое**: до 26.07 код ботов вообще не проверялся типами.
4. `npm test` и `npm run test:bots`
5. `npm run build`
6. Миграции: аддитивные — **до** деплоя, разрушительные (`DROP TABLE`) — **после**.
7. Деплой Web → Guide (скрипт выше), затем `node scripts/smoke-corridor.mjs` → ожидаем 30/30.

Одной командой шаги 1–5: `npm run gates`.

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

> ⚠️ **Dockerfile'ы ботов копируют исходники поимённо** (`COPY bots/tg/crons.ts …`), а не
> папкой. Новый `.ts`-файл в `bots/tg/` или `bots/vk/` **обязан быть добавлен в COPY-список**
> соответствующего Dockerfile — иначе образ соберётся зелёным (tsx резолвит импорты только в
> рантайме), а контейнер уйдёт в crash-loop с `MODULE_NOT_FOUND` на старте. Именно так TG-бот
> упал в проде 2026-07-04 (`auto-workers.ts` не попал в образ). `bots/shared/` копируется
> целиком — общий код туда добавлять безопасно.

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
(опц., build-time, Web **и** Guide; `1` — окно подписки на сообщество после VK-входа, только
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
выбирает бюджет ретраев впустую и отвечает «пользователь не найден». Порядок выкатки при
изменении контракта моста — **сначала SG (мост), потом Web и боты**: новые эндпоинты должны
существовать раньше, чем в них начнут ходить.

**Сборки на RF разносить по одной.** 28.08.2026 push поднял три сборки сразу, и обе на RF
упали с `failed to resolve source metadata for docker.io/docker/dockerfile:1.7: lease does
not exist` — параллельные сборки затирают друг другу lease в кэше BuildKit (Docker Hub при
этом доступен, память ни при чём). Лечение на хосте: `docker builder prune -af`, затем
`docker pull docker/dockerfile:1.7`. Учти побочный эффект: prune сносит и cache mount
`/root/.npm`, поэтому первая сборка после него может молча оборваться на `npm ci` — повтор
на прогретом кэше проходит. Прежнее правило «Guide не собирать рядом с Web» расширяется на
все четыре сервиса.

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

## Browser transport выкупа

Репозиторий содержит инструменты для контролируемого browser-выкупа (`scripts/browser-buyout-
session.sh`, `scripts/browser-buyout-probe.mjs`, `scripts/browser-buy-gamepass.mjs`) и
single-flight host service `scripts/browser-purchase-service.mjs`. Chrome с постоянным
профилем живёт на изолированном SG-сервере; service слушает только адрес docker bridge и
защищён Bearer-токеном. TG-контейнер ходит к нему напрямую через bridge, Web/TWA на другом
хосте — через постоянный ограниченный SSH-туннель. Публичного listener нет. Точные хосты,
systemd-состояние и доступ — только в `HANDOFF.md`.

Для воспроизводимого запуска после `npm ci` `puppeteer-core` зафиксирован в production-
зависимостях проекта. Перед каждой покупкой service инъецирует текущую `.ROBLOSECURITY` из
`GlobalSettings` через CDP; логины и пароли не хранятся. Драйвер подключается только к уже
запущенному Chrome и подтверждает успех по ownership **и точной дельте баланса**, а не по
клику/тексту интерфейса. Очередь строго последовательная. Полный порядок действий и границы — в
[`roblox-plus-buyout-plan.md`](../roblox-plus-buyout-plan.md).

Runtime env Web и TG: `ROBLOX_PURCHASE_SERVICE_URL`,
`ROBLOX_PURCHASE_SERVICE_TOKEN`. URL различается по хосту; token одинаковый и хранится только
в Coolify/host env. При недоступности service денежные пути fail-closed оставляют заказ в
очереди и предлагают ручной browser script.

**Single-egress invariant (P0, инцидент 17.07.2026):** наличие `/health` 200 доказывает
только доступность listener и CDP, но не валидность donor session. Production показал, что
cookie, использованная для authenticated preflight на RF, затем приходит в SG Chrome как
неавторизованная и становится 401. Все authenticated user/currency/product-info/ownership
операции с donor-cookie должны выполняться внутри одного persistent Chrome на SG и
сериализоваться с purchase. Direct Node/Web fetch и fallback с RF запрещены. До переноса
всех call sites и новой canary TWA/Web/partner/auto buyout считаются fail-closed; deploy order
и acceptance описаны в [`roblox-plus-buyout-plan.md`](../roblox-plus-buyout-plan.md).

Исправление задеплоено 17.07: SG service имеет Bearer-auth `POST /session`,
`POST /gamepass-preflight` и `POST /purchase` под одним no-backlog single-flight lock;
Web/TWA/TG получают только нормализованные session/preflight данные. Безопасный порядок
релиза выполнен: (1) обновлён SG service с резервной копией; (2) проверены
`/health`, `/session` и `/gamepass-preflight` с невалидной тестовой строкой из SG, Web и TG;
(3) обновлены Web и TG; (4) сохранить новую funded cookie; (5) cheap canary и 3/3 реальных
последовательных заказа; (6) только затем отдельно включить auto-buyout. Rollback — выключить
денежные действия и использовать ручной script-only режим, но не возвращать direct RF fetch.

**Health в TWA/боте:** `TG_BOT_HEALTH_URL`, `VK_BOT_HEALTH_URL` — **обязательны** для
health-виджета: с 2026-07-03 захардкоженных IP-фолбэков нет (репо публичный, см.
[security.md](security.md), риск #4). Без env сервис показывается как «нет данных»
(ok:false). Значения — в `HANDOFF.md`.

## Режим техработ (скрытие витрины)

`src/proxy.ts` (Next 16 Proxy, бывший middleware) гейтит **только витринные страницы**
Web-контейнера: `/`, `/faq`, `/reviews`, `/checkout`, `/dashboard`, `/login`, `/register`,
`/payment`, `/legal`, `/privacy`, `/guarantees`, `/admin`. Коридор `/guide` (отдельный
контейнер, из Guide-сборки proxy вырезается в `Dockerfile.guide`), `/twa`, все `/api/*` и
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

## Сеть и доступность из РФ (2026-07-04)

- **DNS:** `robloxbank.ru` — **прямой A** на RF-хост (точный IP только в `HANDOFF.md`,
  grey-cloud; NS всё ещё
  Cloudflare). Раньше запись была proxied и трафик шёл через `cloudflared`-туннель — но
  Cloudflare деградирован у российских розничных провайдеров (ТСПУ), сайт «работал только с
  VPN». Прямой A это чинит. **Переключение на прямой A делал владелец сам** (подтверждено
  06.07.2026) — инцидента доступа к Cloudflare не было, вопрос закрыт. `panel.robloxbank.ru`
  остаётся proxied (CF). Контейнер `cloudflared-new` на RF осиротел для трафика сайта
  (последняя активность туннеля 03.07) — оставлен работать для panel; трогать не нужно.
  Цепочка сейчас: клиент → Traefik (`coolify-proxy`, Let's Encrypt) → контейнер Web/Guide.
  Разделение Web/Guide по путям (`/_next-guide` → Guide) — на Traefik,
  см. `next.config.guide.ts`.
  ⚠️ Обратная сторона — IP источника публичен (docs/ops/security.md #7).
- **Внешние скрипты self-hosted** (`public/vendor/`): `telegram-web-app.js` и
  `vkid-sdk-<ver>.js` отдаются со своего домена, а не с telegram.org / unpkg.com (оба за
  Cloudflare → без VPN у RU-юзеров не грузились). SDK больше не грузятся на каждой витринной
  странице: Telegram подключён только в `src/app/twa/layout.tsx`, VK ID — в
  `VKAuthButton`. Это устраняет побочный effect/hydration mismatch обычной витрины. При
  апдейте Bot API / VK ID SDK обновлять файл в `public/vendor/` и версию в пути.
- Мониторить доступность из РФ можно через check-host.net API (ru-ноды) — датацентровые ноды
  ≠ розничные провайдеры с ТСПУ, для реальной картины просить клиентов проверить без VPN.

## Хосты и что где живёт (27.10.2026)

| Хост | Что на нём |
|---|---|
| **RF** (Coolify-панель, 4 ГБ + своп 4 ГБ) | Web, Guide, VK_bot; `neon-route` (выбор пути до Neon) |
| **HK** (Гонконг, 1 ГБ + своп 4 ГБ, Debian 13) | `TG_bot_HK` — TG-бот (polling, все кроны, воркеры WB/автовыкупа) **и мост** `bots/shared/bridge.ts` на `:3000`; `neon-relay.service` |
| SG (Сингапур) | **выведен 27.10**: `TG_bot` остановлен, автодеплой выключен; держится 2–3 дня для отката. На нём же — браузерный выкуп донора (за флагом, не переносился) |

Адреса — только в `HANDOFF.md` и в env. `VALIDATOR_SOURCE_URL` (адрес моста) стоит у всех
пяти приложений Coolify.

### Переезд TG-бота и моста SG → HK (27.10.2026)

Зачем: SG дороже, а нагрузки на нём ~300 МБ. Как прошло (порядок пригодится для следующего
переезда):

1. Хост: ключ по SSH, `PasswordAuthentication no`, своп 4 ГБ (без него сборка TG-бота на 1 ГБ
   не влезет — пик 545 МБ + своп), сервер в Coolify с тем же ключом, что у SG (`panicky-puffin…`;
   «localhost's key» даёт `Permission denied (publickey)`).
2. `neon-relay.service` — копия юнита с SG (bind на свой адрес, ACCEPT только RF). Проверка с
   RF: `openssl s_client -starttls postgres -servername <endpoint> -connect <HK>:5433` →
   `Verify return code: 0`.
3. TG-бот: Coolify → TG_bot → Resource Operations → **Clone** на HK (34 env копируются),
   затем `DISABLE_POLLING=true` — в этом режиме процесс только мост: ни `bot.launch()`, ни
   кронов, ни воркеров WB DBS (всё стартует в `startReviewReminderCron`, только в polling).
   Проверка моста изнутри контейнера (`/check-pass`), ключ наружу не выходит.
4. Волна: `VALIDATOR_SOURCE_URL` → HK у всех приложений; SG-бот **stop + автодеплой off**
   (иначе следующий пуш поднимет второй polling → 409); у HK `DISABLE_POLLING=false` и
   restart; Web/Guide/VK — **Restart** (не Redeploy: env рантаймовый, сборка не нужна);
   `RELAY_HOST` в `/etc/neon-route.conf` на RF.
5. Проверка: `getWebhookInfo` → `pending_update_count: 0` (бот разбирает апдейты), в логах HK
   идут `tg-proxy`/`check-pass` от Web и VK, у Web/VK/Guide ноль ошибок моста.

⚠️ **Env Coolify менять только через модель** (`$e->value = …; $e->save()`) или
`encrypt(...)`. Значения в БД зашифрованы; `->update(['value' => 'false'])` записало открытый
текст, и restart упал `DecryptException` — бот простоял ~2 минуты, пока SG уже был остановлен.

**Проверка здоровья:** `node scripts/hk-health-check.mjs [--tg=<chat_id>] [--hours=48]` — с мака
владельца (нужны `ssh hk`/`ssh rf` и `.env`), только чтение: бот (рестарты, 409, ошибки), мост
(tg-proxy/check-pass), релей, ресурсы HK, адрес моста у Web/Guide/VK, путь до Neon, очередь
Telegram, опрос. Адрес HK берёт из `~/.ssh/config`, в коде его нет. Разовый запуск 29.10.2026
11:00 (локально) стоит в launchd владельца: `~/Library/LaunchAgents/ru.robloxbank.hk-check.plist`,
отметка `~/Library/Logs/robloxbank-hk-check.done`, лог рядом.

**Откат:** HK `TG_bot_HK` stop → SG `TG_bot` start (+ автодеплой on), `VALIDATOR_SOURCE_URL`
обратно, Restart Web/Guide/VK, `RELAY_HOST` из `/etc/neon-route.conf.bak-sg-2026-10-27`.

## Путь до Neon: прямой или через релей (17.10.2026; релей переехал SG → HK 27.10)

Прод стоит в РФ, Neon — в Сингапуре, и транзит РФ→AWS `ap-southeast-1` **деградирует
эпизодами**. 17.10 с 14:00 до 16:55 UTC round-trip вырос 210 → 590 мс, а рукопожатие
TCP+TLS+SCRAM — до 19,5 с, из-за чего админка отдавала 500. Разбор причины — в
[database.md](database.md#пул-соединений-тёплые-коннекты-вместо-рукопожатия-на-каждый-заход-17102026).

**WireGuard отсюда не работает — его режет DPI.** Туннель РФ↔SG поднимается, рукопожатие
проходит, первые пинги 252–273 мс, через несколько секунд канал умирает наглухо: РФ-хост
шлёт (`tx` растёт), SG не получает ничего (`rx` замирает), `tcpdump` по UDP-порту туннеля
на SG — ноль пакетов при пустом `INPUT` с политикой ACCEPT. Конфиги остались в
`/etc/wireguard/wg0.conf` на обоих хостах, юниты остановлены и сняты из автозапуска.
Поднимать заново только вместе с обфускацией (AmneziaWG, wstunnel, udp2raw).

**Что работает — TCP-релей без VPN.**

| Где | Что стоит |
|---|---|
| HK-хост (до 27.10 — SG) | `neon-relay.service` — `socat` слушает `5433` и гонит байты в эндпоинт пулера Neon `:5432` |
| HK-хост, фаервол | `INPUT`: ACCEPT только с IP РФ-хоста, DROP для всех остальных. Правила ставит сам юнит в `ExecStartPre`, поэтому порт не может открыться без них |
| РФ-хост | `/root/neon-route.sh` (копия в репо — `scripts/neon-route.sh`) плюс `/etc/neon-route.conf` с адресами; DNAT-цепочка `NEON_RELAY` в `nat/PREROUTING` |

Адреса хостов и эндпоинтов — только в `/etc/neon-route.conf` на машине и в `HANDOFF.md`;
скрипт в репозитории их не содержит и без конфига отказывается работать.

TLS при этом **сквозной**: релей тупо копирует байты, клиент по-прежнему проверяет
сертификат Neon, а Neon выбирает эндпоинт по SNI из ClientHello. Поэтому приложение не
меняется вообще, `sslmode=verify-full` сходится, и через релей одинаково работают и Web
(SNI пулера), и боты (SNI прямого эндпоинта) — проверено обоими.

**Релей — аварийный путь, а не постоянный.** На здоровом транзите прямой путь **быстрее**:
235 мс против ~270 мс через Сингапур. Поэтому `neon-route.sh` меряет прямой путь и
включает DNAT только когда тот испортился: порог включения 450 мс (ниже смысла нет — релей
сам стоит 270 мс), обратно при 300 мс и двух подряд удачных проверках. Если релей
недоступен, DNAT снимается и трафик идёт напрямую — отказ SG-хоста (как 25.09, шесть часов)
деградацией не грозит.

Трогается **только `nat/PREROUTING`**, то есть трафик контейнеров. Трафик самого хоста
намеренно остаётся прямым: именно его скрипт и замеряет, иначе зонд мерил бы собственный
релей.

**Руками:**

```bash
bash /root/neon-route.sh status   # состояние и текущие правила
bash /root/neon-route.sh on       # принудительно через Сингапур
bash /root/neon-route.sh off      # откат на прямой путь (мгновенный)
tail /var/log/neon-route.log      # журнал переключений
```

**Автоматика:** `neon-route.timer` дёргает `neon-route.service` раз в минуту (`OnBootSec=90`,
`OnUnitActiveSec=60`). Проверено в проде 17.10: транзит дал медиану 1237 мс → таймер включил
релей (`ON direct median=1237ms relay=268ms`), через две минуты путь выправился до 242 мс →
таймер снял DNAT (`OFF direct recovered median=242ms (2 good checks)`). Вмешательства не
потребовалось.

Включение срабатывает по одной плохой проверке, выключение требует двух подряд хороших —
асимметрия намеренная: ложное включение стоит ~35 мс лишней задержки, ложное невключение
стоит 500-х. Переключение не рвёт живые соединения: DNAT применяется только к НОВЫМ.

## Заметки

- **Сборка стоит на Docker Hub (15.11.2026).** На RF-хосте сборка ВК-бота 15,7 мин тянула
  `docker/dockerfile:1.7` и ещё 12 мин висела на `load metadata for node:22-bookworm-slim`, а Web
  ждал за ней в очереди (`Concurrent Builds = 1`). При этом `curl` до `registry-1.docker.io`
  отвечал за 0,3–0,5 с — висело соединение BuildKit. Лечение: `docker pull node:22-bookworm-slim`
  на хосте (образ ляжет в кэш), зависший деплой — отменить в Coolify (следующий деплой того же
  сервиса уже несёт все коммиты). Признак — в логе деплоя шаг `#2`/`#4` без движения дольше 5 мин.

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

### Guide: две ловушки, обе проверены 06.09.2026

**1. Параллельная сборка вешает Guide.** На прод-хосте 3.9 ГБ памяти. Если запустить
сборку Guide, пока собирается Web, сборка Guide встаёт на `npm ci` и висит молча:
статус остаётся `in_progress`, а логи не двигаются (признак — `updated_at` не меняется
дольше пары минут). Лечится так: `POST /api/v1/deployments/{uuid}/cancel` в Coolify,
дождаться пустой очереди и запустить Guide одному. Порядок «Web → дождаться → Guide»
не рекомендация, а условие.

**2. `Query(source, wb)` совпадает только с ТОЧНЫМ запросом.** Правило роутера
`guide-app` — `Host(robloxbank.ru) && Path(/guide) && Query(\`source\`, \`wb\`)`
(priority 100, у Web `main-web` priority 1). Проверено на живом хосте: `/guide?source=wb`
уходит в контейнер Guide, а `/guide?source=wb&skip=1&code=…` — **в Web**. То есть
реальные ссылки из WB-карточки и из бота обслуживает Web, а Guide держит только голый
`/guide?source=wb`, `/_next-guide/*` и API коридора (`/api/wb-code`, `/api/wb-link`).

Практический вывод: отставший Guide ломает не саму инструкцию, а **API коридора** —
и это по-прежнему повод держать Web и Guide на одной сборке. Проверять отставание надо
по образу контейнера, а не по содержимому страницы с параметрами:
`docker ps --format '{{.Names}}\t{{.Image}}' | grep ebac6ll`.
