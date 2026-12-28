/* ─────────────────────────────────────────────────────────────────────────────
   Статус заказа — группы и одна точка перехода (волна 1 ультра-ревью 12.12.2026).

   До этого статус писали ~22 файла, а списков статусов было ~120 в 44 файлах.
   Переходы забывались в каждом новом месте: KGFDKXH (12.12) — «Снять
   разбиение» оставило заказ в очереди вместо «Ждёт пасс»; «Переместить в
   раздел» в TWA менял статус без записи в журнал, и лента заказа молчала.

   Здесь:
   • группы статусов — читать отсюда, а не писать списки руками (тест-сторож
     `order-status-guard` не даёт заводить новые литеральные списки);
   • `moveOrder()` — статус + журнал `ORDER_STATUS_CHANGED` + проверка перехода;
   • `planOrderMove()` — то же для `$transaction([...])`: данные и запись журнала
     уходят в базу одной пачкой.

   `readyAt` ставит триггер базы — здесь его не трогаем.

   Проверка перехода МЯГКАЯ до 21.12.2026: неожиданный переход пишется в лог и
   в журнал (`unexpected: true`), но не блокируется — иначе первый же забытый
   законный путь остановил бы выкуп. С 21.12 строгость включается сама после
   недели чистого лога (решение владельца, `order-status-strict.ts`): отказ
   пишется в журнал и уходит админам. `strict` у вызова — явный выбор.
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, WbOrderStatus } from "@prisma/client";
import { noteStrictRefusal, ORDER_STATUS_REFUSED_EVENT, strictModeActive, type StrictDb } from "./order-status-strict";

export const ORDER_STATUS_EVENT = "ORDER_STATUS_CHANGED";

/* ── Группы ──────────────────────────────────────────────────────────────── */

/** Живой заказ: показывается покупателю (правило 2 ч — `active-order.ts`). */
export const ACTIVE_ORDER_STATUSES: WbOrderStatus[] = [
  "AWAITING_GAMEPASS",
  "PENDING",
  "IN_PROGRESS",
  "AWAITING_PAYMENT",
  "PAYMENT_PENDING",
];

/**
 * Можно сменить ник или геймпасс — заказ не выкуплен. COMPLETED нет: выкуп
 * окончателен. REJECTED ЕСТЬ намеренно (e898b3e, 24.06.2026): после отказа
 * покупатель чинит пасс через поиск по нику и кнопки выбора.
 */
export const CHANGEABLE_ORDER_STATUSES: WbOrderStatus[] = [
  "AWAITING_GAMEPASS",
  "PENDING",
  "IN_PROGRESS",
  "REJECTED",
];

/** Оплата не пришла: прямой заказ ждёт банк. */
export const UNPAID_ORDER_STATUSES: WbOrderStatus[] = ["AWAITING_PAYMENT", "PAYMENT_PENDING"];

/** «К выкупу»: пасс есть, робуксы ещё не ушли. */
export const BUYOUT_QUEUE_STATUSES: WbOrderStatus[] = ["PENDING", "IN_PROGRESS"];

/** Выкуп сорвался — ждёт решения человека. */
export const PROBLEM_ORDER_STATUSES: WbOrderStatus[] = ["ERROR"];

/** Закрыт: выкуплен или отменён. */
export const CLOSED_ORDER_STATUSES: WbOrderStatus[] = ["COMPLETED", "REJECTED"];

/* Что можно сделать с заказом — по статусу. Одни и те же списки читают команды
   (`commands/`) и кнопки обеих админок (`src/lib/order-actions.ts`). */

/** «Выкуплено» и отметка части набора. */
export const CLOSABLE_STATUSES: WbOrderStatus[] = [...BUYOUT_QUEUE_STATUSES, ...PROBLEM_ORDER_STATUSES];
/** «Пометить ошибкой»: только то, что выкупается. */
export const ERRORABLE_STATUSES: WbOrderStatus[] = BUYOUT_QUEUE_STATUSES;
/** «Поднять — выкупать первым»: всё, что ещё не закрыто. */
export const QUEUEABLE_STATUSES: WbOrderStatus[] = [...CLOSABLE_STATUSES, "AWAITING_GAMEPASS", ...UNPAID_ORDER_STATUSES];
/** «Отклонить» и «Отменить заказ». */
export const REJECTABLE_STATUSES: WbOrderStatus[] = QUEUEABLE_STATUSES;
/** Правка заказа. Выкупленный правится с 10.11.2026: это запись, а не выкуп. */
export const EDITABLE_STATUSES: WbOrderStatus[] = ["PENDING", "AWAITING_GAMEPASS", ...PROBLEM_ORDER_STATUSES, ...CLOSED_ORDER_STATUSES];
/** «Перепривязать» к другому клиенту. */
export const REBINDABLE_STATUSES: WbOrderStatus[] = [...CLOSABLE_STATUSES, "AWAITING_GAMEPASS", "REJECTED"];
/** «Разбить выкуп»: всё, что ещё не выкуплено и не ждёт оплату. */
export const SPLITTABLE_STATUSES: WbOrderStatus[] = REBINDABLE_STATUSES;
/** Привязать геймпасс или создать его по ключу. */
export const ATTACHABLE_STATUSES: WbOrderStatus[] = ["AWAITING_GAMEPASS", "PENDING", ...PROBLEM_ORDER_STATUSES, "REJECTED"];

