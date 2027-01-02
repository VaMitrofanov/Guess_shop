/* ─────────────────────────────────────────────────────────────────────────────
   ⭐ Гейт выкупа и отзывы: заморозить заказы с плохим отзывом и старые висяки, снять
   заморозку, если отзыв исправили или удалили, пополнить ленту «Риски».
   ───────────────────────────────────────────────────────────────────────── */

import { fetchWbOrderTimes, fetchGateFeedbacks, fetchFeedbackById, FEEDBACK_LOOKUP_CAP } from "../wb-delivery-api";
import { notifyBuyoutGateBadReview, notifyBuyoutGateReviewDeleted } from "../wb-delivery-admin-notify";
import { holdByCode, releaseByCode } from "../order-hold";
import { flagsOf, setFlag } from "../order-flags";
import { buildReviewProof, REVIEW_PROOF_STREAM, type ReviewProof } from "../review-proof";
import {
  GATE_ACTOR,
  MISATTRIBUTED_ACTOR,
  applyExactOrderTimes,
  attributeFeedbacks,
  foreignReviewOfHold,
  isGateReviewHold,
  matchBadReview,
  matchFixedReview,
  reviewOrderTime,
  runBuyoutGate,
  REVIEW_ORDER_WINDOW_MS,
  type DeletedReview,
  type GateOrder,
  type WbFeedback,
} from "../buyout-gate";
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
} from "../risk-events";
import { identityLinesFor } from "../buyer-identity";
import { loadSnapshotNoticeLine } from "../buyer-snapshot";
import { type Db, safeErrorCode, touchCursor, type WbDeliverySyncResult } from "./core";

/** Насколько старые DBS-заказы гейт сверяет с плохими отзывами. Дальше отзыв
 *  тёзки уже почти наверняка про другой заказ, а выкупать там давно нечего. */
const BAD_REVIEW_WINDOW_DAYS = 60;

const DBS_GATE_SELECT = {
  id: true, nmId: true, buyerName: true, createdAt: true, wbOrderId: true, rid: true,
  denominationSnapshot: true, adminCardMessages: true, cancelledAt: true, isTest: true,
  claimOpenedAt: true, claimReason: true, claimResolvedAt: true,
  wbCode: { select: { code: true } },
} as const;

/**
 * Гейт выкупа: заморозить заказы с плохим отзывом покупателя и старые висяки.
 *
 * Выкупаемый заказ здесь — `PENDING` с пассом, не замороженный и НИКОГДА не
 * морозившийся (`OrderHold` отсутствует): снятая руками заморозка не должна
 * возвращаться на следующем прогоне. DBS-данные (`nmId`, имя покупателя) нужны
 * только правилу отзыва; у обычного WB-заказа их нет — тогда работает лишь
 * правило висяка. Заморозка — тот же `holdByCode`, что и у ручной.
 */
export async function syncBuyoutGate(db: Db, out: WbDeliverySyncResult) {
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
