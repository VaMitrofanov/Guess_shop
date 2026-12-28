import "server-only";
import { buyLock, lockManualBuyBot, BUY_LOCK_MS, rbxrubyOpenFor } from "../../bots/shared/rbxruby-guard";
import { rbxrubyTickDue } from "../../bots/shared/rbxruby-tick";

import { prisma } from "@/lib/prisma";
import { openFlags } from "../../bots/shared/order-flags";
import { assertOrderBuyable } from "@/lib/order-hold";
import { auditReasonKey, rbxrubySplitOf } from "@/lib/rbxruby-view";
import { loadFirstInLine } from "@/lib/first-in-line";
import { firstAgeBasis } from "@/lib/first-in-line-view";
import { expectedGamepassPrice as expectedPassPrice } from "@/lib/gamepass-plan";
import { bridgeConfigured, bridgeGamepassById, bridgeSearchGamepasses } from "@/lib/roblox-bridge";
import { getGamepassDetails, getRobloxUserById, getUniverseGamepasses, getUserGamepasses, getUserGames } from "@/lib/roblox";
import { buildOrderProfitSnapshot } from "@/lib/order-profit";
import { moveOrder, type OrderMoveDb } from "../../bots/shared/order-status";
import { deliverCompletion, queueCompletion } from "@/lib/order-completion";
import { buysByRate, summarizeRate, trackRate, type RateBucket, type RateStats, type RateSummary } from "@/lib/rbxruby-rate-stats";
import { sendAdminNotice } from "../../bots/shared/admin-notice";
import type { AdminTopic } from "../../bots/shared/admin-route";
import { queueAdminDigest } from "../../bots/shared/admin-digest";
import { mskTime, orderRef, type AdminNotice } from "../../bots/shared/notify-format";
import { loadSnapshotNoticeLine } from "../../bots/shared/buyer-snapshot";
import { humanNoteLine, prependNote } from "../../bots/shared/order-hold";
import {
  RBXRUBY_OPEN,
  RbxrubyError,
  type RbxrubyOrder,
  rbxrubyBalance,
  rbxrubyCancel,
  rbxrubyCreateGamepassOrder,
  rbxrubyDetailedStock,
  rbxrubyKey,
  rbxrubyListPasses,
  rbxrubyOrderId,
  rbxrubyOrderInfo,
  rbxrubyReserveUsd,
} from "@/lib/rbxruby";
import { http } from "../../bots/shared/http";

/**
 * Автовыкуп через RBXRUBY (28.11.2026).
 *
 * Режим — env `RBXRUBY_MODE`:
 *   off (по умолчанию) — ничего не делает;
 *   dry — только чтение: баланс, сток, проверка пасса у площадки; пишет в лог,
 *         что ОТПРАВИЛ БЫ. Ни одного заказа не создаёт;
 *   on  — создаёт заказы.
 *
 * Тик раз в минуту приходит от TG-бота (`/api/internal/rbxruby/tick`; выключено и делать
 * нечего — раз в 10 минут, `rbxrubyTickDue`), плюс
 * вебхук площадки (`/api/webhooks/rbxruby`) ускоряет закрытие. Оба сходятся в
 * `applyRbxrubyState` — повторный вызов безопасен.
 *
 * Состояние — в `OrderEvent`: `RBXRUBY_SUBMIT` (отправили) и `RBXRUBY_RESULT`
 * (итог). Отправленный без итога = в полёте. Неудача НЕ повторяется
 * автоматически: заказ остаётся в «К выкупу» с заметкой, дальше человек.
 */

export const RBXRUBY_SUBMIT = "RBXRUBY_SUBMIT";
export const RBXRUBY_RESULT = "RBXRUBY_RESULT";
const ACTOR = "RBXRUBY";
/** Кто меняет статус в журнале заказа (статус — только через `moveOrder`, 13.12.2026). */
const ACTOR_STATUS = "worker:rbxruby";

export const RBXRUBY_EXCLUDE = "RBXRUBY_EXCLUDE";
/**
 * 🖐 Ручная бронь (29.11.2026): админ скопировал ID пасса или жмёт выкуп с аккаунта —
 * 10 минут RBXRUBY этот заказ не берёт. До этого заказ оставался в «К выкупу»,
 * пока человек покупал руками, и тик мог отдать его RBXRUBY — пасс купили бы дважды.
 */
export const MANUAL_BUY_LOCK = "MANUAL_BUY_LOCK";
export const MANUAL_LOCK_MS = BUY_LOCK_MS;
const STREAM = "rbxruby";

export type RbxrubyMode = "off" | "dry" | "on";
const asMode = (v: unknown): RbxrubyMode | null => (v === "on" || v === "dry" || v === "off" ? v : null);

type StockPoint = { at: string; usable: number; maxInstant: number };
type CursorMeta = {
  mode?: RbxrubyMode; modeBy?: string; modeAt?: string; snapshot?: RbxrubySnapshot;
  /** Сток ≤ потолка курса раз в 10 минут за сутки — для графика. */
  history?: StockPoint[];
  /** Последний пуш «появился продавец» — не чаще раза в час. */
  sellerAlert?: { at: string; maxInstant: number };
  /** Последний пуш «продавец есть, а автовыкуп стоит (лимит/баланс)» — не чаще раза в час. */
  stopAlert?: { at: string; why: string };
  /** 📈 Курс ниже порога ловца: дни и эпизоды (30.11.2026, `rbxruby-rate-stats`). */
  rateStats?: RateStats;
  settings?: RbxrubySettings;
  /**
   * ⏳ Предзаказ (30.11.2026, владелец: «отправить пару заказов на тест»): заявка
   * на разовую отправку без живого продавца — площадка держит заказ в `Pending`
   * и сама выкупит его, когда появится продавец ≤ `rate`. Тик выполняет заявку
   * один раз и кладёт итог в `preorderLog`.
   */
  preorder?: PreorderRequest | null;
  preorderLog?: { at: string; rate: number; by: string; results: Array<{ code: string; ok: boolean; message: string }> };
  /** Последний пуш «на балансе меньше порога» — не чаще раза в 6 ч; сброс, когда пополнили. */
  lowBalanceAlert?: { at: string; balance: number } | null;
};
export type PreorderRequest = { ids?: string[]; lanes?: string[]; count?: number; rate?: number; by?: string };
export type RbxrubySnapshot = {
  at: string;
  balance: number | null;
  stock: Array<{ rate: number; totalRobuxAmount: number; maxInstantOrder: number; accountsCount?: number }>;
  report?: Omit<TickReport, "mode">;
};

async function readMeta(): Promise<CursorMeta> {
  const row = await prisma.wbSyncCursor.findUnique({ where: { stream: STREAM } }).catch(() => null);
  return (row?.metadata ?? {}) as CursorMeta;
}
async function writeMeta(patch: Partial<CursorMeta>): Promise<void> {
  const meta = { ...(await readMeta()), ...patch };
  await prisma.wbSyncCursor.upsert({
    where: { stream: STREAM },
    create: { stream: STREAM, metadata: JSON.parse(JSON.stringify(meta)) },
    update: { metadata: JSON.parse(JSON.stringify(meta)) },
  });
}

/**
 * Режим: env `RBXRUBY_MODE=off` — рубильник (сильнее кнопки). Иначе — кнопка в
 * админке (`WbSyncCursor` stream `rbxruby`), а без неё — env, по умолчанию dry.
 */
export async function rbxrubyMode(): Promise<RbxrubyMode> {
  const env = asMode(process.env.RBXRUBY_MODE?.trim().toLowerCase());
  if (env === "off") return "off";
  return asMode((await readMeta()).mode) ?? env ?? "dry";
}

export async function setRbxrubyMode(mode: RbxrubyMode, by: string): Promise<void> {
  await writeMeta({ mode, modeBy: by, modeAt: new Date().toISOString() });
}

function num(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/* ── Настройки из админки (28.11.2026): «что выкупать» прямо в плашке ────── */

export const RBXRUBY_LANES = ["pinned", "rebuy", "direct", "rush", "asks", "queue"] as const;
export type RbxrubyLane = (typeof RBXRUBY_LANES)[number];
export const RBXRUBY_NOMINALS = [100, 200, 500, 800, 1000, 1500] as const;

export type RbxrubySettings = {
  /** Наш потолок курса, $ за 1000 R$: дороже продавцов не берём. */
  maxRate: number;
  /** Какие группы «Первым делом» выкупать; `queue` — остальная очередь. */
  lanes: RbxrubyLane[];
  /** Какие номиналы выкупать; пусто — все. */
  nominals: number[];
  perTick: number;
  /** Сколько $ можно потратить за сутки (резервы отправленных + выкупленные). */
  dailyUsd: number;
  /** Не трогать заказы моложе N часов (0 — любые). */
  minAgeHours: number;
  /**
   * 🎯 Ловец курса (29.11.2026, владелец: «курс ниже 3 — надо выкупать, уведы потом»):
   * продавец дешевле `RBXRUBY_CATCH_BELOW` — под него сразу уходит всё, что он
   * потянет, сверх «за проход» и мимо групп/номиналов/возраста. Деньги — те же лимиты.
   */
  catcher: boolean;
  /**
   * 🛟 Страховка (28.12.2026): выкупают люди, автовыкуп подбирает только то, что ждёт
   * дольше `RBXRUBY_INSURANCE_AGE_H`. Ловец курса молчит: он берёт заказы мимо возраста.
   */
  insurance: boolean;
  by?: string;
  at?: string;
};

export function defaultRbxrubySettings(): RbxrubySettings {
  return {
    maxRate: num("RBXRUBY_MAX_RATE", 3.8),
    lanes: [...RBXRUBY_LANES],
    nominals: [],
    perTick: num("RBXRUBY_MAX_PER_TICK", 2),
    dailyUsd: num("RBXRUBY_DAILY_USD", 50),
    minAgeHours: 0,
    catcher: process.env.RBXRUBY_CATCHER?.trim() !== "0",
    insurance: false,
  };
}

/** «Выгодно» — курс не выше этого (владелец 29.11.2026: «выгодно это 4 и меньше»). */
export const RBXRUBY_GOOD_RATE = num("RBXRUBY_GOOD_RATE", 4);
/** Ловец курса берёт продавцов СТРОГО дешевле этого курса («ниже 3»). */
export const RBXRUBY_CATCH_BELOW = num("RBXRUBY_CATCH_BELOW", 3);
/** 🛟 Со «Страховкой» автовыкуп берёт заказы не моложе этого, часов. */
export const RBXRUBY_INSURANCE_AGE_H = 24;
/** Сколько заказов ловец отправляет за проход и сколько свежих проверок пасса делает. */
const CATCH_MAX_PER_TICK = 15;
const CATCH_MAX_CHECKS = 12;

/** Привести присланное из админки к допустимому. */
export function normalizeRbxrubySettings(input: Partial<RbxrubySettings>, base = defaultRbxrubySettings()): RbxrubySettings {
  const clamp = (v: unknown, lo: number, hi: number, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
  };
  return {
    maxRate: Math.round(clamp(input.maxRate, 1, 6, base.maxRate) * 10) / 10,
    lanes: Array.isArray(input.lanes) ? RBXRUBY_LANES.filter((l) => input.lanes!.includes(l)) : base.lanes,
    nominals: Array.isArray(input.nominals) ? RBXRUBY_NOMINALS.filter((n) => input.nominals!.map(Number).includes(n)) : base.nominals,
    perTick: Math.round(clamp(input.perTick, 1, 10, base.perTick)),
    dailyUsd: Math.round(clamp(input.dailyUsd, 1, 1000, base.dailyUsd)),
    minAgeHours: Math.round(clamp(input.minAgeHours, 0, 168, base.minAgeHours)),
    catcher: typeof input.catcher === "boolean" ? input.catcher : base.catcher,
    insurance: typeof input.insurance === "boolean" ? input.insurance : base.insurance,
  };
}

/** Действующие настройки — читаются в начале тика и при каждом показе плашки. */
let cfg: RbxrubySettings = defaultRbxrubySettings();
export async function loadRbxrubySettings(): Promise<RbxrubySettings> {
  const meta = await readMeta();
  cfg = meta.settings ? { ...normalizeRbxrubySettings(meta.settings), by: meta.settings.by, at: meta.settings.at } : defaultRbxrubySettings();
  return cfg;
}
export async function saveRbxrubySettings(input: Partial<RbxrubySettings>, by: string): Promise<RbxrubySettings> {
  const current = await loadRbxrubySettings();
  const next = { ...normalizeRbxrubySettings(input, current), by, at: new Date().toISOString() };
  await writeMeta({ settings: next });
  cfg = next;
  return next;
}

/** Наш потолок курса, $ за 1000 R$. Дублирует коридор в кабинете — на случай, если там поднимут. */
const maxRate = () => cfg.maxRate;
const maxPerTick = () => cfg.perTick;
const minAgeHours = () => Math.max(cfg.minAgeHours, cfg.insurance ? RBXRUBY_INSURANCE_AGE_H : 0);
const catcherOn = () => cfg.catcher && !cfg.insurance;
/** Потолок робуксов (цена пассов) за сутки — страховка от разгона. */
const dailyRobuxCap = () => num("RBXRUBY_DAILY_ROBUX", 30_000);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Итог без дела — строкой в суточную ленту; остальное — общим отправителем. */
async function alert(topic: AdminTopic, notice: AdminNotice, code?: string): Promise<void> {
  if (topic === "feed" && notice.marker === "progress") return queueAdminDigest(prisma, notice.title);
  await sendAdminNotice(notice, { topic, code });
}

async function addNote(orderId: string, text: string): Promise<void> {
  const o = await prisma.wbOrder.findUnique({ where: { id: orderId }, select: { adminNote: true } });
  await prisma.wbOrder.update({ where: { id: orderId }, data: { adminNote: prependNote(o?.adminNote, humanNoteLine(text, ACTOR)) } });
}

type Candidate = {
  id: string;
  wbCode: string;
  /** Номинал, который закрывает ЭТА покупка: у разбитого заказа — номинал части. */
  amount: number;
  gamepassId: string;
  status: string;
  /** Разбитый заказ (29.11.2026): части уходят по одной, следующая — после итога предыдущей. */
  part?: { id: string; position: number; count: number };
  /** Номер попытки (повтор после ошибки RBXRUBY — новый extId `rb-<код>-2`). */
  attempt?: number;
  /** Пометка, из-за которой автоматом не берём (возврат, отмена…) — заказ виден в «Руками». */
  blockedWhy?: string;
};

/**
 * Следующая невыкупленная часть разбитого заказа, если её можно отправлять:
 * открытой отправки нет, и ни одна прошлая не закончилась неудачей (неудачу
 * автоматом не повторяем — как и у обычных заказов).
 */
async function nextSplitPart(orderId: string): Promise<{ id: string; position: number; gamepassId: string; amount: number; count: number; attempt: number } | null> {
  const [parts, events] = await Promise.all([
    prisma.wbOrderGamepass.findMany({ where: { orderId }, orderBy: { position: "asc" }, select: { id: true, position: true, gamepassId: true, amount: true, purchasedAt: true } }),
    prisma.orderEvent.findMany({ where: { orderId, type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT] } }, select: { type: true, payload: true, createdAt: true } }),
  ]);
  // Какая-то часть ещё у площадки — следующую не шлём.
  if (!retryDecision(events, null, Date.now(), { anyOpen: true }).ok) return null;
  const next = parts.find((p) => !p.purchasedAt);
  if (!next) return null;
  const d = retryDecision(events, next.position);
  return d.ok ? { id: next.id, position: next.position, gamepassId: next.gamepassId, amount: next.amount, count: parts.length, attempt: d.attempt } : null;
}

/* 🔁 Повтор после неудачи RBXRUBY (29.11.2026, владелец: «пусть повторяется сам,
   главное — не пропадал и не дублировался»). Раньше заказ после Error/Cancelled
   навсегда выпадал из автовыкупа. Правило одно для заказа и для части:
   • последняя отправка без итога — у площадки, не трогаем (никаких дублей);
   • последняя выкуплена — не повторяем никогда (повтор = двойной выкуп);
   • неудача — новая попытка с новым extId не раньше 30 мин, всего до 3 попыток;
     дальше — руками (причина в «почему нет»). */
export const RETRY_MAX = 3;
export const RETRY_AFTER_MS = 30 * 60_000;
type RbxEv = { type: string; payload: unknown; createdAt: Date };

