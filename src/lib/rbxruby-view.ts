import type { Tone } from "@/lib/order-presentation";
import type { FirstInLineOrder } from "@/types/first-in-line";
import type { RateBucket, RateSummary } from "@/lib/rbxruby-rate-stats";
import { firstAgeBasis } from "@/lib/first-in-line-view";
import { expectedGamepassPrice } from "@/lib/gamepass-plan";
import { spanRu, spanShort } from "../../bots/shared/span";

/** Метка RBXRUBY в строке заказа — одна для сайта и TWA (28.11.2026). */
export function rbxrubyBadge(r: FirstInLineOrder["rbxruby"]): { text: string; tone: Tone; title: string } | null {
  if (!r) return null;
  const tone: Tone = r.state === "done" ? "green"
    : r.state === "open" ? "blue"
    : r.state === "next" ? "accent"
    : r.state === "failed" ? "red"
    : r.state === "skipped" ? "orange"
    : r.state === "manual" ? "accent"
    : "muted";
  const text = r.state === "skipped" ? `RBXRUBY · руками: ${r.why ?? ""}`.trim()
    : r.state === "manual" ? `🖐 ${r.label}`
    : `RBXRUBY · ${r.label}`;
  return { text, tone, title: r.why ? `${r.label}: ${r.why}` : r.label };
}

export function fmtUsd(v: number | null | undefined): string {
  return v == null || !Number.isFinite(v) ? "—" : `$${v.toFixed(2)}`;
}

export const RBXRUBY_MODE_LABEL = { on: "ВКЛ · выкупает", dry: "ТЕСТ · не выкупает", off: "ПАУЗА" } as const;

/** Ответ GET /api/{admin,twa}/rbxruby — повторяет `RbxrubyOverview` без server-only импорта. */
export type RbxrubyOverviewView = {
  configured: boolean;
  mode: "on" | "dry" | "off";
  modeBy: string | null;
  envOff: boolean;
  maxRate: number;
  snapshotAt: string | null;
  balance: number | null;
  stockUsable: number;
  stockLines: Array<{ rate: number; robux: number }>;
  maxInstant: number;
  day: { completed: number; inFlight: number; failed: number; usd: number; robux: number };
  week: { completed: number; usd: number; robux: number; avgRate: number | null };
  next: string[];
  lastError: string | null;
  offers: Array<{ rate: number; robux: number; sellers: number | null; maxOne: number; usable: boolean }>;
  history: Array<{ at: string; usable: number; maxInstant: number }>;
  minUsefulPass: number;
  settings: RbxrubySettingsView;
  nextTickAt: string | null;
  feed: Array<{ at: string; orderId: string; code: string; amount: number; ok: boolean; usd: number; rate: number | null; seller: string | null; why: string | null; ext: string | null; nick: string | null; part?: RbxrubyPartView | null }>;
  active: Array<{ at: string; orderId: string; code: string; amount: number; pass: number; part?: RbxrubyPartView | null }>;
  today: { robux: number; usd: number; saved: number; savingsBase: number };
  fit: { fit: number; total: number } | null;
  audit: RbxrubyAuditView | null;
  hidden: { count: number; robux: number; nudged: number } | null;
  total: { completed: number; failed: number; usd: number; robux: number; avgRate: number | null; since: string | null; byRate?: RateBucket[] };
  /** 📈 Курс ниже порога ловца: сколько раз, минут, лучший (ведётся с 30.11.2026). */
  rate?: RateSummary | null;
  waiting?: { count: number; minPass: number | null; codes: string[] };
  blocked?: string | null;
  /** Только у `GET ?view=board` — раздел «Автовыкуп» (29.11.2026). */
  board?: RbxrubyBoardView;
};

/** Автовыкуп выключен и у поставщика ничего нет: данные не изменятся, пока человек что-то не нажмёт. */
export function rbxrubyIdle(d: Pick<RbxrubyOverviewView, "mode" | "envOff" | "active"> | null | undefined): boolean {
  return Boolean(d) && (d!.envOff || d!.mode === "off") && d!.active.length === 0;
}

/** Часть разбитого заказа: номер, из скольких, номинал части. */
export type RbxrubyPartView = { n: number; of: number; amount: number };

/** «2 000 R$» или «часть 2/2 · 500 из 2 000 R$» — строка суммы в ленте и «В работе». */
export function partAmountLabel(amount: number, part?: RbxrubyPartView | null): string {
  return part ? `часть ${part.n}/${part.of} · ${part.amount.toLocaleString("ru-RU")} из ${amount.toLocaleString("ru-RU")} R$` : `${amount.toLocaleString("ru-RU")} R$`;
}

