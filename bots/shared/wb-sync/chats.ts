/* ─────────────────────────────────────────────────────────────────────────────
   💬 Чаты Wildberries: справочник чатов, разбор событий по одному, ответы покупателю.
   ───────────────────────────────────────────────────────────────────────── */

import { wbChatAiTakesOver, wbChatImageIds } from "../wb-chat-ai";
import { fetchBuyerChatEvents, fetchBuyerChats, sendBuyerChatMessage } from "../wb-delivery-api";
import { safeDate, wbChatClientName, type WbChat, type WbChatEvent } from "../wb-delivery-contract";
import {
  decryptWbSecret,
  encryptWbSecret,
  extractDeliveryCode,
  redactWbChatText,
  wbDeliveryCryptoReady,
  wbSecretHolds,
  containsSecretToken,
} from "../wb-delivery-crypto";
import { wbDeliverySecretIsLive } from "../wb-delivery-policy";
import { collectManualChatAlerts } from "../wb-manual-chat-alert";
import { codeCardName } from "../wb-question-templates";
import { notifyDbsBuyerMessage, notifyDbsChatEventSkipped, notifyDbsManualChatWaiting } from "../wb-delivery-admin-notify";
import { findGamepassRefsInChatText, tryAttachGamepassFromChat, type ChatGamepassDb } from "../wb-chat-gamepass";
import { markChatPassDecided } from "../wb-chat-pass-pickup";
import { supportChannelMode } from "../support-ai";
import { handleWbChatKey, redirectWbBuyerToBot } from "../wb-chat-key";
import { isDbUnavailable } from "../db-errors";
import { dbsRef } from "../wb-dbs-thread";
import { notifyBuyerViaWbChat } from "../wb-chat-notify";
import { identityLinesFor } from "../buyer-identity";
import { buildRobuxEtaWbChat, isArrivalQuestion } from "../robux-eta";
import { COURIER_REPLY_WINDOW_MS, courierReplyText, isCourierQuestion } from "../wb-courier-reply";
import { detectWbOperatorCommand, requestWbOrderCancel, resumeWbOrderCancel, WB_CANCEL_BY_SELLER_CHAT } from "../wb-cancel-mode";
import {
  audit,
  CHATS_STREAM,
  type Db,
  EVENTS_STREAM,
  isBuyerSender,
  safeErrorCode,
  touchCursor,
  type WbDeliverySyncResult,
} from "./core";
import { captureDeliveryCode, markCodeRequested, tryAutoRequestCode } from "./codes";

function chatOrderWhere(chat: WbChat) {
  const rid = chat.goodCard?.rid;
  return rid ? { rid } : null;
}

/** WB publishes the buyer's name on the chat, never on the DBS order. Storing
 * it the moment it appears is what lets an operator recognise the order that
 * matches a WB conversation instead of comparing eight-digit numbers.
 *
 * Written once and never overwritten: a name already on the order was seen
 * earlier and is just as good, and re-writing it on every cycle would churn
 * `updatedAt` and reshuffle the queue. */
async function rememberBuyerName(
  db: Db,
  order: { id: string; buyerName: string | null },
  clientName: string | undefined,
  out: WbDeliverySyncResult,
) {
  if (!clientName || order.buyerName) return;
  await db.wbMarketplaceOrder.update({ where: { id: order.id }, data: { buyerName: clientName } });
  order.buyerName = clientName;
  await audit(db, order.id, "BUYER_NAME_RESOLVED", `buyer-name:${order.id}`, { source: "chat" }).catch(() => {});
  out.buyerNames += 1;
}

/** Справочник чатов: WB каждую минуту отдаёт одни и те же 500 чатов с теми же
 * подписями, поэтому сначала сверяем с базой одним запросом, пишем только новое. */
