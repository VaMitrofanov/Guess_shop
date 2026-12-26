/* ─────────────────────────────────────────────────────────────────────────────
   📦 Кончаются карточки WB: увед один раз на падение уровня.

   Уровень лежит в базе (`WbSyncCursor`, поток `wb-code-stock-alert`). До
   26.12.2026 он жил в памяти бота, и каждый перезапуск — то есть каждая
   выкатка — заново слал «300 R$ — осталось 2 шт, критично» про номинал, который
   не продаётся с сентября.
   ───────────────────────────────────────────────────────────────────────── */

import { sendAdminNotice } from "./admin-notice";
import { updateCursorJson, type CursorJsonDb } from "./cursor-json";
import type { AdminNotice } from "./notify-format";

export const CODE_STOCK_STREAM = "wb-code-stock-alert";
const LOW = 10;
const CRITICAL = 3;

export type StockLevel = "low" | "critical";
type Levels = Record<string, StockLevel>;

/** Что изменилось: по каким номиналам пора сказать и какие уровни запомнить. */
export function stockAlert(stock: ReadonlyMap<number, number>, before: Levels): { fell: { denomination: number; left: number }[]; levels: Levels } {
  const levels: Levels = {};
  const fell: { denomination: number; left: number }[] = [];
  for (const [denomination, left] of [...stock].sort(([a], [b]) => a - b)) {
    if (left > LOW) continue;
    const was = before[denomination];
    // Довезли пару карточек (2 → 8) — это не новость и не повод кричать на обратном пути.
    const level: StockLevel = left <= CRITICAL || was === "critical" ? "critical" : "low";
    levels[denomination] = level;
    if (level !== was) fell.push({ denomination, left });
  }
  return { fell, levels };
}

export function stockNotice(fell: { denomination: number; left: number }[]): AdminNotice {
  return {
    marker: fell.some((d) => d.left <= CRITICAL) ? "urgent" : "action",
    zone: "СИСТЕМА",
    title: "кончаются карточки WB",
    lines: fell.map((d) => `<b>${d.denomination.toLocaleString("ru-RU")} R$</b> — ${d.left === 0 ? "закончились" : `осталось ${d.left} шт.`}`),
  };
}

type Db = CursorJsonDb & {
  wbCode: {
    groupBy(args: unknown): Promise<{ denomination: number; _count: { _all: number } }[]>;
    findMany(args: unknown): Promise<{ denomination: number }[]>;
  };
  wbSyncCursor: { findUnique(args: unknown): Promise<{ metadata: unknown } | null> };
};

/** Проверить остатки. Зовёт TG-бот раз в полчаса. */
export async function checkCodeStock(db: Db, send: typeof sendAdminNotice = sendAdminNotice): Promise<void> {
  const [all, available, row] = await Promise.all([
    // Номинал, у которого кончилось всё, в группировку свободных не попадает.
    db.wbCode.findMany({ distinct: ["denomination"], where: { isTest: false }, select: { denomination: true } }),
    db.wbCode.groupBy({ by: ["denomination"], where: { status: "AVAILABLE", isTest: false }, _count: { _all: true } }),
    db.wbSyncCursor.findUnique({ where: { stream: CODE_STOCK_STREAM }, select: { metadata: true } }),
  ]);
  const stock = new Map(all.map((d) => [d.denomination, 0]));
  for (const group of available) stock.set(group.denomination, group._count._all);

  const before = ((row?.metadata as { levels?: Levels } | null)?.levels ?? {}) as Levels;
  const { fell, levels } = stockAlert(stock, before);
  // Не дошло никому — уровень не запоминаем: повторим через полчаса.
  if (fell.length > 0 && await send(stockNotice(fell)) === 0) return;
  if (JSON.stringify(levels) !== JSON.stringify(before)) await updateCursorJson(db, CODE_STOCK_STREAM, () => ({ levels }));
}
