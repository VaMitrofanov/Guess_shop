/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Коды доставки: поймать в чате, закрыть по ним доставку, повторить, стереть в срок.
   ───────────────────────────────────────────────────────────────────────── */

import { wbCodeRequestMessage, wbSiblingOwnCodeMessage, wbCodeRecheckMessage, wbCodeRetryMessage } from "../wb-gate-link";
import {
  assertBulkOrderSucceeded,
  fetchDbsStatuses,
  receiveDbsOrder,
  sendBuyerChatMessage,
  WbDeliveryApiError,
} from "../wb-delivery-api";
import {
  decryptWbSecret,
  encryptWbSecret,
  extractDeliveryCode,
  wbDeliveryCryptoReady,
  wbSecretHmac,
} from "../wb-delivery-crypto";
import {
  canCaptureDeliveryCode,
  canReceiveWbOrder,
  shouldMarkCodeRequested,
  wbAutoReceiveAllowed,
  wbAutoReceiveWithinWindow,
  wbDeliverySecretIsLive,
  wbOrderAgeHours,
  wbReceiveRetryCutoff,
  wbReceiveRetryDue,
  wbReceiveRetryDueAt,
  wbReceiveRetriesExhausted,
  wbReceiveGracePending,
  WB_RECEIVE_MAX_ATTEMPTS,
  WB_RECEIVE_RECHECK_AFTER_ATTEMPTS,
  WB_RECEIVE_RETRY_HORIZON_MS,
} from "../wb-delivery-policy";
import { AUTO_RECEIVE_HELD, deliveryCodeAckText, loadAutoReceiveSignals } from "../wb-auto-receive-signals";
import {
  notifyDbsCodeCaptured,
  notifyDbsCodeRecheck,
  notifyDbsCodeRejected,
  notifyDbsAutoReceiveFailed,
  notifyDbsCancelCode,
  notifyDbsDeliveryStuck,
} from "../wb-delivery-admin-notify";
import { dbsRef, refreshDbsCard } from "../wb-dbs-thread";
import { audit, type Db, isBuyerSender, safeErrorCode, type WbDeliverySyncResult } from "./core";
import { loadOrderSibling, SIBLING_CODE_EVENT, tryAutoGate } from "./gates";

/** How long a held delivery code may sit unclosed before the operator is told.
 * WB's own window is about an hour, so this leaves room to act on the alert. */
// 15.11.2026: было 20 минут — повторы идут сами до 6 ч, а алерт дёргал людей на каждом
// медленном WB. Звать через 2 ч без закрытия.
const STUCK_DELIVERY_ALERT_MS = 2 * 60 * 60_000;

/** Why a closing attempt did not happen. `null` means it ran.
 *
 * These used to be bare `return`s, which is exactly how F1 stayed invisible for
 * days: the delivery quietly failed to close, no audit row, no message, and
 * from the outside indistinguishable from a notification that never arrived. */
export type AutoReceiveSkip =
  | "flag_off"
  | "test_order"
  | "no_secret"
  | "already_closed"
  | "too_many_attempts"
  /** Заказ старше окна автозакрытия — доставку закрывает человек. */
  | "order_too_old"
  | "wb_not_in_delivery"
  /** WB прямо отклонил код — скорее всего покупатель прислал не то. */
  | "wb_rejected"
  /** WB не ответил внятно: повторять вслепую нельзя, решает человек. */
  | "wb_unknown"
  /** Режим отмены: код уходит оператору на отказ, а не в `receive`. */
  | "cancel_requested"
  /** Код пришёл меньше двух минут назад — ждём, не напишет ли покупатель «отмена». */
  | "grace"
  | null;

/** Исход попытки закрыть доставку.
 *
 * `closed` — не «мы не упали», а «доставка на WB действительно закрыта». Ровно
 * это и решает, можно ли отдавать покупателю гейт: раньше функция возвращала
 * `null` и на успехе, и на отказе WB, поэтому «Заказ подтверждён» уходило на
 * заказ, который WB только что отклонил (20.08, заказ 5540950769). */
type AutoReceiveResult = { closed: boolean; skip: AutoReceiveSkip };

/** Hands the buyer's own code straight back to WB so the delivery closes itself.
 *
 * This runs the moment the code lands, before the gate is even minted: WB gives
 * roughly an hour from that message to close the delivery, and a blown window
 * cannot be recovered. The gate now waits for this to succeed — a code WB has
 * not accepted is not a confirmed order — and an order whose gate never went
 * out is held in front of the operator by `isWbBuyerUnserved`.
 *
 * Fail-closed on every error: the WB order simply stays open, which the
 * operator can always finish by hand inside the remaining window. A skip is now
 * reported back to the caller so it can say so out loud. */