export async function syncChatDirectory(db: Db, out: WbDeliverySyncResult) {
  const { result: chats } = await fetchBuyerChats();
  const [orders, stored] = await Promise.all([
    db.wbMarketplaceOrder.findMany({
      where: { rid: { in: chats.flatMap((chat) => chatOrderWhere(chat)?.rid ?? []) } },
      select: { id: true, rid: true, buyerName: true, chatState: true },
    }),
    db.wbBuyerChat.findMany({
      where: { chatId: { in: chats.map((chat) => chat.chatID) } },
      select: { chatId: true, marketplaceOrderId: true, replySignEncrypted: true },
    }),
  ]);
  const orderByRid = new Map(orders.map((order) => [order.rid, order]));
  const storedById = new Map(stored.map((chat) => [chat.chatId, chat]));
  const cryptoReady = wbDeliveryCryptoReady();
  for (const chat of chats) {
    const rid = chatOrderWhere(chat)?.rid;
    const order = rid ? orderByRid.get(rid) ?? null : null;
    if (order) await rememberBuyerName(db, order, wbChatClientName(chat), out);
    const known = storedById.get(chat.chatID);
    const newSign = chat.replySign && cryptoReady && !wbSecretHolds(known?.replySignEncrypted, chat.replySign, "reply-sign")
      ? encryptWbSecret(chat.replySign, "reply-sign")
      : undefined;
    const newOrder = Boolean(order && known?.marketplaceOrderId !== order.id);
    if (!known || newSign || newOrder) {
      await db.wbBuyerChat.upsert({
        where: { chatId: chat.chatID },
        create: {
          chatId: chat.chatID,
          marketplaceOrderId: order?.id,
          replySignEncrypted: newSign,
        },
        update: {
          marketplaceOrderId: order?.id,
          ...(newSign ? { replySignEncrypted: newSign } : {}),
        },
      });
    }
    if (order && order.chatState === "WAITING_BUYER_CHAT") {
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { chatState: "READY" },
      });
    }
    out.chats += 1;
  }
  await touchCursor(db, CHATS_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date(), lastErrorCode: null });
}

