import crypto from "node:crypto";
import { wbChatAiTakesOver, wbChatImageIds } from "./wb-chat-ai";
import type { PrismaClient } from "@prisma/client";
import { generateWbActivationCode } from "./wb-activation-code";
import {
  wbCodeRequestMessage,
  wbSiblingOwnCodeMessage,
  wbCodeRecheckMessage,
  wbCodeRetryMessage,
  wbGateMessage,
  wbGateReminderMessage,
  wbSiblingPosition,
  WB_GATE_MESSAGE_LEAD,
  type WbOrderSibling,
} from "./wb-gate-link";
import {
  assertBulkOrderSucceeded,
  confirmDbsOrder,
  deliverDbsOrder,
  fetchBuyerChatEvents,
  fetchBuyerChats,
  fetchBuyerClaims,
  fetchWbOrderTimes,
  fetchCompletedDbsOrders,
  fetchDbsClients,
  fetchDbsDeliveryDates,
  fetchDbsStatuses,
  fetchNewDbsOrders,
  receiveDbsOrder,
  sendBuyerChatMessage,
  WbDeliveryApiError,
  fetchGateFeedbacks,
  fetchFeedbackById,
  FEEDBACK_LOOKUP_CAP,
} from "./wb-delivery-api";
import {
  deliveryWindow,
  safeDate,
  wbClaimDate,
  wbBuyerName,
  wbChatClientName,
  wbClientOrderId,
  type WbChat,
  type WbChatEvent,
  type WbDbsOrder,
} from "./wb-delivery-contract";
import {
  decryptWbSecret,
  encryptWbSecret,
  extractDeliveryCode,
  redactWbChatText,
  wbDeliveryCryptoReady,
  wbSecretHmac,
} from "./wb-delivery-crypto";
import {
  canAutoRejectInternalOrder,
  canCaptureDeliveryCode,
  canReceiveWbOrder,
  canSendWbGate,
  shouldMarkCodeRequested,
  wbAutoReceiveAllowed,
  wbAutoReceiveWithinWindow,
  wbAutoShipAction,
  isWbStatusConflict,
  WB_AUTO_SHIP_CONFLICT_PAUSE_MS,
  wbDeliverySecretIsLive,
  wbMarketplaceTerminalFlags,
  wbOrderAgeHours,
  wbProductVendorCandidates,
  wbReceiveRetryCutoff,
  wbReceiveRetryDue,
  wbReceiveRetryDueAt,
  wbReceiveRetriesExhausted,
  wbReceiveGracePending,
  WB_RECEIVE_MAX_ATTEMPTS,
  WB_RECEIVE_RECHECK_AFTER_ATTEMPTS,
  WB_RECEIVE_RETRY_HORIZON_MS,
} from "./wb-delivery-policy";
import { AUTO_RECEIVE_HELD, deliveryCodeAckText, loadAutoReceiveSignals } from "./wb-auto-receive-signals";
import { collectManualChatAlerts } from "./wb-manual-chat-alert";
import { CODE_CARD_NM_IDS } from "./wb-question-templates";
import { fitsPgInt, storableNmId } from "./wb-nmid";
import type { ClaimHoldOutcome, WbCancellationOutcome } from "./wb-delivery-admin-notify";
import {
  notifyDbsBuyerMessage,
  notifyDbsCodeCaptured,
  notifyDbsCodeRecheck,
  notifyDbsCodeRejected,
  notifyDbsAutoReceiveFailed,
  notifyDbsCancelCode,
  notifyDbsOrderCancelled,
  notifyDbsDeliveryStuck,
  notifyDbsManualChatWaiting,
  notifyDbsGateNotIssued,
  notifyDbsGateUndelivered,
  notifyWbBuyerClaim,
  notifyWbClaimResolved,
  notifyBuyoutGateBadReview,
  notifyBuyoutGateReviewDeleted,
} from "./wb-delivery-admin-notify";
import { findGamepassRefsInChatText, tryAttachGamepassFromChat, type ChatGamepassDb } from "./wb-chat-gamepass";
import { supportChannelMode } from "./support-ai";
import { handleWbChatKey, redirectWbBuyerToBot } from "./wb-chat-key";
import { containsSecretToken } from "./wb-delivery-crypto";
import { activeHoldCodes, holdByCode, holdForProblem, releaseByCode, type ProblemHoldResult } from "./order-hold";
import { flagsOf, setFlag, syncClaimFlags } from "./order-flags";
import { CLAIM_GONE, CLAIM_PENDING, claimStep, pickClaims } from "./wb-claim-state";
import { buildReviewProof, REVIEW_PROOF_STREAM, type ReviewProof } from "./review-proof";
import { GATE_ACTOR, MISATTRIBUTED_ACTOR, applyExactOrderTimes, attributeFeedbacks, foreignReviewOfHold, isGateReviewHold, matchBadReview, matchFixedReview, reviewOrderTime, runBuyoutGate, REVIEW_ORDER_WINDOW_MS, type DeletedReview, type GateOrder, type WbFeedback } from "./buyout-gate";
import {
  autoResolveRiskEvents,
  badReviewEvent,
  claimEvents,
  recordRiskEvents,
  reviewBelongsInFeed,
  reviewDeletedEvent,
  reviewFixedEvent,
  reviewText,
  type RiskEventInput,
  type RiskOrder,
} from "./risk-events";
import { revokeGateCode } from "./wb-code-revocation";
// Живая карточка вынесена в свой модуль: её читают и воркер, и VK-бот, и сайт,
// а воркер тянет `wb-delivery-api` с `zod`, которого в образе VK-бота нет.
import { dbsRef, refreshDbsCard } from "./wb-dbs-thread";
import { notifyBuyerViaWbChat, pendingCheckinHourOk, wbChatPendingCheckinMessage } from "./wb-chat-notify";
import { resolveWbOrderChat } from "./wb-order-chat";
import { identityLinesFor } from "./buyer-identity";
import { escapeHtml } from "./notify";
import { buildRobuxEtaWbChat, isArrivalQuestion } from "./robux-eta";
import { COURIER_REPLY_WINDOW_MS, courierReplyText, isCourierQuestion } from "./wb-courier-reply";
import {
  detectWbOperatorCommand,
  requestWbOrderCancel,
  resumeWbOrderCancel,
  WB_CANCEL_BY_SELLER_CHAT,
} from "./wb-cancel-mode";
import { moveOrder, type OrderMoveDb } from "./order-status";
import { loadSnapshotNoticeLine } from "./buyer-snapshot";

const WORKER_STREAM = "wb-dbs-worker";
const EVENTS_STREAM = "wb-buyer-chat-events";
const CHATS_STREAM = "wb-buyer-chats";
const STATUSES_STREAM = "wb-dbs-statuses";
const RECHECK_STREAM = "wb-dbs-closed-recheck";
const COMPLETED_STREAM = "wb-dbs-completed";
const CLIENTS_STREAM = "wb-dbs-clients";
const REMINDERS_STREAM = "wb-dbs-gate-reminders";
const CLAIMS_STREAM = "wb-dbs-claims";
const BUYOUT_GATE_STREAM = "wb-dbs-buyout-gate";
const PENDING_CHECKIN_STREAM = "wb-dbs-pending-checkin";
/** Насколько старые DBS-заказы гейт сверяет с плохими отзывами. Дальше отзыв
 *  тёзки уже почти наверняка про другой заказ, а выкупать там давно нечего. */
const BAD_REVIEW_WINDOW_DAYS = 60;
const HEARTBEAT_KEY = "wb-dbs-sync";
const LEASE_MS = 45_000;
/** How far back a closed order is still re-checked for a late cancellation or
 * return. WB refunds land within days, and the window bounds the poll cost. */
const CLOSED_RECHECK_DAYS = 14;
/** How long a held delivery code may sit unclosed before the operator is told.
 * WB's own window is about an hour, so this leaves room to act on the alert. */
// 15.11.2026: было 20 минут — повторы идут сами до 6 ч, а алерт дёргал людей на каждом
// медленном WB. Звать через 2 ч без закрытия.
const STUCK_DELIVERY_ALERT_MS = 2 * 60 * 60_000;
/** Э7: when a buyer who received a gate link still has not opened it. Two
 * nudges, then the order is the operator's problem rather than the bot's. */
/* Напоминания по невскрытому гейту.
 *
 * Третье добавлено 12.09.2026. До него их было два — три часа и сутки, — и
 * дальше заказ замолкал навсегда: 11 оплаченных заказов на 6900 R$ лежали в
 * консоли как «покупатель идёт по воронке», хотя идти было некому. Оба возврата
 * (`XKFFJUU`, `BJUM4MN`) пришли именно из этого хвоста, и оба с текстом «не
 * знаю, как создать геймпасс» — то есть человек не ушёл, а застрял.
 *
 * Неделя, а не трое суток: раньше седьмого дня писать не о чем — те же слова
 * уже сказаны дважды. */
const GATE_REMINDERS = [
  { level: 1, afterMs: 3 * 60 * 60_000 },
  { level: 2, afterMs: 24 * 60 * 60_000 },
  { level: 3, afterMs: 7 * 24 * 60 * 60_000 },
] as const;

/** Дальше седьмого дня третье напоминание уже не отправляем: писать человеку
 * через месяц «ваш заказ ждёт» — это не забота, а неожиданность. Порог сделан
 * явным, чтобы владелец мог его сдвинуть одним числом. */
const GATE_REMINDER_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

type Db = PrismaClient;

type WbDeliverySyncResult = {
  acquired: boolean;
  newOrders: number;
  completedOrders: number;
  statuses: number;
  chats: number;
  chatEvents: number;
  capturedCodes: number;
  /** Геймпассы, подставленные в заказ прямо из переписки WB. */
  attachedGamepasses: number;
  buyerNames: number;
  /** Orders WB cancelled since the previous cycle, mirrored into our own side. */
  cancellations: number;
  /** Orders pushed one step along WB's `new → confirm → deliver` ladder. */
  shipped: number;
  /** Nudges sent to buyers who never opened their gate link. */
  gateReminders: number;
  /** Заявки на возврат, впервые увиденные в этом цикле. */
  newClaims: number;
  /** Заказы, замороженные гейтом выкупа (плохой отзыв / старый висяк). */
  gateFrozen: number;
  errorCode: string | null;
};

function result(acquired = false): WbDeliverySyncResult {
  return {
    acquired,
    newOrders: 0,
    completedOrders: 0,
    statuses: 0,
    chats: 0,
    chatEvents: 0,
    capturedCodes: 0,
    attachedGamepasses: 0,
    buyerNames: 0,
    cancellations: 0,
    shipped: 0,
    gateReminders: 0,
    newClaims: 0,
    gateFrozen: 0,
    errorCode: null,
  };
}

function safeErrorCode(error: unknown): string {
  if (error instanceof WbDeliveryApiError) {
    return `${error.scope.toUpperCase()}_${error.status}_${error.providerCode}`.slice(0, 160);
  }
  const prismaCode = (error as { code?: unknown } | null)?.code;
  if (typeof prismaCode === "string") return `DB_${prismaCode}`.slice(0, 160);
  return "INTERNAL_SYNC_ERROR";
}

function orderAmounts(order: WbDbsOrder) {
  const price = order.price ?? order.convertedPrice ?? order.salePrice;
  const finalPrice = order.finalPrice ?? order.convertedFinalPrice ?? order.salePrice;
  return {
    priceKopecks: Number.isFinite(price) ? Math.round(price as number) : null,
    finalPriceKopecks: Number.isFinite(finalPrice) ? Math.round(finalPrice as number) : null,
  };
}

async function touchCursor(db: Db, stream: string, data: Record<string, unknown> = {}) {
  await db.wbSyncCursor.upsert({
    where: { stream },
    create: { stream, ...data },
    update: data,
  });
}

async function streamDue(db: Db, stream: string, cadenceMs: number, force: boolean) {
  if (force) return true;
  const cursor = await db.wbSyncCursor.findUnique({
    where: { stream },
    select: { lastSuccessAt: true },
  });
  return !cursor?.lastSuccessAt || Date.now() - cursor.lastSuccessAt.getTime() >= cadenceMs;
}

async function acquireLease(db: Db) {
  const now = new Date();
  const leaseId = crypto.randomUUID();
  await db.wbSyncCursor.upsert({
    where: { stream: WORKER_STREAM },
    create: { stream: WORKER_STREAM },
    update: {},
  });
  const claimed = await db.wbSyncCursor.updateMany({
    where: {
      stream: WORKER_STREAM,
      OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }],
    },
    data: {
      leaseId,
      leaseUntil: new Date(now.getTime() + LEASE_MS),
      lastAttemptAt: now,
      lastErrorCode: null,
    },
  });
  return claimed.count === 1 ? leaseId : null;
}

async function releaseLease(db: Db, leaseId: string, errorCode: string | null) {
  await db.wbSyncCursor.updateMany({
    where: { stream: WORKER_STREAM, leaseId },
    data: {
      leaseId: null,
      leaseUntil: null,
      lastSuccessAt: errorCode ? undefined : new Date(),
      lastErrorCode: errorCode,
    },
  });
}

async function audit(
  db: Db,
  marketplaceOrderId: string,
  type: string,
  idempotencyKey: string,
  payload: Record<string, string | number | boolean | null>,
) {
  await db.wbMarketplaceEvent.upsert({
    where: { idempotencyKey },
    create: { marketplaceOrderId, type, idempotencyKey, actor: "wb-sync", payload },
    update: {},
  });
}

/**
 * Карточка, чей nmId не влезает в базу (12.12.2026, `wb-nmid.ts`). Заказ
 * записываем с nmId = 0 и узнаём по артикулу — ровно как `800code`: без
 * номинала он ведётся вручную, бот в его чате молчит, а неотвеченный чат
 * приходит админам. Карточку кодов (`1000code`) — молча. Любая ДРУГАЯ такая
 * карточка может оказаться карточкой робуксов: один раз пишем админам, что
 * номинал для неё берётся только по артикулу.
 */
