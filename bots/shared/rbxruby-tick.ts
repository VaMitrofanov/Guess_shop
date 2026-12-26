/* ─────────────────────────────────────────────────────────────────────────────
   Нужна ли автовыкупу минутная проверка (27.12.2026).

   Проверка ходит на сайт, к поставщику и в Roblox. Пока режим выключен, брать она
   ничего не может: остаётся довести отправленное и снять остатки для графика. Раньше
   она запускалась каждую минуту всегда. Правило одно: бот по нему решает, звать ли
   сайт, сайт — работать ли (у него режим бывает выключен ещё и рубильником в env).
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";

/** Выключенному режиму остатки нужны только для графика — раз в 10 минут. */
export const IDLE_SNAPSHOT_MS = 10 * 60_000;
/** Дольше месяца поставщик заказ не держит (то же окно у сверки отправленных). */
const OPEN_WINDOW_MS = 30 * 86_400_000;

type TickDb = Pick<PrismaClient, "wbSyncCursor" | "orderEvent">;
type Meta = { mode?: string; preorder?: unknown; snapshot?: { at?: string } };

/** Отправлено поставщику и ещё без итога. */
export async function rbxrubyOpenCount(db: Pick<PrismaClient, "orderEvent">, now = Date.now()): Promise<number> {
  const since = new Date(now - OPEN_WINDOW_MS);
  const events = await db.orderEvent.findMany({
    where: { type: { in: ["RBXRUBY_SUBMIT", "RBXRUBY_RESULT"] }, createdAt: { gte: since } },
    select: { type: true, payload: true },
  });
  const ext = (p: unknown) => String((p as { extId?: string } | null)?.extId);
  const closed = new Set(events.filter((e) => e.type === "RBXRUBY_RESULT").map((e) => ext(e.payload)));
  return events.filter((e) => e.type === "RBXRUBY_SUBMIT" && !closed.has(ext(e.payload))).length;
}

/** `mode` передаёт сайт (он знает рубильник); бот смотрит на кнопку из админки. */
export async function rbxrubyTickDue(db: TickDb, opts: { mode?: string; now?: number } = {}): Promise<boolean> {
  const now = opts.now ?? Date.now();
  const row = await db.wbSyncCursor.findUnique({ where: { stream: "rbxruby" }, select: { metadata: true } });
  const meta = (row?.metadata ?? {}) as Meta;
  if ((opts.mode ?? meta.mode) !== "off" || meta.preorder) return true;
  const age = now - Date.parse(meta.snapshot?.at ?? "");
  // Без снимка или с испорченной датой `age` — NaN: проверяем.
  if (!(age < IDLE_SNAPSHOT_MS)) return true;
  return (await rbxrubyOpenCount(db, now)) > 0;
}