/** «1/2 выкуплено · 1 500 R$» — прогресс разбитого заказа. */
export function partsLabel(parts: { done: number; total: number; doneAmount: number } | null | undefined): string | null {
  if (!parts || parts.total < 2) return null;
  return parts.done ? `${parts.done}/${parts.total} ч. выкуплено · ${parts.doneAmount.toLocaleString("ru-RU")} R$` : `разбит на ${parts.total} ч.`;
}

/* ── Раздел «Автовыкуп» (29.11.2026): повторяет `RbxrubyBoard` без server-only ── */

export type RbxrubyBoardPlanView =
  | { kind: "ok"; rate: number; usd: number; good: boolean; autoWhy: string | null; funded: boolean }
  | { kind: "wait"; need: number; alt: number | null; altUsd: number | null }
  | { kind: "manual"; why: string }
  | { kind: "busy"; why: string };

export type RbxrubyBoardCardView = {
  id: string; code: string; amount: number; pass: number; lane: string; nick: string | null; ageH: number;
  priority: boolean; part: string | null;
  parts?: { done: number; total: number; doneAmount: number } | null;
  rush: { count: number; lastAt: string; quote: string | null; via: string; tone: string | null } | null;
  plan: RbxrubyBoardPlanView;
};

export type RbxrubyBoardView = {
  at: string;
  rate: number; goodRate: number; catchBelow: number; catcher: boolean; savingsBase: number;
  hot: RbxrubyBoardCardView[]; pinned: RbxrubyBoardCardView[]; queue: RbxrubyBoardCardView[];
  waiting: RbxrubyBoardCardView[]; manual: RbxrubyBoardCardView[];
  good: { best: number | null; count: number; usd: number; saved: number; ids: string[] };
  fire: { count: number; usd: number; ids: string[] };
  ready: { count: number; robux: number; usd: number };
  noms: Array<{ amount: number; pass: number; rate: number | null; usd: number | null; alt: number | null; queue: number }>;
  sellers: Array<{ name: string; n: number; robux: number; usd: number; rate: number | null }>;
  caughtToday: number;
  budget: {
    balance: number | null; dayLeft: number; money: number; limitBy: "balance" | "day";
    covers: { count: number; robux: number; usd: number };
    leftover: number;
    short: Array<{ id: string; code: string; amount: number; reserve: number; lane: string }>;
    needAll: number;
    nextImportant: { code: string; amount: number; lack: number } | null;
  };
};

/** Подпись группы заказа в разделе: «Ебут мозги», «Прямой»… */
export function laneLabel(lane: string): string {
  return (LANE_LABEL as Record<string, string>)[lane] ?? "Остальные";
}

/** Сколько раз писал: «5 раз», «2 раза». */
export function timesLabel(n: number): string {
  const m = n % 10, mm = n % 100;
  return `${n} ${m >= 2 && m <= 4 && (mm < 12 || mm > 14) ? "раза" : "раз"}`;
}

/** «12 мин», «3 ч», «2 дн» назад — от ISO. */
export function agoLabel(iso: string, now = Date.now()): string {
  return spanShort(now - new Date(iso).getTime());
}

/** Самый крупный номинал, чей пасс целиком берёт продавец с ёмкостью `maxOne`. */
export function biggestNominalFor(maxOne: number): number | null {
  return [...NOMINALS].reverse().find((n) => expectedGamepassPrice(n) <= maxOne) ?? null;
}

/** Строка плана заказа: «уйдёт по 2.9 · $2.07» / «ждёт продавца…» / причина. */
export function boardPlanText(c: RbxrubyBoardCardView, ceiling: number): string {
  const p = c.plan;
  if (p.kind === "ok") return `уйдёт по ${p.rate} · ${fmtUsd(p.usd)}${p.funded ? "" : " · не хватает денег"}${p.autoWhy ? ` · сам не возьмёт: ${p.autoWhy}` : ""}`;
  if (p.kind === "wait") return `нет продавца на ${p.need.toLocaleString("ru-RU")} R$ по ≤ ${ceiling}${p.alt ? ` — есть по ${p.alt}` : ""}`;
  if (p.kind === "busy") return p.why;
  return `только руками: ${p.why}`;
}

/** Метки пасса номиналов на шкале стакана (0…3200 R$). */
export const MARKET_SCALE = 3200;
export const MARKET_TICKS = [500, 800, 1000, 1500].map((n) => ({ n, at: expectedGamepassPrice(n) / MARKET_SCALE }));