const reportedBigNmIds = new Set<number>();

function noteUnstorableNmId(order: WbDbsOrder): void {
  if (fitsPgInt(order.nmId) || reportedBigNmIds.has(order.nmId)) return;
  reportedBigNmIds.add(order.nmId);
  const codes = CODE_CARD_NM_IDS.has(order.nmId) || /code$/i.test(order.article ?? "");
  console.warn(`[WbDbsSync] nmId=${order.nmId} (${order.article ?? "?"}) больше int4 — пишем заказ с nmId=0${codes ? ", карточка кодов: ведётся вручную, как 800code" : ""}`);
  if (codes) return;
  void (async () => {
    const { adminTargets } = await import("./admin-route");
    const { tgSend } = await import("./notify");
    const html = `⚠️ <b>Новая карточка WB с длинным номером</b>\nnmId <code>${order.nmId}</code>, артикул <code>${escapeHtml(order.article ?? "?")}</code>.\nНомер не влезает в базу — номинал для её заказов берём только по артикулу. Если заказы пришли без номинала — нужна миграция nmId → BigInt.`;
    const targets = await adminTargets("action", { loud: true });
    await Promise.allSettled(targets.map((t) => tgSend(t.chatId, html, { parse_mode: "HTML", ...t.extra })));
  })().catch(() => {});
}

async function upsertMarketplaceOrder(
  db: Db,
  order: WbDbsOrder,
  dates?: { id: string; dDate: string | undefined; dTimeFrom: string | undefined; dTimeTo: string | undefined },
  source = "new",
) {
  noteUnstorableNmId(order);
  const nmId = storableNmId(order.nmId);
  const productByNmId = nmId > 0
    ? await db.wbProductCost.findUnique({
      where: { nmID: nmId },
      select: { denomination: true, vendorCode: true },
    })
    : null;
  const vendorCandidates = wbProductVendorCandidates(order.article);
  const productByVendor = !productByNmId && vendorCandidates.length
    ? await db.wbProductCost.findFirst({
      where: { vendorCode: { in: vendorCandidates }, denomination: { not: null } },
      orderBy: { updatedAt: "desc" },
      select: { denomination: true, vendorCode: true },
    })
    : null;
  const product = productByNmId ?? productByVendor;
  const window = deliveryWindow(dates);
  const amounts = orderAmounts(order);
  const now = new Date();
  const { cancelled, completed } = wbMarketplaceTerminalFlags(order.supplierStatus, order.wbStatus);
  const lastErrorCode = product?.denomination ? null : "MISSING_DENOMINATION";
  // The order *card* endpoints (`/orders/new`, `/orders`) describe the goods,
  // not the state: `/orders` omits `supplierStatus` and `wbStatus` entirely.
  // Writing a placeholder there overwrote the real status the poller had
  // fetched, so status is only ever written when WB actually sent one.
  const wbSaidStatus = {
    ...(order.supplierStatus ? { supplierStatus: order.supplierStatus } : {}),
    ...(order.wbStatus ? { wbStatus: order.wbStatus } : {}),
  };
  // `createdAt` несёт только карточка заказа; фиды статусов и завершённых его
  // не отдают. Пустое значение обязано ничего не трогать — иначе каждый опрос
  // статусов стирал бы момент оформления, от которого считается окно
  // автозакрытия, и старый заказ снова выглядел бы свежим.
  const wbCreated = order.createdAt ? new Date(order.createdAt) : null;
  const wbSaidCreatedAt = wbCreated && !Number.isNaN(wbCreated.getTime())
    ? { wbCreatedAt: wbCreated }
    : {};
  const goods = {
    fulfillmentModel: "DBS",
    rid: order.rid,
    orderUid: order.orderUid,
    groupId: order.groupId,
    nmId,
    vendorCode: product?.vendorCode ?? order.article,
    article: order.article,
    denominationSnapshot: product?.denomination ?? null,
    ...amounts,
    currencyCode: order.convertedCurrencyCode ?? order.currencyCode,
    deliveryFrom: window.from,
    deliveryTo: window.to,
    requiredMeta: order.requiredMeta,
    lastErrorCode,
    lastSeenAt: now,
  };
  const record = await db.wbMarketplaceOrder.upsert({
    where: { wbOrderId: order.id },
    create: {
      wbOrderId: order.id,
      ...goods,
      ...wbSaidCreatedAt,
      supplierStatus: order.supplierStatus ?? "new",
      wbStatus: order.wbStatus ?? "waiting",
      completedAt: completed ? now : undefined,
      cancelledAt: cancelled ? now : undefined,
    },
    update: {
      ...goods,
      ...wbSaidStatus,
      ...wbSaidCreatedAt,
      ...(cancelled ? { cancelledAt: now, completedAt: null } : {}),
      ...(completed ? { completedAt: now } : {}),
    },
  });
  await audit(db, record.id, "ORDER_SYNCED", `order:${order.id}:${source}`, {
    source,
    supplierStatus: record.supplierStatus,
    wbStatus: record.wbStatus,
    mapped: Boolean(product?.denomination),
  });
  return record;
}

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

async function syncChatDirectory(db: Db, out: WbDeliverySyncResult) {
  const response = await fetchBuyerChats();
  for (const chat of response.result) {
    const orderWhere = chatOrderWhere(chat);
    const order = orderWhere
      ? await db.wbMarketplaceOrder.findUnique({ where: orderWhere })
      : null;
    if (order) await rememberBuyerName(db, order, wbChatClientName(chat), out);
    const replySignEncrypted = chat.replySign && wbDeliveryCryptoReady()
      ? encryptWbSecret(chat.replySign, "reply-sign")
      : undefined;
    await db.wbBuyerChat.upsert({
      where: { chatId: chat.chatID },
      create: {
        chatId: chat.chatID,
        marketplaceOrderId: order?.id,
        replySignEncrypted,
      },
      update: {
        marketplaceOrderId: order?.id,
        ...(replySignEncrypted ? { replySignEncrypted } : {}),
      },
    });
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

function isBuyerSender(sender: string) {
  return !/seller|supplier|manager/i.test(sender);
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

const GUIDE_ORIGIN = (process.env.NEXT_PUBLIC_APP_URL || "https://robloxbank.ru").replace(/\/$/, "");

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
const SIBLING_CODE_EVENT = "DELIVERY_CODE_FROM_SIBLING";

async function isSiblingSecret(db: Db, orderId: string, codeHmac: string | null | undefined): Promise<boolean> {
  if (!codeHmac) return false;
  const hit = await db.wbMarketplaceEvent.findUnique({
    where: { idempotencyKey: `sibling-code:${orderId}:${codeHmac}` },
    select: { id: true },
  }).catch(() => null);
  return Boolean(hit);
}

/** Есть ли у заказа код, пришедший из соседнего чата (для текста гейта). */
async function hasSiblingCode(db: Db, orderId: string): Promise<boolean> {
  const n = await db.wbMarketplaceEvent.count({
    where: { marketplaceOrderId: orderId, type: SIBLING_CODE_EVENT },
  }).catch(() => 0);
  return n > 0;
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
async function retryAutoReceive(db: Db) {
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

/** Гейт за закрытой доставкой — вторым проходом, а не только в момент захвата
 * кода.
 *
 * Закрытие может состояться позже прихода кода: WB лагает, оператор закрывает
 * заказ руками в кабинете, попытка проходит на четвёртой минуте. Во всех этих
 * случаях покупателю всё равно нужно выдать код, и раньше это делал человек.
 *
 * Окно — сутки: старый заказ, закрытый когда-то без гейта, не должен внезапно
 * получить выдачу от прохода, который включили сегодня. */
const CLOSED_GATE_WINDOW_MS = 24 * 60 * 60_000;

async function dispatchGatesForClosedOrders(db: Db) {
  if (process.env.WB_DBS_AUTO_GATE !== "true") return;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;
  const closed = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      cancelledAt: null,
      wbCodeId: null,
      gateState: "NOT_ISSUED",
      denominationSnapshot: { not: null },
      completedAt: { gte: new Date(Date.now() - CLOSED_GATE_WINDOW_MS) },
    },
    select: { id: true, wbOrderId: true, completedAt: true },
    orderBy: { completedAt: "asc" },
    take: 25,
  });
  for (const order of closed) {
    await tryAutoGate(db, order.id, order.wbOrderId);
    await alertGateNotIssued(db, order);
  }
  await dispatchBasketOrphans(db);
}

/** Сколько назад ищем осиротевшие заказы корзин. Хватает на все три известных
 * (самый старый — 20.10.2026), а один и тот же заказ дважды не выдаётся. */
const BASKET_ORPHAN_WINDOW_MS = 45 * 24 * 60 * 60_000;

/**
 * Заказ корзины, закрытый без кода, потому что у него не было своего чата WB.
 *
 * Суточное окно `dispatchGatesForClosedOrders` бережёт старые заказы от
 * внезапной выдачи. Сирота корзины — другое дело: соседу код выдали, а этому
 * покупателю — нет, хотя он заплатил за оба (6078220950, 6107415702 —
 * октябрь 2026). Выдаём только если у соседа по покупке код уже есть: значит,
 * покупатель на связи в этом чате и ждёт.
 */
async function dispatchBasketOrphans(db: Db) {
  const orphans = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      cancelledAt: null,
      cancelRequestedAt: null,
      claimOpenedAt: null,
      wbCodeId: null,
      gateState: "NOT_ISSUED",
      denominationSnapshot: { not: null },
      orderUid: { not: null },
      completedAt: {
        gte: new Date(Date.now() - BASKET_ORPHAN_WINDOW_MS),
        lt: new Date(Date.now() - CLOSED_GATE_WINDOW_MS),
      },
    },
    select: { id: true, wbOrderId: true, orderUid: true },
    take: 10,
  });
  for (const order of orphans) {
    const servedSibling = await db.wbMarketplaceOrder.count({
      where: { orderUid: order.orderUid, id: { not: order.id }, wbCodeId: { not: null } },
    });
    if (servedSibling === 0) continue;
    await tryAutoGate(db, order.id, order.wbOrderId);
  }
}

/** Сколько закрытый заказ может стоять без кода, прежде чем звать человека. */
const GATE_NOT_ISSUED_ALERT_MS = 15 * 60_000;

/**
 * Доставка закрыта, деньги у нас, а кода у покупателя нет — и выдача сама не
 * справилась. До 12.11.2026 такой заказ молчал: три покупательницы корзин
 * (6078220950, 6107415702, 6254423598) остались без второго заказа, и никто из
 * админов об этом не узнал. Один громкий сигнал на заказ.
 */
async function alertGateNotIssued(db: Db, order: { id: string; wbOrderId: string; completedAt: Date | null }) {
  if (!order.completedAt || Date.now() - order.completedAt.getTime() < GATE_NOT_ISSUED_ALERT_MS) return;
  const fresh = await db.wbMarketplaceOrder.findUnique({ where: { id: order.id }, select: { wbCodeId: true } });
  if (!fresh || fresh.wbCodeId) return;
  const key = `gate-not-issued:${order.id}`;
  const already = await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: key }, select: { id: true } });
  if (already) return;
  await audit(db, order.id, "GATE_NOT_ISSUED", key, {});
  notifyDbsGateNotIssued(await dbsRef(db, order.id, order.wbOrderId));
}

/** Эху гейта даётся три минуты: лента событий догоняет отправку за 3–10 с. */
const GATE_ECHO_GRACE_MS = 3 * 60_000;
/** Дальше трёх часов не смотрим: там уже работают напоминания по гейту. */
const GATE_ECHO_WINDOW_MS = 3 * 60 * 60_000;

/**
 * Дошёл ли гейт до покупателя — по эху в ленте чата WB, а не по ответу API.
 *
 * 27.09.2026 три выдачи из 34 получили HTTP 200 и `gateState=SENT`, а в ленте
 * WB сообщения не было: покупатель `5890328310` остался без кода и думал, что
 * всё в порядке, как и мы. Эхо своих сообщений WB присылает `sender=seller`
 * через 3–10 с, поэтому его отсутствие через три минуты — сигнал.
 *
 * Сюда же попадает гейт, чья отправка упала (`AUTO_GATE_SEND_FAILED`): такой
 * заказ застревал в `ISSUED`, и повтора не было никакого.
 *
 * Один повтор; если и он без эха — тревога админам, один раз. Дубль
 * сообщения покупателю дешевле, чем код, который так и не пришёл.
 * Зовётся только после успешного `chat-events`: без свежей ленты отсутствие
 * эха ничего не значит.
 */