export function inGroup(status: string | null | undefined, group: readonly WbOrderStatus[]): boolean {
  return Boolean(status) && (group as readonly string[]).includes(status as string);
}

/* ── Переходы ────────────────────────────────────────────────────────────── */

/**
 * Куда заказ может перейти сам — от покупателя, бота, оплаты, выкупа.
 * Ручной перенос админом (`manual: true`) разрешён в любую сторону: админ
 * видит заказ и отвечает за решение; журнал всё равно пишется.
 */
export const ORDER_TRANSITIONS: Record<WbOrderStatus, readonly WbOrderStatus[]> = {
  AWAITING_PAYMENT: ["PAYMENT_PENDING", "AWAITING_GAMEPASS", "PENDING", "REJECTED", "ERROR"],
  PAYMENT_PENDING: ["AWAITING_PAYMENT", "AWAITING_GAMEPASS", "PENDING", "REJECTED", "ERROR"],
  AWAITING_GAMEPASS: ["PENDING", "REJECTED", "ERROR"],
  PENDING: ["AWAITING_GAMEPASS", "IN_PROGRESS", "COMPLETED", "REJECTED", "ERROR"],
  IN_PROGRESS: ["PENDING", "AWAITING_GAMEPASS", "COMPLETED", "REJECTED", "ERROR"],
  ERROR: ["PENDING", "IN_PROGRESS", "AWAITING_GAMEPASS", "COMPLETED", "REJECTED"],
  // После отказа покупатель присылает новый пасс — заказ снова ждёт или встаёт в очередь.
  // Оплата сайта (13.12.2026, перевод на moveOrder): банк отказал → покупатель
  // повторяет оплату (AWAITING_PAYMENT); деньги пришли после автоотмены, а льготы
  // уже вернулись — заказ на ручную сверку (ERROR).
  REJECTED: ["AWAITING_GAMEPASS", "PENDING", "AWAITING_PAYMENT", "ERROR"],
  // Выкуп окончателен; назад — только «Не дошло — выкупить снова» (rebuy).
  COMPLETED: ["PENDING"],
};

export function canMoveOrder(
  from: WbOrderStatus | string | null | undefined,
  to: WbOrderStatus,
  opts: { manual?: boolean } = {},
): boolean {
  if (!from) return true; // новый заказ или статус не прочитан — судить не о чем
  if (from === to) return true;
  if (opts.manual) return true;
  return (ORDER_TRANSITIONS[from as WbOrderStatus] ?? []).includes(to);
}

/* ── Запись ──────────────────────────────────────────────────────────────── */

export type OrderMoveInput = {
  orderId: string;
  /** Текущий статус, если известен. Для `moveOrder` — ещё и условие записи. */
  from: WbOrderStatus | string | null;
  to: WbOrderStatus;
  /** Кто: `admin:Имя`, `worker:rbxruby`, `bot:tg`, `client:site`. */
  actor: string;
  reason?: string | null;
  /** Остальные поля заказа, которые меняются вместе со статусом. */
  data?: Record<string, unknown>;
  /** Что ещё положить в журнал: код, сумма, источник, `why`. */
  extra?: Record<string, unknown>;
  /** Перенос руками админа — разрешён в любую сторону. По умолчанию — когда `actor` начинается с `admin:`. */
  manual?: boolean;
  now?: Date;
};

export type OrderMovePlan = {
  allowed: boolean;
  unexpected: boolean;
  /** `data` для `wbOrder.update(Many)`: поля + статус. */
  data: Record<string, unknown> & { status: WbOrderStatus };
  /** Аргументы `orderEvent.create` или `null`, если статус не меняется. */
  event: { data: { orderId: string; type: string; idempotencyKey: string; payload: Prisma.InputJsonObject } } | null;
};

