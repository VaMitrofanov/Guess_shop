# Ядро заказа: статус и его переходы

## Зачем блок

У заказа WB один статус, и от него зависят кнопки TWA и сайта, «живой заказ» в ботах, очередь
выкупа, свипы и счётчики вкладок. Блок держит одно правило: какие статусы в какой группе, куда
можно перейти, и что каждый переход остаётся в журнале заказа.

## Где код

| Что | Файл |
|---|---|
| Группы, таблица переходов, `moveOrder()` / `planOrderMove()` / `recordOrderMove()` | `bots/shared/order-status.ts` |
| Живой заказ (брошенная оплата > 2 ч — не живая) | `bots/shared/active-order.ts` — группы берёт из `order-status.ts` |
| Обёртка сайта для журнала | `src/lib/order-status-event.ts` (`recordOrderStatusChange`) |
| Читатели журнала | `src/lib/overview-feed.ts`, `buyer-journey.ts`, `buyout-summary.ts`, `bots/shared/order-history-text.ts` |
| Заморозка и пометки (поверх статуса) | `bots/shared/order-hold.ts`, `buyout-gate.ts` |

## С чем связан

Группа **D** в [CODEMAP](../CODEMAP.md). Меняешь группу или переход — проверь кнопки TWA и сайта
(`src/lib/order-actions.ts`), живой заказ в ботах, свипы и гейт выкупа, RBXRUBY, счётчики
вкладок. `readyAt` ставит триггер БД — код его не пишет.

## Правила и инварианты

**Группы** (`order-status.ts`):

| Группа | Статусы |
|---|---|
| Живой (`ACTIVE_ORDER_STATUSES`) | всё, кроме COMPLETED и REJECTED |
| Можно менять пасс (`CHANGEABLE_ORDER_STATUSES`) | до выкупа и после отказа |
| Не оплачен (`UNPAID_ORDER_STATUSES`) | AWAITING_PAYMENT, PAYMENT_PENDING |
| Очередь выкупа (`BUYOUT_QUEUE_STATUSES`) | PENDING, IN_PROGRESS |
| Проблема (`PROBLEM_ORDER_STATUSES`) | ERROR |
| Закрыт (`CLOSED_ORDER_STATUSES`) | COMPLETED, REJECTED |

**Переходы** (`ORDER_TRANSITIONS`): ожидание оплаты → пасс/очередь/отказ/ошибка; AWAITING_GAMEPASS →
PENDING/REJECTED/ERROR; PENDING ↔ IN_PROGRESS ↔ ERROR, любой из них → COMPLETED/REJECTED; после
отказа — снова AWAITING_GAMEPASS или PENDING (новый пасс); из COMPLETED — только PENDING
(«Не дошло — выкупить снова»). Ручной перенос админом (`manual`, актор `admin:*`) разрешён в любой
статус.

**Запись:**

- `moveOrder(db, { orderId, from | fromAny, to, actor, reason, data })` — один `updateMany` с
  условием на текущий статус: гонка двух кликов даёт 0 строк, и вызывающий отвечает 409, а не
  перезаписывает чужой переход. При успехе пишет `OrderEvent ORDER_STATUS_CHANGED`
  `{from, to, actor, reason, …}`; сбой журнала не отменяет переход.
- `planOrderMove()` — то же для пакетной транзакции (`$transaction([...])`): даёт `data` и событие,
  вызывающий кладёт их в один пакет.
- `recordOrderMove()` — только событие, когда статус записан другим способом.
- Правило переходов пока **мягкое**: неожиданный переход пишется, но в лог уходит
  `[order-status] unexpected …`, а в событие — `unexpected: true`. Строгий режим (`strict`) включаем,
  когда неделю в логах прода нет `unexpected` ([roadmap](../roadmap.md)).
- Новый литеральный список статусов вне `order-status.ts` ловит тест
  `bots/shared/__tests__/order-status.test.ts` (база — `scripts/status-lists-baseline.json`, число
  по файлу может только падать).

## Что видит клиент и что видит админ

Клиент статусов не видит — видит шаг пути ([client-path.md](client-path.md)). Админ видит
переходы в хронологии карточки TWA и сайта и в ленте «Сейчас» (кто, откуда, куда, причина).
Перенос админом в произвольный статус («Перенести в…») теперь тоже попадает в хронологию.

## Известные дыры

- `moveOrder()` пишет только `api/twa/orders`; остальные писатели статуса (TG/ВК handlers,
  `rbxruby-buyout`, свипы) — по очереди, по файлу ([roadmap](../roadmap.md), волна 1).
- 129 литеральных списков статусов в 49 файлах — переводить на группы по мере правки файла.