async function verifyGateDelivery(db: Db) {
  if (process.env.WB_DBS_AUTO_GATE !== "true") return;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;
  const now = Date.now();
  const candidates = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      cancelledAt: null,
      gateState: { in: ["SENT", "ISSUED"] },
      // Сирота корзины старше суток (12.11.2026) тоже должен получить повтор:
      // её первая отправка упала, а окно по закрытию давно прошло.
      OR: [
        { completedAt: { gte: new Date(now - CLOSED_GATE_WINDOW_MS) } },
        { gateSentAt: { gte: new Date(now - GATE_ECHO_WINDOW_MS) } },
        { gateState: "ISSUED", updatedAt: { gte: new Date(now - GATE_ECHO_WINDOW_MS) } },
      ],
      wbCode: { is: { status: "AVAILABLE" } },
    },
    include: {
      wbCode: true,
      chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 },
    },
    take: 50,
  });

  for (const order of candidates) {
    // С какого момента ждём эхо: для SENT — с отправки, для ISSUED — с
    // записанного провала. ISSUED без провала — это отправка прямо сейчас.
    let since: Date | null = order.gateState === "SENT" ? order.gateSentAt : null;
    if (order.gateState === "ISSUED") {
      const failed = await db.wbMarketplaceEvent.findUnique({
        where: { idempotencyKey: `auto-gate-fail:${order.id}` },
        select: { createdAt: true },
      });
      since = failed?.createdAt ?? null;
    }
    if (!since) continue;
    const age = now - since.getTime();
    if (age < GATE_ECHO_GRACE_MS || age > GATE_ECHO_WINDOW_MS) continue;

    // Гейт, ушедший в общий чат покупки, WB привязывает к заказу-хозяину
    // чата — эхо ищем и по самому чату.
    const chat = await resolveWbOrderChat(db, order);
    const echo = await db.wbBuyerChatEvent.findFirst({
      where: {
        OR: [
          { marketplaceOrderId: order.id },
          ...(chat?.shared ? [{ chatId: chat.chatId }] : []),
        ],
        sender: "seller",
        wbEventId: { not: { startsWith: "local:outbound:" } },
        textRedacted: { startsWith: WB_GATE_MESSAGE_LEAD },
        sentAt: { gte: new Date(since.getTime() - 60_000) },
      },
      select: { id: true },
    });
    if (echo) continue;

    const resendKey = `gate-resend:${order.id}`;
    const resent = await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: resendKey }, select: { id: true } });
    const code = order.wbCode?.code;

    if (!resent && chat?.replySignEncrypted && code) {
      // Сначала запись, потом отправка: второй цикл не должен слать ещё раз.
      await audit(db, order.id, "GATE_RESENT", resendKey, { reason: order.gateState === "SENT" ? "no_echo" : "send_failed" });
      try {
        await sendBuyerChatMessage(
          decryptWbSecret(chat.replySignEncrypted, "reply-sign"),
          wbGateMessage(code, order.denominationSnapshot, GUIDE_ORIGIN, await loadOrderSibling(db, order), {
            codeFromSibling: await hasSiblingCode(db, order.id),
            sharedChat: chat.shared,
            late: Boolean(order.completedAt && Date.now() - order.completedAt.getTime() > GATE_LATE_APOLOGY_MS),
          }),
        );
        await db.wbMarketplaceOrder.update({
          where: { id: order.id },
          data: { gateState: "SENT", lastErrorCode: null, gateSentAt: new Date() },
        });
        console.warn(`[WbDbsSync] гейт ${order.wbOrderId} без эха в чате WB — отправлен повторно`);
      } catch (e) {
        console.error(`[WbDbsSync] повтор гейта ${order.wbOrderId} не ушёл: ${safeErrorCode(e)}`);
      }
      continue;
    }

    const alertKey = `gate-undelivered:${order.id}`;
    const alerted = await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: alertKey }, select: { id: true } });
    if (alerted) continue;
    await audit(db, order.id, "GATE_UNDELIVERED", alertKey, { code: code ?? null });
    notifyDbsGateUndelivered(await dbsRef(db, order.id, order.wbOrderId), code ?? null);
  }
}

/** Walks DBS orders through WB's own `new → confirm → deliver` ladder.
 *
 * Nothing did this before: both mutations were manual buttons, so an order only
 * became closable if an operator happened to push it through the seller cabinet
 * first. For a digital handover there is nothing to assemble and nothing to
 * hand a courier — the two statuses are pure bookkeeping standing between us
 * and a closed delivery, and every minute they cost is WB commission.
 *
 * Fail-open per order: one rejection is recorded and the sweep moves on, so a
 * single bad order never stalls the queue behind it. */
/** Заказ → до какого момента не трогать после 409 (память процесса: рестарт лишь
 * даст одну лишнюю попытку). */
const autoShipPausedUntil = new Map<string, number>();

async function tryAutoShip(db: Db, out: WbDeliverySyncResult) {
  if (process.env.WB_DBS_AUTO_SHIP !== "true") return;
  if (process.env.WB_DBS_MUTATIONS_ENABLED !== "true") return;
  const now = Date.now();
  for (const [id, until] of autoShipPausedUntil) if (until <= now) autoShipPausedUntil.delete(id);

  const open = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      completedAt: null,
      cancelledAt: null,
      denominationSnapshot: { not: null },
      supplierStatus: { in: ["new", "confirm"] },
    },
    select: { id: true, wbOrderId: true, supplierStatus: true },
    orderBy: { firstSeenAt: "asc" },
    take: 25,
  });

  for (const order of open) {
    const action = wbAutoShipAction(order.supplierStatus);
    if (!action) continue;
    if (autoShipPausedUntil.has(order.id)) continue;
    try {
      const response = action === "confirm"
        ? await confirmDbsOrder(order.wbOrderId)
        : await deliverDbsOrder(order.wbOrderId);
      assertBulkOrderSucceeded(response, order.wbOrderId);
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { supplierStatus: action === "confirm" ? "confirm" : "deliver", lastErrorCode: null },
      });
      await audit(db, order.id, `WB_${action.toUpperCase()}_SUCCEEDED`, `auto-ship:${order.id}:${action}`, {
        source: "auto-ship",
      });
      out.shipped += 1;
      await refreshDbsCard(db, order.id).catch(() => {});
    } catch (error) {
      // WB rejects `confirm` on an order it has already advanced elsewhere, and
      // that is not a fault — the next status poll will simply agree with WB.
      // 13.12.2026: так выглядит и отмена покупателем в первую минуту — ждём
      // сверку статусов (пауза), а не бьём заказ каждые 5 с. В журнал — одна
      // запись на заказ, действие и код ошибки, а не на каждую попытку.
      const code = safeErrorCode(error);
      const conflict = isWbStatusConflict(code);
      if (conflict) autoShipPausedUntil.set(order.id, Date.now() + WB_AUTO_SHIP_CONFLICT_PAUSE_MS);
      await audit(db, order.id, "WB_AUTO_SHIP_FAILED", `auto-ship-fail:${order.id}:${action}:${code}`, {
        action,
        error: code,
      }).catch(() => {});
      if (conflict) console.warn(`[WbDbsSync] auto-ship ${action} for ${order.wbOrderId}: WB 409 — ждём сверку статусов`);
      else console.error(`[WbDbsSync] auto-ship ${action} failed for ${order.wbOrderId}:`, code);
    }
  }
}

/** WB gives roughly an hour from the buyer's code to close the delivery, and a
 * blown window costs real commission. When automation has not managed it in
 * time, the operator has to hear about it once — loudly, with the deadline.
 *
 * An order held back by the four-hour rule is deliberately not closed, so it is
 * not stuck. It already got its own message, with the code, at capture; this
 * one would contradict it by pushing the operator to close. */
