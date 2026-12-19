import { NextRequest, NextResponse } from "next/server";
import { extractTwaUser } from "@/lib/twa-auth";
import { prisma } from "@/lib/prisma";
import { computeEnrichment } from "@/lib/order-enrich";
import { checkVkReachable } from "@/lib/vk-reach";
import { JOURNEY_EVENT_TYPES, trimJourneyPayload } from "@/lib/buyer-journey";
import { riskInfoForCodes, type OrderRisk } from "@/lib/order-risk";
import { loadOrderContacts, type OrderContactSummary } from "@/lib/order-contact";
import { loadSnapshotFocusMany, type SnapshotListOrder } from "../../../../../../bots/shared/buyer-snapshot";
import { BUYOUT_EVENT_TYPES, buyoutFactsFromEvents, type BuyoutEventRow } from "@/lib/buyout-summary";
import { CLOSED_ORDER_STATUSES } from "../../../../../../bots/shared/order-status";

// Заказ ещё «живой» — недостижимость клиента блокирует работу менеджера.
const VK_CHECK_STATUSES = new Set([
  "AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR", "AWAITING_PAYMENT", "PAYMENT_PENDING",
]);

/**
 * Deferred enrichment for the Orders list.
 *
 * The list is fetched in lite mode (fast, no enrichment). After it paints, the
 * client calls this with the visible order ids; we return only the per-order
 * signals — { userOrderNumber, userOrderTotal, reviewStatus, vkUnreachable } —
 * which the UI merges in. Capped at 60 ids (a few pages) to keep it a single
 * cheap batch. vkUnreachable = сообщество не может написать юзеру (VK 901),
 * менеджер должен писать с личного аккаунта (PLAN +5.I.1).
 */