async function tryAutoReceive(db: Db, orderId: string, wbOrderId: string): Promise<AutoReceiveResult> {
  if (process.env.WB_DBS_AUTO_RECEIVE !== "true") return { closed: false, skip: "flag_off" };
  if (process.env.WB_DBS_MUTATIONS_ENABLED !== "true") return { closed: false, skip: "flag_off" };

  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: { deliverySecret: true },
  });
  if (!order) return { closed: false, skip: "no_secret" };
  // Тестовый заказ не ходит в WB ни одним вызовом, поэтому «закрыт» для него —
  // это состояние флоу, а не факт на стороне WB. Иначе демо-прогон встал бы на
  // первом же шаге.
  if (order.isTest) return { closed: true, skip: "test_order" };
  if (!order.deliverySecret) return { closed: false, skip: "no_secret" };
  if (order.cancelledAt) return { closed: false, skip: "already_closed" };
  // Заказ уже закрыт — своим ли `receive`, или руками в кабинете WB. Обязательство
  // перед покупателем от этого не исчезает: гейт по такому заказу отдавать можно.
  if (order.completedAt) return { closed: true, skip: null };
  // Режим отмены: этим же кодом оператор оформит отказ, закрывать нельзя.
  if (order.cancelRequestedAt) return { closed: false, skip: "cancel_requested" };
  // Старше окна — код у нас есть, но доставку закрывает человек. Это решение
  // владельца, а не оптимизация: заказ, который лежит без кода четвёртый час,
  // уже разбирают руками, и «закрыть или отклонить» — часть того разбора.
  // С 21.11.2026 за окном решает не возраст, а тревожные сигналы: заявка WB или
  // просьба покупателя об отмене. Без них заказ коридора закрывается сам.
  if (!wbAutoReceiveWithinWindow(order, order.deliverySecret.receivedAt)) {
    const signals = await loadAutoReceiveSignals(db, order.id);
    if (!wbAutoReceiveAllowed(order, order.deliverySecret.receivedAt, signals)) {
      await audit(db, orderId, AUTO_RECEIVE_HELD, `auto-receive-held:${orderId}`, {
        claimOpen: signals.claimOpen,
        buyerAskedCancel: signals.buyerAskedCancel,
        corridor: signals.corridor,
      }).catch(() => {});
      return { closed: false, skip: "order_too_old" };
    }
  }
  // Пауза после прихода кода: «отмена», пришедшая следом, успевает включить
  // режим отмены. Закроет заказ свип `retryAutoReceive`, как только пауза пройдёт.
  if (wbReceiveGracePending(order.deliverySecret.receivedAt)) {
    return { closed: false, skip: "grace" };
  }
  if (wbReceiveRetriesExhausted(order.deliverySecret)) {
    return { closed: false, skip: "too_many_attempts" };
  }
  if (!canReceiveWbOrder({
    ...order,
    hasLiveSecret: wbDeliverySecretIsLive(order.deliverySecret),
    secretFailedAttempts: order.deliverySecret.failedAttempts,
  })) {
    // The only remaining precondition is WB's own status. Before auto-ship
    // existed this was the common case and the one nobody could see.
    return { closed: false, skip: "wb_not_in_delivery" };
  }

  try {
    // WB must still agree the order is out for delivery; its own view wins.
    const fresh = await fetchDbsStatuses([order.wbOrderId]);
    const status = fresh.orders.find((row) => row.orderId === order.wbOrderId);
    if (!status || !/deliver/i.test(status.supplierStatus ?? "")) {
      return { closed: false, skip: "wb_not_in_delivery" };
    }

    const code = decryptWbSecret(order.deliverySecret.encryptedValue, "delivery-code");
    assertBulkOrderSucceeded(await receiveDbsOrder(order.wbOrderId, code), order.wbOrderId);

    const now = new Date();
    await db.$transaction(async (tx) => {
      await tx.wbMarketplaceOrder.update({
        where: { id: orderId },
        data: { supplierStatus: "receive", wbStatus: "sold", completedAt: now, lastErrorCode: null },
      });
      await tx.wbDeliverySecret.update({
        where: { marketplaceOrderId: orderId },
        data: { encryptedValue: "PURGED", consumedAt: now },
      });
    });
    await audit(db, orderId, "WB_RECEIVE_SUCCEEDED", `auto-receive:${orderId}`, { source: "auto-receive" });
    await refreshDbsCard(db, orderId).catch(() => {});
    return { closed: true, skip: null };
  } catch (error) {
    const unknown = error instanceof WbDeliveryApiError && error.outcomeUnknown;
    const providerCode = error instanceof WbDeliveryApiError ? error.providerCode : safeErrorCode(error);
    await db.wbMarketplaceOrder.update({
      where: { id: orderId },
      data: { lastErrorCode: unknown ? "AUTO_RECEIVE_OUTCOME_UNKNOWN" : "AUTO_RECEIVE_FAILED" },
    }).catch(() => {});
    const attempts = await db.wbDeliverySecret.update({
      where: { marketplaceOrderId: orderId },
      data: { failedAttempts: { increment: 1 } },
      select: { failedAttempts: true },
    }).catch(() => null);
    // Ключ идемпотентности с номером попытки: раньше он был один на заказ, и
    // вторая, третья, восьмая попытки в аудит просто не попадали — в истории
    // заказа 5540950769 стоит одна строка вместо трёх.
    await audit(db, orderId, "WB_STATUS_MUTATION_FAILED", `auto-receive-fail:${orderId}:${attempts?.failedAttempts ?? 0}`, {
      action: "receive",
      outcomeUnknown: unknown,
      // Причина отказа WB — единственное, по чему оператор отличает «код не тот»
      // от «WB лежит». Раньше не сохранялась нигде.
      providerCode,
      attempt: attempts?.failedAttempts ?? 0,
    }).catch(() => {});
    console.error(`[WbDbsSync] auto-receive failed for ${wbOrderId} (${providerCode}):`, error);
    const attempt = attempts?.failedAttempts ?? 0;
    const retryState = {
      failedAttempts: attempt,
      updatedAt: new Date(),
      receivedAt: order.deliverySecret.receivedAt,
    };
    const exhausted = wbReceiveRetriesExhausted(retryState);
    // Код пришёл из соседнего чата корзины (01.11.2026): покупатель его сюда не
    // присылал, поэтому «код не подошёл» здесь — неправда. После нескольких
    // внятных отказов считаем, что у этого заказа свой код, и просим его.
    if (!unknown && await isSiblingSecret(db, orderId, order.deliverySecret.codeHmac)) {
      if (attempt >= SIBLING_CODE_MAX_FAILS) {
        await giveUpSiblingCode(db, orderId, wbOrderId).catch((e) => {
          console.error(`[WbDbsSync] sibling code give-up failed for ${wbOrderId}:`, safeErrorCode(e));
        });
      }
      await refreshDbsCard(db, orderId).catch(() => {});
      return { closed: false, skip: "wb_rejected" };
    }
    // Расписание кончилось, а отказ был внятным — только теперь код считается
    // неверным. Раньше это случалось на восьмой минуте, и код стирался, хотя WB
    // принимал его часом позже (заказ 5550714937, 22.08).
    if (exhausted && !unknown) {
      await askBuyerForAnotherCode(db, orderId, wbOrderId).catch((e) => {
        console.error(`[WbDbsSync] code retry request failed for ${wbOrderId}:`, safeErrorCode(e));
      });
    } else if (!unknown && attempt === WB_RECEIVE_RECHECK_AFTER_ATTEMPTS) {
      // Середина расписания: покупателя просят перепроверить код, но повторы
      // продолжаются и код остаётся у нас. Опечатку исправит только он, а лаг
      // WB переживём мы — сообщение обязано не выглядеть тупиком.
      await askBuyerToRecheckCode(db, orderId, wbOrderId, wbReceiveRetryDueAt(retryState)).catch((e) => {
        console.error(`[WbDbsSync] code recheck request failed for ${wbOrderId}:`, safeErrorCode(e));
      });
    } else if (attempt <= 1 || exhausted) {
      // Кричим на первой попытке и на последней. Пятнадцать попыток — это
      // пятнадцать одинаковых сообщений подряд, а промежуточные и так видны в
      // карточке: шум ровно там, где нужна ясность.
      notifyDbsAutoReceiveFailed(await dbsRef(db, orderId, wbOrderId), unknown, providerCode, wbReceiveRetryDueAt(retryState));
    }
    await refreshDbsCard(db, orderId).catch(() => {});
    return { closed: false, skip: unknown ? "wb_unknown" : "wb_rejected" };
  }
}