async function alertStuckDeliveries(db: Db) {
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

/** 800code, 1000code и прочие ручные заказы: покупатель пишет, никто не ответил (23.11.2026). */
async function alertManualOrderChats(db: Db) {
  const alerts = await collectManualChatAlerts(db as never);
  for (const alert of alerts) {
    let deliveryCode: string | null = null;
    if (alert.deliveryCodeEncrypted && wbDeliveryCryptoReady()) {
      try { deliveryCode = decryptWbSecret(alert.deliveryCodeEncrypted, "delivery-code"); } catch { deliveryCode = null; }
    }
    notifyDbsManualChatWaiting(await dbsRef(db, alert.orderId, alert.wbOrderId), {
      // Карточку кодов узнаём и по артикулу: у `1000code` nmId в базе 0 (12.12.2026).
      product: /code$/i.test(alert.vendorCode ?? "") ? alert.vendorCode! : CODE_CARD_NM_IDS.has(alert.nmId) ? "800code" : "ручной заказ",
      firstAt: alert.firstAt,
      texts: alert.texts,
      deliveryCode,
    });
  }
}

/** Сколько наших карточек в одной покупке и какая из них эта.
 *
 * `orderUid` общий у всех заказов одной корзины WB (`rid` = `<uid>.0.<n>`), так
 * что группировка не гадает по имени, времени и сумме. Без `orderUid` (старые
 * или неполные записи) считаем заказ одиночным — молчание лучше, чем «заказ 1
 * из 1». */
async function loadOrderSibling(
  db: Db,
  order: { wbOrderId: string; orderUid: string | null },
): Promise<WbOrderSibling | null> {
  if (!order.orderUid) return null;
  try {
    const siblings = await db.wbMarketplaceOrder.findMany({
      where: { orderUid: order.orderUid },
      select: { wbOrderId: true },
    });
    return wbSiblingPosition(order.wbOrderId, siblings);
  } catch {
    return null; // подсказка необязательна — она не должна ронять выдачу кода
  }
}

/** Закрытая доставка без ссылки дольше часа — это уже наша задержка. */
const GATE_LATE_APOLOGY_MS = 60 * 60_000;

async function tryAutoGate(
  db: Db,
  orderId: string,
  wbOrderId: string,
) {
  if (process.env.WB_DBS_AUTO_GATE !== "true") return;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;

  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: {
      wbCode: true,
      chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 },
    },
  });
  if (!order) return;
  // Порядок, а не гонка: сначала WB принимает код и доставка закрывается, и
  // только потом покупатель получает свой код. Иначе случайный набор цифр в
  // чате открывает выдачу — 20.08 покупателю ушло «Заказ подтверждён» на код,
  // который WB отклонил секундой раньше. Закрытие подождёт своего цикла:
  // `dispatchGatesForClosedOrders` вернётся сюда, как только оно случится.
  if (!canSendWbGate(order)) return;
  if (order.wbCode) return;
  if (!order.denominationSnapshot) return;

  // Своего чата у заказа корзины может не быть: WB бывает заводит один чат на
  // всю покупку. Тогда ссылка идёт в чат соседа (12.11.2026, 6254423598).
  const chat = await resolveWbOrderChat(db, order);
  if (!chat) return;

  let activationCode: string | null = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generateWbActivationCode();
    try {
      const created = await db.wbCode.create({
        data: {
          code: candidate,
          denomination: order.denominationSnapshot,
          isTest: order.isTest,
          batch: `DBS-AUTO-${new Date().toISOString().slice(0, 7)}`,
        },
      });
      activationCode = created.code;
      await db.wbMarketplaceOrder.update({
        where: { id: orderId },
        data: { wbCodeId: created.id, gateState: "ISSUED" },
      });
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e;
    }
  }
  if (!activationCode) return;

  try {
    const replySign = decryptWbSecret(chat.replySignEncrypted, "reply-sign");
    if (!order.isTest) {
      await sendBuyerChatMessage(
        replySign,
        wbGateMessage(activationCode, order.denominationSnapshot, GUIDE_ORIGIN, await loadOrderSibling(db, order), {
          codeFromSibling: await hasSiblingCode(db, orderId),
          sharedChat: chat.shared,
          late: Boolean(order.completedAt && Date.now() - order.completedAt.getTime() > GATE_LATE_APOLOGY_MS),
        }),
      );
    }
    await db.wbMarketplaceOrder.update({
      where: { id: orderId },
      data: { gateState: "SENT", lastErrorCode: null, gateSentAt: new Date() },
    });
    await audit(db, orderId, "AUTO_GATE_ISSUED_AND_SENT", `auto-gate:${orderId}:${activationCode}`, {
      activationCode,
      isTest: order.isTest,
      ...(chat.shared ? { viaSiblingChat: chat.chatId } : {}),
    });
    await refreshDbsCard(db, orderId).catch(() => {});
  } catch (e) {
    console.error(`[WbDbsSync] auto-gate send failed for ${wbOrderId}:`, e);
    await audit(db, orderId, "AUTO_GATE_SEND_FAILED", `auto-gate-fail:${orderId}`, {
      error: String(e),
    }).catch(() => {});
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
async function markCodeRequested(db: Db, order: CaptureTarget & { chatState: string }, eventId: string) {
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
async function captureDeliveryCode(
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
async function backfillDeliveryCodes(db: Db, out: WbDeliverySyncResult) {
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
async function tryAutoRequestCode(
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

async function syncChatEvents(db: Db, out: WbDeliverySyncResult) {
  const cursor = await db.wbSyncCursor.findUnique({ where: { stream: EVENTS_STREAM } });
  const response = await fetchBuyerChatEvents(cursor?.cursor ?? undefined);
  for (const event of response.result.events) {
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
    const isNewEvent = !providerEvent && !outboundMirror;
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
    out.chatEvents += 1;
  }
  await touchCursor(db, EVENTS_STREAM, {
    cursor: response.result.next ?? cursor?.cursor,
    lastAttemptAt: new Date(),
    lastSuccessAt: new Date(),
    lastErrorCode: null,
  });
}

/** Puts a human name on every open order so an operator can tie the WB chat to
 * the conversation in our own bot. Best-effort throughout: WB only serves this
 * after `confirm`, so a miss is normal and must never set `lastErrorCode` or
 * stop the cycle. Only orders still missing a name are ever asked for. */
async function syncBuyerNames(db: Db, out: WbDeliverySyncResult) {
  const nameless = await db.wbMarketplaceOrder.findMany({
    where: { isTest: false, cancelledAt: null, buyerName: null },
    select: { id: true, wbOrderId: true },
    orderBy: { firstSeenAt: "desc" },
    take: 100,
  });
  if (!nameless.length) return;
  for (let offset = 0; offset < nameless.length; offset += 50) {
    const chunk = nameless.slice(offset, offset + 50);
    const response = await fetchDbsClients(chunk.map((row) => row.wbOrderId));
    for (const row of response.orders) {
      const wbOrderId = wbClientOrderId(row);
      const name = wbBuyerName(row);
      if (!wbOrderId || !name) continue;
      const match = chunk.find((candidate) => candidate.wbOrderId === wbOrderId);
      if (!match) continue;
      await db.wbMarketplaceOrder.update({ where: { id: match.id }, data: { buyerName: name } });
      await audit(db, match.id, "BUYER_NAME_RESOLVED", `buyer-name:${match.id}`, { hasName: true });
      out.buyerNames += 1;
    }
  }
  await touchCursor(db, CLIENTS_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date(), lastErrorCode: null });
}

type StatusTarget = {
  id: string;
  wbOrderId: string;
  supplierStatus: string;
  wbStatus: string;
  cancelledAt: Date | null;
  completedAt: Date | null;
};

const STATUS_TARGET_SELECT = {
  id: true,
  wbOrderId: true,
  supplierStatus: true,
  wbStatus: true,
  cancelledAt: true,
  completedAt: true,
} as const;

/** Writes one WB status verdict onto our own order and mirrors a cancellation
 * into the rest of the system exactly once. */
async function applyWbStatus(
  db: Db,
  order: StatusTarget,
  status: { supplierStatus?: string; wbStatus?: string; errors: Array<{ code?: string | number }> },
  out: WbDeliverySyncResult,
) {
  const { cancelled, completed } = wbMarketplaceTerminalFlags(status.supplierStatus, status.wbStatus);
  const now = new Date();
  const errorCode = status.errors[0]?.code ? `WB_${status.errors[0].code}` : undefined;
  // Most polls find nothing new. Writing anyway would bump `updatedAt` on every
  // cycle, and the queue is sorted by it — the list would reshuffle under the
  // operator's cursor once a minute for no reason.
  const settled =
    (!status.supplierStatus || status.supplierStatus === order.supplierStatus) &&
    (!status.wbStatus || status.wbStatus === order.wbStatus) &&
    cancelled === Boolean(order.cancelledAt) &&
    (cancelled ? !order.completedAt : completed === Boolean(order.completedAt)) &&
    !errorCode;
  if (settled) return;

  await db.wbMarketplaceOrder.update({
    where: { id: order.id },
    data: {
      supplierStatus: status.supplierStatus,
      wbStatus: status.wbStatus,
      // Both timestamps keep the moment they were first observed, so a status
      // poll running every minute does not keep re-dating a closed order.
      cancelledAt: cancelled ? order.cancelledAt ?? now : undefined,
      // A cancellation retracts an earlier completion. Without this the order
      // stays filed under "Готово" while WB has already refunded the buyer.
      completedAt: cancelled ? null : completed ? order.completedAt ?? now : undefined,
      lastSeenAt: now,
      // A healthy poll clears the field. Passing `undefined` — which is what
      // this did — means "leave it alone" to Prisma, so a stale error survived
      // forever and, while closing was gated on it, disabled the order's
      // automation for good (F2).
      lastErrorCode: errorCode ?? null,
    },
  });
  out.statuses += 1;
  if (cancelled && !order.cancelledAt) {
    out.cancellations += 1;
    await propagateCancellation(db, order.id, order.wbOrderId, `${status.supplierStatus ?? ""}/${status.wbStatus ?? ""}`);
  }
}

async function fetchAndApplyStatuses(db: Db, targets: StatusTarget[], out: WbDeliverySyncResult) {
  for (let offset = 0; offset < targets.length; offset += 100) {
    const chunk = targets.slice(offset, offset + 100);
    const response = await fetchDbsStatuses(chunk.map((row) => row.wbOrderId));
    for (const status of response.orders) {
      const match = chunk.find((row) => row.wbOrderId === status.orderId);
      if (match) await applyWbStatus(db, match, status, out);
    }
  }
}

/** A WB cancellation refunds the buyer, so anything we opened on the back of
 * that order has to close too — otherwise the buyout queue keeps a job nobody
 * is paying for, which is exactly how cancelled orders became dead weight.
 *
 * Four outcomes, because the old three lied about the most expensive one.
 * `outcome` started as `no_internal_order` and was only overwritten when the
 * internal status was neither `COMPLETED` nor `REJECTED` — so an order whose
 * Robux we had already bought was announced as «гейт выдан, но не активирован»
 * with a calm marker. The case that costs us a full denomination was described
 * as the one that costs nothing.
 *
 * Only orders that have cost us nothing yet are closed automatically; a
 * purchase in flight or already made is left alone and stays visible in the
 * console as `attention` for a human to settle. Either way the admins hear
 * about it, because a refund on a delivered order is never routine. */
async function propagateCancellation(db: Db, orderId: string, wbOrderId: string, wbStatus: string) {
  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: { wbCode: { select: { code: true } } },
  });
  const code = order?.wbCode?.code ?? null;
  const internal = code
    ? await db.wbOrder.findUnique({
      where: { wbCode: code },
      select: { id: true, status: true, adminNote: true, robloxUsername: true, amount: true, completedAt: true },
    })
    : null;

  let outcome: WbCancellationOutcome = "no_internal_order";
  if (internal?.status === "COMPLETED") {
    outcome = "already_delivered";
  } else if (internal?.status === "REJECTED") {
    // Выкуп закрыли раньше нас — не «код не активирован», хотя раньше отмена
    // такого заказа приходила именно этими словами.
    outcome = "already_rejected";
  } else if (internal) {
    if (canAutoRejectInternalOrder(internal.status)) {
      const mark = `[WB ОТМЕНА ${new Date().toISOString().slice(0, 10)}] заказ WB #${wbOrderId} отменён (${wbStatus}) — выкуп закрыт автоматически`;
      await moveOrder(db as unknown as OrderMoveDb, {
        orderId: internal.id, from: internal.status, to: "REJECTED", cas: false, actor: "worker:wb-dbs",
        reason: `заказ WB отменён (${wbStatus})`,
        data: {
          rejectionReason: `Заказ WB #${wbOrderId} отменён на Wildberries (${wbStatus})`,
          adminNote: internal.adminNote ? `${mark}\n${internal.adminNote}`.slice(0, 2_000) : mark,
        },
      });
      outcome = "rejected";
    } else {
      outcome = "needs_human";
    }
  }

  /* Заморозка — на все исходы, кроме уже выкупленного (24.10.2026). Раньше
     `needs_human` (выкуп в работе или в ошибке) оставался в очереди, а
     отклонённый можно было вернуть к выкупу одной кнопкой. */
  if (code && outcome !== "already_delivered") {
    await holdForProblem(db, { wbCode: code, kind: "WB_CANCELLED", detail: `WB #${wbOrderId}, ${wbStatus}` })
      .catch((error) => console.error(`[WbDbsSync] заморозка отмены ${code} не встала:`, safeErrorCode(error)));
  }

  /* Деньги вернулись, а код остался бы рабочим: до 12.09.2026 ни одна точка
     активации не смотрела на отмену, и `XKFFJUU` двое суток ждал предъявителя.
     Аннулируем сразу же — руками этого сделать было нельзя вовсе (в консоли
     для отменённого заказа не было ни одного подходящего действия). */
  let revoked = false;
  if (code && (outcome === "no_internal_order" || outcome === "rejected" || outcome === "already_rejected")) {
    const result = await revokeGateCode(db, { marketplaceOrderId: orderId, wbOrderId, actor: "wb-sync" })
      .catch(() => ({ ok: false as const, error: "REVOKE_FAILED" }));
    revoked = result.ok;
    if (!result.ok) console.error(`[WbDbsSync] код ${code} не аннулирован: ${result.error}`);
  }

  await audit(db, orderId, "WB_ORDER_CANCELLED", `wb-cancelled:${orderId}`, {
    wbStatus,
    activationCode: code,
    internalStatus: internal?.status ?? null,
    outcome,
    revoked,
  }).catch(() => {});
  notifyDbsOrderCancelled(await dbsRef(db, orderId, wbOrderId), wbStatus, internal?.status ?? null, outcome, {
    revoked,
    amount: internal?.amount ?? null,
    completedAt: internal?.completedAt ?? null,
  });
  await refreshDbsCard(db, orderId).catch(() => {});
}

async function syncStatuses(db: Db, out: WbDeliverySyncResult) {
  const active = await db.wbMarketplaceOrder.findMany({
    where: { isTest: false, completedAt: null, cancelledAt: null },
    select: STATUS_TARGET_SELECT,
    take: 1000,
  });
  await fetchAndApplyStatuses(db, active, out);
  await touchCursor(db, STATUSES_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date(), lastErrorCode: null });
}

/** Closing an order is not the end of its story: WB reports returns and
 * refusals as a status change on an order it had already handed over
 * (`receive/canceled`), and a buyer can decline at the door long after we filed
 * the order away. The open-order poll can never see those, because it only
 * looks at orders with no `completedAt`.
 *
 * Cancelled orders are swept too. They are already terminal, but their stored
 * status text can be stale — an order cancelled on WB while our own row still
 * read `completed` showed «Отменён» and «Завершён» side by side. `applyWbStatus`
 * writes nothing once a row agrees with WB, so re-reading them is free. */
async function recheckClosedOrders(db: Db, out: WbDeliverySyncResult) {
  const since = new Date(Date.now() - CLOSED_RECHECK_DAYS * 24 * 60 * 60 * 1_000);
  const closed = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      OR: [{ completedAt: { gte: since } }, { cancelledAt: { gte: since } }],
    },
    select: STATUS_TARGET_SELECT,
    orderBy: { lastSeenAt: "desc" },
    take: 300,
  });
  await fetchAndApplyStatuses(db, closed, out);
  await touchCursor(db, RECHECK_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date(), lastErrorCode: null });
}

