/* ─────────────────────────────────────────────────────────────────────────────
   «Вернуть» и перенос заказа: из «Ошибки» к выкупу, «Не дошло — выкупить снова»,
   «Пометить ошибкой», «Переместить в раздел». Покупателю ни одна из этих команд
   не пишет.
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, PrismaClient, WbOrderStatus } from "@prisma/client";
import { directPatchForSource } from "../order-direct";
import { assertOrderBuyable, heldRefusal } from "../order-hold";
import { appendOrderAudit, buildRebuyData, buildRestoreToBuyoutData } from "../order-recovery";
import { BUYOUT_QUEUE_STATUSES, ERRORABLE_STATUSES, ORDER_STATUS_EVENT, inGroup, moveOrder, planOrderMove } from "../order-status";
import { directPrice } from "../retail-pricing";
import { closeBought } from "./buyout";
import { closeRejected } from "./close";
import {
  actorTag, atRbxrubyRefusal, loadOrder, orRace, orderChanged, orderNotFound, refuse, unpaidDirectRefusal,
  type CommandOrder, type CommandResult, type OrderAdmin, type Refusal,
} from "./command";

type Input = { orderId: string; by: OrderAdmin; now?: Date };

/** Заказ для переноса: существует, не заморожен и не у RBXRUBY. */
async function movable(db: PrismaClient, orderId: string): Promise<{ ok: true; order: CommandOrder } | Refusal> {
  const order = await loadOrder(db, orderId);
  if (!order) return orderNotFound();
  if (order.heldAt) return refuse(409, heldRefusal(order.heldReason), order.status);
  return await atRbxrubyRefusal(db, order.id, "change") ?? { ok: true, order };
}

/** «Пометить ошибкой»: выкупить не вышло, заказ уходит из очереди в «Ошибку». */
export async function markOrderError(db: PrismaClient, input: Input): Promise<CommandResult> {
  const found = await movable(db, input.orderId);
  if (!found.ok) return found;
  const { order } = found;
  if (order.status === "ERROR") return { ok: true };
  if (!inGroup(order.status, ERRORABLE_STATUSES)) return refuse(400, "Ошибкой помечают заказ из очереди выкупа", order.status);
  const { moved } = await moveOrder(db, {
    orderId: order.id, from: order.status, to: "ERROR", actor: actorTag(input.by), extra: { wbCode: order.wbCode }, now: input.now,
  });
  return moved ? { ok: true } : orderChanged();
}

/** «Вернуть к выкупу» из «Ошибки»: геймпасс сохранён, заказ снова в очереди. */
export async function restoreOrder(db: PrismaClient, input: Input): Promise<CommandResult> {
  const found = await movable(db, input.orderId);
  if (!found.ok) return found;
  const { order } = found;
  const plan = buildRestoreToBuyoutData(order, input.by.name, input.now);
  if (!plan.ok) return refuse(plan.status, plan.error, order.status);
  const { moved } = await moveOrder(db, {
    orderId: order.id, from: "ERROR", to: "PENDING", actor: actorTag(input.by), data: plan.data,
    extra: { wbCode: order.wbCode, why: "restore-to-buyout" }, now: input.now,
  });
  return moved ? { ok: true } : orderChanged();
}

/**
 * «Не дошло — выкупить снова»: выкупленный заказ встаёт первым в очереди с меткой
 * перевыкупа. Части набора снова не выкуплены: какая не дошла, решает тот, кто
 * выкупает. «Выкуплено» покупатель получит заново, когда заказ закроют.
 */
export async function rebuyOrder(
  db: PrismaClient,
  input: Input & { reason: unknown },
): Promise<CommandResult<{ priorityAt: Date; rebuyAt: Date; rebuyReason: string }>> {
  const found = await movable(db, input.orderId);
  if (!found.ok) return found;
  const { order } = found;
  // Кто закрывал в прошлый раз — из журнала: ручное «Выкуплено» не пишет аккаунт закупки.
  const lastClose = await db.orderEvent.findFirst({
    where: { orderId: order.id, type: ORDER_STATUS_EVENT, payload: { path: ["to"], equals: "COMPLETED" } },
    orderBy: { createdAt: "desc" }, select: { payload: true },
  }).catch(() => null);
  const closedBy = (lastClose?.payload as { actor?: unknown } | null)?.actor;
  const plan = buildRebuyData({
    ...order, splitCount: order.splitGamepasses.length,
    closedBy: typeof closedBy === "string" ? closedBy.replace(/^admin:/, "") : null,
  }, input.reason, input.by.name, input.now);
  if (!plan.ok) return refuse(plan.status, plan.error, order.status);

  const move = planOrderMove({
    orderId: order.id, from: "COMPLETED", to: "PENDING", actor: actorTag(input.by), data: plan.data, reason: plan.data.rebuyReason,
    extra: { wbCode: order.wbCode, why: "rebuy" }, now: input.now,
  });
  const written = await orRace(db.$transaction([
    db.wbOrder.update({ where: { id: order.id, status: "COMPLETED", heldAt: null }, data: move.data as Prisma.WbOrderUpdateInput }),
    db.wbOrderGamepass.updateMany({ where: { orderId: order.id }, data: { purchasedAt: null } }),
    ...(move.event ? [db.orderEvent.create(move.event)] : []),
  ]));
  const { priorityAt, rebuyAt, rebuyReason } = plan.data;
  return written ? { ok: true, priorityAt, rebuyAt, rebuyReason } : orderChanged();
}

