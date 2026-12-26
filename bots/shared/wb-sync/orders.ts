/* ─────────────────────────────────────────────────────────────────────────────
   📦 Заказы Wildberries: новые, статусы, завершённые, отмены, перевод в доставку.
   Строку пишем, только если в ней что-то поменялось.
   ───────────────────────────────────────────────────────────────────────── */

import type { WbMarketplaceOrder } from "@prisma/client";
import {
  assertBulkOrderSucceeded,
  confirmDbsOrder,
  deliverDbsOrder,
  fetchCompletedDbsOrders,
  fetchDbsClients,
  fetchDbsStatuses,
} from "../wb-delivery-api";
import { deliveryWindow, wbBuyerName, wbClientOrderId, type WbDbsOrder } from "../wb-delivery-contract";
import {
  canAutoRejectInternalOrder,
  wbAutoShipAction,
  isWbStatusConflict,
  WB_AUTO_SHIP_CONFLICT_PAUSE_MS,
  wbMarketplaceTerminalFlags,
  wbProductVendorCandidates,
} from "../wb-delivery-policy";
import { codeCardName } from "../wb-question-templates";
import { fitsPgInt, storableNmId } from "../wb-nmid";
import { sendAdminNotice } from "../admin-notice";
import { type WbCancellationOutcome, notifyDbsOrderCancelled } from "../wb-delivery-admin-notify";
import { holdForProblem } from "../order-hold";
import { revokeGateCode } from "../wb-code-revocation";
import { dbsRef, refreshDbsCard } from "../wb-dbs-thread";
import { escapeHtml } from "../notify";
import { moveOrder, type OrderMoveDb } from "../order-status";
import {
  audit,
  CLIENTS_STREAM,
  COMPLETED_STREAM,
  type Db,
  RECHECK_STREAM,
  safeErrorCode,
  STATUSES_STREAM,
  touchCursor,
  type WbDeliverySyncResult,
} from "./core";

/** How far back a closed order is still re-checked for a late cancellation or
 * return. WB refunds land within days, and the window bounds the poll cost. */
const CLOSED_RECHECK_DAYS = 14;

function orderAmounts(order: WbDbsOrder) {
  const price = order.price ?? order.convertedPrice ?? order.salePrice;
  const finalPrice = order.finalPrice ?? order.convertedFinalPrice ?? order.salePrice;
  return {
    priceKopecks: Number.isFinite(price) ? Math.round(price as number) : null,
    finalPriceKopecks: Number.isFinite(finalPrice) ? Math.round(finalPrice as number) : null,
  };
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
  const codes = Boolean(codeCardName({ nmId: order.nmId, vendorCode: order.article }));
  console.warn(`[WbDbsSync] nmId=${order.nmId} (${order.article ?? "?"}) больше int4 — пишем заказ с nmId=0${codes ? ", карточка кодов: ведётся вручную, как 800code" : ""}`);
  if (codes) return;
  void sendAdminNotice({
    marker: "action",
    zone: "WB",
    title: "новая карточка с длинным номером",
    lines: [
      `nmId <code>${order.nmId}</code> · артикул <code>${escapeHtml(order.article ?? "?")}</code>`,
      "Номер не влезает в базу: номинал её заказов берём только по артикулу. Придут без номинала — нужна миграция nmId → BigInt",
    ],
  });
}

/** Карточки товаров с номиналами: их единицы, поэтому на проход читаем список один раз. */
type ProductCard = { nmID: number; vendorCode: string | null; denomination: number | null };

export async function loadProductCards(db: Db): Promise<ProductCard[]> {
  return db.wbProductCost.findMany({
    select: { nmID: true, vendorCode: true, denomination: true },
    orderBy: { updatedAt: "desc" },
  });
}

function productCardFor(cards: ProductCard[], nmId: number, article: string | undefined): ProductCard | null {
  const byNmId = nmId > 0 ? cards.find((card) => card.nmID === nmId) : undefined;
  if (byNmId) return byNmId;
  const candidates = wbProductVendorCandidates(article);
  return cards.find((card) => card.denomination != null && card.vendorCode != null && candidates.includes(card.vendorCode)) ?? null;
}

/** Поля, которые отличаются от записанных. Пусто — писать нечего. */
export function changedFields(stored: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const plain = (value: unknown) =>
    value instanceof Date ? value.getTime() : value !== null && typeof value === "object" ? JSON.stringify(value) : value ?? null;
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => value !== undefined && plain(stored[key]) !== plain(value)),
  );
}

