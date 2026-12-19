/* ─────────────────────────────────────────────────────────────────────────────
   👁 Автоподхват пасса (11.12.2026, владелец: «4) да»).

   Покупатель назвал ник (он в заказе), ушёл создавать пасс — и не вернулся
   прислать ссылку. Заказ висел «ждём пасс», хотя пасс уже лежал на аккаунте:
   UMFKRCN — 16 дней напоминаний при готовом пассе за 2858 R$. GP-watch этот
   случай не видел: он смотрит только «вероятный» ник (`robloxUsername: null`)
   и до 11.12 ещё и пропускал заказы больше 1500.

   Здесь — заказы с ИЗВЕСТНЫМ ником. Раз в час (свежие — каждый тик, старые —
   раз в 2 часа) смотрим пассы аккаунта, закрытые игры тоже:
     1. пасс ровно на сумму заказа → в заказ (`attachGamepassFromSupport`:
        владелец = ник заказа, пасс не занят другим живым заказом);
     2. нет такого — набор из уже выставленных (`planFromOwned`, без повторов
        одного пасса) → в заказ одним набором (`commitSplitSet`).
   Покупателю — одно сообщение «нашли ваш геймпасс», админам — строка в ленту.
   Ничего не нашли — молчим: напоминания шлёт свой воркер.
   ───────────────────────────────────────────────────────────────────────── */

import { getGamepassDetails } from "./roblox";
import { searchGamepassesByNick } from "./gamepass-search";
import { expectedGamepassPrice, netFromPrice, planFromOwned, type OwnedPass } from "./gamepass-plan";
import { attachGamepassFromSupport, commitSplitSet, type ChatOrderRow, type SplitPart } from "./wb-chat-gamepass";

/** Статусы, в которых пасс уже занят живым заказом. */
const LIVE = ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR"];
const MAX_CHECKS_PER_TICK = 20;
const FRESH_MS = 3 * 24 * 60 * 60 * 1000;
const STALE_GAP_MS = 2 * 60 * 60 * 1000;
const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;

type Db = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export type AutopickupUser = { tgId: string | null; vkId: string | null };
export interface AutopickupDeps {
  /** Текст без HTML: бот, а нет бота — чат WB (`sendBuyerAnywhere`). */
  sendBuyer: (user: AutopickupUser, text: string, wbCode: string) => Promise<boolean>;
  feed: (html: string) => Promise<void>;
}
export interface AutopickupResult { checked: number; attached: number; sets: number }

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Пассы из списка, занятые другими живыми заказами (одиночно или частью набора). */
async function busyPasses(db: Db, ids: string[], orderId: string): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const [single, parts] = await Promise.all([
    db.wbOrder.findMany({ where: { gamepassId: { in: ids }, status: { in: LIVE }, id: { not: orderId } }, select: { gamepassId: true } }).catch(() => []),
    db.wbOrderGamepass.findMany({ where: { gamepassId: { in: ids }, purchasedAt: null, orderId: { not: orderId }, order: { status: { in: LIVE } } }, select: { gamepassId: true } }).catch(() => []),
  ]);
  return new Set([...single, ...parts].map((r: { gamepassId: string | null }) => String(r.gamepassId)));
}

/** Текст покупателю (без HTML): что нашли и что дальше. Без сроков. */
export function autopickupBuyerText(wbCode: string, nick: string, prices: number[]): string {
  const what = prices.length > 1
    ? `ваши геймпассы ${prices.map((p) => `${p} R$`).join(" + ")} — собрали заказ из них`
    : `ваш геймпасс за ${prices[0]} R$`;
  return (
    `🎉 Нашли ${what} на аккаунте ${nick}.\n\n` +
    `Заказ ${wbCode} встал в очередь на выкуп — присылать ничего не нужно. ` +
    `Цену и продажу геймпасса не меняйте до выкупа. Как выкупим — напишем сюда.`
  );
}

/** Набор из уже выставленных пассов: живая проверка каждой части у Roblox. */
async function liveSetParts(plan: { gamepassId: string; amount: number }[], nick: string): Promise<SplitPart[] | null> {
  const out: SplitPart[] = [];
  for (const part of plan) {
    const d = await getGamepassDetails(part.gamepassId).catch(() => null);
    if (!d || d.validationSkipped || !d.isActive) return null;
    if (netFromPrice(Number(d.price)) !== part.amount && Math.abs(Number(d.price) - expectedGamepassPrice(part.amount)) > 2) return null;
    const creator = d.creatorName?.trim();
    if (!creator || creator.toLowerCase() !== nick.toLowerCase()) return null;
    out.push({ gamepassId: part.gamepassId, amount: part.amount, price: Number(d.price), creator });
  }
  return out;
}

