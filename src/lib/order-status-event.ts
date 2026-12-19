import "server-only";

import type { WbOrderStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { recordOrderMove } from "../../bots/shared/order-status";

/* ─────────────────────────────────────────────────────────────────────────────
   Журнал переходов статуса заказа (решение О5 от 03.09.2026).

   До этого у `WbOrder` не было записи о смене статуса. Момент «встал в очередь»
   и «выкуплен» ещё можно прочитать по `pendingAt` / `completedAt`, но «ушёл в
   ошибку», «отменён», «вернули к выкупу» — только по `updatedAt`, а он
   двигается от любой правки: от заметки, от избранного, от заморозки. Лента
   смены на таком поле показывала бы время последнего касания вместо времени
   события — и врала бы ровно там, где на неё смотрят.

   Запись — побочный эффект: она никогда не роняет действие админа. Заказ
   важнее записи о нём.
   ───────────────────────────────────────────────────────────────────────── */

// Формат записи и ключ — в `bots/shared/order-status.ts` (общий с `moveOrder`).
export { ORDER_STATUS_EVENT } from "../../bots/shared/order-status";

/**
 * Записать переход статуса, уже сделанный другим запросом. Новый код —
 * `moveOrder()` / `planOrderMove()` из `bots/shared/order-status.ts`: статус и
 * журнал одним вызовом.
 */
export async function recordOrderStatusChange(opts: {
  orderId: string;
  from: string | null;
  to: string;
  /** Кто сменил: `admin:Имя`, `bot`, `worker`, `client`. */
  actor: string;
  /** Причина, если она была названа (отмена, ошибка). */
  reason?: string | null;
  /** Что ещё полезно знать ленте: код, сумма, источник. */
  extra?: Record<string, unknown>;
}): Promise<void> {
  if (opts.from === opts.to) return;
  await recordOrderMove(prisma, { ...opts, to: opts.to as WbOrderStatus });
}