export async function upsertMarketplaceOrder(
  db: Db,
  order: WbDbsOrder,
  cards: ProductCard[],
  stored: WbMarketplaceOrder | null,
  dates?: { id: string; dDate: string | undefined; dTimeFrom: string | undefined; dTimeTo: string | undefined },
  source = "new",
) {
  noteUnstorableNmId(order);
  const nmId = storableNmId(order.nmId);
  const product = productCardFor(cards, nmId, order.article);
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
  };
  const update = {
    ...goods,
    ...wbSaidStatus,
    ...wbSaidCreatedAt,
    // Момент закрытия и отмены — первый увиденный, как и у опроса статусов.
    ...(cancelled ? { cancelledAt: stored?.cancelledAt ?? now, completedAt: null } : {}),
    ...(completed ? { completedAt: stored?.completedAt ?? now } : {}),
  };
  if (stored) {
    // Фид завершённых отдаёт одну и ту же неделю каждые пять минут. Строку, в которой
    // ничего не поменялось, не трогаем: так набегало 5 млн перезаписей за месяц.
    const changed = changedFields(stored, update);
    if (Object.keys(changed).length === 0) return stored;
    const record = await db.wbMarketplaceOrder.update({ where: { id: stored.id }, data: { ...changed, lastSeenAt: now } });
    await auditOrderSynced(db, record, source, Boolean(product?.denomination));
    return record;
  }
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
      lastSeenAt: now,
    },
    update: { ...update, lastSeenAt: now },
  });
  await auditOrderSynced(db, record, source, Boolean(product?.denomination));
  return record;
}

async function auditOrderSynced(db: Db, record: WbMarketplaceOrder, source: string, mapped: boolean) {
  await audit(db, record.id, "ORDER_SYNCED", `order:${record.wbOrderId}:${source}`, {
    source,
    supplierStatus: record.supplierStatus,
    wbStatus: record.wbStatus,
    mapped,
  });
}

/** Уже записанные заказы пачки — одним запросом. */
export async function storedOrders(db: Db, wbOrderIds: string[]): Promise<Map<string, WbMarketplaceOrder>> {
  if (!wbOrderIds.length) return new Map();
  const rows = await db.wbMarketplaceOrder.findMany({ where: { wbOrderId: { in: wbOrderIds } } });
  return new Map(rows.map((row) => [row.wbOrderId, row]));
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

export async function tryAutoShip(db: Db, out: WbDeliverySyncResult) {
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

/** Puts a human name on every open order so an operator can tie the WB chat to
 * the conversation in our own bot. Best-effort throughout: WB only serves this
 * after `confirm`, so a miss is normal and must never set `lastErrorCode` or
 * stop the cycle. Only orders still missing a name are ever asked for. */
export async function syncBuyerNames(db: Db, out: WbDeliverySyncResult) {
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
      const { moved } = await moveOrder(db as unknown as OrderMoveDb, {
        orderId: internal.id, from: internal.status, to: "REJECTED", actor: "worker:wb-dbs",
        reason: `заказ WB отменён (${wbStatus})`,
        data: {
          rejectionReason: `Заказ WB #${wbOrderId} отменён на Wildberries (${wbStatus})`,
          adminNote: internal.adminNote ? `${mark}\n${internal.adminNote}`.slice(0, 2_000) : mark,
        },
      });
      // Заказ успели забрать в работу или выкупить — решает человек, заморозка ниже.
      outcome = moved ? "rejected" : "needs_human";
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

export async function syncStatuses(db: Db, out: WbDeliverySyncResult) {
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
export async function recheckClosedOrders(db: Db, out: WbDeliverySyncResult) {
  const since = new Date(Date.now() - CLOSED_RECHECK_DAYS * 24 * 60 * 60 * 1_000);
  const closed = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      OR: [{ completedAt: { gte: since } }, { cancelledAt: { gte: since } }],
    },
    select: STATUS_TARGET_SELECT,
    orderBy: { lastSeenAt: "desc" },
    // За 14 дней закрывается 350–400 заказов: прежние 300 оставляли последние дни без сверки.
    take: 600,
  });
  await fetchAndApplyStatuses(db, closed, out);
  await touchCursor(db, RECHECK_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date(), lastErrorCode: null });
}

export async function syncCompleted(db: Db, out: WbDeliverySyncResult) {
  const dateTo = new Date();
  const dateFrom = new Date(dateTo.getTime() - 7 * 24 * 60 * 60 * 1_000);
  const cards = await loadProductCards(db);
  let next = "0";
  for (let page = 0; page < 10; page += 1) {
    const response = await fetchCompletedDbsOrders({ dateFrom, dateTo, next });
    const stored = await storedOrders(db, response.orders.map((order) => order.id));
    for (const order of response.orders) {
      await upsertMarketplaceOrder(db, order, cards, stored.get(order.id) ?? null, undefined, "completed");
      out.completedOrders += 1;
    }
    if (!response.next || response.next === "0" || response.next === next || response.orders.length === 0) break;
    next = response.next;
  }
  await touchCursor(db, COMPLETED_STREAM, { lastAttemptAt: new Date(), lastSuccessAt: new Date(), lastErrorCode: null });
}