function eventSentAt(event: WbChatEvent): Date {
  if (event.addTime) return safeDate(event.addTime);
  if (event.addTimestamp) {
    const ms = event.addTimestamp > 10_000_000_000 ? event.addTimestamp : event.addTimestamp * 1_000;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return new Date();
}

function eventRid(event: WbChatEvent): string | undefined {
  return event.message.attachments?.goodCard?.rid;
}

/** Сообщение, в котором нет ничего, кроме кода доставки.
 *
 * Такое сообщение целиком обрабатывает автоматика: код захватывается,
 * доставка закрывается, гейт уходит — оператору делать нечего, и в живой
 * карточке всё это уже видно строкой «код получен». Отдельное «сообщение
 * покупателя» на него было шумом ровно там, где заказ идёт лучше всего.
 *
 * Если рядом с цифрами написано хоть слово — «а куда его вводить?» — это уже
 * вопрос человеку, и уведомление уходит как обычно. */
function isNothingButDeliveryCode(rawText: string, deliveryCode: string | null): boolean {
  if (!deliveryCode) return false;
  return !/\p{L}/u.test(rawText);
}

/** 800code, 1000code и прочие ручные заказы: покупатель пишет, никто не ответил (23.11.2026). */
export async function alertManualOrderChats(db: Db) {
  const alerts = await collectManualChatAlerts(db as never);
  for (const alert of alerts) {
    let deliveryCode: string | null = null;
    if (alert.deliveryCodeEncrypted && wbDeliveryCryptoReady()) {
      try { deliveryCode = decryptWbSecret(alert.deliveryCodeEncrypted, "delivery-code"); } catch { deliveryCode = null; }
    }
    notifyDbsManualChatWaiting(await dbsRef(db, alert.orderId, alert.wbOrderId), {
      product: codeCardName(alert) ?? "ручной заказ",
      firstAt: alert.firstAt,
      texts: alert.texts,
      deliveryCode,
    });
  }
}

/** Не чаще одного автоответа про робуксы на чат за это окно. */
const ROBUX_ETA_CHAT_WINDOW_MS = 6 * 60 * 60_000;

/**
 * «Где робуксы?» в чате WB (23.10.2026). Покупатель DBS спрашивает там же, где
 * ему писали про доставку, а сообщения по закрытому заказу до оператора даже
 * не доходили. Отвечаем «робуксы в Pending, с нашей стороны всё, дальше решает
 * Roblox» — только по выкупленному заказу и не чаще раза в 6 часов на чат.
 * Срока нет (26.10.2026), поэтому оператора зовём, когда человек спрашивает
 * СНОВА после уже полученного ответа: тогда проблема может быть настоящей. Выключатель —
 * `WB_CHAT_ROBUX_ETA=off`.
 */
async function answerRobuxQuestionInChat(
  db: Db,
  order: { id: string; wbOrderId: string; cancelledAt: Date | null },
  chatId: string,
  rawText: string,
): Promise<void> {
  if (process.env.WB_CHAT_ROBUX_ETA === "off") return;
  if (order.cancelledAt) return;
  const ref = await dbsRef(db, order.id, order.wbOrderId);
  if (!ref.code) return;
  const buyout = await db.wbOrder.findUnique({
    where: { wbCode: ref.code },
    select: { status: true, amount: true, completedAt: true },
  });
  if (!buyout || buyout.status !== "COMPLETED" || !buyout.completedAt) return;
  const reply = buildRobuxEtaWbChat([{ amount: buyout.amount, completedAt: buyout.completedAt }], new Date(), rawText);
  // Включён ИИ чата WB — он ответит на то, на что промолчал автоответ, и сам
  // позовёт человека; второй увед про то же сообщение не нужен.
  const aiAnswers = (await supportChannelMode(db, "wb_chat").catch(() => "off")) === "on";
  // Выкуп старше 30 дней — автоответу сказать нечего, а молчать нельзя:
  // сообщения по выкупленному заказу иначе не видит никто (21.11.2026).
  if (!reply) {
    if (!aiAnswers) notifyDbsBuyerMessage(ref, rawText, await identityLinesFor(db, order.id, { short: true }));
    return;
  }

  const bucket = Math.floor(Date.now() / ROBUX_ETA_CHAT_WINDOW_MS);
  const key = `robux-eta:${chatId}:${bucket}`;
  const already = await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: key }, select: { id: true } });
  if (already) return;
  const answeredBefore = await db.wbMarketplaceEvent.findFirst({
    where: { marketplaceOrderId: order.id, type: "ROBUX_ETA_ANSWERED" },
    select: { id: true },
  });
  const sent = await notifyBuyerViaWbChat(db, ref.code, reply.text, { skipIfClaimOpen: true });
  if (sent.sent) {
    await audit(db, order.id, "ROBUX_ETA_ANSWERED", key, { repeat: !!answeredBefore });
  }
  // Барьер: первый вопрос закрывает автоответ; повторный — раз на окно оператору.
  // Автоответ не ушёл — вопрос обязан дойти до человека: с 19 по 21.11.2026 текст
  // был длиннее лимита WB (1255 > 1000), отправка падала, и «где робуксы» по
  // выкупленным заказам не видел никто — ни покупатель, ни админы.
  if (answeredBefore || (!sent.sent && !aiAnswers)) notifyDbsBuyerMessage(ref, rawText, await identityLinesFor(db, order.id, { short: true }));
}

/**
 * 🚚 «Где курьер?» (15.11.2026). Вопрос про курьера/доставку/ПВЗ, пока кода
 * доставки у нас нет и первое приглашение уже ушло: отвечаем, что курьера не
 * будет и нужен код. Не чаще раза в 6 ч на чат. Возвращает `true`, когда это
 * ПЕРВЫЙ такой ответ по заказу — тогда админам увед не шлём; повторный вопрос
 * уходит оператору как обычно. Выключатель — `WB_CHAT_COURIER_REPLY=off`.
 */
