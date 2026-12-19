/**
 * «Живой заказ» — одно правило для TG-бота, ВК-бота и сайта.
 *
 * До 12.12.2026 у каждого был свой список статусов и своя выборка: в TG
 * `ACTIVE_STATUSES` + `findRelevantOrder`, в ВК — `VK_ACTIVE_STATUSES` и копия
 * той же функции, на сайте — `src/lib/active-order.ts`. Сайт уже знал, что
 * брошенная оплата старше двух часов — не живой заказ (ссылка банка протухла,
 * а строка «ждём оплату» закрывала собой настоящий заказ WB), боты — нет:
 * покупатель с брошенной прямой оплатой видел в боте «ожидаем оплату» вместо
 * своего заказа WB, который ждёт геймпасс.
 *
 * Теперь правило живёт здесь, а боты и `src/lib/active-order.ts` его читают.
 * Меняешь — проверь оба бота и строку заказа в кабинете (`ActiveOrderBar`).
 */

import type { WbOrderStatus } from "@prisma/client";

// Группы статусов живут в `order-status.ts`; здесь — правило «живого» поверх них.
import { ACTIVE_ORDER_STATUSES, CHANGEABLE_ORDER_STATUSES, UNPAID_ORDER_STATUSES } from "./order-status";
export { ACTIVE_ORDER_STATUSES, CHANGEABLE_ORDER_STATUSES };

/** Брошенная оплата перестаёт быть живым заказом через два часа. */
export const STALE_PAYMENT_MS = 2 * 60 * 60 * 1000;

type OrderLike = { status: string; createdAt: Date | string };

function isUnpaid(status: string): boolean {
  return (UNPAID_ORDER_STATUSES as string[]).includes(status);
}

/** Живой ли заказ прямо сейчас: активный статус и не протухшая оплата. */
export function isLiveOrder(order: OrderLike, now: number = Date.now()): boolean {
  if (!(ACTIVE_ORDER_STATUSES as string[]).includes(order.status)) return false;
  if (!isUnpaid(order.status)) return true;
  return now - new Date(order.createdAt).getTime() < STALE_PAYMENT_MS;
}

/**
 * Порядок важности: сначала заказ, который ждёт действия покупателя
 * (геймпасс), потом тот, что в работе, потом неоплаченный. Иначе бот показал
 * бы «выкупаем» человеку, от которого мы ждём геймпасс.
 */
export function liveOrderRank(order: { status: string }): number {
  if (order.status === "AWAITING_GAMEPASS") return 0;
  if (order.status === "PENDING" || order.status === "IN_PROGRESS") return 1;
  return 2;
}

/** Самый важный живой заказ из списка (или null). Список не меняет. */
export function pickRelevantLiveOrder<T extends OrderLike>(orders: T[], now: number = Date.now()): T | null {
  const live = orders.filter((order) => isLiveOrder(order, now));
  if (live.length === 0) return null;
  return [...live].sort(
    (a, b) => liveOrderRank(a) - liveOrderRank(b) || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )[0];
}

type OrderQuery = {
  where: { userId: string; status?: WbOrderStatus | { in: WbOrderStatus[] } };
  orderBy: { createdAt: "desc" };
};

/** Минимум клиента базы, который нужен выборкам ниже (Prisma и тестовые моки). */
export type OrderReader<T extends OrderLike> = {
  wbOrder: {
    findMany(args: OrderQuery): Promise<T[]>;
    findFirst(args: OrderQuery): Promise<T | null>;
  };
};

/**
 * Все живые заказы покупателя, свежие сверху. Одна покупка WB может содержать
 * несколько наших карточек — по карточке на получателя, — поэтому их может быть
 * больше одного. Протухшие оплаты отсеяны.
 */
export async function findLiveOrders<T extends OrderLike>(db: OrderReader<T>, userId: string, now: number = Date.now()): Promise<T[]> {
  const rows = await db.wbOrder.findMany({
    where: { userId, status: { in: ACTIVE_ORDER_STATUSES } },
    orderBy: { createdAt: "desc" },
  });
  return rows.filter((order) => isLiveOrder(order, now));
}

/**
 * Заказ, о котором говорить с покупателем: самый важный живой; если живых нет —
 * последний выкупленный; если и его нет — просто последний.
 */
export async function findRelevantOrder<T extends OrderLike>(db: OrderReader<T>, userId: string, now: number = Date.now()): Promise<T | null> {
  const live = pickRelevantLiveOrder(await findLiveOrders(db, userId, now), now);
  if (live) return live;
  const completed = await db.wbOrder.findFirst({
    where: { userId, status: "COMPLETED" },
    orderBy: { createdAt: "desc" },
  });
  if (completed) return completed;
  return db.wbOrder.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } });
}

/** Строка заказа в списке выбора: код, номинал и получатель (если уже известен). */
export function orderPickerLabel(order: {
  wbCode: string;
  amount: number;
  robloxUsername?: string | null;
  probableNick?: string | null;
}): string {
  const who = order.robloxUsername ?? order.probableNick;
  const code = String(order.wbCode).startsWith("DIR-") ? "Прямой" : order.wbCode;
  return `${code} · ${order.amount} R$${who ? ` · ${who}` : " · ник не указан"}`;
}

type WorkingOrderQuery = {
  where: { userId: string; status: { in: WbOrderStatus[] }; isDirectOrder?: boolean };
  orderBy: { createdAt: "desc" };
};

/** Минимум клиента базы для выбора рабочего заказа (Prisma и тестовые моки). */
export type WorkingOrderReader<T extends { wbCode: string }> = {
  wbOrder: { findMany(args: WorkingOrderQuery): Promise<T[]> };
};

/**
 * Заказ, с которым покупатель работает прямо сейчас — одно правило для TG и ВК
 * (волна 2, 15.12.2026; было по копии в каждом боте).
 *
 * Раньше каждая ветка ника и пасса брала «самый свежий изменяемый заказ», и у
 * покупателя двух карточек пасс второго заказа мог улететь в первый. Порядок:
 * код, закреплённый в шаге бота (ник или ссылка) → единственный кандидат →
 * просьба выбрать. `wbOnly` — без прямых заказов («Сменить ник» в ВК).
 */
export async function resolveWorkingOrder<T extends { wbCode: string }>(
  db: WorkingOrderReader<T>,
  userId: string,
  pinnedWbCode: string | null | undefined,
  opts: { wbOnly?: boolean } = {},
): Promise<{ order: T } | { choose: T[] } | null> {
  const orders = await db.wbOrder.findMany({
    where: {
      userId,
      status: { in: CHANGEABLE_ORDER_STATUSES },
      ...(opts.wbOnly ? { isDirectOrder: false } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
  if (orders.length === 0) return null;
  const pinnedOrder = pinnedWbCode ? orders.find((o) => o.wbCode === pinnedWbCode) : undefined;
  if (pinnedOrder) return { order: pinnedOrder };
  if (orders.length === 1) return { order: orders[0] };
  return { choose: orders };
}