export function retryDecision(
  events: RbxEv[], partPosition: number | null, now = Date.now(), opts: { anyOpen?: boolean } = {},
): { ok: true; attempt: number } | { ok: false; why: string } {
  const subs = events
    .filter((e) => e.type === RBXRUBY_SUBMIT)
    .filter((e) => opts.anyOpen || ((e.payload as { partPosition?: number }).partPosition ?? null) === partPosition)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const results = new Map(events.filter((e) => e.type === RBXRUBY_RESULT)
    .map((e) => [String((e.payload as { extId?: string }).extId), { status: String((e.payload as { status?: string }).status ?? ""), at: e.createdAt }]));
  if (opts.anyOpen) return subs.some((s) => !results.has(String((s.payload as { extId?: string }).extId))) ? { ok: false, why: "в RBXRUBY" } : { ok: true, attempt: 0 };
  if (subs.length === 0) return { ok: true, attempt: 1 };
  const last = subs[subs.length - 1];
  const res = results.get(String((last.payload as { extId?: string }).extId));
  if (!res) return { ok: false, why: "в RBXRUBY" };
  if (res.status === "Completed") return { ok: false, why: "уже выкуплен RBXRUBY" };
  if (subs.length >= RETRY_MAX) return { ok: false, why: `RBXRUBY: ${subs.length} попытки не прошли — выкупить руками` };
  const wait = RETRY_AFTER_MS - (now - res.at.getTime());
  if (wait > 0) return { ok: false, why: `RBXRUBY не выкупил — повтор через ${Math.ceil(wait / 60_000)} мин` };
  return { ok: true, attempt: subs.length + 1 };
}

/**
 * Заказы, которые воркер вправе отправить: «К выкупу», один пасс, без пометок,
 * ни разу не отправленные.
 *
 * Порядок — тот же, что в блоке «Первым делом» (28.11.2026, владелец: «закрывать
 * на их сайте тех, кто ебёт мозг»): поднятые руками → не дошло → прямые →
 * «Ебут мозги» (по тону и числу сообщений) → «Спрашивают» → остальные по возрасту.
 */
/* 🏷 Пометки (29.11.2026). Раньше любая пометка (`flaggedAt`) выкидывала заказ из
   автовыкупа целиком — и из вида RBXRUBY тоже. «Висит» (STALE) — это НАША задержка:
   самые старые заказы автовыкуп так и не брал. Теперь не берём только по пометкам про
   деньги/решение человека; такие заказы видны в «Руками» с причиной. */
const RBX_BLOCKING_FLAGS: Partial<Record<string, string>> = {
  CLAIM: "открыта заявка на возврат WB — решает человек",
  PARTIAL_REFUND: "частичный возврат — решает человек",
  CANCEL_ASK: "покупатель просит отмену — решает человек",
  WATCH: "под наблюдением — решает человек",
};
export function rbxrubyBlockingFlag(order: { flags?: unknown }): string | null {
  for (const f of openFlags(order)) {
    const why = RBX_BLOCKING_FLAGS[f.kind];
    if (why) return why;
  }
  return null;
}

/** Почему правила (группы/номиналы/возраст) не пускают заказ в автовыкуп; null — пускают. */
function settingsWhy(r: { amount: number; createdAt: Date; pendingAt?: Date | null; readyAt?: Date | null }, lane: string): string | null {
  if (cfg.nominals.length > 0 && !cfg.nominals.includes(r.amount)) return `номинал ${r.amount} R$ выключен в правилах`;
  // «Ждёт» — с момента, когда пришёл пасс/ключ (`readyAt`), а не с ввода кода (владелец, 30.11.2026).
  const age = minAgeHours();
  if (age > 0 && (r.readyAt ?? r.pendingAt ?? r.createdAt).getTime() > Date.now() - age * 3600_000) return `моложе ${age} ч — ${cfg.insurance ? "выкупают люди" : "по правилам ждёт"}`;
  if (!(cfg.lanes as string[]).includes(lane)) return "группа выключена в правилах";
  return null;
}

type FirstLine = Awaited<ReturnType<typeof loadFirstInLine>>;
type LoadedCandidate = Candidate & {
  lane: string;
  /** Номинал всего заказа (у части разбитого `amount` — номинал части). */
  orderAmount: number;
  createdAt: Date;
  /** С какого момента заказ ждёт выкупа: добавлен геймпасс (`pendingAt`), иначе — создан. */
  waitingSince: Date;
  robloxUsername: string | null;
  /** ⚡ Поднят руками («Поднять» = `priorityAt`). */
  priority: boolean;
  /** Правила не пускают в автовыкуп (только при `all`): руками отправить можно. */
  settingsWhy: string | null;
};

async function loadCandidates(limit: number, opts: { all?: boolean; first?: FirstLine | null } = {}): Promise<LoadedCandidate[]> {
  const [rows, first] = await Promise.all([
    prisma.wbOrder.findMany({
      where: {
        isTest: false,
        status: "PENDING",
        heldAt: null,
        gamepassId: { not: null },
        NOT: { isDirectOrder: true, paidAt: null },
        AND: [
          { events: { none: { type: RBXRUBY_EXCLUDE } } },
          { events: { none: { type: MANUAL_BUY_LOCK, createdAt: { gte: new Date(Date.now() - MANUAL_LOCK_MS) } } } },
        ],
        // Обычный заказ — по правилу попыток (`retryDecision`, ниже); разбитый — по частям.
        OR: [
          { splitGamepasses: { none: {} } },
          { splitGamepasses: { some: { purchasedAt: null } } },
        ],
      },
      orderBy: [{ priorityAt: { sort: "desc", nulls: "last" } }, { isDirectOrder: "desc" }, { createdAt: "asc" }],
      take: opts.all ? 1000 : 300,
      select: { id: true, wbCode: true, amount: true, gamepassId: true, status: true, createdAt: true, pendingAt: true, readyAt: true, flags: true, robloxUsername: true, priorityAt: true, _count: { select: { splitGamepasses: true } } },
    }),
    opts.first !== undefined ? Promise.resolve(opts.first) : loadFirstInLine().catch(() => null),
  ]);
  const rank = new Map<string, { i: number; lane: string }>();
  first?.rows.forEach((r, i) => rank.set(r.id, { i, lane: r.reason }));
  const laneOf = (id: string) => rank.get(id)?.lane ?? "queue";
  const ordered = rows
    .filter((r) => opts.all || settingsWhy(r, laneOf(r.id)) === null)
    .map((r, idx) => ({ r, idx, i: rank.get(r.id)?.i ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.i - b.i || a.idx - b.idx);
  const plain = ordered.filter(({ r }) => r._count.splitGamepasses === 0).map(({ r }) => r.id);
  const evs = plain.length
    ? await prisma.orderEvent.findMany({ where: { orderId: { in: plain }, type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT] } }, select: { orderId: true, type: true, payload: true, createdAt: true } })
    : [];
  const evBy = new Map<string, RbxEv[]>();
  for (const e of evs) evBy.set(e.orderId, [...(evBy.get(e.orderId) ?? []), e]);
  const out: LoadedCandidate[] = [];
  for (const { r } of ordered) {
    if (out.length >= limit) break;
    const lane = laneOf(r.id);
    const blockedWhy = rbxrubyBlockingFlag(r);
    const extra = { lane, orderAmount: r.amount, createdAt: r.createdAt, waitingSince: r.readyAt ?? r.pendingAt ?? r.createdAt, robloxUsername: r.robloxUsername, priority: Boolean(r.priorityAt), settingsWhy: settingsWhy(r, lane), ...(blockedWhy ? { blockedWhy } : {}) };
    if (r._count.splitGamepasses > 0) {
      const part = await nextSplitPart(r.id);
      if (part) out.push({ id: r.id, wbCode: r.wbCode, amount: part.amount, gamepassId: part.gamepassId, status: String(r.status), part: { id: part.id, position: part.position, count: part.count }, attempt: part.attempt, ...extra });
    } else if (r.gamepassId) {
      const d = retryDecision(evBy.get(r.id) ?? [], null);
      if (d.ok) out.push({ id: r.id, wbCode: r.wbCode, amount: r.amount, gamepassId: r.gamepassId, status: String(r.status), attempt: d.attempt, ...extra });
    }
  }
  return out;
}

type PassCheck =
  | { ok: true; placeId: number; owner: string; passPrice: number }
  | { ok: false; reason: string };

/** Пасс живой, на продаже, цена = номиналу, и площадка видит его у владельца. */
/** Корневой плейс вселенной (игры) — публичный эндпоинт Roblox, отвечает и по скрытым. */
export async function rootPlaceOf(universeId: string): Promise<number | null> {
  // 1. develop API: `rootPlaceId` отдаёт и по закрытым играм, и по тем, что `games/v1/games`
  //    прячет как «[TITLE UNAVAILABLE]» (без анкеты возраста). Закрытая игра RBXRUBY не
  //    мешает (11.12.2026): все 59 заказов API выкуплены, 38 из них — с закрытых плейсов;
  //    `orders/gamepass/passes` видит пассы приватного плейса. До этого здесь был отказ
  //    «правда закрыта — RBXRUBY не купит» — догадка 29.11, не проверенная на данных.
  try {
    const res = await http(`https://develop.roblox.com/v1/universes/${encodeURIComponent(universeId)}`, { timeoutMs: 8000, cache: "no-store" });
    if (res.ok) {
      const u = (await res.json()) as { rootPlaceId?: number };
      if (u.rootPlaceId) return Number(u.rootPlaceId);
    }
  } catch {
    /* ниже — запасной путь */
  }
  // 2. Запасной: публичная карточка игры (по скрытым — rootPlaceId 0).
  try {
    const res = await http(`https://games.roblox.com/v1/games?universeIds=${encodeURIComponent(universeId)}`, { timeoutMs: 8000, cache: "no-store" });
    if (!res.ok) return null;
    const d = (await res.json()) as { data?: Array<{ rootPlaceId?: number }> };
    return d.data?.[0]?.rootPlaceId || null;
  } catch {
    return null;
  }
}

/** Плейс, на котором висит пасс: по ключу (аудит) → мостом по нику → все игры владельца (и закрытые). */
async function findPassPlace(owner: string, gamepassId: string): Promise<number | null> {
  // 0. Пасс создали мы по ключу покупателя — игра записана в аудите (universeId),
  //    плейс берём по ней: работает и для скрытых игр, которых нет в поиске.
  const created = await prisma.orderEvent.findFirst({
    where: { type: "AUDIT_GAMEPASS_AUTOCREATED", payload: { path: ["gamepassId"], equals: gamepassId } },
    select: { payload: true },
  }).catch(() => null);
  const universeId = (created?.payload as { universeId?: string } | undefined)?.universeId;
  if (universeId) {
    const place = await rootPlaceOf(universeId);
    if (place) return place;
  }
  const viaNick = await bridgeSearchGamepasses(owner).catch(() => null);
  const hit = viaNick?.gamepasses.find((p) => String(p.gamepassId) === gamepassId && p.placeId);
  if (hit) return hit.placeId;
  // Все игры владельца — публичные и закрытые из инвентаря плейсов (`roblox-owned-games`).
  const all = await getUserGamepasses(owner).catch(() => []);
  const own = all.find((p) => String(p.id) === gamepassId && p.placeId);
  if (own?.placeId) return Number(own.placeId);
  const games = await getUserGames(owner).catch(() => []);
  for (const g of games.slice(0, 10)) {
    const passes = await getUniverseGamepasses(g.universeId).catch(() => []);
    if (passes.some((p: { id: number | string }) => String(p.id) === gamepassId) && g.rootPlaceId) return Number(g.rootPlaceId);
  }
  return null;
}

/** На сколько R$ пасс может быть дороже нужного (переплата покупателю, не недодача). */
const PASS_PRICE_OVER = 2;

async function checkPass(c: Candidate & { robloxUsername?: string | null }): Promise<PassCheck> {
  if (!bridgeConfigured()) return { ok: false, reason: "мост Roblox не настроен" };
  const gp = await bridgeGamepassById(c.gamepassId);
  const details = gp?.details;
  let placeId = gp?.pass?.placeId || null;
  if (!details) return { ok: false, reason: "Roblox не отдал пасс" };
  if (details.isActive === false) return { ok: false, reason: "пасс не на продаже" };
  const need = expectedPassPrice(c.amount);
  // Пасс на 1–2 R$ дороже — покупатель получит на 1–2 R$ больше, это не повод отдавать
  // заказ «руками» (NW9C3RT: 1430 вместо 1429, 29.11.2026). Дешевле — нельзя: недодадим.
  const priceOk = (p: number) => p >= need && p <= need + PASS_PRICE_OVER;
  if (!priceOk(Number(details.price))) return { ok: false, reason: `цена пасса ${details.price} R$, нужна ${need}` };
  // Ник: мост → product-info → профиль по id владельца.
  let owner = details.creatorName ?? gp?.pass?.sellerName ?? null;
  if (!owner) owner = (await getGamepassDetails(c.gamepassId).catch(() => null))?.creatorName ?? null;
  if (!owner && details.creatorId) {
    const u = await getRobloxUserById(String(details.creatorId)).catch(() => null);
    owner = u?.name ?? null;
  }
  // Roblox иногда не отдаёт владельца (`Creator: null`, LPH2BNU 11.12.2026) — берём ник
  // из заказа: при приёме пасса туда записан его владелец. Ошибиться безопасно —
  // RBXRUBY сверит пасс с плейсом этого ника и не найдёт чужой.
  if (!owner && c.robloxUsername) owner = c.robloxUsername;
  if (!owner) return { ok: false, reason: "Roblox не отдал ник владельца пасса — выкупить руками" };
  // Плейс: мост по id пасса → поиск пассов по нику (мост) → все игры владельца.
  if (!placeId) placeId = await findPassPlace(owner, c.gamepassId);
  if (!placeId) return { ok: false, reason: "не нашли плейс с пассом у владельца — выкупить руками" };
  try {
    const list = await rbxrubyListPasses(owner, placeId);
    const hit = list.passes.find((p) => String(p.passId) === c.gamepassId);
    if (!hit) return { ok: false, reason: "RBXRUBY не видит пасс на плейсе" };
    if (!priceOk(hit.passPrice)) return { ok: false, reason: `RBXRUBY видит цену ${hit.passPrice} R$` };
    return { ok: true, placeId: list.placeId || placeId, owner: list.robloxUsername || owner, passPrice: hit.passPrice };
  } catch (e) {
    const msg = e instanceof RbxrubyError ? `${e.status} ${e.message}` : String(e);
    return { ok: false, reason: `RBXRUBY: ${msg}` };
  }
}

export type TickReport = {
  mode: RbxrubyMode;
  balance?: number;
  bestRate?: number | null;
  submitted: string[];
  wouldSubmit: string[];
  skipped: Array<{ code: string; reason: string }>;
  synced: number;
  completed: string[];
  failed: string[];
  /** Отправил ловец курса (коды), 29.11.2026. */
  caught?: string[];
  /** Сколько заказов пропущено из-за денег (баланс / лимит $ / потолок R$) — проход шёл дальше. */
  moneyShort?: number;
  /** Не ушло ничего, потому что не хватило денег, — причина для плашки и пуша; иначе null. */
  stopped?: string | null;
  error?: string;
};

/**
 * Один проход за раз: тик бота и «Включить» в админке (проход сразу, без ожидания
 * минуты) не должны отправлять параллельно — продавцов делим один раз.
 */
let tickInFlight: Promise<TickReport> | null = null;
export function runRbxrubyTick(): Promise<TickReport> {
  if (!tickInFlight) tickInFlight = runTickOnce().finally(() => { tickInFlight = null; });
  return tickInFlight;
}