async function answerCourierQuestionInChat(
  db: Db,
  order: { id: string; chatState: string; completedAt: Date | null; cancelledAt: Date | null; cancelRequestedAt?: Date | null; isTest: boolean },
  chatId: string,
): Promise<boolean> {
  if (process.env.WB_CHAT_COURIER_REPLY === "off") return false;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return false;
  if (order.isTest || order.completedAt || order.cancelledAt || order.cancelRequestedAt) return false;
  // Первое сообщение закрывает приглашение `tryAutoRequestCode` — там то же самое.
  if (order.chatState === "WAITING_BUYER_CHAT" || order.chatState === "READY") return false;
  const fresh = await db.wbMarketplaceOrder.findUnique({
    where: { id: order.id },
    include: { deliverySecret: true },
  });
  if (!fresh || fresh.completedAt || wbDeliverySecretIsLive(fresh.deliverySecret)) return false;
  const chat = await db.wbBuyerChat.findUnique({ where: { chatId } });
  if (!chat?.replySignEncrypted) return false;

  const bucket = Math.floor(Date.now() / COURIER_REPLY_WINDOW_MS);
  const key = `courier-reply:${chatId}:${bucket}`;
  if (await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: key }, select: { id: true } })) return false;
  const answeredBefore = await db.wbMarketplaceEvent.findFirst({
    where: { marketplaceOrderId: order.id, type: "COURIER_QUESTION_ANSWERED" },
    select: { id: true },
  });
  await sendBuyerChatMessage(decryptWbSecret(chat.replySignEncrypted, "reply-sign"), courierReplyText());
  await audit(db, order.id, "COURIER_QUESTION_ANSWERED", key, { repeat: !!answeredBefore });
  return !answeredBefore;
}

/** Код гейта заказа DBS (или null, если ещё не выдан). */
async function wbCodeOf(db: Db, wbCodeId: string | null | undefined): Promise<string | null> {
  if (!wbCodeId) return null;
  const row = await db.wbCode.findUnique({ where: { id: wbCodeId }, select: { code: true } }).catch(() => null);
  return row?.code ?? null;
}

/** Сколько проходов пробуем разобрать событие, на котором падаем. */
const CHAT_EVENT_ATTEMPTS = 3;
/** События текущей пачки, которые не разобрались. `isNew` помним: строка события могла
 * записаться до сбоя, и без пометки повтор счёл бы его старым и пропустил действия. */
const brokenChatEvents = new Map<string, { attempts: number; isNew: boolean }>();

/** События чатов разбираем по одному: сбой на одном не держит остальные. Курсор стоит,
 * пока сбойное ещё есть смысл повторять; дальше — запись в журнал, админу и идём вперёд. */
export async function syncChatEvents(db: Db, out: WbDeliverySyncResult) {
  const cursor = await db.wbSyncCursor.findUnique({ where: { stream: EVENTS_STREAM } });
  const response = await fetchBuyerChatEvents(cursor?.cursor ?? undefined);
  let retryCode: string | null = null;
  for (const event of response.result.events) {
    const broken = brokenChatEvents.get(event.eventID);
    if (broken && broken.attempts >= CHAT_EVENT_ATTEMPTS) continue;
    const seen = { isNew: broken?.isNew ?? false };
    try {
      await handleChatEvent(db, event, out, seen);
      brokenChatEvents.delete(event.eventID);
      out.chatEvents += 1;
    } catch (error) {
      // База недоступна — дело не в событии, повторим всю пачку с того же места.
      if (isDbUnavailable(error)) throw error;
      const attempts = (broken?.attempts ?? 0) + 1;
      brokenChatEvents.set(event.eventID, { attempts, isNew: seen.isNew });
      console.error(`[WbDbsSync] событие чата ${event.eventID}, попытка ${attempts}: ${safeErrorCode(error)}`, error instanceof Error ? error.message : "");
      if (attempts < CHAT_EVENT_ATTEMPTS) retryCode = safeErrorCode(error);
      else await giveUpChatEvent(db, event, error);
    }
  }
  if (retryCode) {
    await touchCursor(db, EVENTS_STREAM, { lastAttemptAt: new Date(), lastErrorCode: retryCode });
    return;
  }
  brokenChatEvents.clear();
  await touchCursor(db, EVENTS_STREAM, {
    cursor: response.result.next ?? cursor?.cursor,
    lastAttemptAt: new Date(),
    lastSuccessAt: new Date(),
    lastErrorCode: null,
  });
}

