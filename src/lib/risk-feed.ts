/**
 * Раздел «Риски» и досье покупателя (30.10.2026) — серверная часть.
 *
 * События пишет воркер DBS (`bots/shared/risk-events.ts`); здесь только чтение,
 * отметка «разобрано» и отметка «проблемный покупатель». Каждый ответ — один
 * заход в базу (запросы идут параллельно): база в Сингапуре, а каждое лишнее
 * обращение стоит ~210 мс.
 */
import { prisma } from "@/lib/prisma";
import { buyerKey } from "@/lib/order-risk";
import { MISATTRIBUTED_ACTOR } from "../../bots/shared/buyout-gate";
import { RISK_FEED_KINDS, RISK_FEED_KINDS_SQL, type BuyerDossier, type RiskFeed, type RiskFeedItem, type RiskState } from "@/lib/risk-feed-types";

export type { BuyerDossier, RiskFeed, RiskFeedItem, RiskState } from "@/lib/risk-feed-types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = prisma as any;

/** Тот же ключ, что `normalizeName` в JS: обрезать, схлопнуть пробелы, нижний регистр. */
const NAME_KEY_SQL = `lower(regexp_replace(btrim(m."buyerName"), '\\s+', ' ', 'g'))`;

type RiskRow = {
  id: string; kind: string; wbCode: string | null; wbOrderId: string | null;
  buyerName: string | null; buyerKey: string | null; amount: number | null;
  stars: number | null; starsBefore: number | null; text: string | null; action: string | null;
  occurredAt: Date; resolvedAt: Date | null; resolvedBy: string | null;
  orderId: string | null; orderStatus: string | null; heldAt: Date | null;
  orderNick: string | null; orderAmount: number | null; orderSource: string | null; heldReason: string | null;
};

function toItem(row: RiskRow): RiskFeedItem {
  return {
    id: row.id,
    kind: row.kind as RiskFeedItem["kind"],
    wbCode: row.wbCode,
    wbOrderId: row.wbOrderId,
    buyerName: row.buyerName,
    buyerKey: row.buyerKey,
    amount: row.amount,
    stars: row.stars,
    starsBefore: row.starsBefore,
    text: row.text,
    action: row.action,
    occurredAt: row.occurredAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolvedBy: row.resolvedBy,
    order: row.orderId
      ? {
          id: row.orderId, status: row.orderStatus ?? "", held: Boolean(row.heldAt),
          nick: row.orderNick, amount: row.orderAmount, source: row.orderSource, heldReason: row.heldReason,
        }
      : null,
  };
}

/** Отзыв тёзки, отнесённый по времени заказа WB к другому заказу (19.11.2026):
 *  ни в ленте, ни в досье его нет — это не отзыв этого покупателя. */
const NOT_FOREIGN_SQL = `e."resolvedBy" IS DISTINCT FROM '${MISATTRIBUTED_ACTOR.replace(/'/g, "''")}'`;

const RISK_SELECT = `
  e.id, e.kind, e."wbCode", e."wbOrderId", e."buyerName", e."buyerKey", e.amount,
  e.stars, e."starsBefore", e.text, e.action, e."occurredAt", e."resolvedAt", e."resolvedBy",
  o.id AS "orderId", o.status AS "orderStatus", o."heldAt",
  o."robloxUsername" AS "orderNick", o.amount AS "orderAmount", o."orderSource"::text AS "orderSource", o."heldReason"
`;

export async function loadRiskFeed(state: RiskState, limit = 80): Promise<RiskFeed> {
  const take = Math.min(200, Math.max(10, limit));
  const where = `WHERE e.kind IN (${RISK_FEED_KINDS_SQL}) AND ${NOT_FOREIGN_SQL}${state === "open" ? ` AND e."resolvedAt" IS NULL` : ""}`;
  const [rows, summaryRows] = await Promise.all([
    db.$queryRawUnsafe(
      `SELECT ${RISK_SELECT}
       FROM "RiskEvent" e
       LEFT JOIN "WbOrder" o ON o."wbCode" = e."wbCode"
       ${where}
       ORDER BY e."occurredAt" DESC
       LIMIT ${take}`,
    ) as Promise<RiskRow[]>,
    db.$queryRaw`
      SELECT
        COUNT(*) FILTER (WHERE "resolvedAt" IS NULL)::int AS open,
        COUNT(*) FILTER (WHERE kind = 'BAD_REVIEW' AND "occurredAt" > NOW() - INTERVAL '7 days')::int AS "badReviews7d",
        COUNT(*) FILTER (WHERE kind = 'REVIEW_FIXED' AND "occurredAt" > NOW() - INTERVAL '7 days')::int AS "fixed7d",
        COUNT(*) FILTER (WHERE kind = 'CLAIM_OPENED' AND "resolvedAt" IS NULL)::int AS "claimsOpen"
      FROM "RiskEvent"
      WHERE kind = ANY(${RISK_FEED_KINDS as string[]}) AND "resolvedBy" IS DISTINCT FROM ${MISATTRIBUTED_ACTOR}` as Promise<Array<RiskFeed["summary"]>>,
  ]);
  return {
    items: rows.map(toItem),
    summary: summaryRows[0] ?? { open: 0, badReviews7d: 0, fixed7d: 0, claimsOpen: 0 },
  };
}

