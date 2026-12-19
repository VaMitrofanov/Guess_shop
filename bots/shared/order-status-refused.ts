/* ─────────────────────────────────────────────────────────────────────────────
   Отказ строгого режима — админам в «Сделать» (с 21.12.2026, `order-status-strict.ts`).

   `moveOrder()` пишет отказ в журнал заказа (`ORDER_STATUS_REFUSED`) из любого
   процесса — Web, TG, ВК. Шлёт один крон TG: курсор в `WbSyncCursor`
   (`status-refused-alert`), за проход — не больше десяти карточек.
   ───────────────────────────────────────────────────────────────────────── */

import { escapeHtml } from "./notify";
import { orderStatusWord } from "./notify-format";
import { ORDER_STATUS_REFUSED_EVENT } from "./order-status-strict";

export const REFUSED_ALERT_STREAM = "status-refused-alert";
const BATCH = 10;
/** Первый проход без курсора смотрит назад не дальше суток. */
const FIRST_LOOKBACK_MS = 24 * 60 * 60 * 1000;

type RefusedEvent = { id: string; createdAt: Date; payload: unknown; order: { wbCode: string } | null };

export type RefusedAlertDb = {
  orderEvent: { findMany: (args: unknown) => Promise<RefusedEvent[]> };
  wbSyncCursor: {
    findUnique: (args: unknown) => Promise<{ cursor: string | null } | null>;
    upsert: (args: unknown) => Promise<unknown>;
  };
};

/** Карточка отказа (HTML Telegram). */
export function refusedAlertText(input: { wbCode: string | null; from: string | null; to: string; actor: string; reason?: string | null }): string {
  const from = input.from ? orderStatusWord(input.from) : "—";
  return [
    `🚫 <b>Строгий режим: переход не выполнен</b>${input.wbCode ? ` — <code>${escapeHtml(input.wbCode)}</code>` : ""}`,
    `${escapeHtml(from)} → ${escapeHtml(orderStatusWord(input.to))} · ${escapeHtml(input.actor)}${input.reason ? ` · ${escapeHtml(input.reason)}` : ""}`,
    "Заказ остался, где был; строгость снята до новой чистой недели — повтор пройдёт. Законный путь — добавить в ORDER_TRANSITIONS.",
  ].join("\n");
}

function payloadOf(raw: unknown): { from: string | null; to: string; actor: string; reason: string | null } | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.to !== "string" || typeof p.actor !== "string") return null;
  return {
    from: typeof p.from === "string" ? p.from : null,
    to: p.to,
    actor: p.actor,
    reason: typeof p.reason === "string" ? p.reason : null,
  };
}

/** Новые отказы → карточки; возвращает, сколько отправлено. */
export async function sweepRefusedMoves(db: RefusedAlertDb, send: (html: string) => Promise<void>, now = new Date()): Promise<number> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: REFUSED_ALERT_STREAM }, select: { cursor: true } });
  const parsed = row?.cursor ? new Date(row.cursor) : null;
  const since = parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date(now.getTime() - FIRST_LOOKBACK_MS);
  const events = await db.orderEvent.findMany({
    where: { type: ORDER_STATUS_REFUSED_EVENT, createdAt: { gt: since } },
    orderBy: { createdAt: "asc" },
    take: BATCH,
    select: { id: true, createdAt: true, payload: true, order: { select: { wbCode: true } } },
  });
  let sent = 0;
  let last = since;
  for (const ev of events) {
    const p = payloadOf(ev.payload);
    if (p) {
      await send(refusedAlertText({ wbCode: ev.order?.wbCode ?? null, ...p })).catch(() => undefined);
      sent += 1;
    }
    last = ev.createdAt;
  }
  if (events.length > 0 || !row) {
    await db.wbSyncCursor.upsert({
      where: { stream: REFUSED_ALERT_STREAM },
      create: { stream: REFUSED_ALERT_STREAM, cursor: last.toISOString(), lastSuccessAt: now },
      update: { cursor: last.toISOString(), lastSuccessAt: now },
    });
  }
  return sent;
}