/** Данные и запись журнала для одного перехода — без похода в базу. */
export function planOrderMove(input: OrderMoveInput): OrderMovePlan {
  const now = input.now ?? new Date();
  // Админ отвечает за свой перенос сам: по умолчанию его действие — ручное.
  const allowed = canMoveOrder(input.from, input.to, { manual: input.manual ?? input.actor.startsWith("admin:") });
  const unexpected = !allowed;
  const data = { ...(input.data ?? {}), status: input.to };
  const changes = input.from !== input.to;
  const event = changes
    ? {
        data: {
          orderId: input.orderId,
          type: ORDER_STATUS_EVENT,
          // Один и тот же переход законно повторяется (PENDING → ERROR → PENDING → ERROR):
          // в ключе момент и случайный хвост, дедуплицировать тут нечего.
          idempotencyKey: `status:${input.orderId}:${input.from ?? "—"}>${input.to}:${now.getTime()}:${Math.random().toString(36).slice(2, 8)}`,
          payload: {
            from: input.from ?? null,
            to: input.to,
            actor: input.actor,
            ...(input.reason ? { reason: input.reason } : {}),
            ...(input.extra ?? {}),
            ...(unexpected ? { unexpected: true } : {}),
            at: now.toISOString(),
          } as Prisma.InputJsonObject,
        },
      }
    : null;
  return { allowed, unexpected, data, event };
}

/** Минимум клиента базы: Prisma в Web и ботах, `tx` транзакции, моки в тестах. */
export type OrderMoveDb = {
  wbOrder: {
    updateMany: (args: { where: Record<string, unknown>; data: OrderMovePlan["data"] }) => Promise<{ count: number }>;
  };
  orderEvent: { create: (args: NonNullable<OrderMovePlan["event"]>) => Promise<unknown> };
};

/**
 * Перевести заказ: статус + поля + журнал.
 *
 * `from` — условие записи (compare-and-set): если статус успел смениться,
 * ничего не пишем и возвращаем `moved: false` — вызывающий отвечает «заказ уже
 * перемещён». `from: null` — без условия (статус не прочитан). `where` — ещё
 * условия (`heldAt: null` и т. п.).
 *
 * Журнал — побочный эффект: его сбой не отменяет перехода.
 */
export async function moveOrder(
  db: OrderMoveDb,
  input: OrderMoveInput & {
    /** Допустимые текущие статусы, если их несколько (иначе — `from`). */
    fromAny?: readonly WbOrderStatus[];
    where?: Record<string, unknown>;
    strict?: boolean;
  },
): Promise<{ moved: boolean; unexpected: boolean; count: number }> {
  const plan = planOrderMove(input);
  if (plan.unexpected) {
    // Строгость — только для неожиданного перехода: журнал читаем не на каждый ход.
    const strict = input.strict ?? await strictModeActive(db as unknown as StrictDb, input.now ?? new Date()).catch(() => false);
    console.warn(
      `[order-status] неожиданный переход ${input.from ?? "?"} → ${input.to} (${input.actor}) у ${input.orderId}` +
      (strict ? " — отказано" : ""),
    );
    if (strict) {
      await recordRefusal(db, input);
      return { moved: false, unexpected: true, count: 0 };
    }
  }
  const statusWhere = input.fromAny?.length
    ? { status: { in: [...input.fromAny] } }
    : input.from
      ? { status: input.from }
      : {};
  const { count } = await db.wbOrder.updateMany({
    where: { id: input.orderId, ...statusWhere, ...(input.where ?? {}) },
    data: plan.data,
  });
  if (count === 0) return { moved: false, unexpected: plan.unexpected, count };
  if (plan.event) {
    try {
      await db.orderEvent.create(plan.event);
    } catch (err) {
      console.warn("[order-status] журнал не записан:", err instanceof Error ? err.message : err);
    }
  }
  return { moved: true, unexpected: plan.unexpected, count };
}

/**
 * Только запись в журнал — для мест, где статус уже записан другим запросом
 * (старый код до перевода на `moveOrder`). Не роняет действие.
 */
export async function recordOrderMove(
  db: Pick<OrderMoveDb, "orderEvent">,
  input: Omit<OrderMoveInput, "data">,
): Promise<void> {
  const plan = planOrderMove(input);
  if (!plan.event) return;
  try {
    await db.orderEvent.create(plan.event);
  } catch (err) {
    console.warn("[order-status] журнал не записан:", err instanceof Error ? err.message : err);
  }
}

/**
 * Отказ строгого режима — в журнал заказа (`ORDER_STATUS_REFUSED`): его видит
 * лента заказа, крон TG шлёт админам, а неделя «чистого лога» начинается
 * заново. Один и тот же отказ в течение часа — одна запись.
 */
async function recordRefusal(db: OrderMoveDb, input: OrderMoveInput): Promise<void> {
  const now = input.now ?? new Date();
  noteStrictRefusal(now);
  try {
    await db.orderEvent.create({
      data: {
        orderId: input.orderId,
        type: ORDER_STATUS_REFUSED_EVENT,
        idempotencyKey: `refused:${input.orderId}:${input.from ?? "—"}>${input.to}:${Math.floor(now.getTime() / 3_600_000)}`,
        payload: {
          from: input.from ?? null,
          to: input.to,
          actor: input.actor,
          ...(input.reason ? { reason: input.reason } : {}),
          at: now.toISOString(),
        },
      },
    });
  } catch (err) {
    console.warn("[order-status] отказ не записан:", err instanceof Error ? err.message : err);
  }
}