/** Покупателя просят перепроверить код, не прекращая повторы.
 *
 * Ровно одно такое сообщение на заказ, и claim идёт через уникальный ключ
 * аудита: `audit()` делает upsert и об уже существующей строке не сообщает, а
 * два сообщения подряд об одном и том же — худшее, что можно прислать человеку,
 * который и так не понимает, что происходит.
 *
 * Секрет остаётся живым: расписание повторов продолжает работать, а
 * `canCaptureDeliveryCode` теперь пропускает замену кода, по которому уже был
 * отказ, — так что исправленный код из чата не потеряется. */
async function askBuyerToRecheckCode(
  db: Db,
  orderId: string,
  wbOrderId: string,
  nextTryAt: Date | null,
) {
  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: { chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 } },
  });
  if (!order || order.completedAt || order.cancelledAt) return;

  try {
    await db.wbMarketplaceEvent.create({
      data: {
        marketplaceOrderId: orderId,
        type: "DELIVERY_CODE_RECHECK_ASKED",
        idempotencyKey: `code-recheck:${orderId}`,
        actor: "wb-sync",
        payload: { attempts: WB_RECEIVE_RECHECK_AFTER_ATTEMPTS, nextTryAt: nextTryAt?.toISOString() ?? null },
      },
    });
  } catch (error) {
    // P2002 — просьба уже уходила, это штатный выход. Любая другая ошибка тоже
    // не повод писать покупателю вслепую: без записи в аудите дубль ничем не
    // остановить.
    if ((error as { code?: string }).code !== "P2002") {
      console.error(`[WbDbsSync] recheck claim failed for ${wbOrderId}:`, safeErrorCode(error));
    }
    return;
  }

  const chat = order.chats?.[0];
  const canAsk = !order.isTest
    && process.env.WB_CHAT_SEND_ENABLED === "true"
    && Boolean(chat?.replySignEncrypted);
  let asked = canAsk;
  if (canAsk && chat?.replySignEncrypted) {
    try {
      await sendBuyerChatMessage(decryptWbSecret(chat.replySignEncrypted, "reply-sign"), wbCodeRecheckMessage());
    } catch (error) {
      asked = false;
      console.error(`[WbDbsSync] code recheck message failed for ${wbOrderId}:`, safeErrorCode(error));
    }
  }
  notifyDbsCodeRecheck(await dbsRef(db, orderId, wbOrderId), asked, nextTryAt);
}

