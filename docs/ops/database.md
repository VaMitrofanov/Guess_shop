# База данных (Prisma)

Postgres 17 на хосте AMS (с 26.11.2026; до того — Neon) + Prisma 7 (`engineType=library`, adapter
`PrismaPg`). Модели WB-домена иногда кастуются в `any` в ботах (генератор отстаёт). Разделы ниже про
Neon и маршрут РФ→Сингапур — история: почему пул и меньше заходов в базу.

## Бэкапы

- **AMS, каждый час** (`/usr/local/sbin/pg-backup-local.sh`, cron `7 * * * *`): `pg_dump --format=custom`
  в `/root/pg-backups`, хранит 48 последних (≈ 6,8 МБ каждый на 13.12.2026).
- **Копия на RF, дважды в сутки** (с 13.12.2026; владелец: «раз в сутки или пару»):
  `/usr/local/sbin/pull-ams-backup.sh`, cron `40 3,15 * * *` UTC, `/root/ams-backups`, 14 копий = 7 дней.
  RF забирает самый свежий дамп по отдельному ключу, который на AMS умеет только одно — отдать
  последний дамп (forced command, вход только с адреса RF). Копия проверяется: размер ≥ 1 МБ и
  подпись `PGDMP`, иначе не сохраняется; журнал — `/var/log/pull-ams-backup.log`.
- **Копия на Mac владельца, раз в сутки** (с 17.12.2026): `scripts/ops-backup.sh` забирает свежий дамп,
  шифрует его (`scripts/ops-vault.swift`, AES-GCM, ключ — в связке ключей Mac) и держит 30 последних.
  Ставит всё `scripts/install-ops-mac.sh`, запуск каждые 4 часа через launchd.
- **Проверка восстановления, по воскресеньям** (`scripts/ops-restore.sh` на AMS): свежий дамп
  поднимается во временном PostgreSQL без сети, сверяются заказы, люди и события. Время последней
  удачной проверки и копий пишет `scripts/ops-signal.sh` в `ServiceHeartbeat` (`ops-backup`,
  `ops-restore`, `ops-mac`, `ops-rf`), раз в 15 минут.
- Восстановление: `pg_restore --list` читает дамп (58 таблиц с данными на 13.12.2026); в пустую
  базу — `pg_restore -d <база> --no-owner <файл>`. Внешнего хранилища (R2/S3) пока нет — оба
  сервера у разных провайдеров, это и есть «вне AMS».

## Пул соединений: тёплые коннекты вместо рукопожатия на каждый заход (17.10.2026)

> Замеры ниже — до переезда. С 26.11.2026 база своя, в Амстердаме: от сайта в РФ запрос стоит около 42 мс,
> от TG-бота — 0,2 мс. Настройка пула осталась и нужна по той же причине.

Прод стоял в РФ, Neon — в Сингапуре, и транзит РФ→AWS ap-southeast-1 **деградирует
эпизодами**. 17.10 с 14:00 до 16:55 UTC `SELECT 1` вырос с 210 до 590 мс со всплесками до
8,8 с, а полное рукопожатие (TCP + TLS + SCRAM) — до 19,5 с. TCP при этом жив: умирает
TLS, то есть теряются большие пакеты, Neon ни при чём (контрольный замер из
контейнера TG-бота в Сингапуре в тот же момент: `connect` 137 мс, `SELECT 1` 2–5 мс).

Сам по себе эпизод сети не обязан давать 500-е. Их делала настройка пула: при
`idleTimeoutMillis: 30_000` соединение умирало через полминуты простоя, поэтому почти
каждый заход админа платил полное рукопожатие, упирался в `connectionTimeoutMillis:
15_000` и отдавал 500. Подпись в логах — `TTFB=15309.9 (poor) on /admin` и
`timeout exceeded when trying to connect`.

Теперь в `src/lib/prisma.ts` и `bots/shared/db.ts` соединение живёт 5 минут
(`idleTimeoutMillis: 300_000`), а живость доказывают TCP-keepalive (`keepAlive: true`,
`keepAliveInitialDelayMillis: 10_000`). Рукопожатие из «на каждый заход» становится
«раз в пять минут», и следующий такой эпизод будет выглядеть как «админка подтормаживает»,
а не «админка отдаёт 500».

Чего правка **не** чинит: пока транзит плох, каждый round-trip всё равно стоит 590 мс
вместо 210 мс, поэтому страница на пять заходов в базу открывается ~3 с. Лечится только
близостью к базе — см. «Диагностика» ниже.

### Диагностика: сеть или приложение

Разделять двумя замерами одной и той же базы — из контейнера на РФ-хосте и из контейнера
TG-бота в Сингапуре. Если SG отвечает за единицы миллисекунд, а РФ — за сотни, виновата
сеть, и искать баг в коде бесполезно. Детали инцидента и отвергнутые варианты обхода —
в `HANDOFF.md` (запись 17.10.2026).

## Профили и каналы аудитории (production-срез 29.07.2026)

Канонический канал аккаунта — `UserIdentity(provider, subject)`; `User.tgId`, `User.vkId`
и `User.email` пока остаются совместимым legacy-слоем. Поэтому операторская аналитика
считает объединение обоих слоёв, но отображает происхождение отдельно. Число Telegram-
и VK-профилей нельзя складывать в число людей: один `User` может присутствовать в обоих
сегментах.

Контрольный срез: 597 `User`; Telegram-канал есть у 372 профилей, VK — у 220, email — у 5;
564 профиля имеют хотя бы один production-заказ, 61 — больше одного. У 170 социальных
профилей хотя бы один канал остаётся legacy-only: TG 128, VK 42. Удалять старые поля или
считать их подтверждёнными нельзя до идемпотентного backfill и ручного разрешения
конфликтов уникальности `UserIdentity(provider, subject)`; threat model — `security.md` §11.

Публичная аудитория сообществ не хранится в БД: `/admin/users` читает её live через
Telegram Bot API и VK API и маркирует отдельно от зарегистрированных профилей. Ошибка
внешнего API даёт «данные временно недоступны», а не нулевую аудиторию.

## Email account lifecycle (18.07.2026)

Аддитивная migration `20260718_email_account_lifecycle` добавляет:

- `User.emailVerifiedAt` и `User.sessionVersion` (`0` по умолчанию);
- `EmailActionToken` для `VERIFY_EMAIL`/`RESET_PASSWORD`: только SHA-256 hash, TTL,
  `consumedAt`, индексы по user/purpose и expiry;
- `ConsentEvidence`: append-only запись версии документа, источника, времени принятия и
  keyed IP hash без сырого IP/user-agent.

`UserIdentity(provider=EMAIL)` больше не создаётся при регистрации: он появляется только
после атомарного consume verification-token. Reset увеличивает `sessionVersion`, поэтому
все JWT старой версии перестают давать пользовательскую сессию. Release order: backup →
`prisma migrate status` → `prisma migrate deploy` → Web deploy; без SMTP схема и Web
остаются рабочими, отправка писем отвечает fail-closed.

## Миграция точной прибыли TWA (13.07.2026)

`20260713_twa_order_profit_snapshots` добавляет в `WbOrder` immutable snapshots DIRECT/AVITO:
`saleAmountKopecks`, `purchaseRobuxAmount`, `purchaseRateUsdPer1k`, `purchaseUsdToRub`,
`purchaseCostKopecks`, `profitKopecks`. Деньги хранятся в целых копейках; ставка закупа —
USD/1000 R$, USD/RUB фиксируется отдельно. Legacy NULL не пересчитывается текущим курсом.

Release order строгий: сначала `npx prisma migrate deploy`, затем новая версия приложения и
ботов. Новый Prisma Client читает эти колонки в стандартном `WbOrder.findMany`.
На production Neon migration применена 13.07.2026 вместе с
`20260713_partner_sync_lease_ledger_v2`, до rollout commit `6551aab`.