async function runTickOnce(): Promise<TickReport> {
  const mode = await rbxrubyMode();
  await loadRbxrubySettings().catch(() => {});
  const report: TickReport = { mode, submitted: [], wouldSubmit: [], skipped: [], synced: 0, completed: [], failed: [] };
  if (!rbxrubyKey() || !(await rbxrubyTickDue(prisma, { mode }))) return report;
  let lastStock: Stock = [];

  // 1. Отправленные доводим ВСЕГДА, даже на паузе: деньги уже зарезервированы.
  try {
    const s = await syncInFlight();
    report.synced = s.synced;
    report.completed = s.completed;
    report.failed = s.failed;
  } catch (e) {
    report.error = `sync: ${e instanceof Error ? e.message : e}`;
  }

  // 1б. Заказ заморозили, пока RBXRUBY его выкупал (гейт отзыва, «деньги ушли»,
  //     заморозка из бота) — отменяем у площадки. Заморозка из TWA отменяет сама,
  //     эта ветка ловит остальные пути (29.11.2026, единая экосистема).
  try {
    const open = await prisma.wbOrder.findMany({
      where: { status: "IN_PROGRESS", heldAt: { not: null }, events: { some: { type: RBXRUBY_SUBMIT, createdAt: { gte: new Date(Date.now() - 7 * 86400_000) } } } },
      select: { id: true }, take: 10,
    });
    for (const o of open) {
      if (!(await rbxrubyBusyMessage(o.id))) continue;
      const c = await cancelAtRbxruby(o.id, "заморозка", { exclude: false });
      if (!c.ok) report.error = `${report.error ? report.error + "; " : ""}hold-cancel ${o.id}: ${c.message}`;
    }
  } catch (e) {
    report.error = `${report.error ? report.error + "; " : ""}hold-cancel: ${e instanceof Error ? e.message : e}`;
  }

  // 1в. Разовая заявка на предзаказ (`meta.preorder`) — до новых, чтобы баланс ниже был уже за вычетом резерва.
  try {
    await runPreorderRequest();
  } catch (e) {
    report.error = `${report.error ? report.error + "; " : ""}preorder: ${e instanceof Error ? e.message : e}`;
  }

  // 2. Новые.
  try {
    const [balance, stock] = await Promise.all([rbxrubyBalance(), rbxrubyDetailedStock()]);
    report.balance = balance;
    lastStock = stock.map((r) => ({ rate: r.rate, totalRobuxAmount: r.totalRobuxAmount, maxInstantOrder: r.maxInstantOrder, accountsCount: r.accountsCount }));
    // Копия: `prepare` списывает с неё ёмкость продавцов по мере отправки.
    const usable = usableStock(lastStock).map((r) => ({ ...r }));
    report.bestRate = usable.length ? Math.min(...usable.map((r) => r.rate)) : null;
    if (mode !== "off" && usable.length) {
      const since = new Date(Date.now() - 24 * 3600_000);
      const todays = await prisma.orderEvent.findMany({ where: { type: RBXRUBY_SUBMIT, createdAt: { gte: since } }, select: { payload: true } });
      let spentRobux = todays.reduce((sum, e) => sum + (Number((e.payload as { passPrice?: number })?.passPrice) || 0), 0);
      let money = balance;
      let spentUsd = await spentUsd24h();

      // Очередь смотрим глубоко: раньше брали 10 первых, и если это были скрытые
      // игры — до выкупаемых заказов тик не доходил никогда (29.11.2026). Отказы
      // из кэша бесплатны; свежих проверок в Roblox — не больше 8 за проход.
      let fresh = 0;
      // 💰 Деньги делим по приоритету, но не встаём (29.11.2026, владелец: «чтобы не
      // оставался огромный баланс и выкупалось максимальное количество заказов, но с
      // соблюдением приоритетов»). Раньше проход останавливался на первом пассе, на
      // который не хватило баланса или суточного лимита, и деньги лежали. Теперь такой
      // пасс пропускаем, остаток уходит на следующие по порядку, что влезают; после
      // пополнения дорогой снова первый в очереди — порядок никто не обгоняет.
      let moneyShort = 0;
      let moneyWhy: string | null = null;
      const short = (why: string, code: string) => { report.skipped.push({ code, reason: why }); moneyShort++; moneyWhy ??= why; };
      for (const c of await loadCandidates(Math.max(60, maxPerTick() * 30))) {
        if (report.submitted.length + report.wouldSubmit.length >= maxPerTick()) break;
        // Деньги — до похода в Roblox: пасс, на который точно не хватит, не проверяем.
        const est = rbxrubyReserveUsd(expectedPassPrice(c.amount), maxRate());
        const shortWhy = moneyShortWhy(est, expectedPassPrice(c.amount), money, spentUsd, spentRobux);
        if (shortWhy) { short(shortWhy, c.wbCode); continue; }
        const miss = passMiss.get(c.gamepassId);
        if (!c.blockedWhy && !(miss && Date.now() - miss.at < MISS_TTL_MS)) {
          if (fresh >= Math.max(MAX_FRESH_CHECKS, maxPerTick() * 2)) break;
          fresh += 1;
        }
        const prep = await prepare(c, usable, money);
        if (!prep.ok) {
          if (prep.stop) short(prep.reason, c.wbCode);
          else report.skipped.push({ code: c.wbCode, reason: prep.reason });
          continue;
        }
        const after = moneyShortWhy(prep.reserve, prep.pass.passPrice, money, spentUsd, spentRobux);
        if (after) { short(after, c.wbCode); continue; }

        if (mode === "dry") {
          report.wouldSubmit.push(`[${c.lane}] ${c.wbCode} ${prep.pass.passPrice}R$ ~$${prep.reserve} @${prep.pass.owner}/${prep.pass.placeId}`);
        } else if (await submit(c, prep.pass, "worker", c.attempt ?? 1)) {
          report.submitted.push(c.wbCode);
        } else {
          report.failed.push(c.wbCode);
          continue;
        }
        money -= prep.reserve;
        spentRobux += prep.pass.passPrice;
        spentUsd += prep.reserve;
      }

      // Стоим из-за денег, только если не ушло НИЧЕГО, а пропуски по деньгам были.
      report.moneyShort = moneyShort;
      report.stopped = report.submitted.length + report.wouldSubmit.length === 0 && moneyShort > 0 ? moneyWhy : null;

      // 🎯 Ловец курса (29.11.2026, владелец: «курс ниже 3 — надо выкупать, уведы потом»).
      // Под продавца дешевле CATCH_BELOW отправляем всё, что он потянет, сверх «за проход»
      // и мимо групп/номиналов/возраста. Пауза, рубильник, лимит $ и баланс — как у всех.
      const cheap = usable.filter((r) => r.rate < RBXRUBY_CATCH_BELOW - 1e-9);
      if (mode === "on" && catcherOn() && cheap.some((r) => r.maxInstantOrder >= 143)) {
        const seen = new Set([...report.submitted, ...report.failed, ...report.skipped.map((x) => x.code)]);
        const caught: Array<{ code: string; amount: number; pass: number; reserve: number }> = [];
        let checks = 0;
        let stopWhy: string | null = null;
        for (const c of await loadCandidates(400, { all: true })) {
          if (caught.length >= CATCH_MAX_PER_TICK) break;
          if (seen.has(c.wbCode)) continue;
          // Не влезает ни к одному дешёвому продавцу — даже не ходим в Roblox.
          if (!cheap.some((r) => r.maxInstantOrder >= expectedPassPrice(c.amount))) continue;
          const miss = passMiss.get(c.gamepassId);
          if (!c.blockedWhy && !(miss && Date.now() - miss.at < MISS_TTL_MS)) {
            if (checks >= CATCH_MAX_CHECKS) break;
            checks += 1;
          }
          const est = moneyShortWhy(rbxrubyReserveUsd(expectedPassPrice(c.amount), maxRate()), expectedPassPrice(c.amount), money, spentUsd, spentRobux);
          if (est) { stopWhy ??= est; continue; }
          const prep = await prepare(c, cheap, money, RBXRUBY_CATCH_BELOW);
          if (!prep.ok) {
            if (prep.stop) stopWhy ??= prep.reason;
            continue;
          }
          const after = moneyShortWhy(prep.reserve, prep.pass.passPrice, money, spentUsd, spentRobux);
          if (after) { stopWhy ??= after; continue; }
          if (!(await submit(c, prep.pass, "catcher", c.attempt ?? 1))) { report.failed.push(c.wbCode); continue; }
          report.submitted.push(c.wbCode);
          caught.push({ code: c.wbCode, amount: c.amount, pass: prep.pass.passPrice, reserve: prep.reserve });
          money -= prep.reserve;
          spentRobux += prep.pass.passPrice;
          spentUsd += prep.reserve;
        }
        report.caught = caught.map((x) => x.code);
        if (caught.length) {
          const best = Math.min(...cheap.map((r) => r.rate));
          // Итог автоматики, делать нечего — в тихую ленту (30.11.2026, «увед = задача»).
          await alert("feed", {
            marker: "progress", zone: "ВЫКУП", title: `Ловец курса: курс ${best} — отправил ${caught.length}`,
            lines: [
              caught.slice(0, 10).map((x) => `<code>${esc(x.code)}</code> ${num0(x.amount)} R$`).join(" · ") + (caught.length > 10 ? ` · ещё ${caught.length - 10}` : ""),
              `Пассов на ${num0(caught.reduce((s, x) => s + x.pass, 0))} R$ · резерв ≈ $${(Math.round(caught.reduce((s, x) => s + x.reserve, 0) * 100) / 100).toFixed(2)}`,
              stopWhy ? `Не на всё хватило: ${esc(stopWhy)}` : null,
            ],
            next: "Выкупленные закроются сами и уйдут покупателям.",
          }).catch(() => {});
        }
      }
    }
  } catch (e) {
    report.error = `${report.error ? report.error + "; " : ""}submit: ${e instanceof Error ? e.message : e}`;
  }
  const { mode: _m, ...rest } = report;
  void _m;
  const now = new Date().toISOString();
  const extra = report.balance != null ? await stockHistoryPatch(lastStock, now).catch(() => ({})) : {};
  const low = await lowBalancePatch(report.balance).catch(() => ({}));
  await writeMeta({ snapshot: { at: now, balance: report.balance ?? null, stock: lastStock, report: rest }, ...extra, ...low }).catch(() => {});
  // Раз в 30 мин, в фоне — проход не ждёт. Выключенному режиму список нужен, только когда
  // его открыли: тогда проверку запускает `rbxrubyOverview` (27.12.2026).
  if (mode !== "off") void runRbxrubyAudit().catch(() => null);
  return report;
}

/**
 * ⏳ Предзаказ по заявке (30.11.2026). Заявка — `meta.preorder`: конкретные заказы
 * (`ids` — id или коды) или первые `count` из групп `lanes` в порядке «Первым делом».
 * Проверки те же, что у отправки (заморозка, пасс, цена, плейс, деньги и лимиты
 * суток), кроме «есть продавец сейчас»: его ждёт площадка. Курс — `rate` (по
 * умолчанию потолок из настроек) уходит в заказ как `maxRate`, дороже площадка
 * не купит. Дальше заказ ведёт обычный синк: `Pending`/`Queued` — «в RBXRUBY»,
 * `Completed` — выкуплен и закрыт у нас, как любой выкуп RBXRUBY.
 */
async function runPreorderRequest(): Promise<void> {
  const meta = await readMeta();
  const req = meta.preorder;
  if (!req) return;
  // Сначала снимаем заявку: второй тик или рестарт не отправит её дважды.
  await writeMeta({ preorder: null });
  const rate = req.rate && Number.isFinite(req.rate) ? Math.min(6, Math.max(1, Math.round(req.rate * 10) / 10)) : maxRate();
  const by = (req.by ?? "заявка").slice(0, 40);
  const results: Array<{ code: string; ok: boolean; message: string }> = [];
  if (process.env.RBXRUBY_MODE?.trim().toLowerCase() === "off") {
    results.push({ code: "—", ok: false, message: "RBXRUBY выключен рубильником (RBXRUBY_MODE=off)" });
  } else {
    let money = await rbxrubyBalance();
    let spentUsd = await spentUsd24h();
    const todays = await prisma.orderEvent.findMany({ where: { type: RBXRUBY_SUBMIT, createdAt: { gte: new Date(Date.now() - 24 * 3600_000) } }, select: { payload: true } });
    let spentRobux = todays.reduce((sum, e) => sum + (Number((e.payload as { passPrice?: number })?.passPrice) || 0), 0);
    const ids = new Set((req.ids ?? []).map(String));
    const lanes = new Set((req.lanes ?? []).map(String));
    const want = Math.min(10, Math.max(1, Math.round(req.count ?? (ids.size || 1))));
    const pool = (await loadCandidates(400, { all: true }))
      .filter((c) => (ids.size ? ids.has(c.id) || ids.has(c.wbCode) : !lanes.size || lanes.has(c.lane)));
    let sent = 0;
    let looked = 0;
    for (const c of pool) {
      if (sent >= want || looked >= 25) break;
      looked += 1;
      const prep = await prepare(c, [], money, rate, { fresh: true, preorder: true });
      if (!prep.ok) {
        results.push({ code: c.wbCode, ok: false, message: prep.reason });
        if (prep.stop) break;
        continue;
      }
      const short = moneyShortWhy(prep.reserve, prep.pass.passPrice, money, spentUsd, spentRobux);
      if (short) { results.push({ code: c.wbCode, ok: false, message: short }); break; }
      const ok = await submit(c, prep.pass, `preorder:${by}`, c.attempt ?? 1, { maxRate: rate, preorder: true });
      results.push({ code: c.wbCode, ok, message: ok ? `предзаказ ≤ ${rate}, пасс ${prep.pass.passPrice} R$, резерв ~$${prep.reserve}` : "RBXRUBY не принял — см. заметку заказа" });
      if (!ok) continue;
      sent += 1;
      money -= prep.reserve;
      spentUsd += prep.reserve;
      spentRobux += prep.pass.passPrice;
    }
    if (!pool.length) results.push({ code: "—", ok: false, message: "под заявку не нашлось заказов в «К выкупу»" });
  }
  await writeMeta({ preorderLog: { at: new Date().toISOString(), rate, by, results: results.slice(0, 30) } });
  console.log(`[rbxruby] предзаказ (${by}, ≤${rate}): ${results.map((r) => `${r.code} ${r.ok ? "✓" : "✗"} ${r.message}`).join("; ")}`);
}

/**
 * 💸 Баланс RBXRUBY ниже порога (`RBXRUBY_LOW_BALANCE`, $10) — пуш в «Сделать» не
 * чаще раза в 6 ч, пока не пополнят (30.11.2026: ночь 29→30 у площадки лежало до
 * 447 тыс. R$ по ≤3, а у нас $0.17 — и пуш шёл, только когда продавец уже был).
 */
async function lowBalancePatch(balance: number | null | undefined): Promise<Partial<CursorMeta>> {
  if (balance == null) return {};
  const floor = num("RBXRUBY_LOW_BALANCE", 10);
  const meta = await readMeta();
  if (balance >= floor) return meta.lowBalanceAlert ? { lowBalanceAlert: null } : {};
  const last = meta.lowBalanceAlert ? new Date(meta.lowBalanceAlert.at).getTime() : 0;
  if (Date.now() - last < 6 * 3600_000) return {};
  await alert("action", {
    marker: "action", zone: "ВЫКУП", title: `RBXRUBY: на балансе $${balance}`,
    lines: [
      `Меньше $${floor}: как только появится продавец, автовыкупу будет не на что брать.`,
      "Пополните баланс RBXRUBY.",
    ],
    next: null,
  });
  return { lowBalanceAlert: { at: new Date().toISOString(), balance } };
}

/** Самый дешёвый пасс заказа — 715 R$ (номинал 500): меньше этого продавец нам бесполезен. */
const MIN_USEFUL_PASS = 715;

/**
 * История стока (точка раз в 10 мин, сутки) и пуш «появился продавец», когда
 * один продавец ≤ потолка снова тянет пасс на 715+ (не чаще раза в час).
 */
async function stockHistoryPatch(stock: Stock, now: string): Promise<Partial<CursorMeta>> {
  const meta = await readMeta();
  const usable = usableStock(stock);
  const point: StockPoint = { at: now, usable: usable.reduce((s, r) => s + r.totalRobuxAmount, 0), maxInstant: Math.max(0, ...usable.map((r) => r.maxInstantOrder)) };
  const cutoff = Date.now() - 86400_000;
  const history = (meta.history ?? []).filter((p) => new Date(p.at).getTime() >= cutoff);
  const last = history[history.length - 1];
  if (!last || Date.now() - new Date(last.at).getTime() >= 10 * 60_000) history.push(point);
  else if (point.maxInstant > last.maxInstant) history[history.length - 1] = point; // пик внутри окна не теряем

  const patch: Partial<CursorMeta> = {
    history,
    // 📈 Был ли продавец дешевле 3, который берёт пасс за 500 целиком (30.11.2026).
    rateStats: trackRate(meta.rateStats, stock, new Date(now), { below: RBXRUBY_CATCH_BELOW, minPass: MIN_USEFUL_PASS }),
  };
  const prevMax = meta.snapshot ? Math.max(0, ...usableStock(meta.snapshot.stock).map((r) => r.maxInstantOrder)) : 0;
  const lastAlert = meta.sellerAlert ? new Date(meta.sellerAlert.at).getTime() : 0;
  // Порог — самый маленький пасс, который ждёт продавца (прямой на 200 R$ = пасс 286),
  // а не всегда 715: иначе про мелкие заказы пуш не приходил никогда (29.11.2026).
  const need = Math.min(MIN_USEFUL_PASS, waitingForSeller(meta.snapshot?.report?.skipped).minPass ?? MIN_USEFUL_PASS);
  if (point.maxInstant >= need && prevMax < need && Date.now() - lastAlert > 3600_000) {
    const best = usable.filter((r) => r.maxInstantOrder >= need).sort((a, b) => a.rate - b.rate)[0];
    const mode = await rbxrubyMode();
    // Автовыкуп включён — заказы уйдут сами, это к сведению (тихая лента); на паузе — задача.
    await alert(mode === "on" ? "feed" : "buyout", {
      marker: mode === "on" ? "progress" : "action", zone: "ВЫКУП", title: "RBXRUBY: появился продавец",
      lines: [
        `Один продавец до <b>${num0(point.maxInstant)} R$</b>${best ? ` по курсу <b>${best.rate}</b>` : ""} · всего ≤${maxRate()}: ${num0(point.usable)} R$`,
        mode !== "on" ? `Автовыкуп: ${mode === "dry" ? "тест" : "пауза"} — включите в плашке RBXRUBY.`
          : cfg.insurance ? `Автовыкуп на страховке: сами уйдут заказы старше ${minAgeHours()} ч.` : "Автовыкуп включён — заказы уйдут сами.",
      ],
      next: null,
    }).catch(() => {});
    patch.sellerAlert = { at: now, maxInstant: point.maxInstant };
  }
  /* ⛔ Продавец есть, а автовыкуп стоит (29.11.2026): 12:14–13:40 UTC продавец брал до
     10 000 R$, а тик молчал — упёрся в суточный лимит $50, и заметили это только
     потому, что владелец начал отправлять руками. Теперь — пуш, раз в час. */
  const stop = stopReasonOf(meta.snapshot?.report);
  const lastStop = meta.stopAlert ? new Date(meta.stopAlert.at).getTime() : 0;
  if (stop && point.maxInstant >= need && Date.now() - lastStop > 3600_000) {
    await alert("buyout", {
      marker: "urgent", zone: "ВЫКУП", title: "RBXRUBY стоит, хотя продавец есть",
      lines: [
        `Причина: <b>${esc(stop)}</b>`,
        `Продавец до <b>${num0(point.maxInstant)} R$</b> · всего ≤${maxRate()}: ${num0(point.usable)} R$`,
        /лимит/.test(stop) ? "Поднимите «Тратить в сутки до, $» в пульте RBXRUBY." : "Пополните баланс RBXRUBY.",
      ],
      next: null,
    }).catch(() => {});
    patch.stopAlert = { at: now, why: stop };
  }
  return patch;
}
const num0 = (n: number) => n.toLocaleString("ru-RU");