/** Событие не разобралось за три прохода: след в журнале заказа, а сообщение покупателя — человеку. */
async function giveUpChatEvent(db: Db, event: WbChatEvent, error: unknown) {
  const chat = await db.wbBuyerChat.findUnique({
    where: { chatId: event.chatID },
    select: { marketplaceOrder: { select: { id: true, wbOrderId: true } } },
  }).catch(() => null);
  const order = chat?.marketplaceOrder ?? null;
  if (order) {
    await audit(db, order.id, "CHAT_EVENT_SKIPPED", `chat-event-skipped:${event.eventID}`, { error: safeErrorCode(error) }).catch(() => {});
  }
  if (isBuyerSender(event.sender)) {
    notifyDbsChatEventSkipped(order ? await dbsRef(db, order.id, order.wbOrderId) : null, redactWbChatText(event.message.text ?? ""));
  }
}

async function handleChatEvent(db: Db, event: WbChatEvent, out: WbDeliverySyncResult, seen: { isNew: boolean }) {
  const rawText = event.message.text ?? "";
  const deliveryCode = isBuyerSender(event.sender) ? extractDeliveryCode(rawText) : null;
  const existingChat = await db.wbBuyerChat.findUnique({ where: { chatId: event.chatID } });
  const rid = eventRid(event);
  const order = rid
    ? await db.wbMarketplaceOrder.findUnique({ where: { rid } })
    : existingChat?.marketplaceOrderId
      ? await db.wbMarketplaceOrder.findUnique({ where: { id: existingChat.marketplaceOrderId } })
      : null;
  const replySignEncrypted = event.replySign && wbDeliveryCryptoReady()
    ? encryptWbSecret(event.replySign, "reply-sign")
    : undefined;
  const sentAt = eventSentAt(event);
  const textRedacted = rawText ? redactWbChatText(rawText) : null;
  const outboundMirror = !isBuyerSender(event.sender) && textRedacted
    ? await db.wbBuyerChatEvent.findFirst({
      where: {
        chatId: event.chatID,
        wbEventId: { startsWith: "local:outbound:" },
        textRedacted,
        sentAt: {
          gte: new Date(sentAt.getTime() - 2 * 60_000),
          lte: new Date(sentAt.getTime() + 2 * 60_000),
        },
      },
      orderBy: { sentAt: "asc" },
    })
    : null;

  await db.wbBuyerChat.upsert({
    where: { chatId: event.chatID },
    create: {
      chatId: event.chatID,
      marketplaceOrderId: order?.id,
      replySignEncrypted,
      lastEventAt: sentAt,
    },
    update: {
      marketplaceOrderId: order?.id ?? existingChat?.marketplaceOrderId,
      ...(replySignEncrypted ? { replySignEncrypted } : {}),
      lastEventAt: sentAt,
    },
  });
  const providerEvent = await db.wbBuyerChatEvent.findUnique({ where: { wbEventId: event.eventID } });
  const eventData = {
      wbEventId: event.eventID,
      chatId: event.chatID,
      marketplaceOrderId: order?.id,
      eventType: event.eventType,
      sender: event.sender,
      textRedacted,
      containsDeliveryCode: Boolean(deliveryCode),
      isNewChat: event.isNewChat,
      sentAt,
      attachmentsMeta: {
        goodCard: Boolean(event.message.attachments?.goodCard),
        files: event.message.attachments?.files.length ?? 0,
        images: event.message.attachments?.images.length ?? 0,
        // 🖼 Номера картинок для ИИ (27.11.2026): сам файл качается по `downloadID`.
        imageIds: wbChatImageIds(event.message.attachments?.images),
      },
    };
  const isNewEvent = seen.isNew || (!providerEvent && !outboundMirror);
  seen.isNew = isNewEvent;
  if (providerEvent) {
    if (outboundMirror) await db.wbBuyerChatEvent.delete({ where: { id: outboundMirror.id } });
  } else if (outboundMirror) {
    await db.wbBuyerChatEvent.update({ where: { id: outboundMirror.id }, data: eventData });
  } else {
    await db.wbBuyerChatEvent.create({ data: eventData });
  }

  if (order) await rememberBuyerName(db, order, wbChatClientName(event), out);

  // Режим отмены включает ТОЛЬКО оператор (решение владельца 27.10.2026):
  // сообщением из кабинета WB, которое начинается с «Отмена…», — или кнопкой
  // в TWA. «Отмените» от покупателя — обычное сообщение оператору. Разбирается
  // ДО захвата кода: код, пришедший следом, уже обязан уйти оператору, а не в WB.
  // Своё сообщение покупателю бот не дублирует: оператор только что написал сам.
  const operatorCommand = isNewEvent && order && !isBuyerSender(event.sender) && rawText
    && !order.cancelledAt ? detectWbOperatorCommand(rawText) : null;
  if (order && operatorCommand === "cancel") {
    await requestWbOrderCancel(db, { orderId: order.id, actor: WB_CANCEL_BY_SELLER_CHAT, silent: true })
      .catch((err) => console.error("[WbDbsSync] отмена из кабинета WB:", safeErrorCode(err)));
  } else if (order && operatorCommand === "resume" && order.cancelRequestedAt) {
    await resumeWbOrderCancel(db, { orderId: order.id, actor: WB_CANCEL_BY_SELLER_CHAT })
      .catch((err) => console.error("[WbDbsSync] снятие отмены из кабинета WB:", safeErrorCode(err)));
  }

  // Код доставки — не «сообщение покупателя»: его целиком обрабатывает
  // автоматика, оператору делать по нему нечего, а в карточке он и так виден
  // строкой «код получен». Отдельное уведомление на него было чистым шумом
  // ровно там, где заказ идёт лучше всего.
  /* `completedAt` у DBS — «доставка закрыта», а это НАЧАЛО нашей работы:
     код получен, дальше покупатель шлёт ник и пасс. До 31.10.2026 после
     закрытия доставки его сообщения админам не приходили вовсе — «??» от
     PXGLH7F, ждавшего сутки, никто не увидел. Теперь молчим, только когда
     и наш выкуп по коду завершён. */
  // «Где курьер?» — автоответ; первый раз админам не шлём.
  const courierSelfServed = isNewEvent && isBuyerSender(event.sender) && order && rawText
    && !deliveryCode && isCourierQuestion(rawText)
    ? await answerCourierQuestionInChat(db, order, event.chatID).catch((err) => {
      console.warn("[WbDbsSync] ответ про курьера:", err instanceof Error ? err.message : err);
      return false;
    })
    : false;
  /* 🔑 Ключ Roblox в чате WB (29.11.2026, TM6MZJ3): раньше он прятался и
     пропадал, а ИИ отправлял человека «вставить в инструкцию». Теперь ключ
     применяем сами — если покупателю некуда написать в бот; иначе зовём в
     бот (`wb-chat-key.ts`). Не ждём: Roblox отвечает секунды, а синк ловит
     коды доставки каждые 5 с. Ответ покупателю даёт ветка ключа — увед
     «покупатель пишет» по этому сообщению не нужен. */
  const keyInMessage = isNewEvent && isBuyerSender(event.sender) && order && rawText
    && !order.cancelledAt && containsSecretToken(rawText);
  if (keyInMessage && order) {
    void handleWbChatKey(db, { eventId: event.eventID, marketplaceOrderId: order.id, wbCode: await wbCodeOf(db, order.wbCodeId), rawText })
      .then((outcome) => console.log(`[WbDbsSync] ключ в чате WB: ${outcome}`))
      .catch((err) => console.error("[WbDbsSync] ключ в чате WB:", safeErrorCode(err)));
  }
  if (isNewEvent && isBuyerSender(event.sender) && order && rawText && !courierSelfServed && !keyInMessage
    && !isNothingButDeliveryCode(rawText, deliveryCode) && !order.cancelledAt
    && (!order.completedAt || !(await buyoutFinished(db, order.wbCodeId)))
    // ИИ в режиме on ответит сам или позовёт человека с черновиком (`wb-chat-ai`).
    && !(await wbChatAiTakesOver(db, order, rawText).catch(() => false))) {
    notifyDbsBuyerMessage(await dbsRef(db, order.id, order.wbOrderId), rawText, await identityLinesFor(db, order.id, { short: true }));
  }

  if (order && order.chatState === "WAITING_BUYER_CHAT") {
    await db.wbMarketplaceOrder.update({ where: { id: order.id }, data: { chatState: "READY" } });
  }
  if (isNewEvent && order && !isBuyerSender(event.sender)) {
    await markCodeRequested(db, order, event.eventID);
  }
  if (order && deliveryCode && !order.completedAt && !order.cancelledAt) {
    const captured = await captureDeliveryCode(db, order, deliveryCode, sentAt, `delivery-code:${event.eventID}`, event.chatID);
    if (captured) out.capturedCodes += 1;
  }
  // Геймпасс, присланный покупателем прямо в переписку WB. До 07.09.2026
  // такие сообщения не разбирались вовсе: оператору уходило превью текста, а
  // заказ продолжал висеть в «ждёт геймпасс». Разбор и все проверки —
  // в `wb-chat-gamepass`; сюда возвращается только исход для счётчиков.
  // Разбор текста — в процессе и бесплатно; в базу идём только когда в
  // сообщении действительно что-то похожее на пасс (каждый заход в Neon с
  // прод-хоста стоит ~200 мс, а сообщений в чатах несоизмеримо больше).
  // Без `completedAt`: доставка закрывается, как только покупатель прислал
  // код, а пасс приходит ПОСЛЕ — с этим условием подстановка из чата не
  // сработала ни разу с 07.09 по 31.10.2026 (0 событий `via: wb-chat`).
  if (isNewEvent && order && isBuyerSender(event.sender) && rawText
    && findGamepassRefsInChatText(rawText, order.nmId).length && !order.cancelledAt) {
    const ref = await dbsRef(db, order.id, order.wbOrderId);
    // Есть бот — пасс туда (владелец 29.11.2026); бота нет — ставим из чата WB.
    const toBot = ref.code
      ? await redirectWbBuyerToBot(db, { marketplaceOrderId: order.id, wbCode: ref.code }).catch(() => false)
      : false;
    if (ref.code && !toBot) {
      const outcome = await tryAttachGamepassFromChat(db as unknown as ChatGamepassDb, { ref, wbCode: ref.code, text: rawText, nmId: order.nmId })
        .catch((err) => {
          console.warn("[WbDbsSync] разбор геймпасса из чата:", err instanceof Error ? err.message : err);
          return { kind: "skipped" as const };
        });
      if (outcome.kind === "attached") out.attachedGamepasses += 1;
      // Решено здесь — воркер (`pickUpChatPasses`) это сообщение второй раз не разбирает.
      if (outcome.kind === "attached" || outcome.kind === "rejected") await markChatPassDecided(db, order.id, event.eventID, outcome.kind);
    }
  }
  // «Где робуксы?» по выкупленному заказу — таймер заморозки Roblox.
  if (isNewEvent && order && isBuyerSender(event.sender) && rawText && isArrivalQuestion(rawText)) {
    await answerRobuxQuestionInChat(db, order, event.chatID, rawText)
      .catch((err) => console.warn("[WbDbsSync] таймер робуксов в чате:", err instanceof Error ? err.message : err));
  }
  // Runs after capture so an opening message that already carries the code
  // never triggers a request for it.
  if (isNewEvent && order && isBuyerSender(event.sender) && !order.completedAt && !order.cancelledAt) {
    await tryAutoRequestCode(db, order);
  }
}

/** Наш выкуп по коду этого DBS-заказа уже закрыт (выкуплен или отменён). */
async function buyoutFinished(db: Db, wbCodeId: string | null | undefined): Promise<boolean> {
  if (!wbCodeId) return false;
  const code = await db.wbCode.findUnique({ where: { id: wbCodeId }, select: { code: true } }).catch(() => null);
  if (!code) return false;
  const own = await db.wbOrder.findUnique({ where: { wbCode: code.code }, select: { status: true } }).catch(() => null);
  return own?.status === "COMPLETED" || own?.status === "REJECTED";
}