export async function runGpAutopickup(db: Db, deps: AutopickupDeps, now = new Date()): Promise<AutopickupResult> {
  const res: AutopickupResult = { checked: 0, attached: 0, sets: 0 };
  if (process.env.GP_AUTOPICKUP === "off") return res;
  const settings = await db.globalSettings.findUnique({ where: { id: "global" }, select: { gpWatchEnabled: true } }).catch(() => null);
  if (!settings?.gpWatchEnabled) return res;

  const rows: Array<ChatOrderRow & { gpWatchLastCheckAt: Date | null; user: AutopickupUser | null }> = await db.wbOrder.findMany({
    where: {
      status: "AWAITING_GAMEPASS",
      isTest: false,
      heldAt: null,
      robloxUsername: { not: null },
      gamepassId: null,
      createdAt: { gte: new Date(now.getTime() - LOOKBACK_MS) },
    },
    orderBy: { createdAt: "desc" },
    take: 80,
    select: {
      id: true, amount: true, status: true, platform: true, orderSource: true, wbCode: true,
      robloxUsername: true, gamepassUrl: true, userId: true, createdAt: true, heldAt: true,
      gpWatchLastCheckAt: true, user: { select: { tgId: true, vkId: true } },
    },
  }).catch(() => []);

  for (const order of rows) {
    if (res.checked >= MAX_CHECKS_PER_TICK) break;
    const age = now.getTime() - new Date(order.createdAt).getTime();
    const last = order.gpWatchLastCheckAt ? new Date(order.gpWatchLastCheckAt).getTime() : 0;
    if (age >= FRESH_MS && now.getTime() - last < STALE_GAP_MS) continue;
    res.checked++;
    await db.wbOrder.update({ where: { id: order.id }, data: { gpWatchLastCheckAt: now } }).catch(() => {});

    const nick = order.robloxUsername!.trim();
    const hold = await db.orderHold.findUnique({ where: { wbCode: order.wbCode }, select: { releasedAt: true } }).catch(() => null);
    if (hold && !hold.releasedAt) continue;
    if ((await db.wbSyncCursor.findUnique({ where: { stream: `split-collect:${order.id}` } }).catch(() => null))) continue; // набор копит покупатель сам

    const want = expectedGamepassPrice(order.amount);
    const found = await searchGamepassesByNick(nick, want).catch(() => null);
    if (!found || found.status !== "ok") continue;
    const busy = await busyPasses(db, found.all.map((g) => String(g.gamepassId)), order.id);

    // 1. Один пасс на всю сумму.
    const single = found.matches.find((g) => !busy.has(String(g.gamepassId)));
    if (single) {
      const r = await attachGamepassFromSupport(db, { orderIds: [order.id], gamepassId: String(single.gamepassId) });
      if (r.kind !== "attached") continue;
      res.attached++;
      await deps.sendBuyer(order.user ?? { tgId: null, vkId: null }, autopickupBuyerText(order.wbCode, r.nick, [r.price]), order.wbCode).catch(() => false);
      await deps.feed(`👁 Автоподхват · <code>${esc(order.wbCode)}</code> · ${esc(r.nick)} · пасс ${r.price} R$ → к выкупу`).catch(() => {});
      continue;
    }

    // 2. Набор из уже выставленных — только разные пассы, без повтора одного.
    const owned: OwnedPass[] = found.all.map((g) => ({
      gamepassId: String(g.gamepassId), name: g.name, price: g.robux, isForSale: true,
      ...(busy.has(String(g.gamepassId)) ? { busyWith: "другой заказ" } : {}),
    }));
    const plan = planFromOwned(order.amount, owned);
    if (plan.kind !== "ready" || plan.parts.length < 2) continue;
    const parts = await liveSetParts(plan.parts, nick);
    if (!parts) continue;
    const done = await commitSplitSet(db, order, parts, parts[0].creator, "autopickup");
    if (!done) continue;
    res.sets++;
    await deps.sendBuyer(order.user ?? { tgId: null, vkId: null }, autopickupBuyerText(order.wbCode, parts[0].creator, parts.map((p) => p.price)), order.wbCode).catch(() => false);
    await deps.feed(`👁 Автоподхват набором · <code>${esc(order.wbCode)}</code> · ${esc(parts[0].creator)} · ${parts.map((p) => p.price).join(" + ")} R$ → к выкупу`).catch(() => {});
  }
  return res;
}