type Stock = Array<{ rate: number; totalRobuxAmount: number; maxInstantOrder: number; accountsCount?: number }>;

/** Потрачено за сутки, $: выкупленные — по факту, отправленные без итога — по резерву. */
async function spentUsd24h(): Promise<number> {
  const since = new Date(Date.now() - 86400_000);
  const ev = await prisma.orderEvent.findMany({
    where: { type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT] }, createdAt: { gte: since } },
    select: { type: true, payload: true },
  });
  const results = new Map(ev.filter((e) => e.type === RBXRUBY_RESULT).map((e) => [String((e.payload as { extId?: string }).extId), e.payload as { status?: string; price?: number }]));
  let usd = 0;
  for (const e of ev.filter((x) => x.type === RBXRUBY_SUBMIT)) {
    const p = e.payload as { extId?: string; passPrice?: number };
    const r = results.get(String(p.extId));
    if (!r) usd += rbxrubyReserveUsd(Number(p.passPrice) || 0, maxRate());
    else if (r.status === "Completed") usd += Number(r.price) || 0;
  }
  return Math.round(usd * 1000) / 1000;
}
const usableStock = (stock: Stock) => stock.filter((r) => r.rate <= maxRate() && r.totalRobuxAmount > 0);

type Prepared =
  | { ok: true; pass: Extract<PassCheck, { ok: true }>; reserve: number }
  | { ok: false; reason: string; stop?: boolean };

/** Все проверки перед отправкой одного заказа (их же проходит кнопка «Отправить сейчас»). */
async function prepare(c: Candidate, usable: Stock, money: number, ceiling = maxRate(), opts: { fresh?: boolean; preorder?: boolean } = {}): Promise<Prepared> {
  if (c.blockedWhy) return { ok: false, reason: c.blockedWhy };
  // Пасс, у которого недавно не нашли плейс/ник, не проверяем заново каждую минуту:
  // эти проверки ходят в Roblox десятки секунд и задерживали весь проход. Кнопку человека
  // (`fresh`) кэш не останавливает: покупатель мог только что открыть игру (FSMYG5V).
  const miss = passMiss.get(c.gamepassId);
  if (!opts.fresh && miss && Date.now() - miss.at < MISS_TTL_MS) return { ok: false, reason: miss.reason };
  const guard = await assertOrderBuyable(prisma, c.id);
  if (guard.held) return { ok: false, reason: guard.reason };
  const pass = await checkPass(c);
  if (!pass.ok) {
    if (/скрыта|плейс|ник владельца|не видит пасс/.test(pass.reason)) passMiss.set(c.gamepassId, { at: Date.now(), reason: pass.reason });
    return { ok: false, reason: pass.reason };
  }
  passMiss.delete(c.gamepassId);
  if (opts.preorder) {
    // Предзаказ: продавца ждёт сама площадка, курс задаём в заказе — резерв по нему.
    const reserve = rbxrubyReserveUsd(pass.passPrice, ceiling);
    if (reserve > money) return { ok: false, reason: `баланс $${money} < $${reserve}`, stop: true };
    return { ok: true, pass, reserve };
  }
  // Пасс покупает ОДИН продавец ≤ нашего курса. Берём ёмкость из `usable` и списываем её:
  // второй пасс в том же проходе не уйдёт, если тот же продавец его уже не потянет —
  // иначе RBXRUBY отдаст его продавцу дороже (до курса из кабинета).
  const row = usable.filter((r) => r.maxInstantOrder >= pass.passPrice).sort((a, b) => a.rate - b.rate)[0];
  if (!row) {
    const instant = Math.max(0, ...usable.map((r) => r.maxInstantOrder));
    return { ok: false, reason: `нет продавца ≤ ${ceiling} на ${pass.passPrice} R$ (макс. ${instant})` };
  }
  // Резерв считает площадка по курсу кабинета; для проверки баланса берём больший из потолков.
  const reserve = rbxrubyReserveUsd(pass.passPrice, Math.max(maxRate(), ceiling));
  if (reserve > money) return { ok: false, reason: `баланс $${money} < $${reserve}`, stop: true };
  row.maxInstantOrder -= pass.passPrice;
  row.totalRobuxAmount -= pass.passPrice;
  return { ok: true, pass, reserve };
}

const MISS_TTL_MS = 30 * 60_000; // 29.11: покупатель открыл игру — подхватываем быстро
const MAX_FRESH_CHECKS = 8;
const passMiss = new Map<string, { at: number; reason: string }>();

async function submit(c: Candidate, pass: Extract<PassCheck, { ok: true }>, actor: string, attempt = 1, opts: { maxRate?: number; preorder?: boolean } = {}): Promise<boolean> {
  // У части разбитого заказа свой id: rb-<код>-p<номер части>.
  const extId = c.part ? rbxrubyOrderId(`${c.wbCode}-p${c.part.position + 1}`, attempt) : rbxrubyOrderId(c.wbCode, attempt);
  // Админ взял заказ руками между выборкой и отправкой — бронь побеждает (до записи
  // SUBMIT: иначе отменённая попытка навсегда выкинула бы заказ из автовыкупа).
  const reserved = await prisma.$transaction(async tx => {
    if (await buyLock(tx, c.id) || await rbxrubyOpenFor(tx, c.id)) return false;
    const current = await tx.wbOrder.findUnique({ where: { id: c.id }, select: {
      updatedAt: true, gamepassId: true, gamepassUrl: true, amount: true, flags: true,
      splitGamepasses: { orderBy: { position: "asc" }, select: { id: true, purchasedAt: true, amount: true, gamepassId: true } },
    } });
    if (!current || rbxrubyBlockingFlag(current)) return false;
    const parts = current.splitGamepasses;
    const next = parts.find(x => !x.purchasedAt);
    if (parts.length && (!next || parts.reduce((n, p) => n + p.amount, 0) !== current.amount)) return false;
    const passId = next?.gamepassId ?? current.gamepassUrl?.match(/game-pass(?:es)?\/(\d+)/)?.[1] ?? current.gamepassId;
    if (next?.id !== c.part?.id || passId !== c.gamepassId || (next?.amount ?? current.amount) !== c.amount) return false;
    const moved = await moveOrder(tx as unknown as OrderMoveDb, {
      orderId: c.id, from: "PENDING", to: "IN_PROGRESS", where: { heldAt: null, updatedAt: current.updatedAt }, actor: ACTOR_STATUS,
      reason: opts.preorder ? "предзаказ в RBXRUBY" : "отправлен в RBXRUBY",
      data: { takenAt: new Date() },
      extra: { extId, ...(opts.preorder ? { preorder: true, maxRate: opts.maxRate } : {}) },
    });
    if (!moved.count) return false;
    await tx.orderEvent.create({
      data: {
        orderId: c.id, type: RBXRUBY_SUBMIT, idempotencyKey: `rbxruby:submit:${extId}`,
        payload: {
          extId, passPrice: pass.passPrice, placeId: pass.placeId, owner: pass.owner, gamepassId: c.gamepassId, actor, at: new Date().toISOString(),
          ...(opts.maxRate ? { maxRate: opts.maxRate } : {}), ...(opts.preorder ? { preorder: true } : {}),
          ...(c.part ? { partId: c.part.id, partPosition: c.part.position, partCount: c.part.count, partAmount: c.amount } : {}),
        },
      },
    });
    return true;
  }).catch(() => false);
  if (!reserved) return false;
  try {
    const created = await rbxrubyCreateGamepassOrder({
      orderId: extId, robloxUsername: pass.owner, robuxAmount: pass.passPrice,
      placeId: pass.placeId, gamepassId: Number(c.gamepassId),
      ...(opts.maxRate ? { maxRate: opts.maxRate } : {}),
    });
    await addNote(c.id, `${opts.preorder ? `предзаказ в RBXRUBY по ≤ ${opts.maxRate} (${created.status === "Pending" ? "ждёт продавца" : created.status})` : `отправлен в RBXRUBY (${created.status})`}, ${pass.passPrice} R$${c.part ? ` — часть ${c.part.position + 1}/${c.part.count}` : ""}`);
    return true;
  } catch (e) {
    const msg = e instanceof RbxrubyError ? `${e.status} ${e.message}` : String(e);
    // 409 ORDER_ALREADY_EXISTS — заказ у площадки есть, доведёт синк.
    if (e instanceof RbxrubyError && e.code === "ORDER_ALREADY_EXISTS") return true;
    // При неизвестном исходе автоматическая сверка проверит заказ по extId.
    if (!(e instanceof RbxrubyError) || !e.status || e.status >= 500 || e.status === 408) return true;
    if (!await releaseReservation(c.id, extId, { status: "Error", error: { message: msg } }, "RBXRUBY не принял заказ")) return false;
    await addNote(c.id, `RBXRUBY не принял заказ: ${msg}`);
    await alert("buyout", {
      marker: "action", zone: "ВЫКУП", title: "RBXRUBY не принял заказ",
      // 🧾 У клиента сейчас (`buyer-snapshot.ts`, 13.12.2026): ник, пасс, ключ — без карточки.
      lines: [orderRef({ code: c.wbCode, denomination: c.amount }, []), esc(msg), "Заказ вернулся в «К выкупу».", await loadSnapshotNoticeLine(prisma, { orderId: c.id })],
      next: null,
    }, c.wbCode);
    return false;
  }
}

// Запись результата — в той же транзакции, что и изменение заказа.
// Конфликт ключа означает повтор доставки. Ошибка БД должна прервать транзакцию.
async function recordResult(orderId: string, extId: string, state: Partial<RbxrubyOrder>, db: Pick<typeof prisma, "orderEvent"> = prisma): Promise<boolean> {
  const saved = await db.orderEvent.createMany({
    skipDuplicates: true,
    data: [{
      orderId, type: RBXRUBY_RESULT, idempotencyKey: `rbxruby:result:${extId}`,
      payload: JSON.parse(JSON.stringify({ ...state, extId, at: new Date().toISOString() })),
    }],
  });
  return saved.count === 1;
}

async function releaseReservation(orderId: string, extId: string, state: Partial<RbxrubyOrder>, reason: string, actor = ACTOR_STATUS) {
  return prisma.$transaction(async tx => {
    if (!await recordResult(orderId, extId, state, tx)) return false;
    await moveOrder(tx, { orderId, from: "IN_PROGRESS", to: "PENDING", actor, reason, extra: { extId } });
    return true;
  });
}

async function syncInFlight(): Promise<{ synced: number; completed: string[]; failed: string[] }> {
  const subs = await prisma.orderEvent.findMany({
    where: { type: RBXRUBY_SUBMIT, createdAt: { gte: new Date(Date.now() - 30 * 86400_000) } },
    select: { orderId: true, payload: true, createdAt: true },
  });
  if (!subs.length) return { synced: 0, completed: [], failed: [] };
  const done = await prisma.orderEvent.findMany({
    where: { type: RBXRUBY_RESULT, orderId: { in: subs.map((s) => s.orderId) } },
    select: { payload: true },
  });
  const closed = new Set(done.map((d) => String((d.payload as { extId?: string })?.extId)));
  const open = subs.filter((s) => !closed.has(String((s.payload as { extId?: string })?.extId)));
  const out = { synced: 0, completed: [] as string[], failed: [] as string[] };
  for (const s of open.slice(0, 20)) {
    const extId = String((s.payload as { extId?: string }).extId);
    try {
      const info = await rbxrubyOrderInfo(extId);
      out.synced++;
      const r = await applyRbxrubyState(s.orderId, info);
      if (r === "completed") out.completed.push(extId);
      if (r === "failed") out.failed.push(extId);
    } catch (e) {
      if (e instanceof RbxrubyError && e.status === 404) {
        // Площадка заказа не знает — значит, создание не прошло.
        if (Date.now() - s.createdAt.getTime() < 120_000) continue;
        await releaseReservation(s.orderId, extId, { status: "Error", error: { message: "RBXRUBY: заказ не найден" } }, "RBXRUBY не знает заказа");
      } else {
        console.warn("[rbxruby] info", extId, e instanceof Error ? e.message : e);
      }
    }
  }
  return out;
}