/**
 * Строка над стаканом (29.11.2026, владелец: «588 — что это за число?»).
 * Один пасс выкупает ОДИН продавец целиком, поэтому важен не «всего», а
 * «сколько берёт крупнейший». Сравниваем с самым маленьким пассом, который ждёт.
 */
export function marketVerdict(d: Pick<RbxrubyOverviewView, "maxInstant" | "maxRate" | "waiting">): { text: string; ok: boolean } {
  const need = d.waiting?.minPass ?? null;
  if (!need) return { ok: true, text: `Крупнейший продавец по курсу ≤ ${d.maxRate} берёт до ${d.maxInstant.toLocaleString("ru-RU")} R$ за раз.` };
  const n = d.waiting?.count ?? 0;
  return {
    ok: false,
    text: `${n} ${n === 1 ? "заказ ждёт" : "заказа ждут"} продавца: самый маленький пасс ${need.toLocaleString("ru-RU")} R$, а один продавец ≤ ${d.maxRate} сейчас берёт до ${d.maxInstant.toLocaleString("ru-RU")} R$. Выкупим, как появится продавец крупнее.`,
  };
}

/** Проверка всей очереди (29.11.2026) — повторяет `RbxrubyAudit`. */
export type RbxrubyAuditView = {
  at: string; ms: number; rate: number; total: number;
  ready: { count: number; robux: number; pass: number; usd: number };
  reasons: Array<{ why: string; count: number; robux: number }>;
  rows: Array<{ id: string; code: string; amount: number; lane: string; ageH: number; ok: boolean; why: string | null; pass: number; usd: number }>;
};

/** Причина без чисел — чтобы сгруппировать («цена пасса 700 R$, нужна 715» → «цена пасса не та»). */
export function auditReasonKey(why: string): string {
  if (/не нашли плейс/.test(why)) return "не нашли плейс с пассом";
  if (/скрыта/.test(why)) return "игра скрыта";
  if (/ник владельца/.test(why)) return "Roblox не отдал ник владельца";
  if (/цена|видит цену/.test(why)) return "цена пасса не та";
  if (/не на продаже/.test(why)) return "пасс не на продаже";
  if (/не отдал пасс/.test(why)) return "Roblox не отдал пасс";
  if (/не видит пасс/.test(why)) return "RBXRUBY не видит пасс";
  if (/заморож|пометк|отзыв|деньги/i.test(why)) return "заморожен / под проверкой";
  return why.replace(/\d[\d\s.,]*/g, "N").slice(0, 60);
}

/** «3 ч» / «2 дн» — возраст заказа в строке проверки. */
export function ageLabel(h: number): string {
  return spanShort(h * 3_600_000);
}

export type RbxrubyPlanView = {
  rate: number;
  rows: Record<string, { usd: number | null; rate: number | null; why: string | null; pass: number; funded?: boolean }>;
  can: { count: number; robux: number; usd: number };
  rates: Array<{ rate: number; robux: number; maxOne: number }>;
  /** Режим выключен — повторять запрос незачем (`useRbxrubyPoll`). */
  idle?: boolean;
};

export type RbxrubyLaneView = "pinned" | "rebuy" | "direct" | "rush" | "asks" | "queue";
export type RbxrubySettingsView = {
  maxRate: number; lanes: RbxrubyLaneView[]; nominals: number[]; perTick: number; dailyUsd: number; minAgeHours: number;
  /** 🎯 Ловец курса: продавец дешевле `board.catchBelow` — выкупать сразу (29.11.2026). */
  catcher?: boolean;
  /** 🛟 Страховка: только заказы старше суток, ловец молчит (28.12.2026). */
  insurance?: boolean;
  by?: string; at?: string;
};
/** Подпись галочки — одна на сайт и мини-приложение. */
export const INSURANCE_HINT = "Страховка: люди выкупают как обычно, автовыкуп берёт только заказы старше 24 ч. Ловец курса в это время не работает";
export const LANE_LABEL: Record<RbxrubyLaneView, string> = {
  pinned: "Поднятые", rebuy: "Выкупить снова", direct: "Прямые", rush: "Ебут мозги", asks: "Спрашивают", queue: "Остальные",
};
export const LANES: RbxrubyLaneView[] = ["pinned", "rebuy", "direct", "rush", "asks", "queue"];
export const NOMINALS = [100, 200, 500, 800, 1000, 1500];
export const RATE_PRESETS = [2.9, 3.2, 3.5, 3.8];