/** Сколько раз подряд мы готовы просить у покупателя другой код доставки.
 * Дальше это уже не «опечатка», а разговор, который ведёт человек. */
const MAX_CODE_RETRY_REQUESTS = 2;

/** Расписание повторов пройдено целиком — шесть часов и пятнадцать попыток, —
 * а WB так и не принял код. Вот теперь дело не в лагах WB.
 *
 * Что здесь важно по порядку: сначала снимается секрет — иначе истёкшее
 * расписание навсегда осталось бы с непригодным кодом, — затем `chatState`
 * возвращается в `CODE_REQUESTED` через CAS: кто перевёл состояние, тот и пишет
 * покупателю, поэтому дубля просьбы быть не может. */
async function askBuyerForAnotherCode(db: Db, orderId: string, wbOrderId: string) {
  const asked = await db.wbMarketplaceEvent.count({
    where: { marketplaceOrderId: orderId, type: "DELIVERY_CODE_REJECTED" },
  });
  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: { chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 } },
  });
  if (!order || order.completedAt || order.cancelledAt) return;

  const claimed = await db.wbMarketplaceOrder.updateMany({
    where: { id: orderId, chatState: "CODE_RECEIVED" },
    data: { chatState: "CODE_REQUESTED", lastErrorCode: "DELIVERY_CODE_REJECTED" },
  });
  if (claimed.count !== 1) return;
  // Освобождаем место под следующий код покупателя. Отклонённый код WB больше
  // не примет, а хранить его — только мешать захвату нового.
  await db.wbDeliverySecret.update({
    where: { marketplaceOrderId: orderId },
    data: { encryptedValue: "PURGED", consumedAt: new Date() },
  }).catch(() => {});
  await audit(db, orderId, "DELIVERY_CODE_REJECTED", `code-rejected:${orderId}:${asked + 1}`, {
    attemptsExhausted: WB_RECEIVE_MAX_ATTEMPTS,
    askedBefore: asked,
  }).catch(() => {});

  const chat = order.chats?.[0];
  const canAsk = asked < MAX_CODE_RETRY_REQUESTS
    && !order.isTest
    && process.env.WB_CHAT_SEND_ENABLED === "true"
    && Boolean(chat?.replySignEncrypted);
  let asking = canAsk;
  if (canAsk && chat?.replySignEncrypted) {
    try {
      await sendBuyerChatMessage(decryptWbSecret(chat.replySignEncrypted, "reply-sign"), wbCodeRetryMessage());
    } catch (error) {
      // Упавшая отправка меняет не текст сообщения оператору, а его смысл:
      // покупателя никто ни о чём не попросил, и ждать от него нечего.
      asking = false;
      console.error(`[WbDbsSync] code retry request failed for ${wbOrderId}:`, safeErrorCode(error));
    }
  }
  // Уведомление уходит в любом случае: это единственный громкий сигнал о том,
  // что покупатель остался без выдачи, а карточка звука не даёт.
  notifyDbsCodeRejected(await dbsRef(db, orderId, wbOrderId), asking);
}

/* ─── Корзина: один код доставки на несколько заказов (01.11.2026) ──────────
   Покупатель берёт две карточки одной покупкой — WB заводит два заказа и два
   чата. Код доставки у них чаще всего один (3 из 4 корзин, где известны оба),
   но присылают его обычно в один чат, и второй заказ висел без кода. Поэтому
   код из одного чата сразу пробуем и на соседях: тот же секрет, тот же путь
   закрытия с повторами и та же выдача ссылки. WB не принял — у этого заказа
   свой код, и только тогда его просим. Решение владельца: закрывать сразу,
   быстрое подтверждение дешевле по комиссии WB, чем редкий возврат. */

/** Сколько внятных отказов WB терпим по коду соседа, прежде чем просить свой. */
const SIBLING_CODE_MAX_FAILS = 4;

async function isSiblingSecret(db: Db, orderId: string, codeHmac: string | null | undefined): Promise<boolean> {
  if (!codeHmac) return false;
  const hit = await db.wbMarketplaceEvent.findUnique({
    where: { idempotencyKey: `sibling-code:${orderId}:${codeHmac}` },
    select: { id: true },
  }).catch(() => null);
  return Boolean(hit);
}