/** Применить состояние заказа площадки к нашему. Идемпотентно. */
export async function applyRbxrubyState(orderId: string, info: RbxrubyOrder): Promise<"open" | "completed" | "failed" | "noop"> {
  const order = await prisma.wbOrder.findUnique({
    where: { id: orderId },
    include: { user: true },
  });
  if (!order) return "noop";

  if (RBXRUBY_OPEN.includes(info.status)) {
    // Человек закрыл/отклонил/заморозил заказ, пока площадка ждёт продавца, — снимаем у неё.
    if (order.status !== "IN_PROGRESS" || order.heldAt) {
      // Площадка отменяет и Pending, и Queued (доки 30.11.2026). Отмена не прошла —
      // итог НЕ пишем: иначе синк перестанет смотреть заказ, а площадка его выкупит.
      try {
        await rbxrubyCancel(info.orderId);
      } catch {
        return "open";
      }
      await recordResult(orderId, info.orderId, { status: "Cancelled", error: { message: `у нас заказ ${order.status}${order.heldAt ? " (заморожен)" : ""}` } });
      return "failed";
    }
    return "open";
  }

  if (info.status === "Completed") {
    let note = "";
    const completedAt = new Date();
    const result = await prisma.$transaction(async tx => {
      if (!await recordResult(orderId, info.orderId, info, tx)) return "noop";
      if (!["PENDING", "IN_PROGRESS", "ERROR"].includes(order.status)) return "closed";
      let rate = Number(info.rate) > 0 ? Number(info.rate) : maxRate();
      let robuxUsed = info.robuxAmount || expectedPassPrice(order.amount);

      // Часть разбитого заказа: отмечаем часть; заказ закрываем только после последней.
      const sub = await tx.orderEvent.findUnique({ where: { idempotencyKey: `rbxruby:submit:${info.orderId}` }, select: { payload: true } });
      const sp = (sub?.payload ?? {}) as { partId?: string; partPosition?: number; partCount?: number };
      if (sp.partId) {
        await tx.wbOrderGamepass.update({ where: { id: sp.partId, orderId, purchasedAt: null }, data: { purchasedAt: new Date(), chargedPrice: info.robuxAmount || null } });
        const parts = await tx.wbOrderGamepass.findMany({ where: { orderId }, orderBy: { position: "asc" } });
        const next = parts.find((p) => !p.purchasedAt);
        note = `RBXRUBY: часть ${(sp.partPosition ?? 0) + 1}/${sp.partCount ?? parts.length} выкуплена — $${info.price ?? "?"} по ${info.rate ?? "?"}${info.buyerRobloxUsername ? `, ${info.buyerRobloxUsername}` : ""}`;
        if (next) {
          const moved = await moveOrder(tx, {
            orderId, from: order.status, to: "PENDING", where: { updatedAt: order.updatedAt }, actor: ACTOR_STATUS, reason: "часть выкуплена, следующая — в очередь",
            data: { gamepassUrl: `https://www.roblox.com/game-pass/${next.gamepassId}` },
            extra: { extId: info.orderId, part: (sp.partPosition ?? 0) + 1, next: next.position + 1 },
          });
          if (!moved.moved) throw new Error("RBXRUBY: заказ изменился при записи части");
          return "part";
        }
        // Последняя часть: себестоимость — сумма частей, курс — средний по факту.
        const results = await tx.orderEvent.findMany({ where: { orderId, type: RBXRUBY_RESULT }, select: { payload: true } });
        const usdAll = results.reduce((s, e) => s + ((e.payload as { status?: string; price?: number }).status === "Completed" ? Number((e.payload as { price?: number }).price) || 0 : 0), 0);
        robuxUsed = parts.reduce((s, p) => s + (Number(p.chargedPrice) || expectedPassPrice(p.amount)), 0);
        if (robuxUsed > 0 && usdAll > 0) rate = Math.round((usdAll / robuxUsed) * 1000 * 1000) / 1000;
      }

      const settings = await tx.globalSettings.findUnique({ where: { id: "global" } });
      const money = buildOrderProfitSnapshot(order, { purchaseRate: rate, usdToRub: settings?.usdToRub ?? null }, robuxUsed);
      const moved = await moveOrder(tx, {
        orderId, from: order.status, to: "COMPLETED", where: { updatedAt: order.updatedAt }, actor: ACTOR_STATUS, reason: "выкуплен через RBXRUBY",
        data: {
          buyoutErrorCode: null, completedAt, priorityAt: null, priorityBy: null,
          purchaserUsername: info.buyerRobloxUsername ?? ACTOR,
          ...(money ?? {}),
        },
        extra: { wbCode: order.wbCode, amount: order.amount, extId: info.orderId, usd: info.price, rate: info.rate, seller: info.buyerRobloxUsername },
      });
      if (!moved.moved) throw new Error("RBXRUBY: заказ изменился при закрытии");
      await queueCompletion(tx, order, completedAt);
      note = `выкуплен через RBXRUBY: $${info.price ?? "?"} по ${info.rate ?? "?"}$/1k${info.buyerRobloxUsername ? `, аккаунт ${info.buyerRobloxUsername}` : ""}`;
      return "done";
    });
    if (result === "noop") return "noop";
    if (result === "closed") {
      await alert("action", {
        marker: "urgent", zone: "ВЫКУП", title: "RBXRUBY выкупил закрытый заказ",
        lines: [orderRef({ code: order.wbCode, denomination: order.amount }, []), `У нас статус ${order.status} — проверьте, не двойной ли выкуп.`],
        next: null,
      }, order.wbCode);
      return "completed";
    }
    await addNote(orderId, note).catch(error => console.warn("[rbxruby] заметка", error));
    if (result === "part") return "completed";
    await deliverCompletion(orderId, completedAt).catch(error => console.error("[rbxruby] проверит очередь", error));
    return "completed";
  }

  // Error / Cancelled: резерв освобождаем, заказ — обратно людям.
  const why = info.error?.message || info.error?.reason || info.status;
  if (!await releaseReservation(orderId, info.orderId, info, `RBXRUBY: ${info.status} — ${why}`)) return "noop";
  if (info.status === "Error") await rbxrubyCancel(info.orderId).catch(() => {});
  await addNote(orderId, `RBXRUBY: ${info.status} — ${why}`);
  await alert("buyout", {
    marker: "action", zone: "ВЫКУП", title: `RBXRUBY: ${info.status === "Error" ? "ошибка" : "отменён"}`,
    lines: [orderRef({ code: order.wbCode, denomination: order.amount }, []), esc(String(why)), "Заказ вернулся в «К выкупу», автоматом повторно не пойдёт.", await loadSnapshotNoticeLine(prisma, { orderId })],
    next: null,
  }, order.wbCode);
  return "failed";
}

/** Найти наш заказ по id площадки (для вебхука). */
export async function orderIdByRbxrubyId(extId: string): Promise<string | null> {
  const ev = await prisma.orderEvent.findUnique({ where: { idempotencyKey: `rbxruby:submit:${extId}` }, select: { orderId: true } });
  return ev?.orderId ?? null;
}

/* ── Админка: ручные действия, статусы, статистика (28.11.2026) ───────────── */

export type RbxrubyOrderState =
  | { state: "excluded"; label: string; by?: string }
  | { state: "open"; label: string; extId: string; at: string; reserve?: number; part?: string }
  | { state: "done"; label: string; extId: string; at: string; usd?: number; rate?: number; seller?: string }
  | { state: "failed"; label: string; extId: string; at: string; why: string }
  | { state: "skipped"; label: string; why: string }
  | { state: "next"; label: string }
  | { state: "manual"; label: string; by?: string; at: string };

type Ev = { orderId: string; type: string; payload: unknown; createdAt: Date };

function stateFrom(events: Ev[], skipped: Map<string, string>, next: Set<string>, orderId: string): RbxrubyOrderState | null {
  const mine = events.filter((e) => e.orderId === orderId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const sub = mine.find((e) => e.type === RBXRUBY_SUBMIT);
  if (sub) {
    const p = sub.payload as { extId: string; passPrice?: number; partPosition?: number; partCount?: number };
    const res = mine.find((e) => e.type === RBXRUBY_RESULT && (e.payload as { extId?: string }).extId === p.extId);
    // Разбитый заказ (29.11.2026, TS8UW6D): «часть 2/2», иначе выкуп части выглядел как выкуп заказа.
    const part = p.partPosition != null && p.partCount ? `часть ${p.partPosition + 1}/${p.partCount}` : undefined;
    const more = p.partPosition != null && p.partCount ? p.partPosition + 1 < p.partCount : false;
    if (!res) return { state: "open", label: part ? `в RBXRUBY · ${part}` : "в RBXRUBY", extId: p.extId, at: sub.createdAt.toISOString(), reserve: p.passPrice ? rbxrubyReserveUsd(p.passPrice, maxRate()) : undefined, ...(part ? { part } : {}) };
    const r = res.payload as { status?: string; price?: number; rate?: number; buyerRobloxUsername?: string; error?: { message?: string; reason?: string } | null };
    if (r.status === "Completed") return { state: "done", label: more && part ? `${part} выкуплена RBXRUBY` : "выкуплен RBXRUBY", extId: p.extId, at: res.createdAt.toISOString(), usd: r.price, rate: r.rate, seller: r.buyerRobloxUsername };
    return { state: "failed", label: `RBXRUBY: ${r.status === "Error" ? "ошибка" : "отменён"}`, extId: p.extId, at: res.createdAt.toISOString(), why: r.error?.message ?? r.error?.reason ?? String(r.status) };
  }
  const lock = mine.find((e) => e.type === MANUAL_BUY_LOCK && Date.now() - e.createdAt.getTime() < MANUAL_LOCK_MS);
  if (lock) {
    const by = (lock.payload as { by?: string }).by;
    return { state: "manual", label: `выкупает ${by ?? "админ"} с ${mskTime(lock.createdAt)}`, by, at: lock.createdAt.toISOString() };
  }
  const ex = mine.find((e) => e.type === RBXRUBY_EXCLUDE);
  if (ex) return { state: "excluded", label: "не отдавать", by: (ex.payload as { by?: string }).by };
  if (next.has(orderId)) return { state: "next", label: "следующий в RBXRUBY" };
  const why = skipped.get(orderId);
  if (why) return { state: "skipped", label: "руками", why };
  return null;
}

/** Состояние RBXRUBY для пачки заказов — метки в «Первым делом» и списках. */
export async function rbxrubyStates(orderIds: string[]): Promise<Record<string, RbxrubyOrderState>> {
  if (!orderIds.length) return {};
  const [events, meta, orders] = await Promise.all([
    prisma.orderEvent.findMany({
      where: { orderId: { in: orderIds }, type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT, RBXRUBY_EXCLUDE, MANUAL_BUY_LOCK] } },
      select: { orderId: true, type: true, payload: true, createdAt: true },
    }),
    readMeta(),
    prisma.wbOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, wbCode: true } }),
  ]);
  const byCode = new Map(orders.map((o) => [o.wbCode, o.id]));
  const rep = meta.snapshot?.report;
  const skipped = new Map<string, string>();
  for (const s of rep?.skipped ?? []) { const id = byCode.get(s.code); if (id) skipped.set(id, s.reason); }
  const next = new Set<string>();
  for (const line of rep?.wouldSubmit ?? []) {
    const code = line.replace(/^\[[^\]]*\]\s*/, "").split(" ")[0];
    const id = byCode.get(code);
    if (id) next.add(id);
  }
  const out: Record<string, RbxrubyOrderState> = {};
  for (const id of orderIds) {
    const st = stateFrom(events, skipped, next, id);
    if (st) out[id] = st;
  }
  return out;
}

/**
 * 🤖 Заказ сейчас у RBXRUBY — руками не покупать (29.11.2026, DIR-44423C8B).
 * Карточка в TWA показывала «можно выкупать» и «Выкуплено», пока RBXRUBY уже
 * выкупал заказ: второй админ купил бы пасс второй раз. Гард стоит на всех
 * ручных путях выкупа. Только «open»: после «done» заказ может вернуться в
 * очередь («Не дошло → Выкупить снова»), и его надо дать купить.
 */
export async function rbxrubyBusyMessage(orderId: string): Promise<string | null> {
  const states = await rbxrubyStates([orderId]).catch(() => null);
  if (!states) return "Не удалось проверить выкуп RBXRUBY. Не покупайте вручную до повторной проверки.";
  const st = states[orderId];
  return st?.state === "open"
    ? `🤖 Этот заказ сейчас выкупает RBXRUBY${st.part ? ` (${st.part})` : ""} — руками не покупайте. Дождитесь результата или нажмите «Отменить у RBXRUBY».`
    : null;
}

/**
 * Поставить ручную бронь. Если заказ уже у RBXRUBY — бронь не ставим и
 * возвращаем, почему покупать руками нельзя.
 */
export async function lockManualBuy(orderId: string, by: string, owner = by): Promise<string | null> {
  const busy = await rbxrubyBusyMessage(orderId);
  return busy ?? lockManualBuyBot(prisma, orderId, by, owner);
}

/** Хроника по одному заказу для карточки. */
export async function rbxrubyTimeline(orderId: string): Promise<Array<{ at: string; text: string; tone: "ok" | "bad" | "muted" }>> {
  const events = await prisma.orderEvent.findMany({
    where: { orderId, type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT, RBXRUBY_EXCLUDE] } },
    orderBy: { createdAt: "asc" },
    select: { type: true, payload: true, createdAt: true },
  });
  return events.map((e) => {
    const p = e.payload as Record<string, unknown>;
    const at = e.createdAt.toISOString();
    if (e.type === RBXRUBY_SUBMIT) {
      const price = Number(p.passPrice) || 0;
      const who = p.actor === "catcher" ? " · ловец курса" : p.actor && p.actor !== "worker" ? ` · ${p.actor}` : "";
      const part = p.partPosition != null && p.partCount ? ` · часть ${Number(p.partPosition) + 1}/${p.partCount} (${p.partAmount ?? "?"} R$)` : "";
      return { at, tone: "muted" as const, text: `Отправлен${part} · ${p.extId} · ${price} R$ · резерв $${rbxrubyReserveUsd(price, maxRate())}${who}` };
    }
    if (e.type === RBXRUBY_EXCLUDE) return { at, tone: "muted" as const, text: `Не отдавать в RBXRUBY${p.by ? ` · ${p.by}` : ""}` };
    if (p.status === "Completed") {
      return { at, tone: "ok" as const, text: `Выкуплен · $${p.price ?? "?"} по ${p.rate ?? "?"}/1k${p.buyerRobloxUsername ? ` · аккаунт ${p.buyerRobloxUsername}` : ""}` };
    }
    const err = p.error as { message?: string } | null | undefined;
    return { at, tone: "bad" as const, text: `${p.status === "Error" ? "Ошибка" : "Отменён"} · ${err?.message ?? ""}`.trim() };
  });
}


/* ── Проверка всей очереди (29.11.2026) ────────────────────────────────────
   Владелец: «сколько в теории мы можем выкупить через RBXRUBY». Тик смотрит
   только голову очереди и встаёт на первом же «нет продавца», поэтому большая
   часть заказов не проверялась никогда. Раз в 30 минут в фоне прогоняем КАЖДЫЙ
   заказ «К выкупу» (без настроек групп/номиналов/возраста и без стока) через те
   же проверки, что перед отправкой: заморозка, пасс, цена, ник, плейс, RBXRUBY
   видит пасс. Итог — свой порядок выкупа и причины, почему остальные нельзя.
   Отдельный stream: тик переписывает `rbxruby` целиком и затёр бы итог. */

const AUDIT_STREAM = "rbxruby-audit";
const AUDIT_EVERY_MS = 30 * 60_000;

export type RbxrubyAuditRow = {
  id: string; code: string; amount: number; lane: string; ageH: number;
  ok: boolean; why: string | null;
  /** Пассов осталось купить, R$ (у разбитого — все невыкупленные части). */
  pass: number;
  /** Оценка по нашему потолку курса. */
  usd: number;
};
export type RbxrubyAudit = {
  at: string; ms: number; rate: number; total: number;
  ready: { count: number; robux: number; pass: number; usd: number };
  reasons: Array<{ why: string; count: number; robux: number }>;
  rows: RbxrubyAuditRow[];
};

export async function readRbxrubyAudit(): Promise<RbxrubyAudit | null> {
  const row = await prisma.wbSyncCursor.findUnique({ where: { stream: AUDIT_STREAM } }).catch(() => null);
  const audit = (row?.metadata ?? null) as RbxrubyAudit | null;
  return audit ? await freshAudit(audit).catch(() => audit) : null;
}

/**
 * 🔄 Проверка очереди считается раз в 30 мин, а выкупают чаще: владелец 29.11.2026
 * отправил 9 заказов руками — и выкупленные ещё до получаса висели в «Очереди
 * RBXRUBY». При показе выкидываем строки, которые уже не «К выкупу» или сейчас у
 * RBXRUBY, и пересчитываем итоги.
 */
export async function freshAudit(audit: RbxrubyAudit): Promise<RbxrubyAudit> {
  const ids = audit.rows.map((r) => r.id);
  if (!ids.length) return audit;
  const [live, states] = await Promise.all([
    prisma.wbOrder.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, heldAt: true } }),
    rbxrubyStates(ids).catch(() => ({} as Record<string, RbxrubyOrderState>)),
  ]);
  const pending = new Set(live.filter((o) => o.status === "PENDING" && !o.heldAt).map((o) => o.id));
  const rows = audit.rows.filter((r) => pending.has(r.id) && states[r.id]?.state !== "open" && states[r.id]?.state !== "manual");
  if (rows.length === audit.rows.length) return audit;
  const ok = rows.filter((r) => r.ok);
  const reasons = new Map<string, { count: number; robux: number }>();
  for (const r of rows.filter((x) => !x.ok)) {
    const k = auditReasonKey(r.why ?? "");
    const v = reasons.get(k) ?? { count: 0, robux: 0 };
    v.count++; v.robux += r.amount;
    reasons.set(k, v);
  }
  return {
    ...audit,
    total: rows.length,
    ready: {
      count: ok.length,
      robux: ok.reduce((s, r) => s + r.amount, 0),
      pass: ok.reduce((s, r) => s + r.pass, 0),
      usd: Math.round(ok.reduce((s, r) => s + r.usd, 0) * 100) / 100,
    },
    reasons: [...reasons].map(([why, v]) => ({ why, ...v })).sort((a, b) => b.count - a.count),
    rows,
  };
}

let auditInFlight: Promise<RbxrubyAudit | null> | null = null;
/** Не чаще раза в 30 минут (force — сразу), один проход за раз. */
export function runRbxrubyAudit(force = false): Promise<RbxrubyAudit | null> {
  if (!auditInFlight) {
    auditInFlight = (async () => {
      if (!rbxrubyKey() || !bridgeConfigured()) return null;
      const last = await readRbxrubyAudit();
      if (!force && last?.at && Date.now() - new Date(last.at).getTime() < AUDIT_EVERY_MS) return last;
      return auditOnce();
    })().finally(() => { auditInFlight = null; });
  }
  return auditInFlight;
}

