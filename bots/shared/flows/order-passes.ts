/* ─────────────────────────────────────────────────────────────────────────────
   Пассы на заказ — одна запись на все пути (27.12.2026): ключ из бота, чата WB
   и админки, набор из чата, разбиение руками.

   Создание и проверка пассов идут десятки секунд. До этого трое из пяти писали
   заказ не глядя, что с ним стало за это время: выкупленный или отменённый
   заказ вернулся бы в очередь на выкуп. Теперь пишем, только если статус и пасс
   заказа те же, что были в начале, и ни одна часть не куплена.
   ───────────────────────────────────────────────────────────────────────── */

import type { WbOrderStatus } from "@prisma/client";
import { moveOrder, type OrderMoveDb } from "../order-status";

export const passUrl = (passId: string | number) => `https://www.roblox.com/game-pass/${passId}`;

/** Ответ админу, когда заказ успели изменить. */
export const ORDER_CHANGED_TEXT = "Заказ уже изменили, пока шло это действие. Обновите карточку и посмотрите, что с ним.";

class OrderChanged extends Error {}

export type PutPassesInput = {
  /** Каким заказ был, когда действие началось. */
  order: { id: string; status: string; gamepassUrl: string | null; pendingAt?: Date | string | null };
  /** По порядку выкупа; больше одного — набор частями (`WbOrderGamepass`). */
  passes: { gamepassId: string | number; amount: number }[];
  /** Набор ещё не полный: ставим первый пасс, а заказ остаётся где был. */
  partial?: boolean;
  /** Остальные поля заказа: ник, заметка. */
  data?: Record<string, unknown>;
  actor: string;
  reason?: string;
  extra?: Record<string, unknown>;
  now?: Date;
  /** Ещё записи той же транзакцией. */
  also?: (tx: any) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
};

/** `false` — заказ успели изменить: не записано ничего. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function putPassesOnOrder(db: any, input: PutPassesInput): Promise<boolean> {
  const { order, passes } = input;
  const now = input.now ?? new Date();
  const where = { gamepassUrl: order.gamepassUrl };
  const data = { ...input.data, gamepassUrl: passUrl(passes[0].gamepassId) };
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await db.$transaction(async (tx: any) => {
      if (input.partial) {
        const { count } = await tx.wbOrder.updateMany({ where: { id: order.id, status: order.status, ...where }, data });
        if (count !== 1) throw new OrderChanged();
        return;
      }
      const { moved } = await moveOrder(tx as OrderMoveDb, {
        orderId: order.id, from: order.status as WbOrderStatus, to: "PENDING", where,
        actor: input.actor, reason: input.reason, extra: input.extra, now,
        data: {
          ...data,
          pendingAt: order.status === "PENDING" ? order.pendingAt ?? now : now,
          rejectionReason: null, buyoutErrorCode: null, adminId: null,
        },
      });
      if (!moved || await tx.wbOrderGamepass.count({ where: { orderId: order.id, purchasedAt: { not: null } } })) throw new OrderChanged();
      await tx.wbOrderGamepass.deleteMany({ where: { orderId: order.id } });
      if (passes.length > 1) {
        await tx.wbOrderGamepass.createMany({
          data: passes.map((pass, position) => ({
            orderId: order.id, gamepassId: String(pass.gamepassId), gamepassUrl: passUrl(pass.gamepassId), amount: pass.amount, position,
          })),
        });
      }
      await input.also?.(tx);
    });
    return true;
  } catch (error) {
    if (error instanceof OrderChanged) return false;
    throw error;
  }
}
