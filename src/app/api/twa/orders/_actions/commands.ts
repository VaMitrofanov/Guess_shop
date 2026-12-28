import { after } from "next/server";
import { completionPending, deliverCompletion, resendCompletion } from "@/lib/order-completion";
import { prisma } from "@/lib/prisma";
import { notifyGamepassAttached, notifyRebind } from "@/lib/twa-notify";
import { completeOrder, markOrderPart } from "../../../../../../bots/shared/commands/buyout";
import { rejectOrder, tellOrderRejected } from "../../../../../../bots/shared/commands/close";
import { refuse, type CommandResult, type OrderAdmin } from "../../../../../../bots/shared/commands/command";
import { editOrder, rebindOrder } from "../../../../../../bots/shared/commands/edit";
import { addOrderNote, dismissNag, raiseOrder, setOrderNote, toggleFavorite } from "../../../../../../bots/shared/commands/marks";
import { attachGamepass, clearSplit, splitOrder } from "../../../../../../bots/shared/commands/passes";
import { markOrderError, moveOrderTo, rebuyOrder, restoreOrder } from "../../../../../../bots/shared/commands/place";
import { readPassCard } from "./pass-info";

export type OrderCall = { orderId: string; by: OrderAdmin; body: Record<string, unknown> };

/**
 * Действия админки, которые меняют заказ. Права, проверки и запись — в `bots/shared/commands`,
 * теми же командами работают кнопки ботов. Здесь только поля запроса, ответа и сообщение клиенту:
 * дошло ли оно, админ видит сразу.
 */
export const ORDER_COMMANDS: Record<string, (call: OrderCall) => Promise<CommandResult>> = {
  complete: async ({ orderId, by }) => {
    const done = await completeOrder(prisma, { orderId, by });
    if (!done.ok) return done;
    // Процесс остановится до отправки — запись подхватит сверка.
    after(() => deliverCompletion(orderId, done.completedAt));
    return { ok: true };
  },

  // Заказ сам не закрывается: «всё выдано» остаётся явным нажатием «Выкуплено».
  "mark-split-part": async ({ orderId, by, body }) => {
    const marked = await markOrderPart(prisma, { orderId, by, partId: String(body.partId ?? ""), purchased: body.purchased !== false });
    return marked.ok ? { ...marked, parts: marked.parts.map(({ id, purchasedAt }) => ({ id, purchasedAt })) } : marked;
  },

  // Нужна, когда след доставки говорит «не дошло»: другого сообщения о выкупе у покупателя нет.
  "resend-completed-notice": async ({ orderId }) => {
    if (await completionPending(orderId)) return refuse(409, "Доставка ещё проверяется");
    const notice = await resendCompletion(orderId);
    if (!notice) return refuse(400, "Заказ ещё не выкуплен");
    const msg = notice.delivered
      ? `Отправлено (${notice.channel.toUpperCase()})${notice.bonusDelivered ? "" : " — второе сообщение не дошло"}`
      : "Не доставлено — Telegram/VK отказал";
    return { ok: true, ...notice, msg };
  },

  reject: async ({ orderId, by, body }) => {
    const closed = await rejectOrder(prisma, { orderId, by, reason: typeof body.reason === "string" ? body.reason : null });
    if (!closed.ok) return closed;
    after(() => tellOrderRejected(prisma, closed).catch((error) => console.error("[orders] отказ не отправлен", error)));
    return { ok: true };
  },

  "set-error": ({ orderId, by }) => markOrderError(prisma, { orderId, by }),
  "restore-to-buyout": ({ orderId, by }) => restoreOrder(prisma, { orderId, by }),
  rebuy: ({ orderId, by, body }) => rebuyOrder(prisma, { orderId, by, reason: body.reason }),
  "move-to": ({ orderId, by, body }) => moveOrderTo(prisma, { orderId, by, target: body.target, note: body.note }),

  "edit-order": async ({ orderId, by, body }) => {
    const edited = await editOrder(prisma, { orderId, by, edit: { ...body, force: body.force === true } });
    if (!edited.ok) return edited;
    const { order, amount, changes, note, passAdded } = edited;
    // Появившийся пасс — то же событие, что и привязка: клиент узнаёт о нём так же.
    const notified = passAdded ? await notifyGamepassAttached(order.user, { wbCode: order.wbCode, amount }).catch(() => null) : null;
    return { ok: true, changes, notified, note };
  },

  "attach-gamepass": async ({ orderId, by, body }) => {
    const attached = await attachGamepass(prisma, { orderId, by, gamepass: body.gamepassId });
    if (!attached.ok) return attached;
    const notified = await notifyGamepassAttached(attached.order.user, attached.order).catch(() => null);
    return { ok: true, wbCode: attached.order.wbCode, notified };
  },

  "set-gamepass-split": async ({ orderId, by, body }) => {
    const split = await splitOrder(prisma, { orderId, by, parts: body.parts, readCard: readPassCard });
    if (!split.ok) return split;
    const { order, parts, unverified } = split;
    return {
      ok: true, wbCode: order.wbCode, parts,
      warning: unverified.length
        ? `Roblox не ответил про ${unverified.join(", ")}. Разбиение записано без проверки: сверьте цену и продавца перед покупкой.`
        : null,
    };
  },

  "clear-gamepass-split": async ({ orderId, by }) => {
    const cleared = await clearSplit(prisma, { orderId, by });
    if (!cleared.ok) return cleared;
    const { hadPurchased, needPass } = cleared;
    return {
      ok: true, hadPurchased,
      message: needPass && `Разбиение снято. Пасс заказа был только на часть суммы — заказ снова ждёт геймпасс: ${needPass}.`,
    };
  },

  "rebind-order": async ({ orderId, by, body }) => {
    const bound = await rebindOrder(prisma, { orderId, by, targetUserId: String(body.targetUserId ?? ""), note: body.note });
    if (!bound.ok) return bound;
    const { order, target, platform } = bound;
    const notified = await notifyRebind(target, order.amount, order.wbCode, Boolean(order.gamepassUrl)).catch(() => null);
    return { ok: true, platform, notified };
  },

  "add-note": ({ orderId, by, body }) => addOrderNote(prisma, { orderId, by, text: body.text }),
  "set-note": ({ orderId, by, body }) => setOrderNote(prisma, { orderId, by, note: body.note, keepTags: body.keepTags === true }),
  "toggle-favorite": ({ orderId, by }) => toggleFavorite(prisma, { orderId, by }),
  "set-priority": ({ orderId, by, body }) => raiseOrder(prisma, { orderId, by, on: body.priority !== false }),
  "nag-dismiss": ({ orderId, by }) => dismissNag(prisma, { orderId, by }),
};