async function auditOnce(): Promise<RbxrubyAudit> {
  const t0 = Date.now();
  await loadRbxrubySettings().catch(() => {});
  const rate = maxRate();
  const cands = await loadCandidates(1000, { all: true });
  const ids = cands.map((c) => c.id);
  const [orders, parts] = await Promise.all([
    prisma.wbOrder.findMany({ where: { id: { in: ids } }, select: { id: true, amount: true, createdAt: true, pendingAt: true } }),
    prisma.wbOrderGamepass.findMany({ where: { orderId: { in: ids }, purchasedAt: null }, select: { orderId: true, amount: true } }),
  ]);
  const byId = new Map(orders.map((o) => [o.id, o]));
  const left = new Map<string, number>();
  for (const p of parts) left.set(p.orderId, (left.get(p.orderId) ?? 0) + expectedPassPrice(p.amount));
  const rows: RbxrubyAuditRow[] = [];
  for (const c of cands) {
    const o = byId.get(c.id);
    const amount = o?.amount ?? c.amount;
    const pass = left.get(c.id) ?? expectedPassPrice(c.amount);
    const base = { id: c.id, code: c.wbCode, amount, lane: c.lane, ageH: o ? Math.round((Date.now() - (o.pendingAt ?? o.createdAt).getTime()) / 3600_000) : 0, pass, usd: Math.round((pass / 1000) * rate * 100) / 100 };
    let why: string | null = null;
    const miss = passMiss.get(c.gamepassId);
    if (miss && Date.now() - miss.at < MISS_TTL_MS) why = miss.reason;
    else {
      const guard = await assertOrderBuyable(prisma, c.id).catch(() => ({ held: false as const, reason: "" }));
      if (guard.held) why = guard.reason || "заморожен";
      else {
        const check = await checkPass(c).catch((e) => ({ ok: false as const, reason: String(e) }));
        if (!check.ok) {
          why = check.reason;
          if (/скрыта|плейс|ник владельца|не видит пасс/.test(why)) passMiss.set(c.gamepassId, { at: Date.now(), reason: why });
        }
      }
    }
    rows.push({ ...base, ok: !why, why });
  }
  // Свой порядок: годные — в порядке «Первым делом» (как берёт тик), за ними остальные.
  const ok = rows.filter((r) => r.ok);
  const bad = rows.filter((r) => !r.ok);
  const reasons = new Map<string, { count: number; robux: number }>();
  for (const r of bad) {
    const k = auditReasonKey(r.why ?? "");
    const v = reasons.get(k) ?? { count: 0, robux: 0 };
    v.count++; v.robux += r.amount;
    reasons.set(k, v);
  }
  const audit: RbxrubyAudit = {
    at: new Date().toISOString(), ms: Date.now() - t0, rate, total: rows.length,
    ready: {
      count: ok.length,
      robux: ok.reduce((s, r) => s + r.amount, 0),
      pass: ok.reduce((s, r) => s + r.pass, 0),
      usd: Math.round(ok.reduce((s, r) => s + r.usd, 0) * 100) / 100,
    },
    reasons: [...reasons].map(([why, v]) => ({ why, ...v })).sort((a, b) => b.count - a.count),
    rows: [...ok, ...bad],
  };
  const metadata = JSON.parse(JSON.stringify(audit));
  await prisma.wbSyncCursor.upsert({ where: { stream: AUDIT_STREAM }, create: { stream: AUDIT_STREAM, metadata }, update: { metadata } }).catch(() => {});
  return audit;
}

export type RbxrubyOverview = {
  configured: boolean;
  mode: RbxrubyMode;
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
  /** Предложения площадки по курсам (то, что видит наш ключ — до макс. курса мерчанта). */
  offers: Array<{ rate: number; robux: number; sellers: number | null; maxOne: number; usable: boolean }>;
  history: StockPoint[];
  minUsefulPass: number;
  settings: RbxrubySettings;
  nextTickAt: string | null;
  feed: Array<{ at: string; orderId: string; code: string; amount: number; ok: boolean; usd: number; rate: number | null; seller: string | null; why: string | null; ext: string | null; nick: string | null; part: { n: number; of: number; amount: number } | null }>;
  active: Array<{ at: string; orderId: string; code: string; amount: number; pass: number; part: { n: number; of: number; amount: number } | null }>;
  today: { robux: number; usd: number; saved: number; savingsBase: number };
  fit: { fit: number; total: number } | null;
  /** Проверка всей очереди: сколько в теории можно выкупить. */
  audit: RbxrubyAudit | null;
  /** Скрытые игры из проверки очереди: сколько, на сколько R$ и скольким покупателям уже написали. */
  hidden: { count: number; robux: number; nudged: number } | null;
  /** Всё время: с первого выкупа; `byRate` — выкупы по курсу (< 3 / 3–3,5 / 3,5–4 / ≥ 4). */
  total: { completed: number; failed: number; usd: number; robux: number; avgRate: number | null; since: string | null; byRate: RateBucket[] };
  /** 📈 Сколько раз и сколько минут курс был ниже порога ловца (ведётся с 30.11.2026). */
  rate: RateSummary | null;
  /** Заказы, которые ждут продавца: пасс больше, чем берёт один продавец (29.11.2026). */
  waiting: { count: number; minPass: number | null; codes: string[] };
  /** Автовыкуп стоит из-за наших ограничений (лимит $ в сутки, баланс) — показать крупно. */
  blocked: string | null;
};

/**
 * Тик стоит не из-за рынка, а из-за наших ограничений (суточный лимит $, баланс).
 * С 29.11.2026 проход пропускает дорогие пассы и идёт дальше, поэтому «стоит» —
 * только когда не ушло ничего (`stopped`). Снимок до выкатки — по пропускам.
 */
export function stopReasonOf(report: { skipped?: Array<{ code: string; reason: string }>; stopped?: string | null } | undefined): string | null {
  if (report && "stopped" in report) return report.stopped ?? null;
  const hit = (report?.skipped ?? []).find((s) => /^лимит \$|^баланс \$|^дневной потолок/.test(s.reason));
  return hit ? hit.reason : null;
}

/** Почему этот пасс не по деньгам сейчас (баланс / лимит $ в сутки / потолок R$); null — по деньгам проходит. */
function moneyShortWhy(reserve: number, passPrice: number, money: number, spentUsd: number, spentRobux: number): string | null {
  if (reserve > money) return `баланс $${Math.round(money * 100) / 100} < $${reserve}`;
  if (spentUsd + reserve > cfg.dailyUsd) return `лимит $${cfg.dailyUsd} в сутки`;
  if (spentRobux + passPrice > dailyRobuxCap()) return "дневной потолок R$";
  return null;
}

export function waitingForSeller(skipped: Array<{ code: string; reason: string }> | undefined): { count: number; minPass: number | null; codes: string[] } {
  const rows = (skipped ?? [])
    .map((s) => ({ code: s.code, pass: Number(/нет продавца[^\d]*[\d.]+ на (\d+) R\$/.exec(s.reason)?.[1] ?? NaN) }))
    .filter((r) => Number.isFinite(r.pass));
  return { count: rows.length, minPass: rows.length ? Math.min(...rows.map((r) => r.pass)) : null, codes: rows.map((r) => r.code).slice(0, 5) };
}

export async function rbxrubyOverview(): Promise<RbxrubyOverview> {
  const [mode, meta] = await Promise.all([rbxrubyMode(), readMeta()]);
  const snap = meta.snapshot;
  const usable = usableStock(snap?.stock ?? []);
  const since7 = new Date(Date.now() - 7 * 86400_000);
  const since1 = Date.now() - 86400_000;
  const events = await prisma.orderEvent.findMany({
    where: { type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT] }, createdAt: { gte: since7 } },
    select: { type: true, payload: true, createdAt: true },
  });
  const results = events.filter((e) => e.type === RBXRUBY_RESULT);
  const closed = new Set(results.map((e) => String((e.payload as { extId?: string }).extId)));
  const subs = events.filter((e) => e.type === RBXRUBY_SUBMIT);
  const done = results.filter((e) => (e.payload as { status?: string }).status === "Completed");
  const sum = (list: typeof events, f: (p: Record<string, unknown>) => number) => list.reduce((s, e) => s + (f(e.payload as Record<string, unknown>) || 0), 0);
  const dayDone = done.filter((e) => e.createdAt.getTime() >= since1);
  const weekUsd = sum(done, (p) => Number(p.price));
  const weekRobux = sum(done, (p) => Number(p.robuxAmount));
  const settings = await loadRbxrubySettings();

  // Лента: последние итоги + что сейчас у площадки (с кодом и номиналом заказа).
  const recent = await prisma.orderEvent.findMany({
    where: { type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT] }, createdAt: { gte: since7 } },
    orderBy: { createdAt: "desc" },
    take: 60,
    select: { type: true, payload: true, createdAt: true, order: { select: { id: true, wbCode: true, amount: true } } },
  });
  const resultByExt = new Map(recent.filter((e) => e.type === RBXRUBY_RESULT).map((e) => [String((e.payload as { extId?: string }).extId), e]));
  // Часть разбитого заказа: номер, сколько всего, номинал части — из события отправки.
  const partOf = (payload: unknown): { n: number; of: number; amount: number } | null => {
    const sp = (payload ?? {}) as { partPosition?: number; partCount?: number; partAmount?: number };
    return sp.partPosition != null && sp.partCount ? { n: sp.partPosition + 1, of: sp.partCount, amount: Number(sp.partAmount) || 0 } : null;
  };
  const subByExt = new Map(recent.filter((e) => e.type === RBXRUBY_SUBMIT).map((e) => [String((e.payload as { extId?: string }).extId), e.payload]));
  const feed = recent
    .filter((e) => e.type === RBXRUBY_RESULT)
    .slice(0, 12)
    .map((e) => {
      const p = e.payload as { uuid?: string; robloxUsername?: string; status?: string; price?: number; rate?: number; buyerRobloxUsername?: string; error?: { message?: string } | null };
      return {
        at: e.createdAt.toISOString(), orderId: e.order.id, code: e.order.wbCode, amount: e.order.amount,
        ok: p.status === "Completed", usd: Number(p.price) || 0, rate: Number(p.rate) || null,
        seller: p.buyerRobloxUsername ?? null, why: p.status === "Completed" ? null : p.error?.message ?? p.status ?? null,
        // Номер, который RBXRUBY показывает у себя в списке (первые 8 символов uuid), и ник получателя.
        ext: p.uuid ? p.uuid.slice(0, 8) : null, nick: p.robloxUsername ?? null,
        part: partOf(subByExt.get(String((e.payload as { extId?: string }).extId))),
      };
    });
  const active = recent
    .filter((e) => e.type === RBXRUBY_SUBMIT && !resultByExt.has(String((e.payload as { extId?: string }).extId)))
    .map((e) => ({ at: e.createdAt.toISOString(), orderId: e.order.id, code: e.order.wbCode, amount: e.order.amount, pass: Number((e.payload as { passPrice?: number }).passPrice) || 0, part: partOf(e.payload) }));
  return {
    configured: Boolean(rbxrubyKey()),
    mode,
    modeBy: meta.modeBy ?? null,
    envOff: process.env.RBXRUBY_MODE?.trim().toLowerCase() === "off",
    maxRate: maxRate(),
    snapshotAt: snap?.at ?? null,
    balance: snap?.balance ?? null,
    stockUsable: usable.reduce((s, r) => s + r.totalRobuxAmount, 0),
    stockLines: usable.filter((r) => r.totalRobuxAmount >= 100).map((r) => ({ rate: r.rate, robux: r.totalRobuxAmount })),
    maxInstant: Math.max(0, ...usable.map((r) => r.maxInstantOrder)),
    day: {
      completed: dayDone.length,
      inFlight: subs.filter((e) => !closed.has(String((e.payload as { extId?: string }).extId))).length,
      failed: results.filter((e) => e.createdAt.getTime() >= since1 && (e.payload as { status?: string }).status !== "Completed").length,
      usd: Math.round(sum(dayDone, (p) => Number(p.price)) * 1000) / 1000,
      robux: sum(dayDone, (p) => Number(p.robuxAmount)),
    },
    week: {
      completed: done.length,
      usd: Math.round(weekUsd * 1000) / 1000,
      robux: weekRobux,
      avgRate: weekRobux > 0 ? Math.round((weekUsd / weekRobux) * 1000 * 100) / 100 : null,
    },
    next: (snap?.report?.wouldSubmit ?? []).slice(0, 3),
    lastError: snap?.report?.error ?? null,
    offers: [...(snap?.stock ?? [])]
      .filter((r) => r.totalRobuxAmount > 0)
      .sort((a, b) => a.rate - b.rate)
      .map((r) => ({ rate: r.rate, robux: r.totalRobuxAmount, sellers: r.accountsCount ?? null, maxOne: r.maxInstantOrder, usable: r.rate <= maxRate() })),
    history: meta.history ?? [],
    minUsefulPass: MIN_USEFUL_PASS,
    waiting: waitingForSeller(snap?.report?.skipped),
    blocked: stopReasonOf(snap?.report),
    settings,
    nextTickAt: snap?.at ? new Date(new Date(snap.at).getTime() + 60_000).toISOString() : null,
    feed,
    active,
    today: {
      // Часть разбитого — её номинал, а не весь заказ (TS8UW6D: 1500 из 2000 не «2000 выкуплено»).
      robux: feed.filter((f) => f.ok && new Date(f.at).getTime() >= since1).reduce((s, f) => s + (f.part?.amount || f.amount), 0),
      usd: Math.round(dayDone.reduce((s, e) => s + (Number((e.payload as { price?: number }).price) || 0), 0) * 100) / 100,
      saved: Math.round(dayDone.reduce((s, e) => {
        const p = e.payload as { price?: number; robuxAmount?: number };
        return s + Math.max(0, ((Number(p.robuxAmount) || 0) / 1000) * SAVINGS_BASE - (Number(p.price) || 0));
      }, 0) * 100) / 100,
      savingsBase: SAVINGS_BASE,
    },
    fit: await countFitting().catch(() => null),
    ...(await (async () => {
      const audit = await readRbxrubyAudit();
      // Список открыли, а он старше получаса — пересчитать в фоне (сама решит, пора ли).
      void runRbxrubyAudit().catch(() => null);
      return { audit, hidden: await hiddenStats(audit).catch(() => null) };
    })()),
    total: await totalStats().catch(() => ({ completed: 0, failed: 0, usd: 0, robux: 0, avgRate: null, since: null, byRate: [] })),
    rate: summarizeRate(meta.rateStats, new Date(), { below: RBXRUBY_CATCH_BELOW, minPass: MIN_USEFUL_PASS }),
  };
}

/** Скрытые игры: строки проверки очереди с причиной «скрыта» + сколько уже получили подсказку. */
async function hiddenStats(audit: RbxrubyAudit | null): Promise<RbxrubyOverview["hidden"]> {
  if (!audit) return null;
  const rows = audit.rows.filter((r) => !r.ok && /скрыта/.test(r.why ?? ""));
  const nudged = rows.length
    ? (await prisma.orderEvent.findMany({ where: { orderId: { in: rows.map((r) => r.id) }, type: "GAME_OPEN_NUDGE" }, select: { orderId: true }, distinct: ["orderId"] })).length
    : 0;
  return { count: rows.length, robux: rows.reduce((s, r) => s + r.amount, 0), nudged };
}

/** Итог за всё время — по событиям итога (их немного: одно на выкуп). */
async function totalStats(): Promise<RbxrubyOverview["total"]> {
  const res = await prisma.orderEvent.findMany({ where: { type: RBXRUBY_RESULT }, orderBy: { createdAt: "asc" }, select: { payload: true, createdAt: true } });
  const done = res.filter((e) => (e.payload as { status?: string }).status === "Completed");
  const usd = done.reduce((s, e) => s + (Number((e.payload as { price?: number }).price) || 0), 0);
  const robux = done.reduce((s, e) => s + (Number((e.payload as { robuxAmount?: number }).robuxAmount) || 0), 0);
  return {
    completed: done.length, failed: res.length - done.length,
    usd: Math.round(usd * 100) / 100, robux,
    avgRate: robux > 0 ? Math.round((usd / robux) * 1000 * 100) / 100 : null,
    since: res[0]?.createdAt.toISOString() ?? null,
    byRate: buysByRate(done.map((e) => e.payload as { rate?: unknown; price?: unknown; robuxAmount?: unknown })),
  };
}

/** С чем сравниваем экономию: курс, по которому брали бы без RBXRUBY-продавцов дешевле. */
const SAVINGS_BASE = num("RBXRUBY_SAVINGS_BASE", 4.5);

/** Сколько заказов «К выкупу» сейчас подходят под настройки (без проверки пасса). */
async function countFitting(): Promise<{ fit: number; total: number }> {
  const all = await prisma.wbOrder.count({ where: { isTest: false, status: "PENDING", heldAt: null, NOT: { isDirectOrder: true, paidAt: null } } });
  const fit = (await loadCandidates(300)).length;
  return { fit, total: all };
}

/** «Не отдавать в RBXRUBY» / «Снова можно». */
export async function setRbxrubyExcluded(orderId: string, excluded: boolean, by: string): Promise<void> {
  if (excluded) {
    await prisma.orderEvent.upsert({
      where: { idempotencyKey: `rbxruby:exclude:${orderId}` },
      create: { orderId, type: RBXRUBY_EXCLUDE, idempotencyKey: `rbxruby:exclude:${orderId}`, payload: { by, at: new Date().toISOString() } },
      update: {},
    });
  } else {
    await prisma.orderEvent.deleteMany({ where: { idempotencyKey: `rbxruby:exclude:${orderId}` } });
  }
}