/** Код покупателя → соседние заказы той же корзины, у которых своего кода нет. */
async function shareCodeWithSiblings(db: Db, orderId: string, code: string, receivedAt: Date, sourceKey: string) {
  const self = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    select: { orderUid: true, isTest: true },
  });
  if (!self?.orderUid) return;
  const siblings = await db.wbMarketplaceOrder.findMany({
    where: {
      orderUid: self.orderUid,
      id: { not: orderId },
      isTest: self.isTest,
      completedAt: null,
      cancelledAt: null,
      cancelRequestedAt: null,
    },
    select: {
      id: true, wbOrderId: true, completedAt: true, cancelledAt: true, wbCreatedAt: true, firstSeenAt: true,
      deliverySecret: true,
    },
  });
  for (const sibling of siblings) {
    // Свой код (или уже переданный) не трогаем — им сейчас закрывается доставка.
    if (wbDeliverySecretIsLive(sibling.deliverySecret)) continue;
    // Этот код по этому заказу уже пробовали и бросили — второй раз не начинаем.
    const hmac = wbSecretHmac(code, "delivery-code");
    if (await isSiblingSecret(db, sibling.id, hmac)) continue;
    const expiresAt = new Date(receivedAt.getTime() + 24 * 60 * 60 * 1_000);
    if (expiresAt.getTime() <= Date.now()) continue;
    const secret = { encryptedValue: encryptWbSecret(code, "delivery-code"), codeHmac: hmac, receivedAt, expiresAt };
    await db.wbDeliverySecret.upsert({
      where: { marketplaceOrderId: sibling.id },
      create: { marketplaceOrderId: sibling.id, ...secret },
      update: { ...secret, consumedAt: null, failedAttempts: 0 },
    });
    await db.wbMarketplaceOrder.update({
      where: { id: sibling.id },
      data: { chatState: "CODE_RECEIVED", lastErrorCode: null },
    });
    await audit(db, sibling.id, SIBLING_CODE_EVENT, `sibling-code:${sibling.id}:${hmac}`, {
      fromOrderId: orderId,
      source: sourceKey,
    });
    const { closed } = await tryAutoReceive(db, sibling.id, sibling.wbOrderId);
    if (closed) await tryAutoGate(db, sibling.id, sibling.wbOrderId);
    await refreshDbsCard(db, sibling.id).catch(() => {});
  }
}

/** Код соседа WB для этого заказа не принял — у заказа свой код. Снимаем
 * секрет и просим код в чате ЭТОГО заказа (если чата ещё нет — попросит
 * обычный автоответ, когда покупатель его откроет). */
async function giveUpSiblingCode(db: Db, orderId: string, wbOrderId: string) {
  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: { chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 } },
  });
  if (!order || order.completedAt || order.cancelledAt) return;
  await db.wbDeliverySecret.update({
    where: { marketplaceOrderId: orderId },
    data: { encryptedValue: "PURGED", consumedAt: new Date() },
  }).catch(() => {});
  const chat = order.chats?.[0];
  const canAsk = !order.isTest && process.env.WB_CHAT_SEND_ENABLED === "true" && Boolean(chat?.replySignEncrypted);
  await db.wbMarketplaceOrder.update({
    where: { id: orderId },
    data: { chatState: canAsk ? "CODE_REQUESTED" : "WAITING_BUYER_CHAT", lastErrorCode: null },
  });
  await audit(db, orderId, "SIBLING_CODE_REJECTED", `sibling-code-rejected:${orderId}`, { asked: canAsk });
  if (canAsk && chat?.replySignEncrypted) {
    try {
      await sendBuyerChatMessage(
        decryptWbSecret(chat.replySignEncrypted, "reply-sign"),
        wbSiblingOwnCodeMessage(await loadOrderSibling(db, order)),
      );
      await audit(db, orderId, "DELIVERY_CODE_REQUESTED", `sibling-own-code:${orderId}`, { source: "sibling-rejected" });
    } catch (error) {
      console.error(`[WbDbsSync] own-code request failed for ${wbOrderId}:`, safeErrorCode(error));
    }
  }
}

/** Closing the delivery used to get exactly one attempt, taken at the instant
 * the buyer's code arrived. If the order had not reached `deliver` yet — the
 * normal case once the auto-reply cut buyer response time to minutes — that
 * single chance was spent and never retried.
 *
 * This sweep gives every order holding a usable code another go, so a race lost
 * at capture time costs seconds, not the whole WB window.
 *
 * Паузы между попытками растут по расписанию (`WB_RECEIVE_RETRY_DELAYS_MIN`):
 * первые попытки почти подряд, дальше 10, 20, 30, 45 минут и час — до шести
 * часов с прихода кода. Причина в живом заказе `5550714937` (22.08): восемь
 * отказов `409` за восемь минут, код признан неверным и стёрт, — а тот же самый
 * код прошёл вручную через 3 ч 56 мин.
 *
 * Расписание нельзя выразить в `where`, поэтому выборка идёт грубым фильтром по
 * минимальной паузе, а точный срок считает `wbReceiveRetryDue` уже в памяти. */
export async function retryAutoReceive(db: Db) {
  if (process.env.WB_DBS_AUTO_RECEIVE !== "true") return;
  if (process.env.WB_DBS_MUTATIONS_ENABLED !== "true") return;
  const now = new Date();
  const pending = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      completedAt: null,
      cancelledAt: null,
      cancelRequestedAt: null,
      deliverySecret: {
        is: {
          consumedAt: null,
          expiresAt: { gt: now },
          failedAttempts: { lt: WB_RECEIVE_MAX_ATTEMPTS },
          updatedAt: { lt: wbReceiveRetryCutoff(now) },
          receivedAt: { gt: new Date(now.getTime() - WB_RECEIVE_RETRY_HORIZON_MS) },
        },
      },
    },
    select: {
      id: true,
      wbOrderId: true,
      deliverySecret: { select: { failedAttempts: true, updatedAt: true, receivedAt: true } },
    },
    orderBy: { firstSeenAt: "asc" },
    take: 100,
  });
  const due = pending
    .filter((order) => order.deliverySecret && wbReceiveRetryDue(order.deliverySecret, now))
    .slice(0, 25);
  for (const order of due) {
    await tryAutoReceive(db, order.id, order.wbOrderId);
  }
}

