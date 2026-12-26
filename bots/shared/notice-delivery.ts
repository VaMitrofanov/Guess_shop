/* ─────────────────────────────────────────────────────────────────────────────
   След доставки «заказ выкуплен» — одно ядро на сайт и ботов (26.12.2026; до
   этого жило двумя зеркалами, которые «менять синхронно»).

   Разбор `49ANALQ` (08.09.2026). Заказ выкупили 5 сентября, покупательница об
   этом не узнала и через три дня пришла с «долго в обработке»: отказ Telegram
   глотался на трёх уровнях и не оставлял следа ни в заказе, ни в уведах. Теперь
   исход — строка в заметке заказа, а недоставка — увед.

   12.09.2026: 24,5 % VK-покупателей не разрешили сообществу писать вовсе,
   поэтому у недоставки есть запасной канал — чат Wildberries.
   ───────────────────────────────────────────────────────────────────────── */

import { queueAdminDigest } from "./admin-digest";
import { sendAdminNotice } from "./admin-notice";
import { escapeHtml } from "./notify";
import { orderRef } from "./notify-format";
import { notifyBuyerViaWbChat, wbChatCompletedMessage, type WbChatNoticeResult } from "./wb-chat-notify";

export interface CompletedNoticeResult {
  delivered: boolean;
  bonusDelivered: boolean;
  channel: "tg" | "vk" | "none";
}

export function completedNoticeAuditLine(
  result: CompletedNoticeResult,
  stamp: string,
  rescuedViaWbChat = false,
): string {
  if (rescuedViaWbChat) {
    const via = result.channel === "none" ? "ни TG, ни VK" : result.channel.toUpperCase();
    return `[УВЕД ${stamp}] чат WB: о выкупе сказали там (${via} не принял)`;
  }
  if (result.channel === "none") {
    return `[УВЕД-НЕ-ДОШЛО ${stamp}] у покупателя нет ни TG, ни VK — сказать о выкупе некому`;
  }
  const via = result.channel.toUpperCase();
  if (!result.delivered) {
    return `[УВЕД-НЕ-ДОШЛО ${stamp}] ${via} не принял «заказ выкуплен» — покупатель НЕ знает, что заказ закрыт`;
  }
  if (!result.bonusDelivered) {
    return `[УВЕД ${stamp}] ${via}: о выкупе сказали, второе сообщение (бонус/отзыв) не дошло`;
  }
  return `[УВЕД ${stamp}] ${via}: покупатель извещён о выкупе`;
}

type NoticeDb = {
  wbOrder: {
    findUnique: (args: unknown) => Promise<{ adminNote: string | null } | null>;
    update: (args: unknown) => Promise<unknown>;
  };
  wbMarketplaceOrder: unknown;
  adminDigestItem: unknown;
};

const NOTE_LIMIT = 2000;

/**
 * Последняя попытка достучаться: чат Wildberries.
 *
 * Зовётся только когда основное сообщение НЕ дошло — «выкуплено» в чате WB
 * рядом с доставленным ботом дублем выглядело бы как сбой, а не как забота.
 */
export async function rescueCompletedNotice(
  db: { wbMarketplaceOrder: unknown },
  input: { wbCode: string; amount: number; robloxUsername?: string | null; completedAt?: Date | null },
): Promise<WbChatNoticeResult> {
  return notifyBuyerViaWbChat(
    db as never,
    input.wbCode,
    wbChatCompletedMessage(input.amount, input.robloxUsername ?? null),
  ).catch((error) => {
    console.warn("[notice-delivery] запасной канал WB упал:", (error as Error)?.message ?? error);
    return { sent: false, reason: "send_failed" as const };
  });
}

/**
 * Записать исход и, если человек ничего не получил, разбудить админов.
 *
 * Никогда не бросает: заказ уже выкуплен, и запись о письме не имеет права
 * ломать закрытие. Будим только когда человек правда не знает: сказали через чат
 * WB или не дошло одно второе сообщение — строкой в суточную сводку.
 */
export async function recordCompletedNotice(
  db: NoticeDb,
  input: {
    orderId: string;
    wbCode: string;
    amount: number;
    userDisplay: string;
    robloxUsername?: string | null;
    completedAt?: Date | null;
    result: CompletedNoticeResult;
  },
): Promise<void> {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");

  // Человек не узнал о выкупе ни от TG, ни от VK — пробуем чат WB.
  const rescue = input.result.delivered
    ? null
    : await rescueCompletedNotice(db, input);
  const rescued = rescue?.sent === true;
  const line = completedNoticeAuditLine(input.result, stamp, rescued);

  try {
    const order = await db.wbOrder.findUnique({ where: { id: input.orderId }, select: { adminNote: true } });
    const current = order?.adminNote?.trim() ?? "";
    if (!current.split("\n").includes(line)) {
      await db.wbOrder.update({
        where: { id: input.orderId },
        data: { adminNote: (current ? `${current}\n${line}` : line).slice(-NOTE_LIMIT) },
      });
    }
  } catch (error) {
    console.warn("[notice-delivery] не записали след доставки:", (error as Error)?.message ?? error);
  }

  if (input.result.delivered && input.result.bonusDelivered) return;

  if (rescued || input.result.delivered) {
    const what = rescued ? "TG/VK не принял «выкуплено» — сказали в чат WB" : "второе сообщение (отзыв, бонус) не дошло";
    await queueAdminDigest(db as never, `📵 <code>${escapeHtml(input.wbCode)}</code> · ${what}`);
    return;
  }

  // Человек заплатил, заказ закрыт, а он об этом не знает.
  await sendAdminNotice({
    marker: "urgent",
    zone: "ВЫКУП",
    title: "покупатель НЕ извещён о выкупе",
    lines: [
      orderRef({ code: input.wbCode, denomination: input.amount }, [escapeHtml(input.userDisplay)]),
      `📵 Telegram/VK не принял сообщение о выкупе${rescue ? ` · чат WB тоже не сработал (${rescue.reason})` : ""}`,
    ],
    next: "написать покупателю лично: он не знает, что заказ закрыт",
  }, { code: input.wbCode });
}
