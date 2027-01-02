/* ─────────────────────────────────────────────────────────────────────────────
   Заявка на прямой заказ (`DirectIntent`): клиент собрал его в боте и выбирает,
   чем платить. Живёт сутки. Заказом она становится, когда клиент открывает оплату:
   `src/lib/canonical-bot-order.ts`. Менеджер может только отклонить.
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, PrismaClient } from "@prisma/client";
import { INTENT_TTL_MS } from "../order-direct";
import { refuse, type CommandResult, type OrderAdmin } from "./command";

const WITH = { user: { select: { id: true, tgId: true, vkId: true, balance: true, rubleDiscount: true } } } satisfies Prisma.DirectIntentInclude;
export type CommandIntent = Prisma.DirectIntentGetPayload<{ include: typeof WITH }>;

type IntentCall = { intentId: string; by: OrderAdmin; now?: Date };

const taken = () => refuse(409, "Заявка уже обработана");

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