async function syncCompleted(db: Db, out: WbDeliverySyncResult) {
  const dateTo = new Date();
  const dateFrom = new Date(dateTo.getTime() - 7 * 24 * 60 * 60 * 1_000);
  let next = "0";
  for (let page = 0; page < 10; page += 1) {
    const response = await fetchCompletedDbsOrders({ dateFrom, dateTo, next });
    for (const order of response.orders) {
      await upsertMarketplaceOrder(db, order, undefined, "completed");
      out.completedOrders += 1;
    }
    if (!response.next || response.next === "0" || response.next === next || response.orders.length === 0) break;
    next = response.next;
  }
  await touchCursor(db, COMPLETED_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date(), lastErrorCode: null });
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
async function purgeExpiredDeliverySecrets(db: Db) {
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

/**
 * Заявки покупателей на возврат → отметка на заказе доставки.
 *
 * Зачем вообще: в статусах DBS возврата не видно. `XKFFJUU` (WB 5722328333)
 * числился `receive/sold`, покупатель уже открыл заявку («заказали подруге, а
 * там надо создавать геймпасс»), а бот продолжал слать «ваши 500 R$ ждут
 * получения» — два напоминания поверх открытого спора.
 *
 * Связь — по `srid`, это тот же `rid`, что у нашей строки доставки. Текст
 * заявки сохраняем: чаще всего это диагноз продукту, а не жалоба на доставку,
 * и читать его стоит целиком.
 */
/* Значения `status` заявки — в `wb-claim-state.ts` (0 — рассматривается,
   1 — отказ, 2 — одобрено; до 01.12.2026 здесь ошибочно считали «2 — решено,
   остальное идёт», и отказ WB не закрывал заявку никогда). */

/**
 * Гейт выкупа: заморозить заказы с плохим отзывом покупателя и старые висяки.
 *
 * Выкупаемый заказ здесь — `PENDING` с пассом, не замороженный и НИКОГДА не
 * морозившийся (`OrderHold` отсутствует): снятая руками заморозка не должна
 * возвращаться на следующем прогоне. DBS-данные (`nmId`, имя покупателя) нужны
 * только правилу отзыва; у обычного WB-заказа их нет — тогда работает лишь
 * правило висяка. Заморозка — тот же `holdByCode`, что и у ручной.
 */
/** Наш выкуп по коду этого DBS-заказа уже закрыт (выкуплен или отменён). */
async function buyoutFinished(db: Db, wbCodeId: string | null | undefined): Promise<boolean> {
  if (!wbCodeId) return false;
  const code = await db.wbCode.findUnique({ where: { id: wbCodeId }, select: { code: true } }).catch(() => null);
  if (!code) return false;
  const own = await db.wbOrder.findUnique({ where: { wbCode: code.code }, select: { status: true } }).catch(() => null);
  return own?.status === "COMPLETED" || own?.status === "REJECTED";
}

const DBS_GATE_SELECT = {
  id: true, nmId: true, buyerName: true, createdAt: true, wbOrderId: true, rid: true,
  denominationSnapshot: true, adminCardMessages: true, cancelledAt: true, isTest: true,
  claimOpenedAt: true, claimReason: true, claimResolvedAt: true,
  wbCode: { select: { code: true } },
} as const;

async function syncBuyoutGate(db: Db, out: WbDeliverySyncResult) {
  const now = new Date();
  /* Кандидаты (30.10.2026):
     • `PENDING` с пассом — оба правила (отзыв и висяк);
     • любой невыкупленный DBS-заказ за окно — только правило отзыва. Раньше
       их не было вовсе, и ★1 от застрявшего на шаге «создайте пасс» (W3QKRAA)
       ничего не морозила: замок встал лишь через 40 минут, с заявкой на
       возврат. Заказа у кода может ещё не быть — заморозка по коду сядет и
       на будущий;
     • замки самого гейта по отзыву — кандидаты на разморозку, если покупатель
       отзыв исправил. Заявка на возврат или человек переписывают `createdBy`,
       и такой замок гейт уже не трогает.
     Те же DBS-заказы окна кормят ленту «Риски» — включая выкупленные: увидеть
     того, кто поставил ★1, нужно и тогда, когда тратить уже нечего. */
  const [pending, liveRows, dbsWindow, reviewHoldRows] = await Promise.all([
    db.wbOrder.findMany({
      where: { status: "PENDING", isTest: false, heldAt: null, gamepassUrl: { not: null } },
      select: { wbCode: true },
      orderBy: { createdAt: "asc" },
      take: 200,
    }),
    /* Все невыкупленные — любого возраста (01.12.2026). Окно в 60 дней
       пропускало старые «ждём пасс»: LDFSTRW (заказ 23.08, ★1 от 23.11) стоял
       без заморозки, и после пасса его можно было выкупить до следующего свипа. */
    // И замороженные: их проверять гейту незачем, но пруф отзыва нужен именно им.
    db.wbOrder.findMany({
      where: { status: { notIn: ["COMPLETED", "REJECTED"] }, isTest: false },
      select: { wbCode: true },
      take: 2000,
    }),
    db.wbMarketplaceOrder.findMany({
      where: {
        isTest: false,
        wbCodeId: { not: null },
        createdAt: { gte: new Date(now.getTime() - BAD_REVIEW_WINDOW_DAYS * 86_400_000) },
      },
      select: DBS_GATE_SELECT,
      take: 3000,
    }),
    db.orderHold.findMany({
      where: { releasedAt: null, createdBy: GATE_ACTOR },
      select: { wbCode: true, reason: true, createdBy: true },
      take: 500,
    }),
  ]);
  const pendingCodes = new Set(pending.map((o) => o.wbCode));
  const reviewHoldCodes = new Set(reviewHoldRows.filter(isGateReviewHold).map((h) => h.wbCode));

  const dbsByCode = new Map(dbsWindow.flatMap((d) => (d.wbCode?.code ? [[d.wbCode.code, d] as const] : [])));
  // Замок гейта, PENDING или любой живой заказ мог родиться из DBS-заказа старше окна.
  const liveCodes = liveRows.map((o: { wbCode: string }) => o.wbCode);
  const missing = [...new Set([...pendingCodes, ...reviewHoldCodes, ...liveCodes])].filter((c) => !dbsByCode.has(c));
  if (missing.length > 0) {
    const extra = await db.wbMarketplaceOrder.findMany({
      where: { wbCode: { code: { in: missing } } },
      select: DBS_GATE_SELECT,
    });
    for (const d of extra) if (d.wbCode?.code) dbsByCode.set(d.wbCode.code, d);
  }

  const allCodes = [...new Set([...pendingCodes, ...dbsByCode.keys(), ...reviewHoldCodes])];
  if (allCodes.length === 0) return;

  // История заморозок: что заморожено сейчас, что снял гейт, что снял человек.
  const [holdRows, internal] = await Promise.all([
    db.orderHold.findMany({
      where: { wbCode: { in: allCodes } },
      select: { wbCode: true, releasedAt: true, releasedBy: true, manualReleaseAt: true },
    }),
    db.wbOrder.findMany({
      where: { wbCode: { in: allCodes } },
      select: { wbCode: true, status: true, createdAt: true, heldAt: true, flags: true },
    }),
  ]);
  const gateReleased = new Set(holdRows.filter((h) => h.releasedAt && h.releasedBy === GATE_ACTOR).map((h) => h.wbCode));
  /* Снятые админом вручную гейт смотрит снова (11.11.2026), но только на
     НОВЫЙ плохой отзыв: «хуёвый отзыв — заморозка» действует всегда, а старый
     отзыв и висяк админ уже видел, когда размораживал (`decideGate`). */
  const manualReleased = new Map(holdRows
    .filter((h) => h.releasedAt && h.manualReleaseAt)
    .map((h) => [h.wbCode, h.manualReleaseAt as Date] as const));
  /* Пропускаем только то, что заморожено прямо сейчас (11.11.2026). Снятые
     заморозки гейт смотрит снова: плохой отзыв морозит всегда, а старый,
     который админ уже видел, отсекает `manualReleaseAt` в `decideGate`. */
  const blocked = new Set(holdRows.filter((h) => !h.releasedAt).map((h) => h.wbCode));
  const everHeld = new Set(holdRows.map((h) => h.wbCode));
  const internalByCode = new Map(internal.map((o) => [o.wbCode, o]));

  const toGateOrder = (code: string): GateOrder => {
    const meta = dbsByCode.get(code);
    const own = internalByCode.get(code);
    const createdAt = [meta?.createdAt, own?.createdAt]
      .filter((d): d is Date => d instanceof Date)
      .sort((a, b) => a.getTime() - b.getTime())[0] ?? now;
    return {
      wbCode: code,
      createdAt,
      nmId: meta?.nmId ?? null,
      buyerName: meta?.buyerName ?? null,
      // Висяк — только у PENDING с пассом и только если гейт его ещё не
      // отпускал: исправивший отзыв по нашей просьбе на связи, подтверждать нечего.
      staleCheck: pendingCodes.has(code) && !everHeld.has(code),
      manualReleaseAt: manualReleased.get(code) ?? null,
    };
  };

  const gateOrders: GateOrder[] = [];
  for (const code of allCodes) {
    if (blocked.has(code) || reviewHoldCodes.has(code)) continue;
    const meta = dbsByCode.get(code);
    const own = internalByCode.get(code);
    if (meta?.isTest || meta?.cancelledAt) continue;
    // Выкупленный — морозить нечего; закрытый — выкупа и так не будет.
    if (own && (own.status === "COMPLETED" || own.status === "REJECTED" || own.heldAt)) continue;
    // С 19.11.2026 отзыв сверяется по времени заказа WB — имя не нужно.
    if (!meta && !pendingCodes.has(code)) continue;
    gateOrders.push(toGateOrder(code));
  }
  gateOrders.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const holdOrders = [...reviewHoldCodes].filter((c) => dbsByCode.has(c)).map(toGateOrder);

  // Отзывы — один раз на прогон: ими пользуются и гейт, и лента.
  const loaded = await fetchGateFeedbacks().catch(() => ({ feedbacks: [] as WbFeedback[], complete: false }));
  // Чей отзыв — по времени заказа WB (19.11.2026, см. buyout-gate.ts).
  const attributed = await attributeByOrderTime(db, loaded.feedbacks).catch((error) => {
    console.error(`[WbDbsSync] привязка отзывов к заказам не прошла: ${safeErrorCode(error)}`);
    return null;
  });
  // Удалённые плохие отзывы — только по полной выдаче (иначе «пропал» = «не пришла страница»).
  const deletedReviews = loaded.complete
    ? await findDeletedBadReviews(db, loaded.feedbacks, allCodes, reviewHoldCodes).catch((error) => {
        console.error(`[WbDbsSync] проверка удалённых отзывов не прошла: ${safeErrorCode(error)}`);
        return new Map<string, DeletedReview>();
      })
    : new Map<string, DeletedReview>();

  const res = await runBuyoutGate({
    loadBuyableOrders: async () => gateOrders,
    loadReviewHolds: async () => holdOrders,
    loadFeedbacks: async () => loaded,
    freeze: async (wbCode, reason, decision) => {
      /* 🏷 Висяк с 11.11.2026 — пометка «⏳ Висит», а не заморозка: заказ
         остаётся в «К выкупу», админ уточняет у покупателя и выкупает. */
      if (decision?.rule === "stale") {
        const own = internalByCode.get(wbCode);
        if (own && !flagsOf(own).some((f) => f.kind === "STALE")) {
          await setFlag(db, { wbCode, kind: "STALE" });
        }
        return false;
      }
      const res = await holdByCode(db, {
        wbCode, reason, actor: GATE_ACTOR,
        auto: decision?.rule === "bad_review"
          ? { kind: "BAD_REVIEW", eventAt: decision.review?.createdDate ?? null }
          : { kind: "STALE" },
      });
      return !res.skippedByManualRelease;
    },
    release: async (wbCode) => {
      await releaseByCode(db, { wbCode, actor: GATE_ACTOR });
    },
    deletedReviews,
  });
  out.gateFrozen += res.frozen.length;
  const refFor = (code: string) => {
    const meta = dbsByCode.get(code);
    return {
      wbOrderId: meta?.wbOrderId ?? null,
      code,
      denomination: meta?.denominationSnapshot ?? null,
      buyerName: meta?.buyerName ?? null,
      cardMessages: (meta?.adminCardMessages as Record<string, number> | null) ?? null,
      internalStatus: internalByCode.get(code)?.status ?? null,
    };
  };
  for (const d of res.frozen) {
    console.log(`[WbDbsSync] гейт заморозил ${d.wbCode} (${d.rule}): ${d.reason}`);
    // Висяк — рутина, о нём говорит вкладка «Заморожены». Плохой отзыв —
    // человек, которого надо увидеть сразу.
    if (d.rule !== "bad_review" || !d.review) continue;
    const meta = dbsByCode.get(d.wbCode);
    notifyBuyoutGateBadReview({
      ...refFor(d.wbCode),
      who: meta ? await identityLinesFor(db, meta.id) : [],
      stars: Number(d.review.productValuation ?? 0),
      text: reviewText(d.review),
      reviewedAt: d.review.createdDate ? new Date(d.review.createdDate) : null,
      refrozen: gateReleased.has(d.wbCode) || manualReleased.has(d.wbCode),
      // 🧾 У клиента сейчас (`buyer-snapshot.ts`, 13.12.2026); заказа ещё нет — строки нет.
      snapshotLine: internalByCode.get(d.wbCode) ? await loadSnapshotNoticeLine(db, { code: d.wbCode }) : null,
    });
  }
  for (const r of res.released) {
    console.log(`[WbDbsSync] гейт разморозил ${r.wbCode}: отзыв ★${r.was.productValuation} → ★${r.review.productValuation}`);
    // 15.11.2026: увед «отзыв исправлен — разморожен» убран — заказ пошёл дальше сам.
  }

  if (attributed && loaded.complete) {
    await releaseMisattributed(db, {
      now,
      feedbacks: loaded.feedbacks,
      codes: allCodes,
      reviewHoldCodes,
      reviewHolds: reviewHoldRows.filter(isGateReviewHold).filter((h) => dbsByCode.has(h.wbCode)),
      alreadyReleased: new Set([...res.released.map((r) => r.wbCode), ...res.releasedDeleted.map((r) => r.wbCode)]),
      toGateOrder,
    }).catch((error) => {
      console.error(`[WbDbsSync] чужие отзывы не разобраны: ${safeErrorCode(error)}`);
    });
  }

  if (attributed && loaded.complete) {
    await writeReviewProofs(db, { now, feedbacks: loaded.feedbacks, codes: allCodes, dbsByCode, orderTimes: attributed.orderTimes })
      .catch((error) => console.error(`[WbDbsSync] пруфы отзывов не записаны: ${safeErrorCode(error)}`));
  }

  await applyDeletedReviews(db, {
    now,
    deletedReviews,
    releasedCodes: new Set(res.releasedDeleted.map((r) => r.wbCode)),
    blocked,
    reviewHoldCodes,
    dbsByCode,
    internalByCode,
    toGateOrder,
    feedbacks: loaded.feedbacks,
    refFor,
  }).catch((error) => {
    console.error(`[WbDbsSync] удалённые отзывы не разобраны: ${safeErrorCode(error)}`);
  });

  await syncRiskFeed(db, {
    now,
    dbsByCode,
    internalByCode,
    toGateOrder,
    feedbacks: loaded.feedbacks,
    feedbacksComplete: loaded.complete,
    frozenByReview: new Set([
      ...[...reviewHoldCodes].filter((c) => !res.released.some((r) => r.wbCode === c)
        && !res.releasedDeleted.some((r) => r.wbCode === c)),
      ...res.frozen.filter((d) => d.rule === "bad_review").map((d) => d.wbCode),
    ]),
    released: new Set(res.released.map((r) => r.wbCode)),
  }).catch((error) => {
    console.error(`[WbDbsSync] лента рисков не обновилась: ${safeErrorCode(error)}`);
  });
}

/**
 * Плохие отзывы, которых у WB больше нет (12.11.2026).
 *
 * Кандидаты — записи «Риски» о плохом отзыве (открытые и все — под замком
 * гейта), чей отзыв пропал из полной выдачи. Пропажа сама по себе ничего не
 * доказывает, поэтому каждый отзыв переспрашиваем по номеру: удалённым
 * считаем только ответ 404. Уже разобранные удаления (`REVIEW_DELETED`) не
 * переспрашиваем.
 */
async function findDeletedBadReviews(
  db: Db,
  feedbacks: WbFeedback[],
  codes: string[],
  holdCodes: Set<string>,
): Promise<Map<string, DeletedReview>> {
  const out = new Map<string, DeletedReview>();
  if (codes.length === 0) return out;
  const visible = new Set(feedbacks.map((f) => f.id).filter(Boolean) as string[]);
  const [events, done] = await Promise.all([
    db.riskEvent.findMany({
      where: {
        kind: "BAD_REVIEW",
        feedbackId: { not: null },
        wbCode: { in: codes },
        OR: [{ resolvedAt: null }, { wbCode: { in: [...holdCodes] } }],
      },
      select: { wbCode: true, feedbackId: true, stars: true, text: true, occurredAt: true },
      orderBy: { occurredAt: "desc" },
      take: 500,
    }),
    db.riskEvent.findMany({
      where: { kind: "REVIEW_DELETED", feedbackId: { not: null }, wbCode: { in: codes } },
      select: { feedbackId: true },
      take: 1000,
    }),
  ]);
  const alreadyDeleted = new Set(done.map((d) => d.feedbackId as string));
  const answers = new Map<string, boolean>();
  for (const e of events) {
    const id = e.feedbackId as string;
    if (!e.wbCode || out.has(e.wbCode) || visible.has(id) || alreadyDeleted.has(id)) continue;
    let gone = answers.get(id);
    if (gone === undefined) {
      if (answers.size >= FEEDBACK_LOOKUP_CAP) break;
      const res = await fetchFeedbackById(id);
      gone = res?.status === "gone";
      answers.set(id, gone);
    }
    if (gone) out.set(e.wbCode, { feedbackId: id, stars: e.stars ?? null, text: e.text ?? null, reviewedAt: e.occurredAt ?? null });
  }
  return out;
}

/**
 * Удалённый плохой отзыв → пометка «🗑 Был плохой отзыв, удалён» на заказе,
 * запись в «Риски» и пуш, если заказ был заморожен. Замок гейта к этому моменту
 * уже снят (`runBuyoutGate`); чужой замок (руками, заявкой) не трогаем — его
 * снимает человек, событие тогда остаётся открытым.
 */
async function applyDeletedReviews(db: Db, input: {
  now: Date;
  deletedReviews: Map<string, DeletedReview>;
  releasedCodes: Set<string>;
  blocked: Set<string>;
  reviewHoldCodes: Set<string>;
  dbsByCode: Map<string, {
    id: string; nmId: number; buyerName: string | null; createdAt: Date; wbOrderId: string;
    denominationSnapshot: number | null; cancelledAt: Date | null; isTest: boolean;
    claimOpenedAt: Date | null; claimReason: string | null; claimResolvedAt: Date | null;
  }>;
  internalByCode: Map<string, { status: string }>;
  toGateOrder: (code: string) => GateOrder;
  feedbacks: WbFeedback[];
  refFor: (code: string) => {
    wbOrderId: string | null; code: string; denomination: number | null; buyerName: string | null;
    cardMessages: Record<string, number> | null; internalStatus: string | null;
  };
}) {
  if (input.deletedReviews.size === 0) return;
  const events: RiskEventInput[] = [];
  for (const [code, deleted] of input.deletedReviews) {
    const meta = input.dbsByCode.get(code);
    if (!meta || meta.isTest) continue;
    const status = input.internalByCode.get(code)?.status ?? null;
    const closed = Boolean(meta.cancelledAt) || status === "COMPLETED" || status === "REJECTED";
    // Второй плохой отзыв того же покупателя всё ещё стоит — замок гейта законен.
    const stillBad = Boolean(matchBadReview(input.toGateOrder(code), input.feedbacks));
    const released = input.releasedCodes.has(code);
    const heldByOther = input.blocked.has(code) && !input.reviewHoldCodes.has(code);
    const needsHuman = heldByOther && !stillBad && !closed;
    const day = deleted.reviewedAt ? deleted.reviewedAt.toISOString().slice(0, 10).split("-").reverse().slice(0, 2).join(".") : null;
    if (!stillBad && !closed && status) {
      const detail = `${deleted.stars ? `★${deleted.stars}` : "отзыв"}${day ? ` от ${day}` : ""}${deleted.text ? `: «${deleted.text}»` : ""}`;
      await setFlag(db, { wbCode: code, kind: "REVIEW_DELETED", detail, at: input.now }).catch(() => null);
    }
    events.push(reviewDeletedEvent({
      marketplaceId: meta.id,
      wbCode: code,
      wbOrderId: meta.wbOrderId,
      buyerName: meta.buyerName,
      nmId: meta.nmId ?? null,
      amount: meta.denominationSnapshot ?? null,
      createdAt: meta.createdAt,
      closed,
      claimOpenedAt: meta.claimOpenedAt,
      claimReason: meta.claimReason,
      claimResolvedAt: meta.claimResolvedAt,
      refunded: Boolean(meta.cancelledAt && meta.claimOpenedAt),
    }, deleted, released ? "released" : "none", needsHuman, input.now));
    console.log(`[WbDbsSync] плохой отзыв удалён: ${code}${released ? " — гейт разморозил" : needsHuman ? " — замок не гейта, решает человек" : ""}`);
    // 15.11.2026: «удалён — гейт разморозил сам» больше не шлём, зовём только
    // когда замок чужой и снимать его решает человек.
    if (needsHuman && !released) {
      notifyBuyoutGateReviewDeleted({
        ...input.refFor(code),
        stars: deleted.stars,
        text: deleted.text,
        reviewedAt: deleted.reviewedAt,
        released,
      });
    }
  }
  await recordRiskEvents(db, events);
  await autoResolveRiskEvents(db, {
    closedCodes: [],
    fixedCodes: [],
    deletedFeedbackIds: [...input.deletedReviews.values()].map((d) => d.feedbackId),
    now: input.now,
  });
}

/**
 * Проставляет отзывам `orderCodes` по времени заказа WB (19.11.2026).
 * Кандидаты — ВСЕ DBS-задания в окне вокруг времён заказа из отзывов, в том
 * числе выкупленные, отменённые и без кода: иначе «ближайшим» стал бы чужой.
 * `false` — у отзывов нет времени заказа, привязывать нечего.
 */
/** Отчёт заказов WB обновляется раз в ~30 минут — чаще не спрашиваем (лимит статистики — 1 запрос в минуту). */
const ORDER_TIMES_TTL_MS = 30 * 60_000;
let orderTimesCache: { at: number; from: number; times: Map<string, number> } | null = null;

async function loadOrderTimes(from: Date): Promise<Map<string, number> | null> {
  const now = Date.now();
  if (orderTimesCache && now - orderTimesCache.at < ORDER_TIMES_TTL_MS && orderTimesCache.from <= from.getTime()) {
    return orderTimesCache.times;
  }
  try {
    const times = await fetchWbOrderTimes(from);
    if (times.size === 0) return orderTimesCache?.times ?? null;
    orderTimesCache = { at: now, from: from.getTime(), times };
    return times;
  } catch (error) {
    console.error(`[WbDbsSync] отчёт заказов WB не пришёл — привязка отзывов по окну: ${safeErrorCode(error)}`);
    return orderTimesCache?.times ?? null;
  }
}

/** Привязка отзывов к заказам. `orderTimes` — отчёт заказов WB, если пришёл
 *  (тогда морозит только совпадение секунда в секунду). `null` — не удалось. */
async function attributeByOrderTime(db: Db, feedbacks: WbFeedback[]): Promise<{ orderTimes: Map<string, number> | null } | null> {
  const times = feedbacks.map(reviewOrderTime).filter((t): t is number => t !== null);
  if (times.length === 0) return null;
  const from = new Date(Math.min(...times) - REVIEW_ORDER_WINDOW_MS.before);
  const to = new Date(Math.max(...times) + REVIEW_ORDER_WINDOW_MS.after);
  const rows = await db.wbMarketplaceOrder.findMany({
    where: {
      OR: [
        { wbCreatedAt: { gte: from, lte: to } },
        { wbCreatedAt: null, firstSeenAt: { gte: from, lte: to } },
      ],
    },
    select: { nmId: true, rid: true, wbCreatedAt: true, firstSeenAt: true, buyerName: true, wbCode: { select: { code: true } } },
    take: 20_000,
  });
  const candidates = rows.map((r) => ({
    code: r.wbCode?.code ?? null,
    nmId: r.nmId ?? null,
    at: r.wbCreatedAt ?? r.firstSeenAt,
    buyerName: r.buyerName ?? null,
    rid: r.rid ?? null,
  }));
  attributeFeedbacks(feedbacks, candidates);
  // 01.12.2026: второй документ WB — отчёт заказов. Есть он — морозит только точное совпадение.
  const orderTimes = await loadOrderTimes(new Date(from.getTime() - 86_400_000));
  if (orderTimes) applyExactOrderTimes(feedbacks, candidates, orderTimes);
  return { orderTimes };
}

/**
 * 🔎 Пруфы плохих отзывов для карточки и ИИ (`review-proof.ts`): по каждому
 * живому заказу с привязанным плохим отзывом — сам отзыв, момент покупки из
 * отзыва и момент заказа в отчёте WB. Перезаписываем целиком: пропавший
 * отзыв пропадает и из пруфов.
 */
async function writeReviewProofs(db: Db, input: {
  now: Date;
  feedbacks: WbFeedback[];
  codes: string[];
  dbsByCode: Map<string, { wbOrderId: string; rid?: string | null }>;
  orderTimes: Map<string, number> | null;
}) {
  const byId = new Map(input.feedbacks.filter((f) => f.id).map((f) => [f.id as string, f] as const));
  const items: Record<string, ReviewProof> = {};
  for (const code of input.codes) {
    const meta = input.dbsByCode.get(code);
    if (!meta) continue;
    const bad = input.feedbacks
      .filter((f) => Number(f.productValuation ?? 5) <= 3 && f.orderCodes?.includes(code) && f.exactOrder !== false
        && !(f.childFeedbackId && byId.has(f.childFeedbackId)))
      .sort((a, b) => String(b.createdDate ?? "").localeCompare(String(a.createdDate ?? "")));
    if (bad.length === 0) continue;
    const orderAtMs = meta.rid && input.orderTimes ? input.orderTimes.get(meta.rid) ?? null : null;
    const proof = buildReviewProof({ code, wbOrderId: meta.wbOrderId, feedback: bad[0], orderAtMs, now: input.now });
    if (proof) items[code] = proof;
  }
  await touchCursor(db, REVIEW_PROOF_STREAM, {
    metadata: { items, at: input.now.toISOString() },
    lastAttemptAt: input.now,
    lastSuccessAt: input.now,
  });
}

/**
 * Отзыв, который прежняя сверка по имени приписала тёзке (19.11.2026, 8ZJ6BRX
 * получил ★1 другой «Кристины»). Если отзыв на месте и по времени заказа WB
 * относится к другому заказу: запись в «Рисках» разбираем, а замок самого
 * гейта снимаем — когда других плохих отзывов у заказа нет. Чужие замки
 * (руками, заявкой) не трогаем. Только по полной выдаче отзывов.
 */
async function releaseMisattributed(db: Db, input: {
  now: Date;
  feedbacks: WbFeedback[];
  codes: string[];
  reviewHoldCodes: Set<string>;
  /** Замки гейта «плохой отзыв» с причиной — у заказов, чей DBS известен. */
  reviewHolds: { wbCode: string; reason: string }[];
  alreadyReleased: Set<string>;
  toGateOrder: (code: string) => GateOrder;
}) {
  // Замок за чужой отзыв без записи в «Рисках» (WSS8CAC, 19.11.2026): отзыв
  // ищем по причине замка, чей он — по времени заказа WB.
  for (const hold of input.reviewHolds) {
    if (input.alreadyReleased.has(hold.wbCode)) continue;
    const foreign = foreignReviewOfHold(input.toGateOrder(hold.wbCode), hold.reason, input.feedbacks);
    if (!foreign) continue;
    await releaseByCode(db, { wbCode: hold.wbCode, actor: GATE_ACTOR });
    input.alreadyReleased.add(hold.wbCode);
    console.log(`[WbDbsSync] отзыв не этого заказа: ${hold.wbCode} → ${foreign.orderCodes?.join(", ") || "—"} (по причине замка) — гейт разморозил`);
  }
  if (input.codes.length === 0) return;
  const byId = new Map(input.feedbacks.filter((f) => f.id).map((f) => [f.id as string, f] as const));
  const events = await db.riskEvent.findMany({
    where: { kind: "BAD_REVIEW", resolvedAt: null, feedbackId: { in: [...byId.keys()] }, wbCode: { in: input.codes } },
    select: { id: true, wbCode: true, feedbackId: true },
    take: 1000,
  });
  const wrong = events.filter((e) => {
    const f = byId.get(e.feedbackId as string);
    return Boolean(e.wbCode && f?.orderCodes && !f.orderCodes.includes(e.wbCode));
  });
  if (wrong.length === 0) return;
  await db.riskEvent.updateMany({
    where: { id: { in: wrong.map((e) => e.id) } },
    data: { resolvedAt: input.now, resolvedBy: MISATTRIBUTED_ACTOR },
  });
  for (const code of new Set(wrong.map((e) => e.wbCode as string))) {
    const owners = wrong.filter((e) => e.wbCode === code).map((e) => byId.get(e.feedbackId as string)?.orderCodes?.join(", ") || "—");
    let released = false;
    if (input.reviewHoldCodes.has(code) && !input.alreadyReleased.has(code)
      && !matchBadReview(input.toGateOrder(code), input.feedbacks)) {
      await releaseByCode(db, { wbCode: code, actor: GATE_ACTOR });
      released = true;
    }
    console.log(`[WbDbsSync] отзыв не этого заказа: ${code} → ${owners.join("; ")}${released ? " — гейт разморозил" : ""}`);
  }
}

/**
 * Лента «Риски»: события по DBS-заказам окна (30.10.2026). Не трогает ни
 * заказы, ни заморозки — только пишет, что видит, и разбирает то, по чему
 * делать больше нечего. Ошибка здесь не должна валить гейт.
 */
async function syncRiskFeed(db: Db, input: {
  now: Date;
  dbsByCode: Map<string, {
    id: string; nmId: number; buyerName: string | null; createdAt: Date; wbOrderId: string;
    denominationSnapshot: number | null; cancelledAt: Date | null; isTest: boolean;
    claimOpenedAt: Date | null; claimReason: string | null; claimResolvedAt: Date | null;
  }>;
  internalByCode: Map<string, { status: string }>;
  toGateOrder: (code: string) => GateOrder;
  feedbacks: WbFeedback[];
  feedbacksComplete: boolean;
  frozenByReview: Set<string>;
  released: Set<string>;
}) {
  const events: RiskEventInput[] = [];
  const closedCodes: string[] = [];
  const fixedCodes: string[] = [];
  for (const [code, meta] of input.dbsByCode) {
    if (meta.isTest) continue;
    const status = input.internalByCode.get(code)?.status;
    const closed = Boolean(meta.cancelledAt) || status === "COMPLETED" || status === "REJECTED";
    if (closed) closedCodes.push(code);
    const order: RiskOrder = {
      marketplaceId: meta.id,
      wbCode: code,
      wbOrderId: meta.wbOrderId,
      buyerName: meta.buyerName,
      nmId: meta.nmId ?? null,
      amount: meta.denominationSnapshot ?? null,
      createdAt: meta.createdAt,
      closed,
      claimOpenedAt: meta.claimOpenedAt,
      claimReason: meta.claimReason,
      claimResolvedAt: meta.claimResolvedAt,
      refunded: Boolean(meta.cancelledAt && meta.claimOpenedAt),
    };
    events.push(...claimEvents(order, input.now));
    const gate = input.toGateOrder(code);
    const bad = matchBadReview(gate, input.feedbacks);
    if (bad && reviewBelongsInFeed(order, bad)) {
      events.push(badReviewEvent(order, bad, input.frozenByReview.has(code) ? "frozen" : "none", input.now));
    }
    // Исправление видно только по полной выдаче: иначе потерянной могла
    // оказаться как раз свежая ★1.
    if (!bad && input.feedbacksComplete) {
      const fixed = matchFixedReview(gate, input.feedbacks);
      if (fixed && reviewBelongsInFeed(order, fixed.review)) {
        events.push(reviewFixedEvent(order, fixed, input.released.has(code) ? "released" : "none", input.now));
        fixedCodes.push(code);
      }
    }
  }
  const added = await recordRiskEvents(db, events);
  const resolved = await autoResolveRiskEvents(db, { closedCodes, fixedCodes, now: input.now });
  if (added || resolved) console.log(`[WbDbsSync] риски: +${added}, разобрано авто ${resolved}`);
}

/** Заморозка по заявке. Ошибка не роняет синк: алерт важнее, а последний
 *  рубеж — `assertOrderBuyable` в пути выкупа — проверит заявку сам. */
async function claimHold(
  db: Db,
  code: string | null,
  kind: "WB_CLAIM",
  reason: string | null,
  refunded: boolean,
  openedAt: Date | null = null,
): Promise<ProblemHoldResult | null> {
  if (!code) return null;
  return holdForProblem(db, { wbCode: code, kind: refunded ? "WB_CLAIM_REFUNDED" : kind, detail: reason, eventAt: openedAt })
    .catch((error) => {
      console.error(`[WbDbsSync] заморозка по заявке ${code} не встала:`, safeErrorCode(error));
      return null;
    });
}

function claimHoldOutcome(hold: ProblemHoldResult | null): ClaimHoldOutcome {
  if (!hold || !hold.ok) return "failed";
  if (hold.alreadyCompleted) return "already_delivered";
  if (hold.flagged) return "flagged";
  if (hold.internalStatus === "IN_PROGRESS") return "held_in_progress";
  if (hold.awaitingOrder) return "held_code";
  return "held";
}

async function syncBuyerClaims(db: Db, out: WbDeliverySyncResult, now = new Date()) {
  type SeenClaim = {
    dt: string | undefined; reason: string | undefined; status: number | undefined; statusEx: number | undefined;
    id: string; nmId: number | undefined; orderDt: string | undefined; title: string | undefined; price: number | undefined;
    actions: string[];
  };
  // Заявок по одному заказу бывает несколько (отказ → повтор): копим все, дальше
  // первая даёт момент начала спора, последняя — где он сейчас (`pickClaims`).
  const bySrid = new Map<string, SeenClaim[]>();
  for (const isArchive of [false, true]) {
    for (const claim of await fetchBuyerClaims(isArchive)) {
      if (!claim.srid) continue;
      const list = bySrid.get(claim.srid) ?? [];
      list.push({
        dt: claim.dt,
        reason: claim.user_comment,
        status: claim.status,
        statusEx: claim.status_ex,
        id: claim.id,
        nmId: claim.nm_id,
        orderDt: claim.order_dt,
        title: claim.imt_name,
        price: claim.price,
        actions: claim.actions,
      });
      bySrid.set(claim.srid, list);
    }
  }

  /* Свои: всё, что WB отдал сейчас, плюс наши незакрытые заявки — их WB мог
     уже убрать (отозвана или ушла за окно ~14 дней), и это тоже исход. */
  const orders = await db.wbMarketplaceOrder.findMany({
    where: {
      OR: [
        ...(bySrid.size ? [{ rid: { in: [...bySrid.keys()] } }] : []),
        { claimOpenedAt: { not: null }, claimResolvedAt: null, cancelledAt: null },
      ],
    },
    select: {
      id: true, rid: true, wbOrderId: true, claimOpenedAt: true, claimStatus: true, claimResolvedAt: true,
      cancelledAt: true, denominationSnapshot: true, buyerName: true,
      wbCode: { select: { code: true } },
    },
  });

  for (const order of orders) {
    const picked = order.rid ? pickClaims(bySrid.get(order.rid) ?? []) : null;
    const claim = picked?.last;
    const step = claimStep(order, claim, { now, listsNonEmpty: bySrid.size > 0 });

    if (step.kind === "new" && picked && claim) {
      const openedAt = wbClaimDate(picked.first.dt);
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: {
          claimOpenedAt: openedAt,
          claimReason: (picked.first.reason ?? claim.reason)?.slice(0, 500) ?? null,
          claimStatus: step.status,
          claimResolvedAt: step.decided ? now : null,
        },
      });
      await audit(db, order.id, "BUYER_CLAIM_SEEN", `claim:${order.id}`, {
        openedAt: openedAt.toISOString(),
        reason: picked.first.reason ?? null,
        status: step.status,
        // Что WB разрешает продавцу по свежей заявке — пока не знаем, бывает ли
        // у нерешённой «отклонить» (01.12.2026: у решённых только «вернуть»).
        actions: claim.actions.join(",") || null,
      });
      out.newClaims += 1;
      /* Заявка = деньги могут уйти покупателю. До 24.10.2026 тут был только
         алерт, а заказ оставался в очереди выкупа (JR7HTSW). Сейчас (27.11)
         по нерешённой заявке — пометка, по одобренной — заморозка. Ставим по
         КОДУ: сядет и на заказ, которого ещё нет. */
      const hold = await claimHold(db, order.wbCode?.code ?? null, "WB_CLAIM", claim.reason ?? null, step.refunded, openedAt);
      await notifyWbBuyerClaim({
        wbOrderId: order.wbOrderId,
        code: order.wbCode?.code ?? null,
        denomination: order.denominationSnapshot,
        buyerName: order.buyerName,
        reason: claim.reason ?? null,
        hold: claimHoldOutcome(hold),
        search: claimSearchLines({ ...claim, wbOrderId: order.wbOrderId, buyerName: order.buyerName }),
        who: await identityLinesFor(db, order.id).catch(() => [] as string[]),
      }).catch(() => undefined);
      continue;
    }

    /* Исход уже известной заявки. Другого источника нет: статус DBS-заказа
       меняется только в момент возврата денег, а это от полутора суток
       (`XKFFJUU`) до восьми (`BJUM4MN`) после решения. */
    if (step.kind === "decided") {
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { claimStatus: step.status, claimResolvedAt: now },
      });
      // Тип события тот же, что и раньше, — у досье на сайте есть подпись; исход — в payload.
      await audit(db, order.id, "BUYER_CLAIM_RESOLVED", `claim-${step.status}:${claim?.id ?? order.id}`, {
        outcome: step.refunded ? "approved" : "rejected",
        status: claim?.status ?? null,
        statusEx: claim?.statusEx ?? null,
      }).catch(() => {});
      /* Одобрение морозит заказ — деньги уходят. Отказ просто закрывает
         заявку: пометку «Возврат открыт» гасит `syncClaimFlags`, заказ
         остаётся в очереди (владелец 27.11: лучше выкупить, чем возвращать).
         Админам — только одобрение («увед = задача»). */
      // Заказ уже отменён WB — деньги ушли раньше, звать некого (AGC77PL).
      if (order.cancelledAt) continue;
      if (step.refunded) {
        await claimHold(db, order.wbCode?.code ?? null, "WB_CLAIM", null, true);
      }
      notifyWbClaimResolved({
        wbOrderId: order.wbOrderId,
        code: order.wbCode?.code ?? null,
        denomination: order.denominationSnapshot,
        buyerName: order.buyerName,
        refunded: step.refunded,
      });
      continue;
    }

    if (step.kind === "gone") {
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { claimStatus: CLAIM_GONE, claimResolvedAt: now },
      });
      await audit(db, order.id, "BUYER_CLAIM_RESOLVED", `claim-gone:${order.id}:${order.claimOpenedAt?.toISOString() ?? ""}`, {
        outcome: "gone",
        status: order.claimStatus ?? null,
      }).catch(() => {});
      continue;
    }

    if (step.kind === "reopened" && claim) {
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { claimStatus: CLAIM_PENDING, claimResolvedAt: null },
      });
      await audit(db, order.id, "BUYER_CLAIM_SEEN", `claim-reopened:${claim.id}`, {
        reopened: true,
        reason: claim.reason ?? null,
      }).catch(() => {});
      // Покупатель подал заново — это снова задача: тот же алерт, что и на первую.
      await notifyWbBuyerClaim({
        wbOrderId: order.wbOrderId,
        code: order.wbCode?.code ?? null,
        denomination: order.denominationSnapshot,
        buyerName: order.buyerName,
        reason: claim.reason ?? null,
        hold: "flagged",
        search: claimSearchLines({ ...claim, wbOrderId: order.wbOrderId, buyerName: order.buyerName }),
        who: await identityLinesFor(db, order.id).catch(() => [] as string[]),
      }).catch(() => undefined);
    }
  }
}

