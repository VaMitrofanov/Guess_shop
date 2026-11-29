import type { Tone } from "@/lib/order-presentation";
import type { FirstInLineOrder } from "@/types/first-in-line";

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
    : r.state === "manual" ? "🖐 выкупает админ"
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
  feed: Array<{ at: string; orderId: string; code: string; amount: number; ok: boolean; usd: number; rate: number | null; seller: string | null; why: string | null; ext: string | null; nick: string | null }>;
  active: Array<{ at: string; orderId: string; code: string; amount: number; pass: number }>;
  today: { robux: number; usd: number; saved: number; savingsBase: number };
  fit: { fit: number; total: number } | null;
  audit: RbxrubyAuditView | null;
  hidden: { count: number; robux: number; nudged: number } | null;
  total: { completed: number; failed: number; usd: number; robux: number; avgRate: number | null; since: string | null };
  waiting?: { count: number; minPass: number | null; codes: string[] };
  blocked?: string | null;
};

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
  return h < 48 ? `${h} ч` : `${Math.round(h / 24)} дн`;
}

export type RbxrubyPlanView = {
  rate: number;
  rows: Record<string, { usd: number | null; rate: number | null; why: string | null; pass: number }>;
  can: { count: number; robux: number; usd: number };
  rates: Array<{ rate: number; robux: number; maxOne: number }>;
};

export type RbxrubyLaneView = "pinned" | "rebuy" | "direct" | "rush" | "asks" | "queue";
export type RbxrubySettingsView = {
  maxRate: number; lanes: RbxrubyLaneView[]; nominals: number[]; perTick: number; dailyUsd: number; minAgeHours: number; by?: string; at?: string;
};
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
};

/** «[rush] 2LNBMZS 715R$ ~$2.717 @nick/123» → «2LNBMZS · 715 R$». */
export function nextLine(line: string): string {
  const m = line.match(/^\[[^\]]*\]\s*(\S+)\s+(\d+)R\$/);
  return m ? `${m[1]} · ${m[2]} R$` : line;
}