/** WB gives roughly an hour from the buyer's code to close the delivery, and a
 * blown window costs real commission. When automation has not managed it in
 * time, the operator has to hear about it once — loudly, with the deadline.
 *
 * An order held back by the four-hour rule is deliberately not closed, so it is
 * not stuck. It already got its own message, with the code, at capture; this
 * one would contradict it by pushing the operator to close. */
export async function alertStuckDeliveries(db: Db) {
  const cutoff = new Date(Date.now() - STUCK_DELIVERY_ALERT_MS);
  const stuck = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      completedAt: null,
      cancelledAt: null,
      cancelRequestedAt: null,
      deliveryAlertedAt: null,
      deliverySecret: { is: { consumedAt: null, receivedAt: { lt: cutoff }, expiresAt: { gt: new Date() } } },
    },
    select: {
      id: true,
      wbOrderId: true,
      supplierStatus: true,
      wbCreatedAt: true,
      firstSeenAt: true,
      deliverySecret: { select: { receivedAt: true } },
    },
    take: 10,
  });
  for (const order of stuck) {
    const receivedAt = order.deliverySecret?.receivedAt;
    // Придержанный для человека заказ уже получил своё сообщение с кодом.
    if (receivedAt && await db.wbMarketplaceEvent.findFirst({ where: { marketplaceOrderId: order.id, type: AUTO_RECEIVE_HELD }, select: { id: true } })) continue;
    await db.wbMarketplaceOrder.update({
      where: { id: order.id },
      data: { deliveryAlertedAt: new Date() },
    });
    notifyDbsDeliveryStuck(
      await dbsRef(db, order.id, order.wbOrderId),
      order.supplierStatus,
      order.deliverySecret?.receivedAt ?? new Date(),
    );
  }
}

type CaptureTarget = {
  id: string;
  wbOrderId: string;
  completedAt: Date | null;
  cancelledAt: Date | null;
  /** Момент оформления заказа: по нему считается окно автозакрытия и возраст
   * в уведомлении оператору. */
  wbCreatedAt: Date | null;
  firstSeenAt: Date;
};

/** The operator may answer the buyer straight from the WB seller cabinet. Any
 * outbound message means the conversation has started, so the console must stop
 * offering "send the instruction" as the next step. */
export async function markCodeRequested(db: Db, order: CaptureTarget & { chatState: string }, eventId: string) {
  if (order.completedAt || order.cancelledAt) return;
  if (!shouldMarkCodeRequested(order.chatState)) return;
  const moved = await db.wbMarketplaceOrder.updateMany({
    where: { id: order.id, chatState: { in: ["WAITING_BUYER_CHAT", "READY"] } },
    data: { chatState: "CODE_REQUESTED" },
  });
  if (moved.count !== 1) return;
  await audit(db, order.id, "DELIVERY_CODE_REQUESTED", `seller-message:${eventId}`, { source: "wb-seller-cabinet" });
}

/** Пропуски, после которых покупатель и так получит ответ или ждать нечего. */
const ACK_SILENT_SKIPS = new Set<AutoReceiveSkip>(["grace", "cancel_requested", "wb_rejected", "test_order", "already_closed"]);

/**
 * «Код получили» — если доставку не закрыли сразу (21.11.2026). До этого бот
 * молчал до закрытия доставки, а это бывало через 3–13 часов: покупатель слал
 * код снова и снова и писал «АЛОООО» (6313211193). Один раз на заказ, только у
 * заказов коридора: 800code ведётся вручную, и бот там молчит намеренно.
 */
async function acknowledgeDeliveryCode(db: Db, orderId: string, chatId: string, skip: AutoReceiveSkip): Promise<void> {
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;
  if (ACK_SILENT_SKIPS.has(skip)) return;
  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    select: { denominationSnapshot: true, isTest: true, completedAt: true, cancelledAt: true, cancelRequestedAt: true },
  });
  if (!order?.denominationSnapshot || order.isTest || order.completedAt || order.cancelledAt || order.cancelRequestedAt) return;
  const key = `delivery-code-ack:${orderId}`;
  if (await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: key }, select: { id: true } })) return;
  const chat = await db.wbBuyerChat.findUnique({ where: { chatId } });
  if (!chat?.replySignEncrypted) return;
  await sendBuyerChatMessage(decryptWbSecret(chat.replySignEncrypted, "reply-sign"), deliveryCodeAckText());
  await audit(db, orderId, "DELIVERY_CODE_ACKED", key, { skip: skip ?? "none" });
}

/** Capture is deliberately independent of `chatState`: the request may have been
 * sent from the WB cabinet, so the buyer's code must land whatever our own state
 * machine believes. A live secret is never overwritten. */
