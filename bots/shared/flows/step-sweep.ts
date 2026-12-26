/* ─────────────────────────────────────────────────────────────────────────────
   Сверка шага с базой — один сценарий на TG и ВК (волна 2, 15.12.2026; были
   `sweepStaleOrderState` и `sweepStaleVkOrderState`, 55/63 строки).

   Бот ждёт от человека ник, ссылку или ключ по заказу, а заказ тем временем
   уехал дальше: пасс выбрали на сайте, менеджер привязал руками, заказ
   выкуплен. Отвечать «ник не похож на ник» или «это не ключ» в такой момент —
   врать. Поэтому перед разбором ввода сверяемся с базой:

     • "valid"   — заказ всё ещё ждёт пасс (AWAITING_GAMEPASS / REJECTED), человек
                   сам нажал «Изменить заказ», или база недоступна: разбираем как обычно;
     • "cleared" — шаги сняты, а прислали действующий код WB: пусть активируется штатно;
     • "replied" — шаги сняты, человеку честно сказали, где заказ сейчас.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { escapeHtml } from "../notify";
import { FLOW, type FlowPlatform, type FlowScreen } from "./screen";
import { exactCode } from "../search-keys";

export type StepSweep = "valid" | "cleared" | "replied";

export interface StepSweepChannel {
  platform: FlowPlatform;
  /** Покупатель сам нажал «Изменить заказ» — заказ в очереди менять можно (JDDR6UB). */
  changeAllowed(wbCode: string, status: string): boolean;
  /**
   * Снять шаги этого заказа: ссылка, ник, ключ и показанный план — «Подтвердить»
   * не должен оформить набор по разбору заказа, который уже уехал дальше.
   */
  clearSteps(): void;
  show(screen: FlowScreen): Promise<void>;
}

const STATUS_BUTTON = { id: FLOW.status, label: "📊 Мой заказ", tone: "primary" as const };

/** Что сказать о заказе, который уже не ждёт пасс. */
export function staleStepScreen(order: { status: string; wbCode: string }): FlowScreen {
  const code = `<code>${escapeHtml(order.wbCode)}</code>`;
  if (order.status === "PENDING" || order.status === "IN_PROGRESS") {
    return {
      text:
        `✅ По заказу ${code} всё уже принято — он в очереди на выкуп, ничего присылать не нужно.\n\n` +
        "Как выкупим — сразу напишу сюда 💛",
      rows: [[STATUS_BUTTON]],
    };
  }
  if (order.status === "COMPLETED") {
    return {
      text: `🎉 Заказ ${code} уже выполнен!\n\nХотите ещё робуксов? Оформите прямой заказ — без карты WB, быстрее и выгоднее.`,
      rows: [
        [{ id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" }],
        [STATUS_BUTTON],
      ],
    };
  }
  if (order.status === "AWAITING_PAYMENT" || order.status === "PAYMENT_PENDING") {
    return {
      text: `💳 Заказ ${code} ждёт оплату — реквизиты выше в чате. После оплаты пришлите скрин сюда.`,
      rows: [[STATUS_BUTTON]],
    };
  }
  return { text: `ℹ️ Статус заказа ${code} изменился — проверьте кнопкой ниже.`, rows: [[STATUS_BUTTON]] };
}

export async function sweepStaleStep(db: PrismaClient, ch: StepSweepChannel, wbCode: string, text: string): Promise<StepSweep> {
  let order: { status: string; wbCode: string } | null = null;
  try {
    order = await db.wbOrder.findFirst({ where: { wbCode }, select: { status: true, wbCode: true } });
  } catch {
    return "valid";
  }
  if (!order || order.status === "AWAITING_GAMEPASS" || order.status === "REJECTED") return "valid";
  if (ch.changeAllowed(order.wbCode, order.status)) return "valid";

  ch.clearSteps();

  // Действующий код WB не глотаем — пусть активируется штатно.
  if (/^[A-Za-z0-9]{7}$/.test(text) && /[A-Za-z]/.test(text)) {
    const codeExists = await db.wbCode.findFirst({
      where: { code: exactCode(text) },
      select: { id: true },
    }).catch(() => null);
    if (codeExists) return "cleared";
  }

  await ch.show(staleStepScreen(order));
  return "replied";
}