/** Сколько R$ доступно по курсу ≤ rate (из предложений) — подсказка под курсом. */
export function availableAt(offers: RbxrubyOverviewView["offers"], rate: number): { robux: number; maxOne: number } {
  const rows = offers.filter((o) => o.rate <= rate + 1e-9);
  return { robux: rows.reduce((s, o) => s + o.robux, 0), maxOne: Math.max(0, ...rows.map((o) => o.maxOne)) };
}

/** Секунд до следующего прохода. */
export function secondsTo(iso: string | null, now = Date.now()): number | null {
  if (!iso) return null;
  return Math.max(0, Math.round((new Date(iso).getTime() - now) / 1000));
}

export function hhmm(iso: string): string {
  return new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

/** Точки графика стока: x 0..1 по времени суток, y 0..1 от максимума. */
export function stockSpark(history: RbxrubyOverviewView["history"], w: number, h: number): string {
  if (history.length < 2) return "";
  const t0 = new Date(history[0].at).getTime();
  const t1 = new Date(history[history.length - 1].at).getTime() || t0 + 1;
  const max = Math.max(1, ...history.map((p) => p.usable));
  return history
    .map((p, i) => `${i ? "L" : "M"}${(((new Date(p.at).getTime() - t0) / Math.max(1, t1 - t0)) * w).toFixed(1)},${(h - (p.usable / max) * h).toFixed(1)}`)
    .join(" ");
}

export type RbxrubyOrderView = {
  state: { state: string; label: string; why?: string } | null;
  timeline: Array<{ at: string; text: string; tone: "ok" | "bad" | "muted" }>;
  /** Режим выключен и заказ не у поставщика — сам он туда не уйдёт. */
  idle?: boolean;
};

/** «[rush] 2LNBMZS 715R$ ~$2.717 @nick/123» → «2LNBMZS · 715 R$». */
export function nextLine(line: string): string {
  const m = line.match(/^\[[^\]]*\]\s*(\S+)\s+(\d+)R\$/);
  return m ? `${m[1]} · ${m[2]} R$` : line;
}

/** «45 мин» / «2 ч 10 мин» — сколько минут курс был ниже порога. */
export function minutesLabel(m: number): string {
  return spanRu(m * 60_000);
}

/** «30.11 14:05–14:20» — эпизод курса ниже порога, по времени браузера. */
export function episodeLabel(ep: { from: string; to: string }): string {
  const day = new Date(ep.from).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
  const from = hhmm(ep.from), to = hhmm(ep.to);
  return from === to ? `${day} ${from}` : `${day} ${from}–${to}`;
}

/**
 * Карточка «ноют» для строки «Приоритета» (30.11.2026): та же, что в «Автовыкупе», —
 * из раздела, а пока он не пришёл (или заказа там нет) — из самой строки, с планом
 * «считаю…» / причиной метки RBXRUBY.
 */
export function nagCardOf(order: FirstInLineOrder, board: RbxrubyBoardView | null | undefined, now = Date.now()): RbxrubyBoardCardView {
  const found = board ? [...board.hot, ...board.pinned, ...board.queue, ...board.waiting, ...board.manual].find((c) => c.id === order.id) : undefined;
  if (found) return found;
  const r = order.rush;
  return {
    id: order.id, code: order.wbCode, amount: order.amount, pass: order.gross, lane: order.reason, nick: order.robloxUsername,
    ageH: Math.max(0, Math.round((now - new Date(firstAgeBasis(order)).getTime()) / 3600_000)),
    priority: Boolean(order.priorityAt), part: null, parts: null,
    rush: r ? { count: r.count, lastAt: r.lastAt, quote: r.quote, via: r.via, tone: r.tone ?? null } : null,
    plan: !board ? { kind: "busy", why: "считаю, возьмёт ли RBXRUBY…" }
      : order.rbxruby?.state === "open" ? { kind: "busy", why: "у RBXRUBY — ищет продавца" }
      : order.gamepassIds.length === 0 ? { kind: "manual", why: "нет пасса" }
      : { kind: "manual", why: order.rbxruby?.why ?? "RBXRUBY сейчас не возьмёт" },
  };
}

/* ── 🔍 Поиск внутри раздела «Автовыкуп» (30.11.2026) — только по самому разделу ── */

/** Запрос: без регистра и «@» в начале. Пусто — поиска нет. */
export function boardQuery(raw: string): string {
  return raw.trim().replace(/^@/, "").toLowerCase();
}

