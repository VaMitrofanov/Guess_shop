/* ─────────────────────────────────────────────────────────────────────────────
   «Отклонить» у админа и отмена неоплаченного заказа самим покупателем.
   Бонус и скидка возвращаются в той же записи: упасть между отменой и возвратом
   нельзя.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { revertOrderBenefitsTx, type BenefitsRevert, type BenefitsRevertReason } from "../bonus-ledger";
import { orderRejectedScreen } from "../client-notices";
import { sendClientScreen } from "../client-screen";
import { directClosedScreen } from "../flows/direct-pay";
import { givenReason } from "../order-code";
import { tellWatchers } from "../order-watchers";
import { REJECTABLE_STATUSES, inGroup, moveOrder } from "../order-status";
import {
  actorTag, atRbxrubyRefusal, isUnpaidDirect, loadOrder, orderChanged, orderNotFound, ownsOrder, refuse,
  type CommandOrder, type CommandResult, type OrderAdmin, type OrderClient,
} from "./command";

export type Closed = { order: CommandOrder; reason: string | null; refund: Pick<BenefitsRevert, "bonusRobux" | "discountKopecks"> };

const NOTHING_BACK = { bonusRobux: 0, discountKopecks: 0 };

/** Записать отмену. `null` — заказ успели изменить. Покупателю ничего не уходит. */
export async function closeRejected(
  db: PrismaClient,
  order: CommandOrder,
  input: {
    by: OrderAdmin | OrderClient; reason: string | null; benefits: BenefitsRevertReason;
    data?: Record<string, unknown>; extra?: Record<string, unknown>;
  },
): Promise<Closed | null> {
  return db.$transaction(async (tx) => {
    const { moved } = await moveOrder(tx, {
      orderId: order.id, from: order.status, to: "REJECTED", actor: actorTag(input.by), reason: input.reason,
      data: {
        rejectionReason: input.reason, priorityAt: null, priorityBy: null,
        ...(input.by.role === "admin" ? { adminId: input.by.tgId ?? null } : {}),
        ...input.data,
      },
      extra: { wbCode: order.wbCode, ...input.extra },
    });
    if (!moved) return null;
    const applied = !order.paidAt && Boolean(order.bonusAppliedRobux || order.discountAppliedKopecks);
    const refund = applied ? await revertOrderBenefitsTx(tx, order.id, input.benefits) : NOTHING_BACK;
    return { order, reason: input.reason, refund };
  });
}

/** «Отклонить» и «Отменить заказ» у админа. Сказать покупателю — `tellOrderRejected`. */
export async function rejectOrder(
  db: PrismaClient,
  input: { orderId: string; by: OrderAdmin; reason?: string | null },
): Promise<CommandResult<Closed>> {
  const order = await loadOrder(db, input.orderId);
  if (!order) return orderNotFound();
  if (!inGroup(order.status, REJECTABLE_STATUSES))
    return refuse(400, order.status === "COMPLETED" ? "Заказ уже выкуплен, отклонить его нельзя" : "Заказ уже отменён", order.status);
  const busy = await atRbxrubyRefusal(db, order.id, "change");
  if (busy) return busy;
  const closed = await closeRejected(db, order, { by: input.by, reason: givenReason(input.reason), benefits: "CANCELLED_BY_MANAGER" });
  return closed ? { ok: true, ...closed } : orderChanged();
}

/**
 * Покупатель отменяет свой прямой заказ, пока за него не платили. Чек уже прислан или
 * деньги пришли — отменять поздно, дальше решает менеджер.
 */
export async function cancelUnpaidOrder(
  db: PrismaClient,
  { orderId, by }: { orderId: string; by: OrderClient },
): Promise<CommandResult<Closed>> {
  const order = await loadOrder(db, orderId);
  if (!order) return orderNotFound();
  if (!ownsOrder(order, by)) return refuse(403, "Это не ваш заказ");
  if (order.status !== "AWAITING_PAYMENT" || order.paidAt) return refuse(409, "Заказ уже нельзя отменить", order.status);
  const closed = await closeRejected(db, order, { by, reason: "Отменён покупателем", benefits: "CANCELLED_BY_CUSTOMER" });
  // Пока жали кнопку, пришла оплата: оплаченный заказ не отменяем.
  return closed ? { ok: true, ...closed } : refuse(409, "Заказ уже нельзя отменить");
}

/** Сказать покупателю об отказе. За прямой без оплаты исправлять нечего: он просто закрыт. */
export async function tellOrderRejected(db: PrismaClient, { order, reason }: Pick<Closed, "order" | "reason">): Promise<"tg" | "vk" | null> {
  const screen = isUnpaidDirect(order)
    ? directClosedScreen({ amount: order.amount })
    : orderRejectedScreen({ code: order.wbCode, amount: order.amount, reason });
  const via = await sendClientScreen(order.user, screen);
  await tellWatchers(db, { orderId: order.id }, { kind: "rejected", reason });
  return via;
}