/**
 * 🔎 Чем найти заявку в кабинете WB (27.11.2026, владелец: «данные для лёгкого
 * поиска, кто это на WB»). Время заявки WB отдаёт московским без зоны — как есть.
 */
export function claimSearchLines(c: {
  id: string; nmId?: number; orderDt?: string; dt?: string; title?: string; price?: number;
  wbOrderId: string; buyerName: string | null;
}): string[] {
  const msk = (s?: string) => (s ? s.slice(0, 16).replace("T", " ").replace(/^(\d{4})-(\d\d)-(\d\d)/, "$3.$2.$1") + " МСК" : null);
  return [
    `• покупатель: <b>${escapeHtml(c.buyerName ?? "имя не пришло")}</b>`,
    `• заказ WB: <code>${escapeHtml(c.wbOrderId)}</code>${msk(c.orderDt) ? ` · оформлен ${msk(c.orderDt)}` : ""}`,
    c.nmId ? `• артикул: <code>${c.nmId}</code>${c.title ? ` · ${escapeHtml(c.title.slice(0, 60))}` : ""}` : null,
    msk(c.dt) ? `• заявка: ${msk(c.dt)}${typeof c.price === "number" ? ` · ${c.price} ₽` : ""}` : null,
    `• номер заявки: <code>${escapeHtml(c.id)}</code>`,
  ].filter((l): l is string => Boolean(l));
}

