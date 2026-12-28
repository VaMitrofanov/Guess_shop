/* Геймпассы на экране заказа: живая цена в очереди и список для набора. Ничего не меняют. */

import { NextResponse } from "next/server";
import { passAmountFor } from "@/lib/gamepass-plan";
import { parseGamepassRef } from "@/lib/gamepass-id";
import { gpLiveKey } from "@/lib/gp-live-key";
import { prisma } from "@/lib/prisma";
import { PRICE_TOL, expectedGamepassPrice } from "@/lib/purchase-guard";
import { searchForSalePassesByNick } from "@/lib/roblox-gamepass-search";
import { LIVE_PASS_STATUSES, liveOrdersOnPasses } from "../../../../../../bots/shared/flows/order-passes";
import { MAX_SPLIT_PARTS } from "../../../../../../bots/shared/order-split";
import { UNPAID_ORDER_STATUSES } from "../../../../../../bots/shared/order-status";
import { fail, textOf, withOrder, type OrderAction } from "./call";
import { getGpInfoCached, readPassCard, type GpInfo } from "./pass-info";

/** Сколько пассов спрашиваем у Roblox разом: страница очереди — до 30 заказов. */
const CONCURRENCY = 8;

type LiveCheck = {
  key: string; splitAllDone?: true; expected?: number; livePrice?: number | null; basePrice?: number | null;
  isForSale?: boolean | null; priceMismatch?: boolean; reusedIn?: string | null; rbxBusy?: string;
};

/**
 * Карточки очереди: живая цена пасса и «этот пасс уже выкупался в <код>» (тот же аккаунт
 * второй раз его не купит). У набора сверяем часть, которую покупают сейчас, с её номиналом.
 */
const liveCheck: OrderAction = async ({ body, actor }) => {
  const ids = Array.isArray(body.orderIds) ? body.orderIds.slice(0, 30).map(String) : [];
  if (ids.length === 0) return NextResponse.json({ results: {} });
  const orders = await prisma.wbOrder.findMany({
    where: { id: { in: ids } },
    select: {
      id: true, amount: true, gamepassUrl: true, gamepassId: true, wbCode: true,
      splitGamepasses: { orderBy: { position: "asc" }, select: { gamepassId: true, amount: true, purchasedAt: true } },
    },
  });

  const results: Record<string, Partial<LiveCheck>> = {};
  const checks: { order: (typeof orders)[number]; gpId: string; expected: number }[] = [];
  for (const order of orders) {
    const part = order.splitGamepasses.find((p) => !p.purchasedAt);
    // Все части отмечены: осталось только подтвердить выдачу.
    if (order.splitGamepasses.length && !part) { results[order.id] = { key: gpLiveKey(order), splitAllDone: true }; continue; }
    const gpId = part?.gamepassId ?? order.gamepassId;
    if (gpId) checks.push({ order, gpId, expected: expectedGamepassPrice(part?.amount ?? order.amount) });
  }

  const gpIds = [...new Set(checks.map((check) => check.gpId))];
  const fresh = ids.length === 1 && (body.intent === "inspect" || body.intent === "buy");
  const info = new Map<string, GpInfo | null>();
  const askRoblox = async () => {
    for (let i = 0; i < gpIds.length; i += CONCURRENCY)
      await Promise.all(gpIds.slice(i, i + CONCURRENCY).map(async (id) => info.set(id, await getGpInfoCached(id, { fresh }))));
  };
  const [bought] = await Promise.all([
    prisma.wbOrder.findMany({
      where: { isTest: false, status: "COMPLETED", gamepassId: { in: gpIds } },
      orderBy: { updatedAt: "desc" }, select: { wbCode: true, gamepassId: true },
    }),
    askRoblox(),
  ]);
  for (const { order, gpId, expected } of checks) {
    const card = info.get(gpId);
    const live = card?.source === "live" ? card : null;
    const before = bought.find((done) => done.gamepassId === gpId)?.wbCode;
    results[order.id] = {
      key: gpLiveKey(order), expected, livePrice: live?.price ?? null, basePrice: live?.price ?? null, isForSale: live?.isForSale ?? null,
      priceMismatch: live?.price != null && Math.abs(live.price - expected) > PRICE_TOL,
      reusedIn: before && before !== order.wbCode ? before : null,
    };
  }
  // 🖐 Админ скопировал ID, чтобы выкупить руками: бронь от RBXRUBY на 10 минут (29.11.2026).
  if (body.intent === "buy" && ids.length === 1 && !results[ids[0]]?.splitAllDone) {
    const { lockManualBuy } = await import("@/lib/rbxruby-buyout");
    const owner = actor.via === "telegram" ? `TG ${actor.telegramId}` : `web:${actor.userId}`;
    const busy = await lockManualBuy(ids[0], actor.displayName, owner);
    if (busy) results[ids[0]] = { ...results[ids[0]], rbxBusy: busy };
  }
  return NextResponse.json({ results });
};

/**
 * Пассы ника заказа с номиналом, который закроет каждый: набор собирают нажатием, а не
 * переписывая номера. `extraIds` — то, что покупатель прислал сам: поиск видит не всё.
 */
const splitCandidates = withOrder(async ({ order, body }) => {
  const nick = order.robloxUsername ?? order.probableNick;
  const sent = (Array.isArray(body.extraIds) ? body.extraIds : []).map((raw) => parseGamepassRef(textOf(raw)));
  const extraIds = [...new Set(sent.filter((id): id is string => Boolean(id)))].slice(0, MAX_SPLIT_PARTS);
  if (!nick && extraIds.length === 0) return fail(400, "У заказа нет ника Roblox — добавьте пассы по ID");

  const found = nick ? await searchForSalePassesByNick(nick).catch(() => null) : null;
  const listed: { gamepassId: string; name: string; price: number; manual: boolean }[] = found?.status === "ok"
    ? found.passes.map((pass) => ({ gamepassId: String(pass.gamepassId), name: pass.name, price: Number(pass.price), manual: false }))
    : [];
  const unresolved: string[] = [];
  const missing = extraIds.filter((id) => !listed.some((pass) => pass.gamepassId === id));
  for (const [id, card] of await Promise.all(missing.map(async (id) => [id, await readPassCard(id)] as const))) {
    if (card) listed.push({ gamepassId: id, name: card.name, price: card.price, manual: true });
    else unresolved.push(id);
  }
  const busy = await liveOrdersOnPasses(prisma, listed.map((pass) => pass.gamepassId), order.id, [...LIVE_PASS_STATUSES, ...UNPAID_ORDER_STATUSES]);
  return NextResponse.json({
    ok: true, nick, unresolved,
    // Имя, которым ответил Roblox: в заказе может лежать другой регистр или старый ник.
    resolvedName: found?.status === "ok" ? found.resolvedName ?? nick : nick,
    ...(found && found.status !== "ok" ? { reason: found.status } : !found && nick ? { reason: "unreachable" } : {}),
    // Номинал в этом заказе: пассы за 2141 и 2145 закрывают одни и те же 1500.
    passes: listed.map((pass) => ({ ...pass, amount: passAmountFor(pass.price, order.amount), busyWith: busy.get(pass.gamepassId)?.wbCode ?? null })),
  });
});

export const PASS_READS: Record<string, OrderAction> = { "gp-live-check": liveCheck, "split-candidates": splitCandidates };