/** Разделы окна «Переместить». */
const TARGETS = {
  BUYOUT: "PENDING", DIRECT: "PENDING", NEW: "AWAITING_GAMEPASS", AWAITING_LINK: "AWAITING_GAMEPASS",
  ERROR: "ERROR", DONE: "COMPLETED", REJECTED: "REJECTED",
} as const satisfies Record<string, WbOrderStatus>;

/** «Переместить в раздел»: молчаливый перенос с обязательной заметкой, она попадает в историю заказа. */
export async function moveOrderTo(
  db: PrismaClient,
  input: Input & { target: unknown; note: unknown },
): Promise<CommandResult> {
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (!note) return refuse(400, "Заметка обязательна при переводе");
  const now = input.now ?? new Date();
  const line = (what: string) => `[ПЕРЕНОС ${now.toISOString().slice(0, 10)} от ${input.by.name}] ${what}: ${note}`;

  // «Избранное» — не статус, а флаг: его ставят и замороженному заказу.
  if (input.target === "FAVORITES") {
    const order = await loadOrder(db, input.orderId);
    if (!order) return orderNotFound();
    await db.wbOrder.update({ where: { id: order.id }, data: { isFavorite: true, adminNote: appendOrderAudit(order.adminNote, line("→ Избранное")) } });
    return { ok: true };
  }

  const target = String(input.target) as keyof typeof TARGETS;
  const to = Object.keys(TARGETS).includes(target) ? TARGETS[target] : null;
  if (!to) return refuse(400, "Нет такого раздела");
  const found = await movable(db, input.orderId);
  if (!found.ok) return found;
  const { order } = found;
  if (to === "PENDING" || to === "COMPLETED") {
    const unpaid = unpaidDirectRefusal(order);
    if (unpaid) return unpaid;
  }

  const data = { adminNote: appendOrderAudit(order.adminNote, line(`${order.status}→${to} (${target})`)), isFavorite: false };
  const extra = { why: "move-to", target };
  if (to === "REJECTED") {
    return await closeRejected(db, order, { by: input.by, reason: note, benefits: "CANCELLED_BY_MANAGER", data, extra }) ? { ok: true } : orderChanged();
  }
  if (to === "COMPLETED") {
    // Заморозка бывает и на самом коде, раньше заказа: `heldAt` её ещё не показывает.
    const buyable = await assertOrderBuyable(db, order.id);
    if (buyable.held) return refuse(409, buyable.message, order.status);
    return await closeBought(db, order, { by: input.by, at: now, reason: note, tell: false, data, extra }) ? { ok: true } : orderChanged();
  }
  const { moved } = await moveOrder(db, {
    orderId: order.id, from: order.status, to, actor: actorTag(input.by), reason: note, now,
    data: {
      ...data,
      ...(target === "DIRECT"
        ? { orderSource: "DIRECT", ...directPatchForSource(order, "DIRECT", { now, actor: input.by.name, directSaleKopecks: directPrice(order.amount) * 100 }) }
        : {}),
      // Оплаченный прямой и так в общей очереди: перенос не стирает его природу, иначе клиент получит слова про WB.
      ...(target === "BUYOUT" && !order.isDirectOrder ? { orderSource: order.orderSource === "AVITO" ? "MANUAL" : order.orderSource } : {}),
      ...(to === "PENDING" && !inGroup(order.status, BUYOUT_QUEUE_STATUSES) ? { pendingAt: now } : {}),
      ...(to === "AWAITING_GAMEPASS" ? { pendingAt: null } : {}),
    },
    extra: { wbCode: order.wbCode, ...extra },
  });
  return moved ? { ok: true } : orderChanged();
}
