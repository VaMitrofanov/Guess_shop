/* ─────────────────────────────────────────────────────────────────────────────
   🤖 RBXRUBY ↔ ручной выкуп (29.11.2026).

   Движок RBXRUBY живёт на Web (`src/lib/rbxruby-buyout.ts`), а кнопка «✅ Выкуплено»
   (`admin_ok:`) есть и в карточке Telegram: заказ, который RBXRUBY уже выкупает,
   нельзя купить или закрыть руками второй раз. Один контракт на сайт и бота, по событиям:
   • открытая отправка = последний `RBXRUBY_SUBMIT` без `RBXRUBY_RESULT` с его extId;
   • ручная бронь `MANUAL_BUY_LOCK` (10 мин) — RBXRUBY такой заказ не берёт.
   ───────────────────────────────────────────────────────────────────────── */

import type { Prisma, PrismaClient } from "@prisma/client";
import { mskTime } from "./notify-format";
import { BUYOUT_QUEUE_STATUSES, PROBLEM_ORDER_STATUSES } from "./order-status";

const MANUAL_BUY_STATUSES = [...BUYOUT_QUEUE_STATUSES, ...PROBLEM_ORDER_STATUSES];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const busyText = (part = "", then = "руками не покупайте") =>
  `🤖 Этот заказ сейчас выкупает RBXRUBY${part} — ${then}. Дождитесь результата или нажмите «Отменить у RBXRUBY» в админке.`;

export const RBXRUBY_BUSY_TEXT = busyText();
const UNKNOWN_TEXT = "Не удалось проверить, не выкупает ли заказ RBXRUBY. Не покупайте и не меняйте его, пока проверка не пройдёт — повторите через минуту.";

/** Открытая отправка в RBXRUBY; у разбитого заказа — какая часть. База не ответила — считаем, что открыта. */
async function openSubmit(db: Db, orderId: string): Promise<{ part: string; unknown?: true } | null> {
  const sub = await db.orderEvent.findFirst({
    where: { orderId, type: "RBXRUBY_SUBMIT" }, orderBy: { createdAt: "desc" }, select: { payload: true },
  }).catch(() => ({ unavailable: true }));
  if (sub?.unavailable) return { part: "", unknown: true };
  const p = sub?.payload as { extId?: string; partPosition?: number; partCount?: number } | undefined;
  if (!p?.extId) return null;
  const res = await db.orderEvent.findFirst({
    where: { orderId, idempotencyKey: `rbxruby:result:${p.extId}` }, select: { id: true },
  }).catch(() => null);
  if (res) return null;
  return { part: p.partPosition != null && p.partCount ? ` (часть ${p.partPosition + 1}/${p.partCount})` : "" };
}

export const rbxrubyOpenFor = async (db: Db, orderId: string): Promise<boolean> => (await openSubmit(db, orderId)) !== null;

/** Заказ сейчас у RBXRUBY: он купит старый пасс на старый ник, что бы ни стояло в карточке (29.11.2026). */
export async function rbxrubyBusyText(db: Db, orderId: string, doing: "buy" | "change" = "buy"): Promise<string | null> {
  const open = await openSubmit(db, orderId);
  if (open?.unknown) return UNKNOWN_TEXT;
  return open && busyText(open.part, doing === "buy" ? undefined : "менять его пока нельзя");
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
