/* ─────────────────────────────────────────────────────────────────────────────
   👁 Автоподхват пасса (11.12.2026, владелец: «4) да»).

   Покупатель назвал ник (он в заказе), ушёл создавать пасс — и не вернулся
   прислать ссылку. Заказ висел «ждём пасс», хотя пасс уже лежал на аккаунте:
   UMFKRCN — 16 дней напоминаний при готовом пассе за 2858 R$. GP-watch этот
   случай не видел: он смотрит только «вероятный» ник (`robloxUsername: null`)
   и до 11.12 ещё и пропускал заказы больше 1500.

   Здесь — заказы с ИЗВЕСТНЫМ ником. Раз в час (свежие — каждый тик, старые —
   раз в 2 часа) смотрим пассы аккаунта, закрытые игры тоже:
     1. пасс ровно на сумму заказа (до 1500 R$) → в заказ: владелец = ник
        заказа, пасс не занят другим живым заказом;
     2. нет такого или заказ больше 1500 — набор из уже выставленных, без
        повторов одного пасса → в заказ одним набором.
   Правило «что закрывает заказ» — `closingPasses`, постановка —
   `attachClosingPasses`. Покупателю — одно сообщение «нашли ваш геймпасс», админам — строка в ленту.
   Ничего не нашли — молчим: напоминания шлёт свой воркер.
   ───────────────────────────────────────────────────────────────────────── */

import { ownedFromSearch, searchGamepassesByNick } from "./gamepass-search";
import { passFoundScreen } from "./client-notices";
import { closingPasses, expectedGamepassPrice } from "./gamepass-plan";
import { liveOrdersOnPasses } from "./flows/order-passes";
import { attachClosingPasses, loadSplitParts, type ChatOrderRow } from "./wb-chat-gamepass";
import type { BuyerMessage } from "./wb-chat-key";

const MAX_CHECKS_PER_TICK = 20;
const FRESH_MS = 3 * 24 * 60 * 60 * 1000;
const STALE_GAP_MS = 2 * 60 * 60 * 1000;
const LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;

type Db = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export type AutopickupUser = { tgId: string | null; vkId: string | null };
export interface AutopickupDeps {
  /** Бот, а нет бота — чат WB (`sendBuyerAnywhere`). */
  sendBuyer: (user: AutopickupUser, message: BuyerMessage, wbCode: string) => Promise<boolean>;
  feed: (html: string) => Promise<void>;
}
export interface AutopickupResult { checked: number; attached: number; sets: number }

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** То же для чата WB: без разметки, кнопок и сроков. */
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

export async function runGpAutopickup(db: Db, deps: AutopickupDeps, now = new Date(), signal?: AbortSignal): Promise<AutopickupResult> {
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
    if (res.checked >= MAX_CHECKS_PER_TICK || signal?.aborted) break;
    const age = now.getTime() - new Date(order.createdAt).getTime();
    const last = order.gpWatchLastCheckAt ? new Date(order.gpWatchLastCheckAt).getTime() : 0;
    if (age >= FRESH_MS && now.getTime() - last < STALE_GAP_MS) continue;
    res.checked++;
    await db.wbOrder.update({ where: { id: order.id }, data: { gpWatchLastCheckAt: now } }).catch(() => {});

    const nick = order.robloxUsername!.trim();
    const hold = await db.orderHold.findUnique({ where: { wbCode: order.wbCode }, select: { releasedAt: true } }).catch(() => null);
    if (hold && !hold.releasedAt) continue;
    if ((await loadSplitParts(db, order)).length > 0) continue; // набор копит покупатель сам

    const found = await searchGamepassesByNick(nick, expectedGamepassPrice(order.amount)).catch(() => null);
    if (!found || found.status !== "ok") continue;
    const busy = await liveOrdersOnPasses(db, found.all.map((g) => String(g.gamepassId)), order.id).catch(() => null);
    if (!busy) continue;
    const passes = closingPasses(order.amount, ownedFromSearch(found.all).filter((pass) => !busy.has(pass.gamepassId)));
    const done = passes && await attachClosingPasses(db, order, passes, nick);
    if (!done) continue;
    const set = done.prices.length > 1;
    if (set) res.sets++;
    else res.attached++;
    await deps.sendBuyer(order.user ?? { tgId: null, vkId: null }, {
      screen: passFoundScreen({ code: order.wbCode, nick: done.nick, prices: done.prices }),
      chat: autopickupBuyerText(order.wbCode, done.nick, done.prices),
    }, order.wbCode).catch(() => false);
    await deps.feed(`👁 Автоподхват${set ? " набором" : ""} · <code>${esc(order.wbCode)}</code> · ${esc(done.nick)} · ${set ? "" : "пасс "}${done.prices.join(" + ")} R$ → к выкупу`).catch(() => {});
  }
  return res;
}