/** Совпадает ли заказ раздела: код ВБ, ник, номинал (число целиком). */
export function boardCardMatches(c: Pick<RbxrubyBoardCardView, "code" | "nick" | "amount">, q: string): boolean {
  if (!q) return true;
  if (c.code.toLowerCase().includes(q) || (c.nick ?? "").toLowerCase().includes(q)) return true;
  return /^\d+$/.test(q) && String(c.amount) === q;
}

/** Строка ленты / «в работе»: ещё продавец и номер у RBXRUBY. */
export function boardFeedMatches(f: { code: string; amount: number; nick?: string | null; seller?: string | null; ext?: string | null }, q: string): boolean {
  if (!q) return true;
  return boardCardMatches({ code: f.code, nick: f.nick ?? null, amount: f.amount }, q)
    || (f.seller ?? "").toLowerCase().includes(q) || (f.ext ?? "").toLowerCase().startsWith(q);
}

/** Раздел с отфильтрованными списками заказов; деньги, рынок и «выгодный курс» — как есть. */
export function filterBoard(board: RbxrubyBoardView, q: string): RbxrubyBoardView {
  if (!q) return board;
  const f = (list: RbxrubyBoardCardView[]) => list.filter((c) => boardCardMatches(c, q));
  return { ...board, hot: f(board.hot), pinned: f(board.pinned), queue: f(board.queue), waiting: f(board.waiting), manual: f(board.manual) };
}

/** Сколько заказов раздела нашлось (без повторов между списками). */
export function boardFoundCount(board: RbxrubyBoardView): number {
  return new Set([...board.hot, ...board.pinned, ...board.queue, ...board.waiting, ...board.manual].map((c) => c.id)).size;
}

/* ── ✋/🤖 Кто выкупает заказ «К выкупу»: RBXRUBY сам или только руками (30.11.2026) ──
   Владелец: «разделить очередь на тех, кого можем через руби купить и кого только вручную,
   чтобы админ при выкупе руками брал только недоступные для руби». По плану раздела
   «Автовыкуп» (живой рынок, проверка пасса, правила). Ждёт продавца или денег дольше
   `afterH` (от добавления геймпасса) — переходит к людям: очередь не должна стоять. */

export type RbxrubySplitVerdict = { auto: boolean; label: string; now?: boolean };

/* ✨ «Можно выкупить сейчас» (30.11.2026) — одно правило на мерцание везде: продавец ≤ потолка
   берёт пасс целиком И хватает денег по порядку (баланс и лимит на сутки). Класс — `RB_BUYNOW`. */
export const RB_BUYNOW = "rb-buynow";

/** Карточка раздела «Автовыкуп»: уйдёт прямо сейчас под баланс. */
export function canBuyNowCard(c: Pick<RbxrubyBoardCardView, "plan">): boolean {
  return c.plan.kind === "ok" && c.plan.funded && !c.plan.autoWhy;
}

/** Строка плана «Приоритета»: есть продавец и хватает денег. */
export function canBuyNowRow(row: { usd: number | null; funded?: boolean } | null | undefined): boolean {
  return Boolean(row && row.usd != null && row.funded !== false);
}

export function rbxrubySplitOf(c: Pick<RbxrubyBoardCardView, "plan" | "ageH">, afterH: number): RbxrubySplitVerdict {
  const p = c.plan;
  if (p.kind === "busy") return { auto: /RBXRUBY/.test(p.why), label: p.why };
  if (p.kind === "manual") return { auto: false, label: p.why };
  if (p.kind === "ok") {
    if (p.autoWhy) return { auto: false, label: `сам не возьмёт: ${p.autoWhy}` };
    if (!p.funded) return c.ageH >= afterH ? { auto: false, label: `на RBXRUBY нет денег ${afterH}+ ч` } : { auto: true, label: "ждёт пополнения RBXRUBY" };
    return { auto: true, label: `уйдёт по ${p.rate}`, now: true };
  }
  if (c.ageH >= afterH) return { auto: false, label: `нет продавца ${afterH}+ ч` };
  return { auto: true, label: p.alt ? `ждёт продавца (есть по ${p.alt})` : "ждёт продавца" };
}

/** Ответ сервера про разделение «К выкупу» — счётчики для переключателя. */
export type RbxrubySplitCounts = { on: boolean; manual: number; auto: number; afterH: number };
/** Пометка строки ленты «К выкупу»; `now` — уйдёт прямо сейчас под баланс (мерцает). */
export type RbxrubyRowMark = { auto: boolean; label: string | null; now?: boolean };
export type RbxrubyView = "manual" | "auto" | "all";
