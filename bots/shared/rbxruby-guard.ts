/* ─────────────────────────────────────────────────────────────────────────────
   🤖 RBXRUBY ↔ ручной выкуп в ботах (29.11.2026).

   Движок RBXRUBY живёт на Web (`src/lib/rbxruby-buyout.ts`), а кнопки выкупа в
   TG-карточках («⚡ Автовыкуп» `pb:`, «✅ Выкуплено» `admin_ok:`) — в боте и про
   RBXRUBY не знали: заказ, который RBXRUBY уже выкупал (IN_PROGRESS), бот давал
   купить ещё раз донором. Тот же контракт, что у Web, по тем же событиям:
   • открытая отправка = последний `RBXRUBY_SUBMIT` без `RBXRUBY_RESULT` с его extId;
   • ручная бронь `MANUAL_BUY_LOCK` (10 мин) — RBXRUBY такой заказ не берёт.
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, PrismaClient } from "@prisma/client";
import { mskTime } from "./notify-format";
import { BUYOUT_QUEUE_STATUSES, PROBLEM_ORDER_STATUSES } from "./order-status";

const MANUAL_BUY_STATUSES = [...BUYOUT_QUEUE_STATUSES, ...PROBLEM_ORDER_STATUSES];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const RBXRUBY_BUSY_TEXT = "🤖 Этот заказ сейчас выкупает RBXRUBY — руками не покупайте. Дождитесь результата или отмените его в TWA (блок RBXRUBY).";

export async function rbxrubyOpenFor(db: Db, orderId: string): Promise<boolean> {
  const sub = await db.orderEvent.findFirst({
    where: { orderId, type: "RBXRUBY_SUBMIT" }, orderBy: { createdAt: "desc" }, select: { payload: true },
  }).catch(() => ({ unavailable: true }));
  if (sub?.unavailable) return true;
  const extId = (sub?.payload as { extId?: string } | undefined)?.extId;
  if (!extId) return false;
  const res = await db.orderEvent.findFirst({
    where: { orderId, idempotencyKey: `rbxruby:result:${extId}` }, select: { id: true },
  }).catch(() => null);
  return !res;
}

export const BUY_LOCK_MS = 600_000;
export const LOCK_FAILED = "Бронь не подтверждена. Не покупайте вручную до повторной проверки.";

export type BuyLock = { by?: string; owner?: string; at: Date };

/** Кто держит заказ, с какого времени и когда бронь снимется сама (27.12.2026). */
export function buyLockText(lock: BuyLock): string {
  const until = new Date(lock.at.getTime() + BUY_LOCK_MS);
  return `Заказ уже выкупает ${lock.by ?? "другой администратор"} — с ${mskTime(lock.at)} МСК. Не покупайте повторно: бронь снимется в ${mskTime(until)}.`;
}

// Все каналы сначала захватывают один и тот же замок. Сеть остаётся вне транзакции.
export async function buyLock(tx: Prisma.TransactionClient, orderId: string): Promise<BuyLock | null> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('buy:' || ${orderId}::text))`;
  const row = await tx.orderEvent.findFirst({
    where: { orderId, type: "MANUAL_BUY_LOCK", createdAt: { gte: new Date(Date.now() - BUY_LOCK_MS) } },
    orderBy: { createdAt: "desc" }, select: { payload: true, createdAt: true },
  });
  return row ? { ...((row.payload ?? {}) as { by?: string; owner?: string }), at: row.createdAt } : null;
}

export async function lockManualBuyBot(db: Pick<PrismaClient, "$transaction">, orderId: string, by: string, owner = by): Promise<string | null> {
  try {
    return await db.$transaction(async tx => {
      const previous = await buyLock(tx, orderId);
      if (previous && (previous.owner ?? previous.by) !== owner) {
        return buyLockText(previous);
      }
      if (await rbxrubyOpenFor(tx, orderId)) return RBXRUBY_BUSY_TEXT;
      const order = await tx.wbOrder.findUnique({ where: { id: orderId }, select: { status: true, heldAt: true } });
      if (!order || order.heldAt || !MANUAL_BUY_STATUSES.includes(order.status)) return LOCK_FAILED;
      const at = new Date();
      const lock = await tx.orderEvent.createMany({
        skipDuplicates: true,
        data: { orderId, type: "MANUAL_BUY_LOCK", idempotencyKey: `manual-lock:${orderId}:${Math.floor(at.getTime() / 60_000)}`, payload: { by, owner, at: at.toISOString() } },
      });
      return lock.count || previous ? null : LOCK_FAILED;
    });
  } catch { return LOCK_FAILED; }
}