/**
 * ⏳ Одно сообщение «робуксы у Roblox в Pending» в чат WB — через 20–72 ч
 * после выкупа, днём по Москве. Не пишем: отменённым, тестовым, тем, кто уже
 * ответил про робуксы (`ROBUX_SURVEY_*`), и тем, кому «заказ выполнен» и так
 * ушёл в чат WB (TG/ВК не приняли). Отметка — событие `PENDING_CHECKIN` с
 * исходом: одна попытка на заказ, даже если WB не принял.
 */
const PENDING_CHECKIN_FROM_MS = 20 * 3600_000;
const PENDING_CHECKIN_TO_MS = 72 * 3600_000;
const PENDING_CHECKIN_PER_RUN = 15;

async function sendPendingCheckins(db: Db, now = new Date()) {
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;
  if (!pendingCheckinHourOk(now)) return;
  const orders = await db.wbOrder.findMany({
    where: {
      status: "COMPLETED",
      isTest: false,
      completedAt: { gte: new Date(now.getTime() - PENDING_CHECKIN_TO_MS), lte: new Date(now.getTime() - PENDING_CHECKIN_FROM_MS) },
    },
    select: { id: true, wbCode: true, amount: true, robloxUsername: true, adminNote: true },
    orderBy: { completedAt: "asc" },
    take: 300,
  });
  if (orders.length === 0) return;
  const mps = await db.wbMarketplaceOrder.findMany({
    where: { wbCode: { code: { in: orders.map((o) => o.wbCode) } }, isTest: false, cancelledAt: null },
    select: { id: true, wbCode: { select: { code: true } } },
  });
  const mpByCode = new Map(mps.flatMap((m) => (m.wbCode?.code ? [[m.wbCode.code, m.id] as const] : [])));
  const keys = mps.map((m) => `pending-checkin:${m.id}`);
  const [done, answered] = await Promise.all([
    db.wbMarketplaceEvent.findMany({ where: { idempotencyKey: { in: keys } }, select: { idempotencyKey: true } }),
    db.orderEvent.findMany({
      where: { orderId: { in: orders.map((o) => o.id) }, type: { startsWith: "ROBUX_SURVEY_" } },
      select: { orderId: true },
    }),
  ]);
  const doneKeys = new Set(done.map((d: { idempotencyKey: string }) => d.idempotencyKey));
  const answeredIds = new Set(answered.map((a: { orderId: string }) => a.orderId));

  let sent = 0;
  for (const o of orders) {
    if (sent >= PENDING_CHECKIN_PER_RUN) break;
    const mpId = mpByCode.get(o.wbCode);
    if (!mpId || doneKeys.has(`pending-checkin:${mpId}`) || answeredIds.has(o.id)) continue;
    // «Заказ выполнен» уже ушёл в чат WB (TG/ВК не приняли) — там всё это сказано.
    if ((o.adminNote ?? "").includes("чат WB: о выкупе сказали там")) continue;
    const res = await notifyBuyerViaWbChat(db, o.wbCode, wbChatPendingCheckinMessage(o.amount, o.robloxUsername ?? null));
    await audit(db, mpId, "PENDING_CHECKIN", `pending-checkin:${mpId}`, {
      sent: res.sent,
      reason: res.sent ? null : res.reason,
    }).catch(() => {});
    if (res.sent) {
      sent += 1;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  }
  if (sent) console.log(`[WbDbsSync] «робуксы в Pending» в чат WB: ${sent}`);
}

/** Э7: a gate link nobody opened is a paid order we never delivered.
 *
 * Five of the first thirty-six codes were never opened — 14 % of paid orders
 * sitting silent, with no nudge of any kind. Two reminders, three hours and a
 * day out, then it stops and the order belongs to a person. */
async function remindUnopenedGates(db: Db, out: WbDeliverySyncResult) {
  if (process.env.WB_DBS_GATE_REMINDERS !== "true") return;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;

  const oldest = GATE_REMINDERS[0].afterMs;
  const candidates = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      cancelledAt: null,
      // Человек уже просит деньги назад — «ваши 500 R$ ждут получения» в этот
      // момент не напоминание, а спор. `XKFFJUU`: заявка открыта 10.09, бот
      // напомнил и 10-го, и 11-го, потому что статус заказа у WB оставался
      // `receive/sold` и про возврат не знал ничего.
      claimOpenedAt: null,
      gateState: "SENT",
      gateReminderLevel: { lt: GATE_REMINDERS[GATE_REMINDERS.length - 1].level },
      gateSentAt: {
        not: null,
        lt: new Date(Date.now() - oldest),
        gte: new Date(Date.now() - GATE_REMINDER_MAX_AGE_MS),
      },
    },
    select: {
      id: true,
      wbOrderId: true,
      orderUid: true,
      isTest: true,
      gateSentAt: true,
      gateReminderLevel: true,
      denominationSnapshot: true,
      wbCode: { select: { code: true } },
      chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 },
    },
    take: 20,
  });

  /* ❄️ Замороженный код — это заказ, который мы решили НЕ выполнять (фрод,
     одна звезда, спор). «Ваши 1000 R$ ждут получения» такому человеку — не
     напоминание, а обещание того, чего не будет. Проверка пакетная: заморозка
     живёт на коде, а не на заказе маркетплейса. */
  const heldCodes = await activeHoldCodes(
    db,
    candidates.flatMap((order) => (order.wbCode?.code ? [order.wbCode.code] : [])),
  ).catch(() => new Set<string>());

  for (const order of candidates) {
    const activationCode = order.wbCode?.code;
    if (!activationCode || !order.gateSentAt) continue;
    if (heldCodes.has(activationCode)) continue;
    // Опоздавших не будим: заказ, который покупатель уже открыл, из выборки
    // убирает наличие внутреннего заказа по этому коду.
    const internal = await db.wbOrder.findUnique({ where: { wbCode: activationCode }, select: { id: true } });
    if (internal) {
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { gateReminderLevel: GATE_REMINDERS[GATE_REMINDERS.length - 1].level },
      });
      continue;
    }
    const age = Date.now() - order.gateSentAt.getTime();
    const due = GATE_REMINDERS.filter((r) => age >= r.afterMs && r.level > order.gateReminderLevel).at(-1);
    if (!due) continue;
    const chat = await resolveWbOrderChat(db, order);
    if (!chat) continue;

    // Claim the level before sending: a duplicate nudge is worse than a missing
    // one, and the same CAS rule already guards the auto-reply.
    const claimed = await db.wbMarketplaceOrder.updateMany({
      where: { id: order.id, gateReminderLevel: order.gateReminderLevel },
      data: { gateReminderLevel: due.level },
    });
    if (claimed.count !== 1) continue;

    try {
      await sendBuyerChatMessage(
        decryptWbSecret(chat.replySignEncrypted, "reply-sign"),
        wbGateReminderMessage(
          activationCode,
          order.denominationSnapshot,
          due.level,
          GUIDE_ORIGIN,
          await loadOrderSibling(db, order),
        ),
      );
      await audit(db, order.id, "GATE_REMINDER_SENT", `gate-reminder:${order.id}:${due.level}`, {
        level: due.level,
      });
      out.gateReminders += 1;
      /* 15.11.2026: увед «покупатель не открыл свой код» снят (владелец: «нам
         не ебали голову»). Админ мог только написать то же, что уже пишут
         напоминания, — третье уходит само через неделю. */
    } catch (error) {
      console.error(`[WbDbsSync] gate reminder failed for ${order.wbOrderId}:`, safeErrorCode(error));
    }
  }
}