export async function captureDeliveryCode(
  db: Db,
  order: CaptureTarget,
  code: string,
  receivedAt: Date,
  idempotencyKey: string,
  chatId: string,
): Promise<boolean> {
  if (!wbDeliveryCryptoReady()) return false;
  const existing = await db.wbDeliverySecret.findUnique({ where: { marketplaceOrderId: order.id } });
  if (!canCaptureDeliveryCode(order, existing)) return false;
  const expiresAt = new Date(receivedAt.getTime() + 24 * 60 * 60 * 1_000);
  if (expiresAt.getTime() <= Date.now()) return false;
  const secret = {
    encryptedValue: encryptWbSecret(code, "delivery-code"),
    codeHmac: wbSecretHmac(code, "delivery-code"),
    receivedAt,
    expiresAt,
  };
  await db.wbDeliverySecret.upsert({
    where: { marketplaceOrderId: order.id },
    create: { marketplaceOrderId: order.id, ...secret },
    update: { ...secret, consumedAt: null, failedAttempts: 0 },
  });
  await db.wbMarketplaceOrder.update({
    where: { id: order.id },
    data: { chatState: "CODE_RECEIVED", lastErrorCode: null },
  });
  await audit(db, order.id, "DELIVERY_CODE_CAPTURED", idempotencyKey, {
    chatId,
    receivedAt: receivedAt.toISOString(),
  });
  // Order matters twice over. WB's one-hour window is the only deadline we
  // cannot recover from, so the delivery is closed before anything else — and
  // the gate goes out only if that actually succeeded: «Заказ подтверждён» is a
  // statement about WB's own state, and a code WB rejected confirms nothing.
  // An unclosed order comes back here through `dispatchGatesForClosedOrders`.
  const { closed, skip } = await tryAutoReceive(db, order.id, order.wbOrderId);
  if (closed) await tryAutoGate(db, order.id, order.wbOrderId);
  else await acknowledgeDeliveryCode(db, order.id, chatId, skip).catch((e) => {
    console.warn(`[WbDbsSync] ответ «код получили» для ${order.wbOrderId}:`, safeErrorCode(e));
  });
  // Тот же код — соседям по корзине. Не в режиме отмены: там код нужен для
  // отказа, а не для закрытия. И не по отклонённому коду: он не подойдёт и там.
  if (skip !== "cancel_requested" && skip !== "wb_rejected") {
    await shareCodeWithSiblings(db, order.id, code, receivedAt, idempotencyKey).catch((e) => {
      console.error(`[WbDbsSync] sibling share failed for ${order.wbOrderId}:`, safeErrorCode(e));
    });
  }
  // The notification is sent *after* the attempt so it can say what actually
  // happened. It used to fire first and claim "можно выпускать гейт" — advice
  // for a step the worker had already taken, next to a closing that had
  // silently not happened (F9, F10).
  await refreshDbsCard(db, order.id).catch(() => {});
  // Тихий успех живёт только в карточке. Отдельным сообщением уходит лишь то,
  // что требует человека: редактирование сообщения в Telegram не даёт
  // уведомления, и пропуск закрытия обязан прозвенеть.
  if (skip === "cancel_requested") {
    // Код ровно для этого и просили: отказ на WB оформляется им.
    await audit(db, order.id, "CANCEL_CODE_HELD", `cancel-code:${idempotencyKey}`, { chatId });
    notifyDbsCancelCode(await dbsRef(db, order.id, order.wbOrderId), code);
    await refreshDbsCard(db, order.id).catch(() => {});
  } else if (skip && skip !== "grace") {
    notifyDbsCodeCaptured(await dbsRef(db, order.id, order.wbOrderId), skip, skip === "order_too_old"
      // Код в сообщении — это и есть смысл уведомления: решение принимает
      // человек, а закрыть доставку в кабинете WB без кода он не сможет.
      ? { deliveryCode: code, ageHours: wbOrderAgeHours(order, receivedAt) }
      : undefined);
  }
  return true;
}

/** Safety net for codes that arrived while capture was broken or before the
 * order was linked to its chat: the events cursor has already moved past them,
 * so they would otherwise never be replayed. */
export async function backfillDeliveryCodes(db: Db, out: WbDeliverySyncResult) {
  if (!wbDeliveryCryptoReady()) return;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1_000);
  const stuck = await db.wbMarketplaceOrder.findMany({
    where: {
      completedAt: null,
      cancelledAt: null,
      isTest: false,
      firstSeenAt: { gte: since },
      deliverySecret: { is: null },
    },
    select: {
      id: true,
      wbOrderId: true,
      completedAt: true,
      cancelledAt: true,
      wbCreatedAt: true,
      firstSeenAt: true,
    },
    take: 50,
  });
  for (const order of stuck) {
    // Deliberately ignores the stored `containsDeliveryCode` flag: it caches a
    // decision made by whichever extractor ran at insert time, so a message we
    // once failed to recognise would stay invisible forever. Re-reading the text
    // is what lets an extractor fix reach codes that already arrived.
    const events = await db.wbBuyerChatEvent.findMany({
      where: { marketplaceOrderId: order.id, sentAt: { gte: since } },
      orderBy: { sentAt: "desc" },
      take: 20,
    });
    for (const event of events) {
      if (!isBuyerSender(event.sender)) continue;
      const code = extractDeliveryCode(event.textRedacted ?? "");
      if (!code) continue;
      const captured = await captureDeliveryCode(db, order, code, event.sentAt, `delivery-code:${event.wbEventId}`, event.chatId);
      if (captured) {
        out.capturedCodes += 1;
        await db.wbBuyerChatEvent.update({
          where: { id: event.id },
          data: { containsDeliveryCode: true },
        }).catch(() => {});
      }
      break;
    }
  }
}

