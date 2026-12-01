import { PENDING_INFO_URL, PENDING_ROW, ROBLOX_TRANSACTIONS_URL, WB_CODES_ARTICLE } from "./robux-eta";
import type { PrismaClient } from "@prisma/client";
import { sendBuyerChatMessage } from "./wb-delivery-api";
import { decryptWbSecret, wbDeliveryCryptoReady } from "./wb-delivery-crypto";
import { resolveWbOrderChat } from "./wb-order-chat";

/* ─────────────────────────────────────────────────────────────────────────────
   Чат Wildberries как запасной канал до покупателя DBS.

   Замер 11.09.2026: из 151 VK-покупателя за 30 дней 37 не разрешили сообществу
   писать — и 17 закрытых заказов остались без единого слова о выкупе. При этом
   чат WB у тех же людей работает безупречно: именно им пришла ссылка на гейт,
   именно там они прислали код доставки.

   Хуже того, до сих пор мы этот канал сами и гасили: напоминания по гейту
   (`wb-delivery-sync`) прекращаются в ту секунду, когда покупатель активирует
   код, — то есть ровно тогда, когда общение переезжает в канал с доставкой 75 %.

   Здесь — узкая дверь обратно: сказать человеку то, чего он иначе не узнает.
   Не подмена ботов, а последний рубеж, когда бот уже промолчал.
   ───────────────────────────────────────────────────────────────────────── */

type Db = Pick<PrismaClient, "wbMarketplaceOrder" | "wbBuyerChat">;

export type WbChatNoticeResult =
  | { sent: true }
  | { sent: false; reason: "disabled" | "no_crypto" | "not_dbs" | "no_chat" | "cancelled" | "claim_open" | "send_failed" };

/**
 * Написать покупателю в чат WB по коду гейта.
 *
 * Возвращает причину отказа, а не бросает: вызывающий — путь уведомления о
 * выкупе, и он не имеет права падать из-за того, что письмо не ушло.
 */
export async function notifyBuyerViaWbChat(
  db: Db,
  wbCode: string,
  message: string,
  options: { skipIfClaimOpen?: boolean } = {},
): Promise<WbChatNoticeResult> {
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return { sent: false, reason: "disabled" };
  if (!wbDeliveryCryptoReady()) return { sent: false, reason: "no_crypto" };

  const order = await db.wbMarketplaceOrder.findFirst({
    where: { wbCode: { code: wbCode }, isTest: false },
    orderBy: { firstSeenAt: "desc" },
    select: {
      id: true,
      orderUid: true,
      isTest: true,
      cancelledAt: true,
      claimOpenedAt: true,
      chats: { select: { chatId: true, replySignEncrypted: true }, orderBy: { lastEventAt: "desc" }, take: 1 },
    },
  }).catch(() => null);

  if (!order) return { sent: false, reason: "not_dbs" };
  // Отменённый заказ — деньги вернулись; писать «заказ выкуплен» туда нельзя.
  if (order.cancelledAt) return { sent: false, reason: "cancelled" };
  /* Человек открыл возврат — подгонять его «создайте геймпасс» в этот момент
     значит спорить, а не помогать. На «заказ выкуплен» это не распространяется:
     там мы сообщаем свершившийся факт, и он как раз закрывает спор. */
  if (options.skipIfClaimOpen && order.claimOpenedAt) return { sent: false, reason: "claim_open" };
  // Своего чата у заказа корзины может не быть — тогда пишем в чат покупки.
  const replySign = (await resolveWbOrderChat(db, order))?.replySignEncrypted;
  if (!replySign) return { sent: false, reason: "no_chat" };

  try {
    await sendBuyerChatMessage(decryptWbSecret(replySign, "reply-sign"), message);
    return { sent: true };
  } catch (error) {
    console.warn("[wb-chat-notify] WB не принял сообщение:", (error as Error)?.message ?? error);
    return { sent: false, reason: "send_failed" };
  }
}

/**
 * Текст «заказ выкуплен» для чата WB: без HTML, без кнопок, без ссылок на
 * сторонние площадки — WB их не любит, а человеку нужен сам факт.
 *
 * Срок Pending не называем (26.10.2026): Roblox стал держать его дольше 7 дней,
 * и любая дата превращалась в нарушенное обещание. Говорим одно — с нашей
 * стороны всё, дальше решает Roblox.
 */
