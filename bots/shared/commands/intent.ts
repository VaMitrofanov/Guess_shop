/* ─────────────────────────────────────────────────────────────────────────────
   Заявка на прямой заказ (`DirectIntent`): клиент собрал его в боте, менеджер отвечает
   реквизитами или QR, и заявка становится заказом. Живёт сутки.

   Оплату картой и переводом клиент открывает сам, без менеджера:
   `src/lib/canonical-bot-order.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, PrismaClient, WbOrder } from "@prisma/client";
import { BONUS_REASONS, applyBonusDeltaTx, directOrderBonusKey } from "../bonus-ledger";
import { intentPartsRows, normalizeParts } from "../gamepass-acceptance";
import { INTENT_TTL_MS, generateDirectCode } from "../order-direct";
import { actorTag, orRace, race, refuse, type CommandResult, type OrderAdmin } from "./command";

const WITH = { user: { select: { id: true, tgId: true, vkId: true, balance: true, rubleDiscount: true } } } satisfies Prisma.DirectIntentInclude;
export type CommandIntent = Prisma.DirectIntentGetPayload<{ include: typeof WITH }>;

type IntentCall = { intentId: string; by: OrderAdmin; now?: Date };

const taken = () => refuse(409, "Заявка уже обработана");
const partsOf = (intent: CommandIntent) =>
  Array.isArray(intent.parts) ? (intent.parts as { gamepassId: unknown; amount: unknown }[]) : null;

/** Заявка, с которой ещё можно что-то сделать. */
async function openIntent(db: PrismaClient, { intentId, now = new Date() }: IntentCall): Promise<CommandResult<{ intent: CommandIntent }>> {
  const intent = await db.directIntent.findUnique({ where: { id: intentId }, include: WITH });
  if (!intent) return refuse(404, "Заявка не найдена");
  if (intent.status !== "PENDING") return taken();
  if (now.getTime() - intent.createdAt.getTime() > INTENT_TTL_MS) {
    await db.directIntent.updateMany({ where: { id: intent.id, status: "PENDING" }, data: { status: "EXPIRED" } });
    return refuse(409, "Заявка просрочена: прошло больше суток");
  }
  return { ok: true, intent };
}

/** Менеджер отклонил заявку. */
export async function closeIntent(db: PrismaClient, input: IntentCall): Promise<CommandResult<{ intent: CommandIntent }>> {
  const open = await openIntent(db, input);
  if (!open.ok) return open;
  const { count } = await db.directIntent.updateMany({ where: { id: open.intent.id, status: "PENDING" }, data: { status: "CANCELLED" } });
  return count === 1 ? open : taken();
}

/**
 * Заявка стала заказом и ждёт оплату: реквизиты уходят клиенту сразу следом. Заказ, набор
 * геймпассов, бонус и скидка пишутся одной транзакцией. 409 — заявки больше нет; 400 —
 * она на месте, но заказ по ней не завести, её можно отклонить.
 */
export async function orderFromIntent(
  db: PrismaClient,
  input: IntentCall & { paymentDetails: string },
): Promise<CommandResult<{ intent: CommandIntent; order: WbOrder }>> {
  const open = await openIntent(db, input);
  if (!open.ok) return open;
  const { intent } = open;
  const again = "Отклоните заявку, и клиент оформит её заново.";
  const shape = normalizeParts(intent.gamepassId, partsOf(intent), intent.totalAmount);
  if (!shape.ok) return refuse(400, `${shape.message.replace(/\.$/, "")}. ${again}`);
  if (intent.bonus > intent.user.balance || intent.rubleDiscount > intent.user.rubleDiscount)
    return refuse(400, `Клиент уже потратил бонус или скидку из этой заявки. ${again}`);

  const order = await orRace(db.$transaction(async (tx) => {
    const { count } = await tx.directIntent.updateMany({ where: { id: intent.id, status: "PENDING" }, data: { status: "CONSUMED" } });
    if (count !== 1) throw race("заявку уже обработали");
    const created = await tx.wbOrder.create({ data: {
      wbCode: generateDirectCode(),
      status: "PAYMENT_PENDING",
      isDirectOrder: true,
      orderSource: "DIRECT",
      platform: intent.platform,
      userId: intent.userId,
      amount: intent.totalAmount,
      gamepassUrl: intent.gamepassUrl,
      gamepassId: intent.gamepassId,
      robloxUsername: intent.robloxUsername,
      saleAmountKopecks: intent.rublePrice * 100,
      paymentDetails: input.paymentDetails,
      // Источник правды для возврата при отмене: `revertOrderBenefits` читает именно эти поля.
      bonusAppliedRobux: intent.bonus,
      discountAppliedKopecks: intent.rubleDiscount * 100,
    } });
    const parts = intentPartsRows(intent.parts, intent.totalAmount, created.id);
    if (parts) await tx.wbOrderGamepass.createMany({ data: parts });
    if (intent.bonus > 0) {
      const bonus = await applyBonusDeltaTx(tx, {
        userId: intent.userId,
        deltaRobux: -intent.bonus,
        reason: BONUS_REASONS.DIRECT_ORDER_REDEMPTION,
        referenceId: created.id,
        idempotencyKey: directOrderBonusKey(created.id),
        metadata: { intentId: intent.id, wbCode: created.wbCode, by: actorTag(input.by) },
      });
      if (!bonus.applied) throw race("бонус изменился");
      await tx.user.update({ where: { id: intent.userId }, data: { reviewBonusGrantedAt: null, bonusExpiresAt: null, reviewReminderLevel: 0 } });
    }
    if (intent.rubleDiscount > 0) {
      const discount = await tx.user.updateMany({
        where: { id: intent.userId, rubleDiscount: { gte: intent.rubleDiscount } },
        data: { rubleDiscount: { decrement: intent.rubleDiscount } },
      });
      if (discount.count !== 1) throw race("скидка изменилась");
    }
    return created;
  }));
  return order ? { ok: true, intent, order } : taken();
}