/** WB has no seller-first chat API, so the buyer's own first message is the
 * only moment we may greet them. Answering it by hand costs the buyer minutes
 * of waiting for exactly the same canned text every time.
 *
 * Exactly-once is enforced by claiming `chatState` with a CAS *before* sending:
 * whoever moves the order out of READY owns the send. A failed send leaves the
 * claim in place and records an error rather than retrying — a duplicate
 * greeting is worse than a missing one, and the console still offers
 * «Напомнить о коде». */
export async function tryAutoRequestCode(
  db: Db,
  order: { id: string; wbOrderId: string; isTest: boolean; denominationSnapshot: number | null; lastErrorCode: string | null },
) {
  if (process.env.WB_DBS_AUTO_REPLY !== "true") return;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;
  if (order.isTest || order.lastErrorCode) return;

  const fresh = await db.wbMarketplaceOrder.findUnique({
    where: { id: order.id },
    include: {
      deliverySecret: true,
      chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 },
    },
  });
  if (!fresh || fresh.completedAt || fresh.cancelledAt || fresh.lastErrorCode) return;
  // Заказ в режиме отмены — код просил оператор, второй запрос не нужен.
  if (fresh.cancelRequestedAt) return;
  // The buyer may have opened with the code itself — never ask for what we hold.
  if (wbDeliverySecretIsLive(fresh.deliverySecret)) return;
  const chat = fresh.chats?.[0];
  if (!chat?.replySignEncrypted) return;

  const claimed = await db.wbMarketplaceOrder.updateMany({
    where: { id: order.id, chatState: { in: ["WAITING_BUYER_CHAT", "READY"] } },
    data: { chatState: "CODE_REQUESTED" },
  });
  if (claimed.count !== 1) return;

  try {
    await sendBuyerChatMessage(decryptWbSecret(chat.replySignEncrypted, "reply-sign"), wbCodeRequestMessage());
    await audit(db, order.id, "DELIVERY_CODE_REQUESTED", `auto-request:${order.id}`, { source: "auto-reply" });
    await refreshDbsCard(db, order.id).catch(() => {});
  } catch (error) {
    const unknown = error instanceof WbDeliveryApiError && error.outcomeUnknown;
    await db.wbMarketplaceOrder.update({
      where: { id: order.id },
      data: {
        chatState: unknown ? "REQUEST_SEND_UNKNOWN" : "CODE_REQUESTED",
        lastErrorCode: unknown ? "AUTO_REQUEST_SEND_OUTCOME_UNKNOWN" : "AUTO_REQUEST_SEND_FAILED",
      },
    }).catch(() => {});
    await audit(db, order.id, "CHAT_SEND_FAILED", `auto-request-fail:${order.id}`, {
      kind: "auto-request",
      outcomeUnknown: unknown,
    }).catch(() => {});
    console.error(`[WbDbsSync] auto-reply failed for ${order.wbOrderId}:`, error);
  }
}

/** Expiry blanks the code but keeps the row.
 *
 * Two bugs lived here. It stamped `DELIVERY_CODE_EXPIRED` on *any* order whose
 * secret aged out, including ones already closed and settled — those then
 * surfaced as `attention` and, while `lastErrorCode` still gated closing,
 * disabled automation for them permanently (F5 + F2).
 *
 * And it deleted the row outright, taking `codeHmac` with it. That hash is how
 * a buyer who types their WB delivery code into our bot gets recognised instead
 * of being told "no active orders", so it is kept for a week — long enough for
 * the manual branch to be useful — while the code itself is destroyed on time. */
export async function purgeExpiredDeliverySecrets(db: Db) {
  const expired = await db.wbDeliverySecret.findMany({
    where: {
      expiresAt: { lt: new Date() },
      consumedAt: null,
      encryptedValue: { not: "PURGED" },
    },
    select: {
      marketplaceOrderId: true,
      marketplaceOrder: { select: { gateState: true, completedAt: true, cancelledAt: true } },
    },
    take: 200,
  });
  for (const secret of expired) {
    const settled = Boolean(secret.marketplaceOrder.completedAt || secret.marketplaceOrder.cancelledAt);
    await db.$transaction([
      db.wbDeliverySecret.update({
        where: { marketplaceOrderId: secret.marketplaceOrderId },
        data: { encryptedValue: "PURGED" },
      }),
      db.wbMarketplaceOrder.update({
        where: { id: secret.marketplaceOrderId },
        data: settled
          // Nothing is owed on a closed order, so an expired code is a
          // non-event. Saying otherwise cried wolf on every finished sale.
          ? {}
          : secret.marketplaceOrder.gateState === "NOT_ISSUED"
            ? { chatState: "READY", lastErrorCode: null }
            : { lastErrorCode: "DELIVERY_CODE_EXPIRED" },
      }),
    ]);
    await audit(db, secret.marketplaceOrderId, "DELIVERY_CODE_EXPIRED", `delivery-code-expired:${secret.marketplaceOrderId}`, {
      purged: true,
      settled,
    });
  }
  // The hash outlives the code but not by much: a week covers every realistic
  // "the buyer wrote to us the next day" case and nothing beyond it.
  await db.wbDeliverySecret.deleteMany({
    where: { expiresAt: { lt: new Date(Date.now() - 7 * 24 * 60 * 60_000) } },
  });
}