/** Read-only WB synchronization. It never confirms, delivers, receives or sends
 * a buyer message; all provider mutations remain explicit operator actions. */
/** Один цикл синхронизации.
 *
 * Каждый шаг изолирован. Раньше цикл был «всё или ничего», и это ровно та же
 * ошибка, что и `lastErrorCode` внутри отдельного заказа, только уровнем выше:
 * контур ходит в **два независимых сервиса WB** — `marketplace-api` (заказы,
 * статусы, смена статуса) и `buyer-chat-api` (чат покупателя). Когда 20.08 лёг
 * чат (500 на `/seller/chats`, 504 на `/seller/events`), исключение из
 * `syncChatEvents` обрывало цикл до всего остального — и вместе с чатом
 * переставали работать опрос статусов, автоперевод в доставку и автозакрытие,
 * хотя marketplace в это время отвечал 200.
 *
 * Теперь падение одного шага записывается на его собственный курсор и цикл идёт
 * дальше. `errorCode` в результате остаётся — консоль по-прежнему покажет
 * оператору, что чат недоступен, — но работа, которая от чата не зависит, уже
 * сделана. */
export async function runWbDeliverySync(db: Db, options: { force?: boolean } = {}): Promise<WbDeliverySyncResult> {
  const out = result();
  let leaseId: string | null = null;
  const failures: string[] = [];

  /** Выполняет шаг, не давая ему уронить остальные. */
  const step = async (name: string, run: () => Promise<void>, stream?: string) => {
    try {
      await run();
    } catch (error) {
      const code = safeErrorCode(error);
      failures.push(`${name}:${code}`);
      out.errorCode ??= code;
      console.error(`[WbDbsSync] ${name} failed: ${code}`);
      if (stream) {
        await touchCursor(db, stream, { lastAttemptAt: new Date(), lastErrorCode: code }).catch(() => {});
      }
    }
  };

  try {
    leaseId = await acquireLease(db);
    if (!leaseId) return out;
    out.acquired = true;
    const force = options.force === true;

    await step("purge", () => purgeExpiredDeliverySecrets(db));

    await step("new-orders", async () => {
      const response = await fetchNewDbsOrders();
      const datesResponse = await fetchDbsDeliveryDates(response.orders.map((order) => order.id));
      const dates = new Map(datesResponse.orders.map((row) => [row.id, row]));
      for (const order of response.orders) {
        const existed = await db.wbMarketplaceOrder.findUnique({ where: { wbOrderId: order.id }, select: { id: true } });
        const record = await upsertMarketplaceOrder(db, order, dates.get(order.id), "new");
        if (!existed) {
          // Карточка заказа заменяет прежнее отдельное «новый заказ»: дальше она
          // же будет обновляться на каждом шаге вместо новых сообщений.
          await refreshDbsCard(db, record.id).catch(() => {});
        }
        out.newOrders += 1;
      }
    });

    // ── Чат покупателя: buyer-chat-api ────────────────────────────────────
    if (await streamDue(db, CHATS_STREAM, 60_000, force)) {
      await step("chat-directory", () => syncChatDirectory(db, out), CHATS_STREAM);
    }
    let chatEventsFresh = false;
    await step("chat-events", async () => {
      await syncChatEvents(db, out);
      chatEventsFresh = true;
    }, EVENTS_STREAM);
    await step("backfill-codes", () => backfillDeliveryCodes(db, out));

    // ── Обязательства перед WB: marketplace-api ───────────────────────────
    // Всё ниже не зависит от чата и обязано идти, даже если чат недоступен:
    // окно на закрытие доставки — единственный дедлайн, который не отыграть.
    await step("auto-ship", () => tryAutoShip(db, out));
    await step("auto-receive", () => retryAutoReceive(db));
    // Строго после закрытия: гейт уходит только за закрытой доставкой, и этот
    // проход — то место, где покупатель получает свой код, если закрытие
    // случилось позже прихода кода (лаг WB или закрытие руками в кабинете).
    await step("auto-gate", () => dispatchGatesForClosedOrders(db));
    if (chatEventsFresh) await step("gate-echo", () => verifyGateDelivery(db));
    await step("stuck-alert", () => alertStuckDeliveries(db));
    if (chatEventsFresh) await step("manual-chat-alert", () => alertManualOrderChats(db));

    if (await streamDue(db, STATUSES_STREAM, 60_000, force)) {
      await step("statuses", () => syncStatuses(db, out), STATUSES_STREAM);
    }
    // Returns and refusals arrive on orders we already closed, so the finished
    // pile is swept on its own slower cadence.
    if (await streamDue(db, RECHECK_STREAM, 10 * 60_000, force)) {
      await step("closed-recheck", () => recheckClosedOrders(db, out), RECHECK_STREAM);
    }
    if (await streamDue(db, COMPLETED_STREAM, 5 * 60_000, force)) {
      await step("completed", () => syncCompleted(db, out), COMPLETED_STREAM);
    }
    // A nicer label is never worth a failed cycle: WB serves buyer data only
    // after `confirm`, so misses are routine and stay out of the error path.
    if (await streamDue(db, CLIENTS_STREAM, 60_000, force)) {
      await syncBuyerNames(db, out).catch((error) => {
        console.error(`[WbDbsSync] buyer names skipped: ${safeErrorCode(error)}`);
      });
    }
    // Nudging a silent buyer is never urgent and never worth a failed cycle.
    if (await streamDue(db, REMINDERS_STREAM, 10 * 60_000, force)) {
      await remindUnopenedGates(db, out).catch((error) => {
        console.error(`[WbDbsSync] gate reminders skipped: ${safeErrorCode(error)}`);
      });
      await touchCursor(db, REMINDERS_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date() });
    }
    /* Заявки на возврат — отдельный контур WB, и статусы заказа про них не
       знают. Раз в 5 минут (27.11.2026, было 15): админу важно увидеть заявку,
       пока покупатель ещё на связи. Два запроса к returns-api на проход. Никогда не валит цикл. */
    if (await streamDue(db, CLAIMS_STREAM, 5 * 60_000, force)) {
      await syncBuyerClaims(db, out).catch((error) => {
        console.error(`[WbDbsSync] claims skipped: ${safeErrorCode(error)}`);
      });
      // 🏷 Заявка могла прийти раньше заказа — пометка догоняет его здесь.
      const flagged = await syncClaimFlags(db).catch((error) => {
        console.error(`[WbDbsSync] claim flags skipped: ${safeErrorCode(error)}`);
        return null;
      });
      if (flagged && (flagged.added || flagged.acked || flagged.reopened)) {
        console.log(`[WbDbsSync] пометки «Возврат открыт»: +${flagged.added}, снято ${flagged.acked}, снова открыто ${flagged.reopened}`);
      }
      await touchCursor(db, CLAIMS_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date() });
    }
    /* ⏳ «Робуксы в Pending» в чат WB через сутки после выкупа (01.12.2026).
       Не срочно и не повод валить цикл. Выключатель — WB_PENDING_CHECKIN=off. */
    if (process.env.WB_PENDING_CHECKIN !== "off" && await streamDue(db, PENDING_CHECKIN_STREAM, 10 * 60_000, force)) {
      await sendPendingCheckins(db).catch((error) => {
        console.error(`[WbDbsSync] pending check-in skipped: ${safeErrorCode(error)}`);
      });
      await touchCursor(db, PENDING_CHECKIN_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date() });
    }
    /* Гейт выкупа (21.09.2026): морозим заказы с плохим отзывом покупателя и
       старые висяки, чтобы их не выкупили без подтверждения. Раз в 15 минут —
       правила не срочные, а лишний поход в feedbacks-api того не стоит. Свой
       флаг: гейт можно выключить, не гася остальную синхронизацию. */
    if (process.env.WB_BUYOUT_GATE_ENABLED !== "false"
        && await streamDue(db, BUYOUT_GATE_STREAM, 15 * 60_000, force)) {
      await syncBuyoutGate(db, out).catch((error) => {
        console.error(`[WbDbsSync] buyout gate skipped: ${safeErrorCode(error)}`);
      });
      await touchCursor(db, BUYOUT_GATE_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date() });
    }

    // «Здоров» — только когда действительно всё прошло. Частичный отказ виден
    // и по статусу, и по составу: оператору важно, ЧТО именно не работает.
    const status = failures.length ? `DEGRADED:${failures[0]}`.slice(0, 160) : "HEALTHY";
    await db.serviceHeartbeat.upsert({
      where: { serviceKey: HEARTBEAT_KEY },
      create: { serviceKey: HEARTBEAT_KEY, lastSeenAt: new Date(), status },
      update: { lastSeenAt: new Date(), status },
    });
    await releaseLease(db, leaseId, failures.length ? out.errorCode : null);
    return out;
  } catch (error) {
    const errorCode = safeErrorCode(error);
    out.errorCode = errorCode;
    if (leaseId) await releaseLease(db, leaseId, errorCode).catch(() => {});
    await db.serviceHeartbeat.upsert({
      where: { serviceKey: HEARTBEAT_KEY },
      create: { serviceKey: HEARTBEAT_KEY, lastSeenAt: new Date(), status: errorCode },
      update: { lastSeenAt: new Date(), status: errorCode },
    }).catch(() => {});
    return out;
  }
}

export function startWbDeliveryWorker(db: Db) {
  if (process.env.WB_DBS_SYNC_ENABLED !== "true") return false;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const sync = await runWbDeliverySync(db);
      if (sync.errorCode) console.error(`[WbDbsSync] ${sync.errorCode}`);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 10_000);
  setInterval(() => void tick(), 5_000);
  return true;
}