## Модели воркфлоу

### `WbCode` — физические коды на вкладышах WB-карт
| Поле | Смысл |
|------|-------|
| `code` | 7 символов, уникальный |
| `denomination` | номинал в R$ (300/500/800/1000…) |
| `status` | `AVAILABLE → RESERVED → CLAIMED` (`WbCodeStatus`); `REVOKED` — тупик, см. ниже |
| `sessionId` | браузерная сессия при резерве |
| `reservedUntil` | TTL резерва (+60 мин) |
| `isUsed` | `false` = provisional; `true` = финальный заказ создан |
| `userId` | привязка при активации в боте/на сайте |
| `reviewBonusClaimed` | бонус за отзыв начислен |
| `selectedGamepassId` | геймпасс, выбранный на сайте (one-tap в бот) |
| `robloxNick` | ник, с которым искали на сайте |
| `isTest` | тестовый код |

**Provisional состояние:** `status=CLAIMED, isUsed=false, userId=set`. Бот не блокирует юзера,
финальная транзакция ставит `isUsed=true`.

**`REVOKED`** (миграция `20260912_wb_code_revoked`) — заказ на WB отменён, деньги вернулись
покупателю, код больше не активируется нигде. Ставится **только** через
`bots/shared/wb-code-revocation.ts`, которое одновременно вешает на код заморозку
(`OrderHold`): статус закрывает дверь активации, заморозка — кассу выкупа. Стока `REVOKED`
не занимает: подсчёт остатков карточек считает `status = AVAILABLE`. Снятие — только
`scripts/revoke-gate.ts --release`, кнопки в консоли нет намеренно.

#### Ручная доливка кодов (2026-07-16)

Код `6QYDK79` (2000 R$) добавлен вручную с batch-маркером `2026_07_07_batch_manual_add`:
физически напечатанная карта из тиража 07.07, которой не было в загруженном CSV (подтверждено
владельцем). Расследование 15–16.07: точного совпадения в БД не было, fuzzy-соседей нет,
состав `2026_07_07_batch` (300×500 + 48×2000) сходился с ожиданием — то есть **печатный тираж
разошёлся с импортом**, а не «недогрузился» батч.

Правило: коды, долитые вне исходного CSV, помечаются отдельным batch (`*_manual_add`), а не
дописываются в исходную партию — иначе теряется след «печать ≠ импорт» и невозможно отличить
легитимную доливку от вставки кода неизвестного происхождения (см. риск подделки вкладыша,
[security.md](security.md)).

#### Загрузка кодов нового тиража

Загрузчик **один** — `scripts/push-wb-codes.js` (Prisma Client, не сырой SQL):

```bash
node scripts/push-wb-codes.js codes.csv --dry-run   # что произойдёт, без записи
node scripts/push-wb-codes.js codes.csv             # загрузка
```

CSV: обязательный заголовок с `code`, `denomination` и опционально `batch` (порядок колонок
любой). Скрипт **падает с ненулевым exit code**, если хоть один код из CSV не оказался в БД
после вставки, если сверка `строк CSV == вставлено + дубли` не сошлась, или если в CSV есть
невалидная строка (неизвестный номинал, дубль внутри файла). Валидация — всё или ничего: при
любой плохой строке не грузится ничего.

> **Почему так строго (инцидент 6QYDK79, 15–16.07).** Прежние скрипты молча теряли коды:
> старый load-wb-codes.js глотал **все** ошибки вставки (`catch {}` с комментарием про дубликаты) и
> считал дубли как успешно добавленные, поэтому печатал `✅ ГОТОВО` даже при нуле вставок;
> оба скрипта не передавали `updatedAt` (а `push-` ещё и `id`), а DEFAULT с этих колонок снят
> (миграция `20260521_add_wbcode_updated_at` создавала `updatedAt` с `DEFAULT NOW()`, но
> Prisma-`@updatedAt` — app-level, и default ушёл), из-за чего raw INSERT падал по not-null.
> Вдобавок оба требовали `@neondatabase/serverless`, которого нет ни в `node_modules`, ни в
> `package.json`. Результат — напечатанная карта без кода в БД и «Код не найден» у клиента.
> Поэтому пишем через Prisma Client (схема и скрипт не разъезжаются) и проверяем факт наличия
> каждого кода в БД отдельным запросом после загрузки. Старый скрипт удалён, грузить —
> `push-wb-codes.js`.

### Marketplace-модели WB DBS (реализованы 11.08.2026)

Заказ WB с доставкой продавцом — не `WbOrder`: существующая модель описывает внутренний
Roblox/Game Pass fulfillment. Миграция `20260811_wb_dbs_delivery` добавила отдельные
`WbMarketplaceOrder`, `WbBuyerChat`, `WbBuyerChatEvent`, `WbDeliverySecret`, `WbSyncCursor`
и append-only `WbMarketplaceEvent` без переписывания legacy-строк.

`WbMarketplaceOrder.wbCreatedAt` — момент оформления заказа по версии WB (`createdAt` из
карточки заказа). Пишется только из карточки: фиды статусов и завершённых его не несут, и
пустое значение колонку не трогает. От неё считается четырёхчасовое окно автозакрытия
доставки; при `NULL` (заказы до миграции `20260821_wb_dbs_auto_receive_window`) действует
fallback на `firstSeenAt`.

`WbMarketplaceOrder.wbOrderId` хранится строкой (WB отдаёт `int64`), `rid` используется для
точной привязки chat event, а номинал фиксируется snapshot-ом из
`WbProductCost.denomination`. `WbCode` и `WbOrder` получают nullable unique relation к
marketplace order. Один DBS-заказ может выпустить ровно один generated code; повтор action
обязан вернуть существующую связь.

`WbMarketplaceOrder.claimOpenedAt` / `claimReason` (миграция `20260912_wb_buyer_claim`) —
заявка покупателя на возврат. Статусы DBS про неё **не знают вообще**: `XKFFJUU`
(WB `5722328333`) числился `receive/sold`, покупатель уже открыл заявку, а бот двое суток
слал напоминания по гейту. Источник — отдельный контур `returns-api.wildberries.ru`,
связь по `srid` = наш `rid`. Отметка останавливает напоминания (и гейтовые, и «нет геймпасса» в чат WB) и поднимает алерт.

`claimStatus` / `claimResolvedAt` (миграция `20260912_wb_code_revoked`) — **исход** заявки:
у WB `0` — на рассмотрении, `1` — отказ, `2` — одобрено (`status_ex = 5` — деньги
возвращаются); наше `-1` — заявка пропала из API (отозвана или старше ~14 дней). До 01.12.2026
здесь было написано «2 — решение принято», и отказ не закрывал заявку никогда
(`bots/shared/wb-claim-state.ts`). Комментарий в `schema.prisma` поправить со следующей
правкой схемы. Без них
исход не виден ниоткуда: статус DBS-заказа меняется только в момент возврата денег, а между
решением и возвратом проходило от полутора суток (`XKFFJUU`) до восьми (`BJUM4MN`).
Время заявки `returns-api` отдаёт **московским и без указания зоны**, поэтому парсится оно
`wbClaimDate`, а не `safeDate`: в контейнере (UTC) заявка 17:48 МСК ложилась как 17:48Z.

Если WB перевыпустил карточку с новым `nmId`, worker сначала ищет exact `nmId`, затем
доверенную строку каталога по exact article и его vendor-prefix до `/` (например,
`800/1 → 800`). Артикул служит только ключом поиска: номинал никогда не парсится из него,
а всегда читается из найденного `WbProductCost.denomination`.