/**
 * Значок «Риски» и «Разобрать» (27.12.2026): только то, что ждёт решения сейчас, —
 * открытые заявки на возврат и плохие отзывы с возвратами за неделю. Считаем заказы,
 * а не события; событие без кода — отдельный «заказ». Раньше значок держал всё
 * неразобранное с августа и стоял на «99+», новое на нём было не заметить.
 */
export async function countFreshSignals(): Promise<number> {
  const rows = await db.$queryRawUnsafe(
    `SELECT COUNT(DISTINCT COALESCE(e."wbCode", e.id))::int AS n FROM "RiskEvent" e
     WHERE e."resolvedAt" IS NULL AND (
       e.kind = 'CLAIM_OPENED'
       OR (e.kind IN ('BAD_REVIEW', 'REFUND_OPEN', 'REFUND_AFTER_DELIVERY') AND e."occurredAt" > NOW() - INTERVAL '7 days'))`,
  ) as Array<{ n: number }>;
  return rows[0]?.n ?? 0;
}

export async function setRiskResolved(id: string, resolved: boolean, actor: string) {
  return db.riskEvent.update({
    where: { id },
    data: resolved ? { resolvedAt: new Date(), resolvedBy: actor } : { resolvedAt: null, resolvedBy: null },
    select: { id: true, resolvedAt: true, resolvedBy: true },
  });
}

/** Сколько заказов на одно имя считаем «скорее всего один человек». */
const NAMESAKE_HINT_ORDERS = 4;

export async function loadBuyerDossier(rawKey: string): Promise<BuyerDossier | null> {
  const key = buyerKey(rawKey);
  if (!key) return null;
  const [orders, events, flag] = await Promise.all([
    db.$queryRawUnsafe(
      `SELECT m."wbOrderId", m."buyerName", m."nmId", m."denominationSnapshot" AS amount,
              m."createdAt", m."cancelledAt", m."claimOpenedAt",
              w.code, o.id AS "orderId", o.status, o."heldAt", o."heldReason", o."completedAt"
       FROM "WbMarketplaceOrder" m
       LEFT JOIN "WbCode" w ON w.id = m."wbCodeId"
       LEFT JOIN "WbOrder" o ON o."wbCode" = w.code
       WHERE m."isTest" = false AND ${NAME_KEY_SQL} = $1
       ORDER BY m."createdAt" DESC
       LIMIT 50`,
      key,
    ) as Promise<Array<{
      wbOrderId: string; buyerName: string | null; nmId: number | null; amount: number | null;
      createdAt: Date; cancelledAt: Date | null; claimOpenedAt: Date | null;
      code: string | null; orderId: string | null; status: string | null;
      heldAt: Date | null; heldReason: string | null; completedAt: Date | null;
    }>>,
    db.$queryRawUnsafe(
      `SELECT ${RISK_SELECT}
       FROM "RiskEvent" e
       LEFT JOIN "WbOrder" o ON o."wbCode" = e."wbCode"
       WHERE e."buyerKey" = $1 AND e.kind IN (${RISK_FEED_KINDS_SQL}) AND ${NOT_FOREIGN_SQL}
       ORDER BY e."occurredAt" DESC
       LIMIT 60`,
      key,
    ) as Promise<RiskRow[]>,
    db.buyerFlag.findUnique({ where: { buyerKey: key } }),
  ]);

  const displayName = orders.find((o) => o.buyerName)?.buyerName ?? events.find((e) => e.buyerName)?.buyerName ?? rawKey.trim();
  const items = events.map(toItem);
  return {
    key,
    displayName,
    flag: flag ? { note: flag.note, by: flag.createdBy, at: flag.createdAt.toISOString() } : null,
    stats: {
      orders: orders.length,
      completed: orders.filter((o) => o.status === "COMPLETED").length,
      badReviews: new Set(items.filter((e) => e.kind === "BAD_REVIEW").map((e) => e.wbCode)).size,
      claims: items.filter((e) => e.kind === "CLAIM_OPENED").length,
    },
    likelyNamesakes: orders.length >= NAMESAKE_HINT_ORDERS,
    orders: orders.map((o) => ({
      wbOrderId: o.wbOrderId,
      code: o.code,
      orderId: o.orderId,
      amount: o.amount,
      createdAt: o.createdAt.toISOString(),
      status: o.cancelledAt ? "CANCELLED" : o.status ?? "NO_ORDER",
      held: Boolean(o.heldAt),
      heldReason: o.heldReason,
      claim: Boolean(o.claimOpenedAt),
    })),
    events: items,
  };
}

export async function setBuyerFlag(input: { key: string; displayName: string; note: string | null; actor: string; on: boolean }) {
  const key = buyerKey(input.key);
  if (!key) throw new Error("Имя покупателя пустое");
  if (!input.on) {
    await db.buyerFlag.deleteMany({ where: { buyerKey: key } });
    return null;
  }
  const note = input.note?.trim().slice(0, 300) || null;
  const row = await db.buyerFlag.upsert({
    where: { buyerKey: key },
    create: { buyerKey: key, displayName: input.displayName.trim().slice(0, 80) || key, note, createdBy: input.actor },
    update: { note, createdBy: input.actor },
  });
  return { note: row.note, by: row.createdBy, at: row.createdAt.toISOString() };
}
