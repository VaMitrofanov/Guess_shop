/* ─────────────────────────────────────────────────────────────────────────────
   🔒 Один ключ — одна попытка создать пассы для заказа (25.12.2026).

   Пассы по ключу создают три процесса: TG-бот (шаг ключа, чат WB, поддержка,
   воркеры), ВК-бот и сайт. Создание не идемпотентно и занимает 10–20 секунд.
   Пока отложенный ключ проверяли раз в час, они почти не встречались; с
   ежеминутной проверкой (`runFreshKeyWatch`) человек поправил права, нажал
   «🔄 Поправил — проверить» — и в ту же секунду тот же ключ взял воркер. На
   аккаунте остались бы два набора пассов.

   Замок — строка `WbSyncCursor` на код заказа (`key-apply:<код>`), её же поля
   `leaseId`/`leaseUntil`: без новой таблицы и миграции. Процесс упал — замок
   сам отпустит через `CLAIM_MS`. База не ответила — работаем без замка: ключ
   покупателя важнее редкой гонки.
   ───────────────────────────────────────────────────────────────────────── */

import { randomUUID } from "node:crypto";
import { BUYOUT_QUEUE_STATUSES, inGroup } from "./order-status";
import { exactCode } from "./search-keys";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Дольше самого длинного набора: до трёх пассов, на каждый мост ждёт до 45 секунд. */
export const CLAIM_MS = 4 * 60_000;

const streamOf = (wbCode: string) => `key-apply:${wbCode.trim().toUpperCase()}`;

export type KeyClaim<T> = { kind: "done"; value: T } | { kind: "busy" } | { kind: "served" };

/**
 * Выполнить `work`, если пассы для этого заказа сейчас никто не создаёт.
 * `nick` — проверить и то, что их уже не создали, пока мы брали замок: ответ
 * должен быть «готово», а не второй набор. Без кода (прямой заказ ещё не
 * оформлен) замок не нужен.
 */
export async function withKeyClaim<T>(db: Db, order: { wbCode: string | null | undefined; nick?: string }, work: () => Promise<T>): Promise<KeyClaim<T>> {
  const { wbCode, nick } = order;
  const run = async (): Promise<KeyClaim<T>> =>
    nick && await keyAlreadyServed(db, wbCode, nick) ? { kind: "served" } : { kind: "done", value: await work() };
  if (!wbCode?.trim()) return run();
  const stream = streamOf(wbCode);
  const leaseId = randomUUID();
  let taken: { count: number } | null = null;
  try {
    // Две вставки разом: проигравшая падает на уникальности, строка уже есть.
    await db.wbSyncCursor.upsert({ where: { stream }, create: { stream }, update: {} }).catch(() => undefined);
    const now = Date.now();
    taken = await db.wbSyncCursor.updateMany({
      where: { stream, OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date(now) } }] },
      data: { leaseId, leaseUntil: new Date(now + CLAIM_MS) },
    });
  } catch (err) {
    console.warn("[key-claim] без замка:", err instanceof Error ? err.message : err);
  }
  if (!taken) return run();
  if (taken.count !== 1) return { kind: "busy" };
  try {
    return await run();
  } finally {
    await db.wbSyncCursor.deleteMany({ where: { stream, leaseId } }).catch(() => undefined);
  }
}

/**
 * Заказ уже получил пассы этим аккаунтом по ключу и ушёл в очередь — например,
 * пока человек правил права, исправленный ключ нашёл воркер. Второй набор
 * создавать нельзя, и просить ключ больше незачем. Ник другой — человек меняет
 * аккаунт, это не повтор.
 */
export async function keyAlreadyServed(db: Db, wbCode: string | null | undefined, nick: string): Promise<boolean> {
  if (!wbCode?.trim()) return false;
  try {
    const order = await db.wbOrder.findFirst({
      where: { wbCode: exactCode(wbCode) },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, gamepassUrl: true },
    });
    if (!order?.gamepassUrl || !(inGroup(order.status, BUYOUT_QUEUE_STATUSES) || order.status === "COMPLETED")) return false;
    const key = await db.robloxApiKey.findFirst({
      where: { lastOrderId: order.id, lastResult: "ok", robloxUsername: nick.trim().toLowerCase() },
      select: { id: true },
    });
    return Boolean(key);
  } catch {
    return false;
  }
}