/** Кнопка «Отправить в RBXRUBY сейчас»: те же проверки, вне очереди и режима (кроме рубильника env). */
export async function sendToRbxrubyNow(orderId: string, by: string): Promise<{ ok: boolean; message: string }> {
  const r = await sendManyToRbxruby([orderId], by);
  return r.results[0] ?? { ok: false, message: r.error ?? "не получилось" };
}

/**
 * Кнопки «Выкупить N», «закрыть группу» и «RBXRUBY · $X» в строке. Сток читается один
 * раз и делится между заказами пачки — один продавец не получит два пасса, которые
 * не потянет (иначе площадка отдаст второй дороже, до курса из кабинета).
 */
export async function sendManyToRbxruby(orderIds: string[], by: string, opts: { rate?: number } = {}): Promise<{
  results: Array<{ orderId: string; code?: string; ok: boolean; message: string }>;
  error?: string;
}> {
  if (!rbxrubyKey()) return { results: [], error: "RBXRUBY не настроен" };
  if (process.env.RBXRUBY_MODE?.trim().toLowerCase() === "off") return { results: [], error: "RBXRUBY выключен рубильником" };
  await loadRbxrubySettings();
  // Свой потолок на эту отправку: «Купить дороже: по 3.8» у заказа, который ждёт продавца,
  // или «по ≤ 4» у кнопки выгодного курса (29.11.2026). Кабинет площадки всё равно сильнее.
  const ceiling = opts.rate && Number.isFinite(opts.rate) ? Math.min(6, Math.max(1, Math.round(opts.rate * 10) / 10)) : maxRate();
  const [balance, stock] = await Promise.all([rbxrubyBalance(), rbxrubyDetailedStock()]);
  const usable = stock.map((r) => ({ ...r })).filter((r) => r.rate <= ceiling + 1e-9 && r.totalRobuxAmount > 0);
  let money = balance;
  const results: Array<{ orderId: string; code?: string; ok: boolean; message: string }> = [];
  for (const id of orderIds.slice(0, 30)) {
    const r = await sendOne(id, by, usable, money, ceiling);
    if (r.ok && r.reserve) money -= r.reserve;
    results.push({ orderId: id, code: r.code, ok: r.ok, message: r.message });
  }
  return { results };
}

async function sendOne(orderId: string, by: string, usable: Stock, money: number, ceiling = maxRate()): Promise<{ ok: boolean; message: string; code?: string; reserve?: number }> {
  const o = await prisma.wbOrder.findUnique({
    where: { id: orderId },
    select: { id: true, wbCode: true, amount: true, gamepassId: true, status: true, isDirectOrder: true, paidAt: true, heldAt: true, _count: { select: { splitGamepasses: true } } },
  });
  if (!o) return { ok: false, message: "заказ не найден" };
  if (o.status !== "PENDING") return { ok: false, message: `заказ в статусе ${o.status}, нужен «К выкупу»` };
  if (!o.gamepassId) return { ok: false, message: "у заказа нет пасса" };
  if (o.isDirectOrder && !o.paidAt) return { ok: false, message: "прямой заказ не оплачен" };
  const prior = await prisma.orderEvent.findMany({ where: { orderId, type: RBXRUBY_SUBMIT }, select: { payload: true } });
  if (prior.length) {
    const results = await prisma.orderEvent.count({ where: { orderId, type: RBXRUBY_RESULT } });
    if (results < prior.length) return { ok: false, message: "уже в RBXRUBY" };
  }
  let c: Candidate = { id: o.id, wbCode: o.wbCode, amount: o.amount, gamepassId: o.gamepassId, status: String(o.status) };
  let attempt = prior.length + 1;
  if (o._count.splitGamepasses > 0) {
    // Ручная отправка разбитого: следующая невыкупленная часть (неудача прошлой не мешает — нажал человек).
    const parts = await prisma.wbOrderGamepass.findMany({ where: { orderId }, orderBy: { position: "asc" } });
    const next = parts.find((p) => !p.purchasedAt);
    if (!next) return { ok: false, code: o.wbCode, message: "все части уже выкуплены — нажмите «Выкуплено»" };
    c = { ...c, amount: next.amount, gamepassId: next.gamepassId, part: { id: next.id, position: next.position, count: parts.length } };
    attempt = prior.filter((p) => (p.payload as { partId?: string }).partId === next.id).length + 1;
  }
  const prep = await prepare(c, usable, money, ceiling, { fresh: true });
  if (!prep.ok) return { ok: false, code: o.wbCode, message: prep.reason };
  await setRbxrubyExcluded(orderId, false, by);
  const ok = await submit(c, prep.pass, `admin:${by}`, attempt);
  return ok
    ? { ok: true, code: o.wbCode, reserve: prep.reserve, message: `отправлен, резерв ~$${prep.reserve}` }
    : { ok: false, code: o.wbCode, message: "RBXRUBY не принял — см. заметку заказа" };
}

/* ── План «что можно закрыть сейчас» для «Первым делом» (29.11.2026) ─────── */

/** `funded` — хватает денег по порядку (баланс и лимит на сутки, как у тика); false — продавец есть, денег нет. */
export type RbxrubyPlanRow = { usd: number | null; rate: number | null; why: string | null; pass: number; funded?: boolean };
export type RbxrubyPlan = {
  rate: number;
  rows: Record<string, RbxrubyPlanRow>;
  can: { count: number; robux: number; usd: number };
  rates: Array<{ rate: number; robux: number; maxOne: number }>;
  /** Режим выключен: снимок стока раз в 10 минут, повторять расчёт незачем. */
  idle: boolean;
};

/**
 * Быстрый расчёт без похода в Roblox: по последнему снимку стока раскладываем пассы
 * заказов по продавцам ≤ курса (один продавец — пока хватает робуксов), в порядке
 * переданных id. Пасс и плейс проверяются уже при отправке.
 */
export async function rbxrubyPlan(orderIds: string[], rateOverride?: number): Promise<RbxrubyPlan> {
  await loadRbxrubySettings();
  const meta = await readMeta();
  const rate = rateOverride && rateOverride > 0 ? rateOverride : maxRate();
  const stock = (meta.snapshot?.stock ?? []).filter((r) => r.totalRobuxAmount > 0);
  const caps = stock.filter((r) => r.rate <= rate + 1e-9).map((r) => ({ ...r }));
  const ids = orderIds.slice(0, 200);
  // 💰 «Под баланс» (30.11.2026): деньги делятся по порядку переданных id, как у тика.
  let money = Math.max(0, Math.min(meta.snapshot?.balance ?? 0, cfg.dailyUsd - (await spentUsd24h().catch(() => 0))));
  const [orders, events] = await Promise.all([
    prisma.wbOrder.findMany({
      where: { id: { in: ids } },
      select: { id: true, amount: true, status: true, gamepassId: true, heldAt: true, isDirectOrder: true, paidAt: true, _count: { select: { splitGamepasses: true } } },
    }),
    prisma.orderEvent.findMany({ where: { orderId: { in: ids }, type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT, RBXRUBY_EXCLUDE] } }, select: { orderId: true, type: true } }),
  ]);
  const byId = new Map(orders.map((o) => [o.id, o]));
  const sub = new Map<string, number>();
  const res = new Map<string, number>();
  const excluded = new Set<string>();
  for (const e of events) {
    if (e.type === RBXRUBY_SUBMIT) sub.set(e.orderId, (sub.get(e.orderId) ?? 0) + 1);
    if (e.type === RBXRUBY_RESULT) res.set(e.orderId, (res.get(e.orderId) ?? 0) + 1);
    if (e.type === RBXRUBY_EXCLUDE) excluded.add(e.orderId);
  }
  const rows: Record<string, RbxrubyPlanRow> = {};
  const can = { count: 0, robux: 0, usd: 0 };
  for (const id of ids) {
    const o = byId.get(id);
    if (!o) continue;
    let pass = expectedPassPrice(o.amount);
    let gp = o.gamepassId ?? "";
    let partNote = "";
    const no = (why: string) => { rows[id] = { usd: null, rate: null, why, pass }; };
    if (o.status !== "PENDING") { no((sub.get(id) ?? 0) > (res.get(id) ?? 0) ? "в RBXRUBY" : "не «К выкупу»"); continue; }
    if (o.heldAt) { no("заморожен"); continue; }
    if (!o.gamepassId) { no("нет пасса"); continue; }
    if (o.isDirectOrder && !o.paidAt) { no("не оплачен"); continue; }
    if (excluded.has(id)) { no("не отдавать в RBXRUBY"); continue; }
    if (o._count.splitGamepasses > 0) {
      // Разбитый: в плане — следующая часть (части уходят по одной).
      const part = await nextSplitPart(id);
      if (!part) { no("часть в RBXRUBY или была ошибка"); continue; }
      pass = expectedPassPrice(part.amount);
      gp = part.gamepassId;
      partNote = ` (часть ${part.position + 1}/${part.count})`;
    }
    const miss = passMiss.get(gp);
    if (miss && Date.now() - miss.at < MISS_TTL_MS) { no(/скрыта|плейс/.test(miss.reason) ? "нет плейса с пассом — руками" : /ник/.test(miss.reason) ? "нет ника владельца — руками" : miss.reason); continue; }
    const row = caps.filter((r) => r.maxInstantOrder >= pass).sort((a, b) => a.rate - b.rate)[0];
    if (!row) { no(`нет продавца ≤ ${rate}`); continue; }
    row.maxInstantOrder -= pass;
    row.totalRobuxAmount -= pass;
    const usd = Math.round((pass / 1000) * row.rate * 100) / 100;
    const reserve = rbxrubyReserveUsd(pass, maxRate());
    const funded = reserve <= money + 1e-9;
    if (funded) money -= reserve;
    rows[id] = { usd, rate: row.rate, why: partNote ? partNote.trim() : null, pass, funded };
    // «Можно закрыть сейчас» — только то, на что хватает денег (30.11.2026).
    if (!funded) continue;
    can.count++;
    can.robux += o.amount;
    can.usd = Math.round((can.usd + usd) * 100) / 100;
  }
  return {
    rate,
    rows,
    can,
    idle: (await rbxrubyMode()) === "off",
    rates: [...stock].sort((a, b) => a.rate - b.rate).filter((r) => r.totalRobuxAmount >= 50)
      .map((r) => ({ rate: r.rate, robux: r.totalRobuxAmount, maxOne: r.maxInstantOrder })),
  };
}

/* ── Раздел «Автовыкуп»: «Выкупить сейчас» + очередь (29.11.2026) ─────────────
   Владелец: «максимально удобный и наглядный выкуп тех, кто ноет, и тех ГП, которые
   надо выкупать сейчас — из-за нытья или из-за хорошего курса». Расчёт — по снимку
   стока последнего тика, в порядке автовыкупа (как `rbxrubyPlan`); пасс и плейс
   проверяются при отправке, а причины «руками» — из проверки очереди (раз в 30 мин). */

export type RbxrubyBoardPlan =
  /** Уйдёт: продавец ≤ потолка берёт пасс целиком. `autoWhy` — правила не пускают в автовыкуп сам. */
  | { kind: "ok"; rate: number; usd: number; good: boolean; autoWhy: string | null; funded: boolean }
  /** Пасс больше, чем берёт один продавец ≤ потолка; `alt` — ближайший курс выше, где берут. */
  | { kind: "wait"; need: number; alt: number | null; altUsd: number | null }
  /** RBXRUBY не возьмёт: причина (скрытая игра, цена пасса, пометка…). */
  | { kind: "manual"; why: string }
  /** Уже выкупается: у RBXRUBY или у админа. */
  | { kind: "busy"; why: string };

export type RbxrubyBoardCard = {
  id: string; code: string; amount: number; pass: number; lane: string; nick: string | null; ageH: number;
  priority: boolean; part: string | null;
  /** Разбитый заказ: сколько частей выкуплено и на сколько R$ (29.11.2026). */
  parts: { done: number; total: number; doneAmount: number } | null;
  rush: { count: number; lastAt: string; quote: string | null; via: string; tone: string | null } | null;
  plan: RbxrubyBoardPlan;
};

export type RbxrubyBoard = {
  at: string;
  rate: number; goodRate: number; catchBelow: number; catcher: boolean; savingsBase: number;
  /** «Ебут мозги» и «Спрашивают» в порядке «Первым делом». */
  hot: RbxrubyBoardCard[];
  /** ⚡ Поднятые — уходят первыми, в порядке подъёма. */
  pinned: RbxrubyBoardCard[];
  /** Остальные годные — в порядке автовыкупа. */
  queue: RbxrubyBoardCard[];
  waiting: RbxrubyBoardCard[];
  manual: RbxrubyBoardCard[];
  /** Годные по курсу ≤ «выгодно». */
  good: { best: number | null; count: number; usd: number; saved: number; ids: string[] };
  /** «Выкупить всё горящее»: ноют + выгодный курс. */
  fire: { count: number; usd: number; ids: string[] };
  ready: { count: number; robux: number; usd: number };
  noms: Array<{ amount: number; pass: number; rate: number | null; usd: number | null; alt: number | null; queue: number }>;
  /** Кто выкупал у нас за сутки (аккаунты продавцов RBXRUBY). */
  sellers: Array<{ name: string; n: number; robux: number; usd: number; rate: number | null }>;
  caughtToday: number;
  /**
   * 💰 Деньги по очереди (29.11.2026): тот же расчёт, что у тика, — по приоритету, дорогой
   * пасс, на который не хватает, пропускается, остаток идёт следующим. По резерву
   * (столько площадка спишет при отправке; разница с ценой продавца вернётся).
   */
  budget: {
    balance: number | null; dayLeft: number; money: number; limitBy: "balance" | "day";
    covers: { count: number; robux: number; usd: number };
    leftover: number;
    /** Годные, на которые сейчас не хватает, — по порядку. */
    short: Array<{ id: string; code: string; amount: number; reserve: number; lane: string }>;
    /** Докинуть, чтобы ушли все годные. */
    needAll: number;
    /** Первый важный (поднятый / ноют / прямой / не дошло), на который не хватает, и сколько докинуть. */
    nextImportant: { code: string; amount: number; lack: number } | null;
  };
};

const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * 💰 Деньги по приоритету (29.11.2026): идём по порядку очереди; на что хватает —
 * берём, дорогое пропускаем, остаток — следующим. Так не лежит баланс, а порядок
 * никто не обгоняет: пропущенный пасс купить было нельзя, после пополнения он первый.
 * Это же правило у тика (`moneyShortWhy` + continue).
 */
export function fundByPriority<T extends { id: string; amount: number; reserve: number }>(items: T[], money: number): {
  funded: Set<string>; short: T[]; left: number; covers: { count: number; robux: number; usd: number };
} {
  let left = Math.max(0, money);
  const funded = new Set<string>();
  const short: T[] = [];
  const covers = { count: 0, robux: 0, usd: 0 };
  for (const it of items) {
    if (it.reserve <= left + 1e-9) {
      left -= it.reserve;
      funded.add(it.id);
      covers.count++; covers.robux += it.amount; covers.usd += it.reserve;
    } else short.push(it);
  }
  return { funded, short, left: Math.max(0, left), covers };
}

let boardCache: { at: number; data: RbxrubyBoard } | null = null;