export async function GET(req: NextRequest) {
  if (!await extractTwaUser(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const idsParam = (req.nextUrl.searchParams.get("ids") ?? "").trim();
  if (!idsParam) return NextResponse.json({ enrich: {} });

  const ids = idsParam.split(",").map(s => s.trim()).filter(Boolean).slice(0, 60);
  if (ids.length === 0) return NextResponse.json({ enrich: {} });

  /* 🧭 События пути покупателя (28.10.2026) — параллельно с заказами, тем же
     заходом в базу: лента TWA грузится облегчённой, путь приезжает здесь. */
  const [orders, journeyRows] = await Promise.all([
    prisma.wbOrder.findMany({
      where: { id: { in: ids } },
      select: {
        id: true, userId: true, status: true, isDirectOrder: true,
        wbCode: true, createdAt: true, robloxUsername: true,
        // Для строки «у клиента» (14.12.2026) — тем же запросом.
        amount: true, probableNick: true, gamepassId: true, buyoutErrorCode: true,
        heldAt: true, heldReason: true, completedAt: true, orderSource: true, purchaserUsername: true,
        splitGamepasses: { select: { gamepassId: true, amount: true, purchasedAt: true } },
        user: { select: { tgId: true, vkId: true } },
      },
    }),
    prisma.orderEvent.findMany({
      where: { orderId: { in: ids }, type: { in: [...JOURNEY_EVENT_TYPES] } },
      orderBy: { createdAt: "desc" },
      take: ids.length * 12,
      select: { orderId: true, type: true, payload: true, createdAt: true },
    }),
  ]);

  const vkIds = orders
    .filter((o: any) => o.user?.vkId && !o.user?.tgId && VK_CHECK_STATUSES.has(o.status))
    .map((o: any) => String(o.user.vkId));

  const open = orders.filter((o) => !(CLOSED_ORDER_STATUSES as string[]).includes(o.status));
  const completedIds = orders.filter((o) => o.status === "COMPLETED").map((o) => o.id);
  const [enrich, reach, riskByCode, contactByOrder, clientLines, buyoutEvents] = await Promise.all([
    computeEnrichment(orders),
    vkIds.length > 0 ? checkVkReachable(vkIds) : Promise.resolve(new Map<string, boolean>()),
    // Отзыв и покупатель для карточки (30.10.2026) — параллельно, без лишнего захода.
    riskInfoForCodes(prisma as any, orders.map((o: any) => o.wbCode as string))
      .catch(() => new Map<string, OrderRisk>()),
    // 📣 Писал ли покупатель в поддержку за неделю (16.11.2026, редизайн v2).
    loadOrderContacts(prisma, orders.filter((o: any) => o.status !== "REJECTED").map((o: any) => o.id as string))
      .catch(() => new Map<string, OrderContactSummary>()),
    // 🧾 Строка «у клиента» (14.12.2026) — то же ядро, что блок в карточке; не бросает.
    open.length > 0
      ? loadSnapshotFocusMany(prisma, open as unknown as SnapshotListOrder[])
      : new Map<string, { focus: string; problem: boolean }>(),
    /* 💎 «Робуксы у клиента» (14.12.2026): ответ на «пришли ли робуксы?» и кто
       выкупил — лента TWA облегчённая, без этого строка выкупленного не знала бы,
       подтвердил ли клиент баланс. Тот же журнал, что в полной ленте сайта. */
    completedIds.length > 0
      ? prisma.orderEvent.findMany({
          where: { orderId: { in: completedIds }, type: { in: BUYOUT_EVENT_TYPES } },
          orderBy: { createdAt: "desc" },
          select: { orderId: true, type: true, payload: true, createdAt: true },
        }).catch(() => [])
      : [],
  ]);

  for (const o of orders) {
    const vkId = o.user?.vkId ? String(o.user.vkId) : null;
    if (!vkId || !reach.has(vkId)) continue;
    const unreachable = reach.get(vkId) === false;
    if (enrich[o.id]) (enrich[o.id] as any).vkUnreachable = unreachable;
    else (enrich as any)[o.id] = { userOrderNumber: null, userOrderTotal: null, reviewStatus: null, vkUnreachable: unreachable };
  }

  const byOrder = new Map<string, { type: string; payload: Record<string, unknown>; createdAt: Date }[]>();
  for (const row of journeyRows) {
    const list = byOrder.get(row.orderId) ?? [];
    if (list.length >= 12) continue;
    list.push({ type: row.type, payload: trimJourneyPayload(row.payload), createdAt: row.createdAt });
    byOrder.set(row.orderId, list);
  }
  for (const o of orders) {
    if (["COMPLETED", "REJECTED"].includes(o.status)) continue;
    const entry = (enrich as any)[o.id] ?? ((enrich as any)[o.id] = { userOrderNumber: null, userOrderTotal: null, reviewStatus: null });
    entry.journeyEvents = byOrder.get(o.id) ?? [];
  }

  for (const o of orders) {
    const entry = (enrich as any)[o.id] ?? ((enrich as any)[o.id] = { userOrderNumber: null, userOrderTotal: null, reviewStatus: null });
    entry.risk = riskByCode.get(o.wbCode) ?? null;
    entry.contact = contactByOrder.get(o.id) ?? null;
    entry.clientLine = clientLines.get(o.id) ?? null;
  }

  if (completedIds.length > 0) {
    const facts = buyoutFactsFromEvents(buyoutEvents as BuyoutEventRow[]);
    const entries = enrich as unknown as Record<string, Record<string, unknown>>;
    for (const o of orders) {
      const f = facts.get(o.id);
      if (!f) continue;
      const entry = entries[o.id] ?? (entries[o.id] = { userOrderNumber: null, userOrderTotal: null, reviewStatus: null });
      if (f.by && !o.purchaserUsername) entry.completedBy = f.by;
      entry.buyoutFacts = { gross: f.gross, survey: f.survey, surveyAt: f.surveyAt, supportAfter: f.supportAfter(o.completedAt) };
    }
  }

  return NextResponse.json({ enrich });
}