Код получения покупателя хранится отдельно как short-lived AES-GCM envelope + HMAC/TTL, в
chat event остаётся только маска. `replySign` тоже server-side encrypted; адрес/телефон не
сохраняются. После успешного receive envelope заменяется на `PURGED`, а просроченный secret
до выпуска гейта удаляется. `WbSyncCursor` хранит cursor и cross-process lease;
`ServiceHeartbeat(serviceKey=wb-dbs-sync)` — liveness. Детальные поля и state axes:
[wb-dbs-delivery-plan.md](../wb-dbs-delivery-plan.md#5-предлагаемая-модель-данных).

### `WbOrder` — заказы на выкуп
Ключевые поля: `amount` (**чистые** R$), `gamepassUrl`, `status` (`WbOrderStatus`),
`platform` (`TG`/`VK`/`WEB`), `wbCode` (**@unique** — один заказ на код/публичный WEB-id), `userId`,
`orderSource` (`WB`/`DIRECT`/`AVITO`/`MANUAL`/`SITE`), `isDirectOrder`, `isFavorite`, `isTest`,
`adminNote` (только для админа), `robloxUsername` (продавец, **только подтверждённый** ник),
`buyoutErrorCode` (структурированная причина `ERROR`; `REGIONAL_PRICE` = региональная цена
на доноре и не найдена безопасная full-price замена),
`purchaserUsername` (куки-аккаунт-покупатель), `purchaseRate` (снапшот закупки в $ за
1000 R$ при выкупе), `saleAmountKopecks`, `purchaseRobuxAmount`,
`purchaseRateUsdPer1k`, `purchaseUsdToRub`, `purchaseCostKopecks`, `profitKopecks`
(immutable snapshots точной прибыли новых DIRECT/AVITO),
`pendingAt` (момент попадания в «К выкупу» — для сортировки; переписывают «Вернуть в очередь» и
«Не дошло»), `readyAt` (2026-11-30, миграция `20261130_order_ready_at` — заказ стал выкупаемым:
пришёл пасс/ключ; граница «у покупателя» / «у нас». Ставит **триггер БД** `WbOrder_ready_at`
(функция `wb_order_ready_at`) из `pendingAt` один раз и заново только при возврате мяча покупателю
— переход в PENDING из AWAITING_GAMEPASS/REJECTED; код его не пишет. Старые заказы заполнены из
`AUDIT_GAMEPASS_SUBMITTED`/`pendingAt`), `rejectionReason`,
`paidAt` (2026-07-06, миграция `20260706_add_paid_at`) — момент подтверждения оплаты
прямого заказа (`pay_ok:` в TG); DIR без `paidAt` исключён из всех путей выкупа
(гейт — `docs/twa-admin.md`); бэкфилл: DIR в PENDING/IN_PROGRESS/COMPLETED → `updatedAt`.
Ранний захват ника (+3): `probableNick` / `probableNickAt` — **вероятный** ник «карандашом»
(из nick-поиска / fail-валидации / сайта / VK-бэкфилла; в `robloxUsername` не пишется, пока
клиент не подтвердит). GP-watch: `gpWatchLastCheckAt` (троттлинг проверок),
`gpWatchNotifiedPassId` (дедуп уведомлений), `gpWatchDeclinedAt` (П3, миграция
`20260706_add_gpwatch_declined_at`: клиент ответил «❌ Не мой ник» — бейдж в TWA;
сбрасывается при новом probableNick). Индекс `[status, probableNick]` — выборка воркера.
Таймер разблокировки робуксов (Ф6.3, миграция
`20260712_wborder_completed_at_unlock_remind`, **применена к прод-Neon 2026-07-12**):
`completedAt` — момент фактического выкупа (перехода в `COMPLETED`), базис
«Roblox разблокирует ~ completedAt + 5 дней»; ставится во ВСЕХ путях COMPLETED
(TWA `complete`/`purchase`/move-to DONE, автовыкуп, TG-карточка `pb:`/`admin_ok:`,
hub bulk-complete; батч «Выкупить всё» ходит через `purchase`). Старые заказы —
NULL (крон разблокировки их не трогает, нет пушей задним числом).
`robuxUnlockRemindLevel` (0=не слали, 1=пуш 5-го дня «могли разблокироваться»,
2=пуш 7-го дня «точно разблокированы») — уровни крона разблокировки (Ф6.3/О3).
**С 23.10.2026 не пишется**: пуши сняты, вместо них таймер по вопросу «где робуксы?»
(`bots/shared/robux-eta.ts`, ориентир `completedAt + 7 дней`).

Статусы (`WbOrderStatus`):
`AWAITING_PAYMENT` · `PAYMENT_PENDING` · `AWAITING_GAMEPASS` (provisional, ждём ссылку) ·
`PENDING` (ссылка принята) · `IN_PROGRESS` · `COMPLETED` · `REJECTED` · `ERROR` (неуспешный выкуп).

Ручное восстановление `ERROR → PENDING` выполняется TWA action `restore-to-buyout`:
требует сохранённый `gamepassUrl` и подтверждённую оплату для DIR, не вызывает Roblox,
очищает активный `buyoutErrorCode`, обновляет `pendingAt` и дописывает audit в `adminNote`.
Источник заказа не меняется. Общий `move-to` также доступен из папки `Ошибка`; он больше
не перезаписывает историю заметки, а дописывает причину перевода.

События `OrderEvent` счётчика «где робуксы» (24.10.2026, без миграции): `ROBUX_QUESTION_SELF_SERVED`
(бот ответил сам) и `SUPPORT_REQUEST_DELIVERED` (обращение ушло менеджеру, `payload.robux`), ключ
идемпотентности — тип + заказ + 10-минутное окно (`bots/shared/support-metric.ts`).

Автозаморозка проблемных заказов (24.10.2026) пишет те же `OrderHold`/`heldAt` с автором
«автозащита» — см. `docs/twa-admin.md`, «Автозащита».

`OrderHold.manualReleaseAt/By` + копия в `WbOrder` (11.11.2026, миграция
`20261111_hold_manual_release`): последняя разморозка человеком. Автоматика её не стирает и
после неё морозит только новый плохой отзыв или «деньги ушли» (`autoHoldAllowed`,
docs/twa-admin.md). Prisma-клиенты Web и ботов: `transactionOptions.maxWait = 10 с` — новое
соединение RF → Neon открывается ~2,5 с, дефолтные 2 с давали P2028 на выборе пасса.

`WbOrder.flags` (JSONB, список `OrderFlag`) + `flaggedAt` (индекс) — пометки заказа (11.11.2026,
миграция `20261111b_order_flags`): «возврат открыт», «висит», выкуп не блокируют. Строки
`[ЗАМЕТКА …]` в `adminNote` — заметки людей из «Ленты заказа» (docs/twa-admin.md).

Заморозка (30.08.2026, миграция `20260830_order_hold`): `heldAt` / `heldReason` / `heldBy` —
признак **поверх** статуса, «не выкупать, но и не удалять». Денормализация от `OrderHold`
(ниже), чтобы рабочие вкладки и автовыкуп фильтровались индексом `[heldAt]`, а не джойном
на горячем пути. Замороженный заказ исключён из всех очередей выкупа и из `restore-to-buyout`
/ `move-to`.

Ручной приоритет (03.09.2026, миграция `20260903_order_priority`): `priorityAt` / `priorityBy`
— признак поверх статуса, как заморозка, только наоборот: «выкупать первым». Хранится момент
нажатия, поэтому у нескольких поднятых первым идёт поднятый последним. Сортировать только как
`desc, nulls: "last"` — у `DESC` в Postgres по умолчанию `NULLS FIRST`, и без явного
`NULLS LAST` наверх уехали бы все НЕприоритетные заказы. Правило живёт одной строкой в
`src/lib/order-queue.ts` (`PRIORITY_ORDER_BY` / `PRIORITY_ORDER_SQL`), потому что очередь
читают четыре разных места: две ленты, голова «Обзора», выгрузка ID и автовыкуп бота.

Перевыкуп (01.11.2026, миграция `20261101_order_rebuy`): `rebuyAt` / `rebuyReason` / `rebuyBy`
— метка «был выкуплен, но не дошёл, вернули в очередь». Ставится действием `rebuy` вместе с
`priorityAt`, переживает повторное закрытие как история. Без индекса: читается только вместе
со строкой заказа. Подробно — [twa-admin.md](../twa-admin.md).

Индексы покрывают все вкладки TWA (status+createdAt, favorites, purchaserUsername, orderSource,
robloxUsername, userId+createdAt, heldAt, priorityAt).

#### `OrderHold` — заморозка по коду (30.08.2026)
«Не выкупать, но и не удалять»: покупатель оставил 1 звезду, подозрение на фрод, открытый
спор. Раньше такие заказы кидали в `ERROR` — рабочий статус, где живёт кнопка «Вернуть к
выкупу»; одно нажатие возвращало заказ в очередь и тратило робуксы.

Поля: `wbCode` (**@unique**), `reason`, `createdBy`, `createdAt`, `releasedAt`, `releasedBy`.

**Ключ — код, а не `orderId`.** Код выдаётся покупателю раньше, чем бот создаёт заказ: случай
84CR7UZ — код в `RESERVED`, заказа ещё нет, а выкупать его уже нельзя. Заморозка по id
заставила бы ловить момент создания вручную; по коду она ставится заранее и садится на заказ
сама. `WbOrder.wbCode` уникален, поэтому у одной заморозки не больше одного заказа.

**Снятая заморозка не удаляется**, а помечается `releasedAt` — историю «кто и почему
заморозил» затирать нельзя, ради неё всё и делалось. Повторная заморозка того же кода —
`upsert` с обнулением `releasedAt`, а не вторая строка.

Синхронизация с заказом: крон `sweepPendingHolds` (раз в минуту в TG-боте) сажает активные
заморозки на заказы, созданные после них — покрывает все 11 мест, где рождается `WbOrder`,
не трогая ни одно. За безопасность траты он не отвечает: её держит `assertOrderNotHeld` прямо
в путях выкупа. Логика — `bots/shared/order-hold.ts` (единственный источник; веб
переэкспортирует через `src/lib/order-hold.ts`). Подробности —
[twa-admin.md](../twa-admin.md#️-заморозка-заказа--не-выкупать-но-и-не-удалять-30082026).

#### `WbOrderGamepass` — части разбитого выкупа (28.08.2026)
Один заказ можно закрыть несколькими геймпассами: три пасса по 1000 R$ вместо одного на 3000.
Поля: `orderId`, `gamepassId`, `gamepassUrl`, `amount` (номинал ЧАСТИ), `position` (порядок
покупки), `chargedPrice` + `purchasedAt` (заполняются при выкупе части).

Зачем отдельная таблица, а не поле: прайс-гард сверяет цену пасса с номиналом, и до этой
таблицы номинал был один на заказ — пасс за 1429 R$ в заказе на 3000 не проходил гард никогда.

**Инвариант: сумма `amount` всех частей заказа равна `WbOrder.amount`.** Без допуска —
допуск означал бы, что покупатель получает не то количество робуксов, за которое заплатил.
Проверяется в коде при записи разбиения и повторно перед каждой покупкой.

**Один и тот же `gamepassId` может стоять в нескольких частях** (с 03.09.2026). У покупателя
сплошь и рядом выставлен один пасс на 1000, а заказ — на 2000: такой заказ раньше не
разбивался вовсе, потому что стоял `@@unique([orderId, gamepassId])`. Уникальность снята
миграцией `20260903_split_allow_repeated_gamepass`; повторы законны, потому что части
выкупаются с РАЗНЫХ доноров (в очереди аккаунты по 2-3 тысячи). Ограничение осталось одно и
проверяется в коде: у повторов один и тот же `amount` — цена у пасса одна.
`onDelete: Cascade` — части живут только вместе с заказом. У обычного заказа частей нет, и всё работает по единственному `WbOrder.gamepassId`;
`WbOrder.gamepassUrl` у разбитого заказа указывает на ТЕКУЩУЮ покупаемую часть, поэтому
очередь, поиск и уведомления не знают о разбиении вовсе. Подробности —
[twa-admin.md](../twa-admin.md#разбиение-выкупа-несколько-геймпассов-на-один-заказ-28082026).

### `DirectIntent` — намерение прямого заказа
Создаётся только когда есть реквизиты (сумма/бонус/скидка/ник/gamepass). Статус
`DirectIntentStatus`: `PENDING` (ждёт выбора оплаты, живёт 24 ч) → `CONSUMED` (атомарно
превращён в `WbOrder` `DIR-…` через Bot→Web hybrid checkout; legacy TG/TWA действия
используют тот же compare-and-set) /
`CANCELLED` (отклонён) / `EXPIRED` (>24 ч, авто). Предотвращает «мёртвые» полу-заказы.
`parts Json?` (24.09.2026, миграция `20260924_direct_intent_parts`) — набор пассов
`[{gamepassId, amount}]`, когда прямой заказ закрывается несколькими (как коридор ВБ);
при создании заказа переносится в `WbOrderGamepass` (`intentPartsRows`). Пусто —
одиночный пасс из `gamepassUrl`.

С 24.07.2026 менеджер может создать прямой заказ вручную из TWA → Orders → «Прямой» → «+».
После поиска ника Roblox выбирается for-sale геймпасс, сумма `WbOrder.amount` считается как
`floor(priceRobux × 0.7)`, а юзер выбирается через `search-users`. Такой заказ получает
синтетический код `DIR-…`, `isDirectOrder=true`, `orderSource=DIRECT`, `PENDING`,
`pendingAt=now` и `paidAt=now`: ручное действие менеджера считается подтверждением для
немедленного попадания в очередь выкупа. В `paymentDetails` и `adminNote` остаётся явная
пометка ручного создания; `WbCode` для этого сценария не создаётся.

### `GlobalSettings` (id=`global`)
Настройки выкупа: `robloxCookie` (`.ROBLOSECURITY` донора), `robloxCookieUpdatedAt`,
`robloxAccountName` (ник донора), `purchaseRate` ($ за 1000 грязных R$), `usdToRub`.
`gamepassTargetMarginPct` — nullable целевая чистая маржа калькулятора Game Pass в процентах
от платежа покупателя (migration `20260806_gamepass_margin_calculator`). Legacy `NULL` не
означает нулевую маржу: `/admin/economics` выводит её из текущего прайса 1000 R$ до первого
явного сохранения. Поле управляет рекомендацией калькулятора и само по себе не меняет
опубликованную `PricingPolicy`/`PriceQuote`.
Аккаунт-приёмник слива («мой акк»): `drainCookie`, `drainCookieUpdatedAt`, `drainAccountName`,
`drainGamepassId` (геймпасс, чью цену меняем). `drainProductId` (`Int`) — **legacy, больше не
пишется**: у современных геймпассов ProductId > INT32 (2.1 млрд) → запись падала с
`ValueOutOfRange` и роняла `set-gamepass` («Ошибка сети» в TWA). Фикс: productId не кэшируем,
а берём заново из `product-info` в момент слива. Колонка оставлена, чтобы не плодить миграцию.
Автовыкуп (+1): `autoBuyoutEnabled` (kill-switch, default OFF), `autoBuyoutThreshold` (порог
слива, R$, default 150), `autoBuyoutMaxPerTick` (default 5), `autoBuyoutBelowSince` (дедуп
алерта «пора сливать»). GP-watch (+3): `gpWatchEnabled` (kill-switch, default OFF),
`gpWatchNotify` (`admin`/`customer`/`both`, default `both` — кому сообщать о найденном ГП:
алерт менеджеру и/или пинг клиенту; миграция `20260704_add_gpwatch_notify_mode`).
Автослив (+5.G.3): `autoDrainEnabled` (kill-switch, default OFF; миграция
`20260705_add_autodrain_flag`). СБП-QR: `sbpQrBase64` — base64-картинка QR прямых заказов
(миграция `20260706_add_sbp_qr`; до неё колонки в проде НЕ БЫЛО, боты ловили 42703 и
отвечали «QR не настроен» — см. `docs/bots.md`).

> ⚠️ `usdToRub` — `Float` без default. Любой `globalSettings.upsert` **обязан** передавать
> `usdToRub` в блоке `create`, даже если фактически сработает `update` — Prisma валидирует
> форму `create` всегда. Пропуск = `PrismaClientValidationError` на 100% вызовов.
> Конвенция в коде: `usdToRub: 90`.

### `User`
`tgId` (@unique), `vkId` (@unique), `balance` (бонусы R$), `role` (`USER`/`ADMIN`),
`robloxUsername`, `username` (@handle для кнопки «Написать» в TWA).

Состояния разговора, которым нельзя жить в памяти процесса (деплой у нас несколько раз в
день, а потерянное состояние ломает диалог):

- `supportPausedUntil` — живой менеджер ведёт диалог во ВКонтакте, бот молчит (13.09.2026,
  `bots/vk/support-pause.ts`);
- `supportIntakeAt` + `supportIntakeCtx` — человек нажал «Поддержка», и бот ждёт от него
  описание проблемы: алерт в админку уходит только вместе с текстом (18.10.2026, миграция
  `20261018_support_intake`, модуль `bots/shared/support-intake.ts`). `supportIntakeCtx` —
  JSON с платформой, этапом кнопки, кодом заказа, номиналом и признаком «про молчание
  админам уже сказали». Ожидание живёт 2 часа, снимается свипом или первым же описанием.

### Identity, бонусы и цена витрины (foundation эквайринга, migration применена 2026-07-12)

- `UserIdentity` — серверно проверенная внешняя identity (`TG`/`VK`/`EMAIL`) с уникальностью
  `(provider, subject)`. Пока legacy-поля `tgId`/`vkId`/`email` остаются для ботов; исходная
  migration один раз backfill-ила существовавшие записи без создания или слияния `User`,
  но до 29.07 боты продолжали создавать новые legacy-only профили. Теперь каждый настоящий
  actor update лениво синхронизирует соответствующую identity; исторический долг закрывается
  по мере следующего контакта, без слепого массового повышения доверия. Email-регистрация создаёт
  `User` и `UserIdentity(EMAIL)` в одной транзакции; VK web-login сначала ищет эту таблицу,
  затем legacy `vkId`.
- `UserRobloxAccount` — one-to-many проекция Roblox-аккаунтов клиента. Уникальность
  `(userId, usernameNormalized)` не объединяет разных пользователей; `source` различает
  `ORDER_HISTORY` и `MANUAL`, `orderCount/firstOrderAt/lastOrderAt` хранят основание,
  `selectedAt` — выбор, `hiddenAt` — мягкое скрытие. Автопроекция принимает только собственные
  non-test `WbOrder` с `paidAt IS NOT NULL` или `COMPLETED`; новый заказ после `hiddenAt`
  возвращает ник в список.
- `User.roblox*` — совместимое зеркало выбранной `UserRobloxAccount`, а не самостоятельный
  источник доверия. Migration импортирует старую запись как `MANUAL` только если уже были
  `robloxUserId` и `robloxProfileSyncedAt`; старый ник от неоплаченного draft исключён.
  Любой ник не является доказательством личности и не используется для account merge.
- `BonusLedger` — append-only журнал изменения R$-бонусов. `User.balance` остаётся быстрым
  итогом; migration записывает текущий ненулевой balance как одну opening-строку с
  idempotency key. Новые начисления/списания должны писать обе сущности в одной транзакции.
- `AccountMergeAudit` — audit-след step-up merge: source/target, доказательства двух свежих
  авторизаций, результат и rollback-marker. TG link переносит identities/orders/intents,
  суммирует бонус через отдельную ledger-строку и оставляет source как инертный audit anchor.
  Автоматически объединять пользователей по нику, имени или email нельзя.
- `TelegramWebLoginChallenge` — одноразовый login/link challenge на 5 минут. В БД хранится
  только SHA-256 случайного state, режим и для link — заранее зафиксированный target User;
  `consumedAt` выставляется атомарно до создания сессии/merge. Migration
  `20260715_telegram_web_login_challenge` применена к production 2026-07-15.
- `PricingPolicy` хранит версию и JSON-представление опубликованной политики; расчёт
  `retail-direct-v2` остаётся чистой общей функцией `bots/shared/retail-pricing.ts`.
  Migration `20260730_retail_dynamic_net_pricing` применена к production 2026-07-30:
  закрывает v1 и активирует кривую владельца с gross-up на УСН 6% и
  `max(3,49 ₽; 3,49%)`. С 28.09.2026 код считает по ступенчатой шкале (1 / 0,9 / 0,8 ₽ за R$
  до 200 / до 500 / выше, но не дороже старой кривой, которая дешевле с 4219 R$) под той же версией: строка `PricingPolicy` нужна кассе как ключ
  (`id`/`version`), её JSON-описание кодом не читается и устарело.
- `PriceQuote` фиксирует на 15 минут версию, сумму R$, бонус, скидку и итог в **целых
  копейках**. `POST /api/pricing/quote` создаёт запись для гостя или текущего User.

### Канонический SITE-order и деньги (foundation migration применена 2026-07-13)

Дополняющая migration `20260713_payment_outbox_refund` добавляет refund accounting,
`PaymentRefund` и outbox lease; применена к production 2026-07-13 до push нового
Prisma-клиента.

Миграция `20260713_canonical_web_order_foundation` расширяет `WbOrder` без изменения старых
строк. Для `orderSource=SITE`, `platform=WEB` он хранит ссылку на одноразовый `PriceQuote`,
случайный `publicOrderId`, только SHA-256 хеш status-token, сумму в копейках, email чека,
версию/момент/IP принятия оферты и обязательный UUID идемпотентности. Quote переводится
`ACTIVE → CONSUMED` в той же serializable-транзакции, где создаются заказ, попытка оплаты,
audit-event и outbox.

- `PaymentAttempt` — неизменяемые `provider/publicOrderId/amountKopecks/idempotencyKey` плюс
  provider `paymentId`, URL, монотонный статус и cumulative `refundedAmountKopecks`. Raw
  callback не хранится: остаётся SHA-256.
- `PaymentRefund` — идемпотентный операторский запрос полного/частичного возврата; создаётся
  до provider call и различает `SUBMITTED`, `CONFIRMED`, `SUBMIT_UNKNOWN`.
- `OrderEvent` — append-only события с уникальным idempotency key. С 28.08.2026 сюда же
  пишется след покупателя для разбора споров: `AUDIT_NICK_ENTERED` и
  `AUDIT_GAMEPASS_SUBMITTED` (ключ `audit:<тип>:<orderId>:<ник|ID пасса>`, владелец пасса — по
  ответу Roblox); см. [twa-admin.md](../twa-admin.md).
- `OutboxMessage` — durable-доставка (`PENDING/PROCESSING/DELIVERED/DEAD`, attempts,
  `nextAttemptAt`, `lockedAt`, `lastError`). TG-service worker реализует lease, capped
  exponential retry и dead-letter alert; детали — `payments-and-kkt.md`.

С 09.08 direct bot order использует ту же модель без новой таблицы: уникальный
`webIdempotencyKey=direct-intent:<id>`, opaque `BOT-…` public ID, status-token hash,
receipt email и consent fields находятся в `WbOrder`. Эквайринг создаёт
`PaymentAttempt.provider=TBANK`, перевод — `MANUAL_TRANSFER`; у manual `paymentId/paymentUrl`
пусты, а config version хранится безопасной меткой в `paymentDetails`. Полные реквизиты в
БД заказа не копируются.

Checkout принимает только `quoteId`: сервер повторно проверяет ownership/TTL/status/version,
Roblox owner, sale-state и точную gross-цену. Создание SITE-order пока требует verified
web-сессию; гостевой verified email/magic-link остаётся отдельным инкрементом. Боевой Init
fail-closed за `SITE_ACQUIRING_ENABLED=false` и обязательными ККТ-классификаторами env.
Зафиксированный bonus списывается compare-and-set из `User.balance` и отрицательной строкой
`BonusLedger` в той же транзакции; одноразовый `rubleDiscount` обнуляется там же. Поэтому две
параллельные quotes не могут потратить одну льготу дважды. При неопределённом результате Init
льгота остаётся привязанной к сохранённому заказу до reconciliation/cancel, а не возвращается
автоматически с риском двойного расхода. Фоновый sweep сверяет старые provider attempts через
T‑Bank `GetState`: терминальный отказ закрывает attempt и только затем возвращает льготы,
`CONFIRMED` проводит тот же durable event/outbox path, а незавершённый платёж сначала
отменяется через `Cancel`. Если поздняя подтверждённая оплата пришла после уже проведённой
компенсации, бонус и скидка повторно резервируются одной guarded-транзакцией. Недостаток
баланса не скрывается: платёж остаётся подтверждённым, заказ получает `ERROR`, а outbox
требует ручной reconciliation и не разрешает выкуп.

### `PurchaseBatch`
Durable-запись одной пачки «Выкупить всё»: `accountName` (донор), `startedAt`/`finishedAt`,
`totalGross` (грязные R$), `okCount`/`failCount`, `items` (JSONB: `[{orderId,nick,wbCode,gross,ok,reason}]`).
Пишется клиентом после пакетного выкупа (`api/twa/purchase-batch` action `save`).

### `Partner`, `PartnerBuyoutTask`, `PartnerLedgerEntry`, `PartnerImportRun` (2026-07-09 / 07-10)
B2B/partner-ops контур для сторонних выкупов, первый instance — `slug=anton` / «Антон».
Это отдельный bounded context и он **не использует `WbOrder`**.

`Partner`: справочник партнёров (`slug`, `name`, `isActive`, `notes`). Для Антона добавлены
денежные и Sheets-настройки: `ledgerCurrency=USDT`, `robuxRateUsdtPer1000` (продажа),
`purchaseRateUsdtPer1000` (закупка), `rateBasis` (`DIRTY`/`NET`), `robloxFeePct`,
`googleSheetId`, `googleSheetTab`, `googleSheetUrl`. Политика новых партий с 30.07.2026
повторяет формулу таблицы `SUMPRODUCT(C,F)/1000`: `rateBasis=DIRTY`, закупка
`4.7 / 1000 DIRTY`, комиссия `30%` остаётся аналитикой net-объёма. Для Google Sheets
конкретная ставка строки хранится в `PartnerBuyoutTask.sheetRaw.sheetRateUsdtPer1000`
из колонки `F`; ставка `Partner.robuxRateUsdtPer1000` остаётся fallback.
Боевой `googleSheetId` Антона: `1jzWZZ_AeM0IMyHaljaLBei0hu_zDwktiysbgGt324rs`; фиксированного
`googleSheetTab` нет, потому что каждый лист таблицы соответствует новой дате.
`GET /api/twa/partners/[slug]/tasks` синхронизирует `googleSheetId/googleSheetUrl` из env
`ANTON_GOOGLE_SHEETS_SPREADSHEET_ID` при upsert партнёра; если env отсутствует, существующие
поля в БД не затираются.

`PartnerBuyoutTask`: одна партнёрская строка/задача на выкуп геймпасса. Статусы
`PartnerTaskStatus`: `NEW` · `READY` · `PURCHASING` · `DONE` · `FAILED` · `CANCELLED`.
Ключевые поля: `externalSource` (`MANUAL`/`XLSX_UPLOAD`/`GOOGLE_SHEETS`), `externalRowId`,
`robloxUsername`, `gamepassId`, `gamepassUrl`, `productId`, `sellerId`, `sellerName`,
`priceRobux`, `purchasePriceRobux`, `sheetRaw`, `purchaseAccountName`, `purchaseBatchId`,
`completedAt`, `error`, `note`. Unique `[partnerId, externalSource, externalRowId]`
нужен под idempotent ручной импорт `.xlsx` и будущий Google Sheets sync; индексы покрывают
`partnerId+status`, `partnerId+updatedAt`, `gamepassId`. Для `.xlsx` бинарный файл не хранится:
в `sheetRaw` сохраняются source/file/row metadata и исходные значения строки.

`priceRobux` — согласованная глобальная/базовая цена продавца и база партнёрского ledger;
`purchasePriceRobux` — фактически списанная цена Roblox. Региональную цену покупать запрещено,
поэтому новый `purchase-task` при неизвестном/региональном
`PriceInRobux != UserBasePriceInRobux` завершается `FAILED`. Единственное исключение —
серверно подтверждённый `RobloxPlusSubscription` 10%/20% с корректной арифметикой: Roblox
субсидирует разницу, а `purchaseRobuxAmount` хранит фактическое списание buyer-price.
Для Google Sheets `externalRowId` = `spreadsheetId:sheetTitle:rowNumber`; в `sheetRaw`
сохраняются `spreadsheetId`, `sheetTitle`, `rowNumber`, `range`, исходные ячейки `A:F`,
`sheetRateUsdtPer1000`, время
sync и результат write-back (`writeBackAt` / `lastWriteBackError`), чтобы write-back и
диагностика ошибок были воспроизводимыми.

`PartnerImportRun` (миграция `20260710_partner_google_sheets_sync`): журнал прогонов
серверного импорта/sync. Поля: `source` (`GOOGLE_SHEETS`), `status`
(`RUNNING`/`SUCCESS`/`PARTIAL`/`FAILED`), `spreadsheetId`, счётчики `sheetCount`/`rowCount`/
`createdCount`/`updatedCount`/`failedCount`/`skippedCount`, `diagnostics` (JSON: фильтр по
листам — прочитано / прошло / отсев по `D` и `E` / статусы `E`), `error`, `startedAt`/
`finishedAt`, `createdBy`. Индексы `[partnerId, startedAt desc]` и `[partnerId, source, status]`.
Нужен для статуса sync в TWA и защиты от параллельных прогонов (TTL 60 с + проверка
`status=RUNNING` с порогом 2 мин).

`PartnerLedgerEntry`: отдельный ledger партнёрских денег. Для Антона ledger ведётся только
в `USDT`; R$ остаются ценой геймпасса в `PartnerBuyoutTask`.
Типы `PartnerLedgerType`: `TOPUP` · `BUYOUT` · `ADJUSTMENT` · `REFUND`.
`amount` хранится со знаком: пополнение положительное, выкуп отрицательный. API `Антон`
считает баланс aggregate по USDT-ledger и блокирует повторное `BUYOUT`-списание по одной
задаче. Для Антона списание всегда считается от `grossRobuxAmount` по зафиксированной ставке
строки; `netRobuxAmount=floor(grossRobuxAmount×(1-fee))` хранится только для аналитики.
Суммы хранятся до 7 знаков после запятой, чтобы не накапливать отличие от `SUMPRODUCT` из-за
построчного округления до центов; интерфейс и Telegram-карточка показывают 2 знака.
С миграции `20260713_partner_sync_lease_ledger_v2` `batchId` — идемпотентный ключ списания,
`robuxAmount`/`amount` — R$/USDT, `purchaseAccountName` — donor/cookie-аккаунт.
С 30.07.2026 новые browser/bulk-пачки пишутся по одной строке на задачу с ключом
`<purchaseBatchId>:task:<taskId>`: так одна пачка может содержать разные курсы из Sheets `F`
без потери денежного snapshot. UI группирует эти строки по аккаунту; legacy BUYOUT остаются
в прежнем агрегированном формате. Уникальность `(partnerId, batchId)` блокирует дубль.
С миграции `20260711_partner_rate_history` (Этап 5.9) `BUYOUT`-записи дополнительно
хранят `rateUsdtPer1000` (курс списания) и `robuxAmount` (грязные R$) структурно —
отчёт «сколько куплено по какому курсу» строится `groupBy` по этим полям и не зависит
от join к задаче (`taskId` — `SetNull`). Старые записи бэкфиллятся скриптом
`scripts/anton-backfill-rates.mjs` (курс парсится из `comment`).

`PartnerRateChange` (та же миграция): журнал смен курса партнёра — `rate`,
`previousRate`, `createdBy`, `createdAt`, индекс `[partnerId, createdAt desc]`.
Пишется action'ом `set-rate` (no-op смена на тот же курс запись не создаёт);
стартовую запись создаёт бэкфилл-скрипт.

Миграция `20260729_partner_economics_roblox_profile` расширяет журнал ставок полями
`purchaseRate`, `previousPurchaseRate`, `rateBasis`, `previousRateBasis`, `robloxFeePct`.
Каждая новая BUYOUT-запись получает неизменяемый snapshot: `rateUsdtPer1000`,
`purchaseRateUsdtPer1000`, `rateBasis`, `costBasis`, `robloxFeePct`, грязный/чистый объём,
`revenueUsdt`, `expectedRevenueUsdt`, `costUsdt`, `profitUsdt`. История до 29.07 получает
закупку `4.3` с `costBasis=ASSUMED`; завершённые записи сменой текущей ставки не
переписываются. Отмена ошибочного TOPUP создаёт идемпотентный `ADJUSTMENT` с
`batchId=reversal:<originalId>` и сохраняет исходный факт.

Проекция задач в TWA и веб-админке также читает этот immutable snapshot: для DONE-задачи
курс продажи, закупка, база и прибыль берутся из её `BUYOUT`-записи, а не из текущей политики
партнёра. Старые агрегированные batch-записи без `taskId` восстанавливаются по каждой задаче
с pinned-политикой batch; сумма всего batch не используется как выручка одной строки.

Та же миграция добавляет в `User` кэш публичного Roblox-профиля:
`robloxUserId`, `robloxDisplayName`, `robloxAvatarUrl`, `robloxDescription`,
`robloxAccountCreatedAt`, `robloxProfileSyncedAt`. Стабильный `robloxUserId` позволяет
пережить смену username; кэш обновляется раз в 24 часа и может быть полностью отвязан.

Миграция `20260709_partner_anton_usdt_sheets` фиксирует стартовый кейс Антона:
`150 USDT` пополнения, 8 уже выкупленных XLSX-строк (`19 106 R$`) и агрегированное списание
`96.49 USDT`, расчётный остаток `53.51 USDT`.

Для рабочей TWA-фичи на проде должны быть применены миграции
`20260709_add_partner_buyout`, `20260709_partner_anton_usdt_sheets`,
`20260709_partner_xlsx_upload_source`, `20260710_partner_google_sheets_sync` и
`20260713_partner_sync_lease_ledger_v2`, `20260729_partner_economics_roblox_profile`.
Миграция 13.07 также добавляет DB-lease
`Partner.googleSyncLeaseId/googleSyncLeaseAt`, общий для manual/force/background sync. Если
Web-контейнер уже обновился, а БД ещё нет, `/api/twa/partners/[slug]/tasks` возвращает
`503 PARTNER_SCHEMA_NOT_READY`, чтобы не маскировать ошибку схемы нулевым балансом.

Подтверждённое состояние прод-БД на 2026-07-10: последней применена
`20260710_partner_google_sheets_sync`; новую миграцию 2026-07-13 надо применить перед
деплоем этого кода. Partner-таблицы + `PartnerImportRun` созданы, enum
`PartnerExternalSource` содержит `XLSX_UPLOAD`/`GOOGLE_SHEETS`, baseline Антона виден в TWA/API
как 8 DONE-задач на `19 106 R$`, ledger `150.00 - 96.49 = 53.51 USDT`.

### `DrainEvent` (2026-07-05)
Учёт сливов остатка донора в приёмник: `donorName`, `drainName`, `amount` (грязные R$),
`gamepassId`, `source` (`manual` — кнопка 💧 в TWA / `auto` — автослив-воркер), `createdAt`.
Пишется при успешном сливе; читается «Историей покупок» (`/api/twa/drain?events=1`).

## Аудит данных (снапшот 2026-07-07)

- **337 юзеров**, 315 с заказами, 22 без (6.5% «фантомы»).
- 22 юзера без заказов — естественный отсев: зашли в бота, но не завершили активацию.
  Среди них 3 «VK User» (старый баг `vkGetName`, починен), 2 тестовых (владелец, GuessWho).
- **0 orphan-заказов** (заказ указывает на несуществующего юзера) — целостность ок.
- **2 WbCode** claimed+isUsed, но без заказа (1FS0SNA, UITRVG1) — оба RESERVED,
  браузерная сессия без привязки к юзеру. Безвредны (сайт перехватывает, код доступен).
- **350 заказов**, 1357 кодов (279 использовано).
- 8 случаев дублирования `gamepassUrl` — ожидаемо: Авито-ретраи (REJECTED → новый),
  повторные покупки того же пасса разными клиентами, DIR-ACCQX5IK (известный кейс
  «неоплаченный DIR + старый геймпасс», гейт paidAt).

## Legacy-модели (вне WB-воркфлоу)

`Product`, `Order` (`OrderStatus`), `Review`, `FAQ`, `MarketRate`, `RateSnapshot`,
`WbProductCost`, `WbSettings` — часть старой e-commerce-модели и WB-аналитики. `Order`/`Product`
относятся к спящему checkout-слою (см. [architecture.md](../architecture.md#legacy)).

## `PerformanceSample` — PII-free метрики `/admin` (2026-08-04)

Модель хранит только технический ряд для сравнения производительности между deploy/restart:
`surface`, нормализованный `route`, `metric`, числовое `value`, `rating`, необязательный
технический `fingerprint` и `createdAt`. Индексы покрывают `(surface, route, metric,
createdAt)` и время создания.

Идентификаторы пользователей/заказов, URL query, cookie, IP, user-agent, request/response
payload и тексты ошибок не сохраняются. Client endpoint принимает метрики только для
нормализованных `/admin` routes и пишет строку после отправки ответа. Retention необходимо
добавить отдельной миграцией/cron после накопления фактического объёма; до этого размер
таблицы контролируется операционным мониторингом.

## Изменения 26.07.2026 (ultra-review)

Миграция `20260726_ultra_review_fixes` (аддитивная, применена до деплоя):

| Объект | Что | Зачем |
|---|---|---|
| `WbOrder.gamepassId` | `TEXT`, `@@index([gamepassId])` | U18: поиск заказа по геймпассу шёл через `gamepassUrl contains '/<id>'` списком `OR` — индекс неприменим, полное сканирование на каждом поиске и **перед каждой покупкой**. Backfill regexp'ом заполнил 548 из 549 заказов со ссылкой (единственный пропуск — ссылка на `/games/`, а не на геймпасс) |
| триггер `wborder_gamepass_id_sync` | `BEFORE INSERT OR UPDATE OF "gamepassUrl"` | ссылку на геймпасс пишут больше десяти мест (сайт, оба бота, TWA, ручное создание, замена пасса); триггер снимает класс ошибок «забыли обновить производное поле» целиком |
| `WbOrder.bonusAppliedRobux`, `WbOrder.discountAppliedKopecks` | `INTEGER` | U3: фактически применённые льготы. Раньше `rubleDiscount` обнулялся «в никуда» и восстановить его при неудачной оплате было нечем |
| `WbOrder.benefitsRevertedAt` | `TIMESTAMP(3)` | U3: отметка проведённой компенсации — защита от двойного возврата на стыке webhook / catch-ветки `Init` / крона протухших заказов |
| `WbOrder.termsUserAgent`, `ConsentEvidence.userAgent`, `ConsentEvidence.deploymentId` | `TEXT` | U9: IP сам по себе слабое доказательство согласия с офертой |

Миграция `20260726_drop_legacy_shop` (разрушительная, применяется **после** деплоя):
`DROP TABLE "Order"`, `DROP TABLE "Product"`, `DROP TYPE "OrderStatus"` — legacy-слой
магазина с нулевым production-остатком (U13). Разделение на две миграции неслучайно: пока
в проде крутится предыдущая сборка, её страница ЛК ещё читает `prisma.order`.

### Ретенция (U12)

До 26.07 `deleteMany` был во всём проекте ровно один — для `TelegramWebLoginChallenge`.
Суточный крон `bots/shared/retention.ts` (TG-сервис):

- `PriceQuote` со `status != CONSUMED`, `expiresAt` старше 7 дней и без привязанного
  заказа — удаляются;
- `EmailActionToken` с `expiresAt` старше 30 дней — удаляются;
- `OrderEvent` старше 18 месяцев — только считаются и выводятся в лог (аудит денежных
  операций, удаление — решение владельца);
- `ConsentEvidence` не трогается: юридическое доказательство согласия.

Отдельно: анонимный `POST /api/pricing/quote` больше **не пишет** строку `PriceQuote` —
потребить её всё равно нельзя (`validateCheckoutQuote` требует совпадения владельца), а
без ретенции и с обходимым rate-limit это был вектор неограниченного роста БД.

### Фоновые задачи и внешние сервисы

Миграция `20261227b_background_jobs`, [как устроено](../blocks/platform.md):

| Таблица | Что | Сколько хранится |
|---|---|---|
| `BackgroundJob` | задача: расписание, замок, итог последнего прохода | пока задача есть в списке |
| `BackgroundJobRun` | проходы, о которых есть что сказать | 14 дней |
| `ServiceCallStat` | час × внешний сервис: запросы, сбои, сколько ждали | 30 дней |

`RobloxApiKey.retriedAt` — когда отложенный ключ пробовали последний раз: негодный проверяем всё реже
(`parkedPause`).

### Какие запросы тяжёлые

Расширение `pg_stat_statements` считает время каждого вида запросов, запрос дольше 500 мс пишется в журнал
контейнера базы — без значений, чтобы туда не попали данные клиентов (`log_parameter_max_length = 0`).

```sql
SELECT round(total_exec_time / 1000) AS "всего, с", calls AS "раз", round(mean_exec_time::numeric, 1) AS "среднее, мс",
       round(100 * total_exec_time / sum(total_exec_time) OVER ()) AS "доля, %", left(regexp_replace(query, '\s+', ' ', 'g'), 120) AS "запрос"
FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
ORDER BY total_exec_time DESC LIMIT 15;
```

Обнулить счётчики перед замером — `SELECT pg_stat_statements_reset();`.

### Журнал бонусов

`BonusLedger` стал единственным способом менять `User.balance`: `src/lib/bonus-ledger.ts`
и зеркало `bots/shared/order-benefits.ts` всегда используют `increment`, всегда пишут
строку журнала и требуют ключ идемпотентности. Сверка `SUM(deltaRobux) == balance` —
`node scripts/bonus-ledger-audit.mjs` (dry-run по умолчанию). Прямую запись баланса ловит тест
`src/__tests__/balance-writers.test.ts`: до 27.12.2026 мимо журнала шло сгорание бонуса за отзыв
(`expireReviewBonus`). Пропущенные строки дописаны, сверка сходится у всех.


## Ключ Roblox: состояние, права, созданная игра, исходы; номера карточек WB

- `RobloxApiKey.lastResult` — машинный исход: `ok` / `partial` / `verified` — рабочий;
  `parked:<код>` — годный ключ ждёт возможности (свип раз в час); `stale:<код>` — перестал работать;
  `replaced` — клиент прислал новый; `parked_expired` — свип сдался. Загрузчик сохранённого ключа
  пропускает `DEAD_KEY_RESULTS` (`replaced`, `stale:bad_key`, `stale:key_disabled`).
- `RobloxApiKey.state` (индекс) — состояние по тому же исходу (`keyStateOf`, миграция
  `20261212_key_state_universe_outcomes` заполнила старые строки тем же правилом): `active`,
  `parked`, `dead`, `replaced`, `gave_up`, `failed`. Пишется всегда вместе с `lastResult`
  (`keyResultData`).
- `RobloxApiKey.scopes String[]` и `introspectedAt` — права ключа по ответу Roblox
  (`game-pass:write`, `universe:write`, …); пусто — права ещё не читали.
- `RobloxApiKey.origin` (миграция `20261225_key_origin`) — как сделан ключ: `link` — по нашей ссылке,
  `manual` — вручную, пусто — ключ старше ссылки или прав не знаем. Пишется один раз
  ([правило](../blocks/gamepass-key.md)). Миграция разметила и ключи, пришедшие после выхода ссылки.
- События заказа `ADMIN_CARD_LIVE` / `ADMIN_CARD_DONE` (`OrderEvent`, без миграции) — карточка «ждёт выкупа» в
  беседе: где лежит сообщение, из чего собрано и что на нём сейчас; одно на заказ
  ([уведы](../blocks/admin-notices.md)).
- `RobloxCreatedUniverse` (`robloxUserId`, `universeId` unique, `rootPlaceId`, `createdAt`;
  индекс `robloxUserId, createdAt`) — игра, созданная ключом. Перед созданием новой игры бот ищет
  здесь свою за 24 ч.
- `RobloxKeyOutcome` (`via`, `result`, `nick`, `code`, `createdAt`) — исход каждой попытки ключа,
  только insert. Старые счётчики — JSON в `WbSyncCursor` (`key-outcomes`), с 12.12 не растут;
  `/key_stats` складывает оба источника.
- Столбцы `nmId` (`WbMarketplaceOrder`, `WbReview`, `RiskEvent`, `WbProductCost.nmID`) — `double precision`,
  в Prisma `Float` (миграция `20261227_exact_search_and_wide_nmid`). У карточки `1000code` номер 2 401 144 806,
  в `int4` он не влезал и до 27.12.2026 писался нулём. `Float`, а не `BigInt`: целые до 2^53 хранятся
  точно, а в JS остаётся обычное число — `bigint` не проходит в JSON-ответы админки.

## Точный поиск: коды, ники, имена (27.12.2026)

`{ equals, mode: "insensitive" }` в Prisma — это `ILIKE`: индекс не работает, а `_` и `%` в строке значат
«любой символ». Ник с `_` у нас у каждого третьего. Поэтому точное совпадение ищем только так:

- **Код** (`WbCode.code`, `WbOrder.wbCode`) в базе всегда в верхнем регистре: `where: { wbCode: exactCode(code) }`.
- **Ник и имя** — по столбцу `…Lower`, который считает сама база (`GENERATED ALWAYS AS (lower(…)) STORED`,
  с индексом): `WbOrder.robloxUsernameLower`, `probableNickLower`; `User.nameLower`, `usernameLower`,
  `robloxUsernameLower`; `WbMarketplaceOrder.buyerNameLower`; `RobloxKeyOutcome.nickLower`. Пример:
  `where: { robloxUsernameLower: exactName(nick) }`. Писать в эти столбцы нельзя — база откажет.

Обе функции — `bots/shared/search-keys.ts`, новое «без регистра» ловит `src/__tests__/exact-search.test.ts`.
Поиск по части слова (`contains`) остался прежним: он только в строках поиска админки.
