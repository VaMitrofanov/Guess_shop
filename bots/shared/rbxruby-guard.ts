/* ─────────────────────────────────────────────────────────────────────────────
   🤖 RBXRUBY ↔ ручной выкуп в ботах (29.11.2026).

   Движок RBXRUBY живёт на Web (`src/lib/rbxruby-buyout.ts`), а кнопки выкупа в
   TG-карточках («⚡ Автовыкуп» `pb:`, «✅ Выкуплено» `admin_ok:`) — в боте и про
   RBXRUBY не знали: заказ, который RBXRUBY уже выкупал (IN_PROGRESS), бот давал
   купить ещё раз донором. Тот же контракт, что у Web, по тем же событиям:
   • открытая отправка = последний `RBXRUBY_SUBMIT` без `RBXRUBY_RESULT` с его extId;
   • ручная бронь `MANUAL_BUY_LOCK` (10 мин) — RBXRUBY такой заказ не берёт.
   ───────────────────────────────────────────────────────────────────────── */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const RBXRUBY_BUSY_TEXT = "🤖 Этот заказ сейчас выкупает RBXRUBY — руками не покупайте. Дождитесь результата или отмените его в TWA (блок RBXRUBY).";

export async function rbxrubyOpenFor(db: Db, orderId: string): Promise<boolean> {
  const sub = await db.orderEvent.findFirst({
    where: { orderId, type: "RBXRUBY_SUBMIT" }, orderBy: { createdAt: "desc" }, select: { payload: true },
  }).catch(() => null);
  const extId = (sub?.payload as { extId?: string } | undefined)?.extId;
  if (!extId) return false;
  const res = await db.orderEvent.findFirst({
    where: { orderId, idempotencyKey: `rbxruby:result:${extId}` }, select: { id: true },
  }).catch(() => null);
  return !res;
}

/** Бронь от RBXRUBY на 10 минут; заказ уже у RBXRUBY — вернёт текст отказа. */
export async function lockManualBuyBot(db: Db, orderId: string, by: string): Promise<string | null> {
  if (await rbxrubyOpenFor(db, orderId)) return RBXRUBY_BUSY_TEXT;
  const at = new Date();
  await db.orderEvent.create({
    data: { orderId, type: "MANUAL_BUY_LOCK", idempotencyKey: `manual-lock:${orderId}:${Math.floor(at.getTime() / 60_000)}`, payload: { by, at: at.toISOString() } },
  }).catch(() => undefined);
  return null;
}