export async function rbxrubyBoard(opts: { fresh?: boolean } = {}): Promise<RbxrubyBoard> {
  if (!opts.fresh && boardCache && Date.now() - boardCache.at < 4000) return boardCache.data;
  await loadRbxrubySettings();
  const ceiling = maxRate();
  const now = Date.now();
  const first = await loadFirstInLine().catch(() => null);
  const [meta, cands, auditRow, dayEvents] = await Promise.all([
    readMeta(),
    loadCandidates(1000, { all: true, first }),
    prisma.wbSyncCursor.findUnique({ where: { stream: AUDIT_STREAM } }).catch(() => null),
    prisma.orderEvent.findMany({
      where: { type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT] }, createdAt: { gte: new Date(now - 86400_000) } },
      select: { type: true, payload: true },
    }),
  ]);
  const audit = (auditRow?.metadata ?? null) as RbxrubyAudit | null;
  const auditWhy = new Map<string, string>();
  if (audit?.at && now - new Date(audit.at).getTime() < 2 * 3600_000) for (const r of audit.rows) if (!r.ok && r.why) auditWhy.set(r.id, r.why);

  const stock = (meta.snapshot?.stock ?? []).filter((r) => r.totalRobuxAmount > 0).sort((a, b) => a.rate - b.rate);
  const caps = stock.filter((r) => r.rate <= ceiling + 1e-9).map((r) => ({ ...r }));
  const firstById = new Map((first?.rows ?? []).map((r) => [r.id, r]));
  const rushOf = (id: string): RbxrubyBoardCard["rush"] => {
    const r = firstById.get(id)?.rush;
    return r ? { count: r.count, lastAt: r.lastAt, quote: r.quote, via: r.via, tone: r.tone ?? null } : null;
  };
  const planFor = (amount: number, why: string | null, autoWhy: string | null): RbxrubyBoardPlan => {
    if (why) return { kind: "manual", why };
    const pass = expectedPassPrice(amount);
    const row = caps.find((r) => r.maxInstantOrder >= pass);
    if (row) {
      row.maxInstantOrder -= pass;
      row.totalRobuxAmount -= pass;
      return { kind: "ok", rate: row.rate, usd: round2((pass / 1000) * row.rate), good: row.rate <= RBXRUBY_GOOD_RATE + 1e-9, autoWhy, funded: true };
    }
    const alt = stock.find((r) => r.rate > ceiling + 1e-9 && r.maxInstantOrder >= pass) ?? null;
    return { kind: "wait", need: pass, alt: alt?.rate ?? null, altUsd: alt ? round2((pass / 1000) * alt.rate) : null };
  };

  // Заказы, которые автовыкуп вправе взять, — в его порядке; продавцов делим по этому порядку.
  const cards = new Map<string, RbxrubyBoardCard>();
  for (const c of cands) {
    const miss = passMiss.get(c.gamepassId);
    const why = c.blockedWhy ?? (miss && now - miss.at < MISS_TTL_MS ? miss.reason : null) ?? auditWhy.get(c.id) ?? null;
    cards.set(c.id, {
      id: c.id, code: c.wbCode, amount: c.orderAmount, pass: expectedPassPrice(c.amount), lane: c.lane, nick: c.robloxUsername,
      // «Ждёт» — с добавления геймпасса; у «не дошло» — с создания: покупатель ждёт с первого раза.
      ageH: Math.max(0, Math.round((now - (c.lane === "rebuy" ? c.createdAt : c.waitingSince).getTime()) / 3600_000)),
      priority: c.priority, part: c.part ? `часть ${c.part.position + 1}/${c.part.count}` : null, parts: null,
      rush: rushOf(c.id), plan: planFor(c.amount, why, c.settingsWhy),
    });
  }

  // Строки «Первым делом», которых нет среди кандидатов (у RBXRUBY, у админа, «не отдавать»…).
  const extraRows = (first?.rows ?? []).filter((r) => !cards.has(r.id) && (r.reason === "rush" || r.reason === "asks" || r.reason === "pinned"));
  const states = extraRows.length ? await rbxrubyStates(extraRows.map((r) => r.id)).catch(() => ({} as Record<string, RbxrubyOrderState>)) : {};
  for (const r of extraRows) {
    const st = states[r.id];
    const plan: RbxrubyBoardPlan = st?.state === "open" ? { kind: "busy", why: `у RBXRUBY${st.part ? ` (${st.part})` : ""} — ищет продавца` }
      : st?.state === "manual" ? { kind: "busy", why: st.label }
      : r.status === "IN_PROGRESS" ? { kind: "busy", why: "в работе у админа" }
      : st?.state === "excluded" ? { kind: "manual", why: "стоит «не отдавать в RBXRUBY»" }
      : st?.state === "failed" ? { kind: "manual", why: st.why }
      : !r.gamepassId ? { kind: "manual", why: "нет пасса" }
      : { kind: "manual", why: "RBXRUBY сейчас не возьмёт" };
    cards.set(r.id, {
      id: r.id, code: r.wbCode, amount: r.amount, pass: expectedPassPrice(r.amount), lane: r.reason, nick: r.robloxUsername,
      ageH: Math.max(0, Math.round((now - new Date(firstAgeBasis(r)).getTime()) / 3600_000)),
      priority: Boolean(r.priorityAt), part: st?.state === "open" ? st.part ?? null : null, parts: null, rush: rushOf(r.id), plan,
    });
  }
  // Части разбитых: сколько уже выкуплено — одним запросом на всё, что в разделе.
  const split = await prisma.wbOrderGamepass.findMany({ where: { orderId: { in: [...cards.keys()] } }, select: { orderId: true, amount: true, purchasedAt: true } }).catch(() => []);
  for (const pt of split) {
    const card = cards.get(pt.orderId);
    if (!card) continue;
    const v = card.parts ?? { done: 0, total: 0, doneAmount: 0 };
    v.total++;
    if (pt.purchasedAt) { v.done++; v.doneAmount += pt.amount; }
    card.parts = v;
  }

  const candIds = cands.map((c) => c.id);
  const inQueue = candIds.map((id) => cards.get(id)!);
  const hot = (first?.rows ?? []).filter((r) => r.reason === "rush" || r.reason === "asks").map((r) => cards.get(r.id)).filter((c): c is RbxrubyBoardCard => Boolean(c));
  const pinned = [
    ...inQueue.filter((c) => c.priority),
    ...extraRows.filter((r) => r.priorityAt).map((r) => cards.get(r.id)!),
  ];
  const rest = inQueue.filter((c) => !c.priority);
  const okCards = inQueue.filter((c) => c.plan.kind === "ok");
  const goodCards = okCards.filter((c) => c.plan.kind === "ok" && c.plan.good);
  const usdOf = (c: RbxrubyBoardCard) => (c.plan.kind === "ok" ? c.plan.usd : 0);
  const fireIds: string[] = [];
  for (const c of [...hot.filter((h) => h.plan.kind === "ok"), ...goodCards]) if (!fireIds.includes(c.id)) fireIds.push(c.id);

  const noms = RBXRUBY_NOMINALS.map((amount) => {
    const pass = expectedPassPrice(amount);
    const best = stock.find((r) => r.rate <= ceiling + 1e-9 && r.maxInstantOrder >= pass);
    const alt = stock.find((r) => r.rate > ceiling + 1e-9 && r.maxInstantOrder >= pass);
    return {
      amount, pass, rate: best?.rate ?? null, usd: best ? round2((pass / 1000) * best.rate) : null, alt: alt?.rate ?? null,
      queue: inQueue.filter((c) => c.amount === amount && c.plan.kind !== "manual").length,
    };
  });

  // 💰 Деньги — как в тике: по порядку, дорогой пропускаем, остаток — следующим.
  const balance = meta.snapshot?.balance ?? null;
  const dayLeft = Math.max(0, round2(cfg.dailyUsd - (await spentUsd24h().catch(() => 0))));
  const money = Math.max(0, Math.min(balance ?? 0, dayLeft));
  const fund = fundByPriority(okCards.map((c) => ({ id: c.id, code: c.code, amount: c.amount, lane: c.lane, reserve: rbxrubyReserveUsd(c.pass, maxRate()) })), money);
  for (const c of okCards) if (c.plan.kind === "ok" && !fund.funded.has(c.id)) c.plan.funded = false;
  const left = fund.left;
  const funded = fund.covers;
  const shortList = fund.short;
  const important = shortList.find((x) => x.lane !== "queue");
  const budget: RbxrubyBoard["budget"] = {
    balance, dayLeft, money: round2(money), limitBy: (balance ?? 0) <= dayLeft ? "balance" : "day",
    covers: { count: funded.count, robux: funded.robux, usd: round2(funded.usd) },
    leftover: round2(left),
    short: shortList.slice(0, 12),
    needAll: round2(Math.max(0, shortList.reduce((sum, x) => sum + x.reserve, 0) - left)),
    nextImportant: important ? { code: important.code, amount: important.amount, lack: round2(Math.max(0, important.reserve - left)) } : null,
  };

  const bySeller = new Map<string, { n: number; robux: number; usd: number }>();
  let caughtToday = 0;
  for (const e of dayEvents) {
    const p = e.payload as { status?: string; buyerRobloxUsername?: string; robuxAmount?: number; price?: number; actor?: string };
    if (e.type === RBXRUBY_SUBMIT) { if (p.actor === "catcher") caughtToday++; continue; }
    if (p.status !== "Completed" || !p.buyerRobloxUsername) continue;
    const v = bySeller.get(p.buyerRobloxUsername) ?? { n: 0, robux: 0, usd: 0 };
    v.n++; v.robux += Number(p.robuxAmount) || 0; v.usd += Number(p.price) || 0;
    bySeller.set(p.buyerRobloxUsername, v);
  }

  const data: RbxrubyBoard = {
    at: new Date().toISOString(),
    rate: ceiling, goodRate: RBXRUBY_GOOD_RATE, catchBelow: RBXRUBY_CATCH_BELOW, catcher: catcherOn(), savingsBase: SAVINGS_BASE,
    hot, pinned,
    queue: rest.filter((c) => c.plan.kind === "ok"),
    waiting: rest.filter((c) => c.plan.kind === "wait"),
    manual: rest.filter((c) => c.plan.kind === "manual"),
    good: {
      best: goodCards.length ? Math.min(...goodCards.map((c) => (c.plan.kind === "ok" ? c.plan.rate : 99))) : null,
      count: goodCards.length,
      usd: round2(goodCards.reduce((s, c) => s + usdOf(c), 0)),
      saved: round2(goodCards.reduce((s, c) => s + (c.plan.kind === "ok" ? Math.max(0, (c.pass / 1000) * (SAVINGS_BASE - c.plan.rate)) : 0), 0)),
      ids: goodCards.map((c) => c.id),
    },
    fire: { count: fireIds.length, usd: round2(fireIds.reduce((s, id) => s + usdOf(cards.get(id)!), 0)), ids: fireIds },
    ready: { count: okCards.length, robux: okCards.reduce((s, c) => s + c.amount, 0), usd: round2(okCards.reduce((s, c) => s + usdOf(c), 0)) },
    noms,
    sellers: [...bySeller].map(([name, v]) => ({ name, n: v.n, robux: v.robux, usd: round2(v.usd), rate: v.robux > 0 ? Math.round((v.usd / v.robux) * 1000 * 100) / 100 : null }))
      .sort((a, b) => b.n - a.n || b.robux - a.robux).slice(0, 8),
    caughtToday,
    budget,
  };
  boardCache = { at: Date.now(), data };
  return data;
}

/** Сбросить кэш раздела после действия — следующий запрос посчитает заново. */
export function invalidateRbxrubyBoard(): void {
  boardCache = null;
  // Разделение не обнуляем, а старим: лента «К выкупу» отдаст прошлое сразу и пересчитает в фоне.
  if (splitCache) splitCache.at = 0;
}

/* ── ✋/🤖 «К выкупу»: RBXRUBY сам или только руками (30.11.2026) ─────────────
   Правило — `rbxrubySplitOf` (rbxruby-view.ts) поверх плана раздела «Автовыкуп»:
   уйдёт / ждёт продавца или денег (меньше `RBXRUBY_MANUAL_AFTER_H` от добавления
   геймпасса) / уже у RBXRUBY — его; остальное (правила, проверка пасса, пометки,
   «не отдавать», бронь админа, долго нет продавца) — людям. Автовыкуп не «Выкупает»
   (пауза, пробный, рубильник) — всё людям. Кэш 20 с: лента «К выкупу» опрашивает часто. */

export const RBXRUBY_MANUAL_AFTER_H = num("RBXRUBY_MANUAL_AFTER_H", 24);

export type RbxrubySplit = {
  on: boolean;
  at: string;
  afterH: number;
  /** id → почему его выкупит RBXRUBY («уйдёт по 2.9», «ждёт продавца»). */
  auto: Record<string, string>;
  /** id → почему только руками (если известно). */
  manual: Record<string, string>;
  /** ✨ Уйдут прямо сейчас под баланс — мерцают в ленте. */
  now: Record<string, true>;
};

let splitCache: { at: number; data: RbxrubySplit } | null = null;
let splitRefresh: Promise<RbxrubySplit> | null = null;

/**
 * Свежее 20 с — сразу; старше — тоже сразу (если не старше 5 мин), а пересчёт идёт в
 * фоне: лента «К выкупу» не ждёт расчёта раздела. Ждёт только самый первый запрос.
 */
export async function rbxrubySplit(): Promise<RbxrubySplit> {
  const age = splitCache ? Date.now() - splitCache.at : Infinity;
  if (splitCache && age < 20_000) return splitCache.data;
  if (!splitRefresh) splitRefresh = computeSplit().finally(() => { splitRefresh = null; });
  // `data.at` — когда реально посчитано (`cache.at` после действия обнуляется, чтобы пересчитать).
  if (splitCache && Date.now() - new Date(splitCache.data.at).getTime() < 5 * 60_000) {
    splitRefresh.catch(() => {});
    return splitCache.data;
  }
  return splitRefresh;
}

async function computeSplit(): Promise<RbxrubySplit> {
  await loadRbxrubySettings().catch(() => {});
  const mode = await rbxrubyMode();
  const on = Boolean(rbxrubyKey()) && mode === "on" && process.env.RBXRUBY_MODE?.trim().toLowerCase() !== "off";
  const data: RbxrubySplit = { on, at: new Date().toISOString(), afterH: RBXRUBY_MANUAL_AFTER_H, auto: {}, manual: {}, now: {} };
  if (on) {
    const board = await rbxrubyBoard();
    for (const c of [...board.pinned, ...board.hot, ...board.queue, ...board.waiting, ...board.manual]) {
      if (c.id in data.auto || c.id in data.manual) continue;
      const v = rbxrubySplitOf(c, RBXRUBY_MANUAL_AFTER_H);
      (v.auto ? data.auto : data.manual)[c.id] = v.label;
      if (v.now) data.now[c.id] = true;
    }
    // Уже у площадки (IN_PROGRESS, ищет продавца) — его заказ, даже если строки нет в разделе.
    const inFlight = await prisma.wbOrder.findMany({ where: { isTest: false, status: "IN_PROGRESS" }, select: { id: true }, take: 300 });
    const states = inFlight.length ? await rbxrubyStates(inFlight.map((o) => o.id)).catch(() => ({} as Record<string, RbxrubyOrderState>)) : {};
    for (const [id, st] of Object.entries(states)) {
      if (st.state !== "open") continue;
      data.auto[id] = "у RBXRUBY — ищет продавца";
      delete data.manual[id];
    }
  }
  splitCache = { at: Date.now(), data };
  return data;
}

/**
 * ⚡ Порядок поднятых (29.11.2026): «Первым» в разделе = «Поднять» (`priorityAt`),
 * а среди поднятых первым идёт поднятый последним. Новый порядок — заново
 * расставленные метки: первый в списке получает самую свежую. Трогаем только
 * то, что уже поднято и стоит в очереди.
 */
export async function reorderRaised(orderIds: string[]): Promise<number> {
  const ids = [...new Set(orderIds.map(String))].slice(0, 50);
  const base = Date.now();
  let n = 0;
  for (const [i, id] of ids.entries()) {
    const r = await prisma.wbOrder.updateMany({
      where: { id, priorityAt: { not: null }, heldAt: null, status: { in: ["PENDING", "IN_PROGRESS", "ERROR", "AWAITING_GAMEPASS"] } },
      data: { priorityAt: new Date(base - i * 1000) },
    });
    n += r.count;
  }
  invalidateRbxrubyBoard();
  return n;
}

/** «Отменить у RBXRUBY»: площадка позволяет Pending, Queued и Error. */
export async function cancelAtRbxruby(orderId: string, by: string, opts: { exclude?: boolean } = {}): Promise<{ ok: boolean; message: string }> {
  // Заморозка отменяет без «не отдавать»: после разморозки заказ снова уйдёт сам (повтор попыток).
  const exclude = opts.exclude ?? true;
  const sub = await prisma.orderEvent.findFirst({ where: { orderId, type: RBXRUBY_SUBMIT }, orderBy: { createdAt: "desc" }, select: { payload: true } });
  const extId = (sub?.payload as { extId?: string } | undefined)?.extId;
  if (!extId) return { ok: false, message: "заказ не отправлялся в RBXRUBY" };
  try {
    const info = await rbxrubyCancel(extId);
    if (!await releaseReservation(orderId, extId, { ...info, status: "Cancelled", error: { message: `отменил ${by}` } }, "RBXRUBY отменён вручную", `admin:${by}`))
      return { ok: false, message: "Результат уже обработан, обновите заказ" };
    if (exclude) await setRbxrubyExcluded(orderId, true, by);
    await addNote(orderId, exclude ? `RBXRUBY: отменён вручную (${by}), автоматом больше не пойдёт` : `RBXRUBY: отменён (${by}) — после разморозки уйдёт снова сам`);
    return { ok: true, message: "отменён, резерв вернулся" };
  } catch (e) {
    const msg = e instanceof RbxrubyError ? e.message : String(e);
    return { ok: false, message: e instanceof RbxrubyError && e.status === 422 ? `RBXRUBY уже выкупает заказ — отменить нельзя (${msg})` : msg };
  }
}