export function wbChatCompletedMessage(amount: number, nick: string | null): string {
  const who = nick ? ` на ник ${nick}` : "";
  const pending =
    `Robux приходят в Roblox со статусом Pending. С нашей стороны всё сделано — ` +
    `дальше всё зависит от Roblox: когда перевести их на баланс, он решает сам.`;
  return (
    `Ваш заказ выполнен: ${amount} R$${who} отправлены через геймпасс.\n\n` +
    `${pending}\n\n` +
    `Проверить можно в Roblox: раздел Transactions, строка Pending.\n\n` +
    `P.S. Хотите в следующий раз без ожидания — возьмите код пополнения: артикул ${WB_CODES_ARTICLE} на WB. ` +
    `Код вводится на roblox.com/redeem, Robux сразу на балансе.\n\n` +
    `Если робуксы не появились — напишите сюда, разберёмся.`
  );
}

/**
 * ⏳ «Робуксы у Roblox в Pending» — через сутки после выкупа, в чат WB
 * (01.12.2026, владелец: «полезно, сделай»).
 *
 * Зачем: «заказ выполнен» уходит в TG/ВК, а отзыв пишут на WB — часто другой
 * человек (родитель платил, ребёнок в TG). 22 заказа получили ★1 «робуксы не
 * пришли» через 1–3 недели ПОСЛЕ выкупа, когда робуксы уже стояли в Pending.
 * Одно сообщение на заказ; срок не называем (26.10.2026), только где смотреть
 * и что делать, если там меньше. Скриншоты — на нашей странице /pending.
 */
/** Пишем днём по Москве (10:00–20:59): это забота, а не будильник. */
export function pendingCheckinHourOk(now: Date): boolean {
  const mskHour = (now.getUTCHours() + 3) % 24;
  return mskHour >= 10 && mskHour < 21;
}

export function wbChatPendingCheckinMessage(amount: number, nick: string | null): string {
  const who = nick ? ` на ник ${nick}` : "";
  return (
    `Здравствуйте! По вашему заказу: ${amount} R$${who} мы уже отправили — геймпасс выкуплен.\n\n` +
    `Сейчас робуксы у Roblox в статусе Pending: Roblox сам придерживает каждую покупку геймпасса и потом переводит робуксы на баланс. ` +
    `Поэтому на балансе их пока не видно — так и должно быть, с нашей стороны всё сделано.\n\n` +
    `Как проверить: откройте ${ROBLOX_TRANSACTIONS_URL} в браузере (в приложении Roblox этой страницы нет) → вкладка Summary → строка ${PENDING_ROW}. ` +
    `Там должно быть число не меньше ${amount}.\n\n` +
    `Скриншоты, где это: ${PENDING_INFO_URL}\n\n` +
    `Если в этой строке меньше ${amount} — пришлите сюда скриншот страницы, разберёмся.`
  );
}

/**
 * «Код активирован, а геймпасса нет» — для чата WB.
 *
 * Напоминания по гейту (до активации) идут в тот же чат и работают безупречно,
 * а после активации общение переезжало в TG/VK — канал с доставкой 75 %. У
 * недостижимого покупателя это означало тишину навсегда: крон откатывает
 * уровень при недоставке, и 18 из 20 застрявших заказов на 11.09.2026 стояли
 * с `remindersSent = 0`, старейший — 26 дней.
 *
 * Текст умышленно не повторяет гейтовые напоминания: там «заберите робуксы»,
 * здесь — «вы уже начали, остался геймпасс».
 */
export function wbChatGamepassNudgeMessage(amount: number, guideUrl: string, level: number): string {
  const head = level >= 3
    ? `Ваши ${amount} R$ всё ещё ждут — заказ открыт, но геймпасса для зачисления пока нет.`
    : `Вы начали получение ${amount} R$, остался один шаг: создать геймпасс, на который мы их отправим.`;
  return (
    `${head}\n\n` +
    `Пошаговая инструкция (код уже подставлен, вводить не нужно):\n${guideUrl}\n\n` +
    `Если что-то не получается — напишите сюда, поможем прямо здесь.`
  );
}
