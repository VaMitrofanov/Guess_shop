import "server-only";

import { prisma } from "@/lib/prisma";
import { openFlags } from "../../bots/shared/order-flags";
import { assertOrderBuyable } from "@/lib/order-hold";
import { auditReasonKey } from "@/lib/rbxruby-view";
import { loadFirstInLine } from "@/lib/first-in-line";
import { bridgeConfigured, bridgeGamepassById, bridgeSearchGamepasses } from "@/lib/roblox-bridge";
import { getGamepassDetails, getRobloxUserById, getUniverseGamepasses, getUserGames } from "@/lib/roblox";
import { buildOrderProfitSnapshot } from "@/lib/order-profit";
import { recordOrderStatusChange } from "@/lib/order-status-event";
import { notifyOrderCompleted } from "@/lib/twa-notify";
import { recordCompletedNotice } from "@/lib/notice-delivery";
import { sendTelegramMessage } from "@/lib/telegram";
import { adminTargets, type AdminTopic } from "../../bots/shared/admin-route";
import { formatAdminNotice, orderRef } from "../../bots/shared/notify-format";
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

/**
 * Автовыкуп через RBXRUBY (28.11.2026).
 *
 * Режим — env `RBXRUBY_MODE`:
 *   off (по умолчанию) — ничего не делает;
 *   dry — только чтение: баланс, сток, проверка пасса у площадки; пишет в лог,
 *         что ОТПРАВИЛ БЫ. Ни одного заказа не создаёт;
 *   on  — создаёт заказы.
 *
 * Тик раз в минуту приходит от TG-бота (`/api/internal/rbxruby/tick`), плюс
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

export const RBXRUBY_EXCLUDE = "RBXRUBY_EXCLUDE";
/**
 * 🖐 Ручная бронь (29.11.2026): админ скопировал ID пасса или жмёт выкуп с аккаунта —
 * 10 минут RBXRUBY этот заказ не берёт. До этого заказ оставался в «К выкупу»,
 * пока человек покупал руками, и тик мог отдать его RBXRUBY — пасс купили бы дважды.
 */
export const MANUAL_BUY_LOCK = "MANUAL_BUY_LOCK";
export const MANUAL_LOCK_MS = 10 * 60_000;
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
  settings?: RbxrubySettings;
};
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
  };
}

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
/** Потолок робуксов (цена пассов) за сутки — страховка от разгона. */
const dailyRobuxCap = () => num("RBXRUBY_DAILY_ROBUX", 30_000);

const expectedPassPrice = (amount: number) => Math.ceil(amount / 0.7);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function alert(topic: AdminTopic, html: string): Promise<void> {
  const token = process.env.TG_TOKEN;
  if (!token) return;
  const targets = await adminTargets(topic, { loud: topic === "action" });
  await Promise.allSettled(targets.map((t) => sendTelegramMessage(token, t.chatId, html, t.extra)));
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

async function loadCandidates(limit: number, opts: { all?: boolean } = {}): Promise<Array<Candidate & { lane: string }>> {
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
      select: { id: true, wbCode: true, amount: true, gamepassId: true, status: true, createdAt: true, flags: true, _count: { select: { splitGamepasses: true } } },
    }),
    loadFirstInLine().catch(() => null),
  ]);
  const rank = new Map<string, { i: number; lane: string }>();
  first?.rows.forEach((r, i) => rank.set(r.id, { i, lane: r.reason }));
  const ageCut = Date.now() - cfg.minAgeHours * 3600_000;
  const ordered = rows
    .filter((r) => opts.all || cfg.nominals.length === 0 || cfg.nominals.includes(r.amount))
    .filter((r) => opts.all || cfg.minAgeHours === 0 || r.createdAt.getTime() <= ageCut)
    .filter((r) => opts.all || (cfg.lanes as string[]).includes(rank.get(r.id)?.lane ?? "queue"))
    .map((r, idx) => ({ r, idx, i: rank.get(r.id)?.i ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.i - b.i || a.idx - b.idx);
  const plain = ordered.filter(({ r }) => r._count.splitGamepasses === 0).map(({ r }) => r.id);
  const evs = plain.length
    ? await prisma.orderEvent.findMany({ where: { orderId: { in: plain }, type: { in: [RBXRUBY_SUBMIT, RBXRUBY_RESULT] } }, select: { orderId: true, type: true, payload: true, createdAt: true } })
    : [];
  const evBy = new Map<string, RbxEv[]>();
  for (const e of evs) evBy.set(e.orderId, [...(evBy.get(e.orderId) ?? []), e]);
  const out: Array<Candidate & { lane: string }> = [];
  for (const { r } of ordered) {
    if (out.length >= limit) break;
    const lane = rank.get(r.id)?.lane ?? "queue";
    const blockedWhy = rbxrubyBlockingFlag(r);
    if (r._count.splitGamepasses > 0) {
      const part = await nextSplitPart(r.id);
      if (part) out.push({ id: r.id, wbCode: r.wbCode, amount: part.amount, gamepassId: part.gamepassId, status: String(r.status), lane, part: { id: part.id, position: part.position, count: part.count }, attempt: part.attempt, ...(blockedWhy ? { blockedWhy } : {}) });
    } else if (r.gamepassId) {
      const d = retryDecision(evBy.get(r.id) ?? [], null);
      if (d.ok) out.push({ id: r.id, wbCode: r.wbCode, amount: r.amount, gamepassId: r.gamepassId, status: String(r.status), lane, attempt: d.attempt, ...(blockedWhy ? { blockedWhy } : {}) });
    }
  }
  return out;
}

type PassCheck =
  | { ok: true; placeId: number; owner: string; passPrice: number }
  | { ok: false; reason: string };

/** Пасс живой, на продаже, цена = номиналу, и площадка видит его у владельца. */
/** Корневой плейс вселенной (игры) — публичный эндпоинт Roblox, отвечает и по скрытым. */
async function rootPlaceOf(universeId: string): Promise<number | null> {
  try {
    const res = await fetch(`https://games.roblox.com/v1/games?universeIds=${encodeURIComponent(universeId)}`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) return null;
    const d = (await res.json()) as { data?: Array<{ rootPlaceId?: number }> };
    return d.data?.[0]?.rootPlaceId ?? null;
  } catch {
    return null;
  }
}

/** Плейс, на котором висит пасс: по ключу (аудит) → мостом по нику → публичные игры владельца. */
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
  const games = await getUserGames(owner).catch(() => []);
  for (const g of games.slice(0, 10)) {
    const passes = await getUniverseGamepasses(g.universeId).catch(() => []);
    if (passes.some((p: { id: number | string }) => String(p.id) === gamepassId) && g.rootPlaceId) return Number(g.rootPlaceId);
  }
  return null;
}

/** На сколько R$ пасс может быть дороже нужного (переплата покупателю, не недодача). */
const PASS_PRICE_OVER = 2;

async function checkPass(c: Candidate): Promise<PassCheck> {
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
  if (!owner) return { ok: false, reason: "Roblox не отдал ник владельца пасса — выкупить руками" };
  // Плейс: мост по id пасса → поиск пассов по нику (мост) → публичные игры владельца.
  if (!placeId) placeId = await findPassPlace(owner, c.gamepassId);
  if (!placeId) return { ok: false, reason: "игра покупателя скрыта — RBXRUBY не видит пасс, выкупить руками" };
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
  if (!rbxrubyKey()) return report;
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
      for (const c of await loadCandidates(Math.max(60, maxPerTick() * 30))) {
        if (report.submitted.length + report.wouldSubmit.length >= maxPerTick()) break;
        const miss = passMiss.get(c.gamepassId);
        if (!c.blockedWhy && !(miss && Date.now() - miss.at < MISS_TTL_MS)) {
          if (fresh >= Math.max(MAX_FRESH_CHECKS, maxPerTick() * 2)) break;
          fresh += 1;
        }
        const prep = await prepare(c, usable, money);
        if (!prep.ok) {
          report.skipped.push({ code: c.wbCode, reason: prep.reason });
          if (prep.stop) break;
          continue;
        }
        if (spentRobux + prep.pass.passPrice > dailyRobuxCap()) { report.skipped.push({ code: c.wbCode, reason: "дневной потолок R$" }); break; }
        if (spentUsd + prep.reserve > cfg.dailyUsd) { report.skipped.push({ code: c.wbCode, reason: `лимит $${cfg.dailyUsd} в сутки` }); break; }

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
    }
  } catch (e) {
    report.error = `${report.error ? report.error + "; " : ""}submit: ${e instanceof Error ? e.message : e}`;
  }
  const { mode: _m, ...rest } = report;
  void _m;
  const now = new Date().toISOString();
  const extra = report.balance != null ? await stockHistoryPatch(lastStock, now).catch(() => ({})) : {};
  await writeMeta({ snapshot: { at: now, balance: report.balance ?? null, stock: lastStock, report: rest }, ...extra }).catch(() => {});
  void runRbxrubyAudit().catch(() => null); // раз в 30 мин, в фоне — тик не ждёт
  return report;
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

  const patch: Partial<CursorMeta> = { history };
  const prevMax = meta.snapshot ? Math.max(0, ...usableStock(meta.snapshot.stock).map((r) => r.maxInstantOrder)) : 0;
  const lastAlert = meta.sellerAlert ? new Date(meta.sellerAlert.at).getTime() : 0;
  // Порог — самый маленький пасс, который ждёт продавца (прямой на 200 R$ = пасс 286),
  // а не всегда 715: иначе про мелкие заказы пуш не приходил никогда (29.11.2026).
  const need = Math.min(MIN_USEFUL_PASS, waitingForSeller(meta.snapshot?.report?.skipped).minPass ?? MIN_USEFUL_PASS);
  if (point.maxInstant >= need && prevMax < need && Date.now() - lastAlert > 3600_000) {
    const best = usable.filter((r) => r.maxInstantOrder >= need).sort((a, b) => a.rate - b.rate)[0];
    const mode = await rbxrubyMode();
    await alert("buyout", formatAdminNotice({
      marker: "action", zone: "ВЫКУП", title: "RBXRUBY: появился продавец",
      lines: [
        `Один продавец до <b>${num0(point.maxInstant)} R$</b>${best ? ` по курсу <b>${best.rate}</b>` : ""} · всего ≤${maxRate()}: ${num0(point.usable)} R$`,
        mode === "on" ? "Автовыкуп включён — заказы уйдут сами." : `Автовыкуп: ${mode === "dry" ? "тест" : "пауза"} — включите в плашке RBXRUBY.`,
      ],
      next: null,
    })).catch(() => {});
    patch.sellerAlert = { at: now, maxInstant: point.maxInstant };
  }
  /* ⛔ Продавец есть, а автовыкуп стоит (29.11.2026): 12:14–13:40 UTC продавец брал до
     10 000 R$, а тик молчал — упёрся в суточный лимит $50, и заметили это только
     потому, что владелец начал отправлять руками. Теперь — пуш, раз в час. */
  const stop = stopReasonOf(meta.snapshot?.report?.skipped);
  const lastStop = meta.stopAlert ? new Date(meta.stopAlert.at).getTime() : 0;
  if (stop && point.maxInstant >= need && Date.now() - lastStop > 3600_000) {
    await alert("buyout", formatAdminNotice({
      marker: "urgent", zone: "ВЫКУП", title: "RBXRUBY стоит, хотя продавец есть",
      lines: [
        `Причина: <b>${esc(stop)}</b>`,
        `Продавец до <b>${num0(point.maxInstant)} R$</b> · всего ≤${maxRate()}: ${num0(point.usable)} R$`,
        /лимит/.test(stop) ? "Поднимите «Тратить в сутки до, $» в пульте RBXRUBY." : "Пополните баланс RBXRUBY.",
      ],
      next: null,
    })).catch(() => {});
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
async function prepare(c: Candidate, usable: Stock, money: number): Promise<Prepared> {
  if (c.blockedWhy) return { ok: false, reason: c.blockedWhy };
  // Пасс, у которого недавно не нашли плейс/ник, не проверяем заново каждую минуту:
  // эти проверки ходят в Roblox десятки секунд и задерживали весь проход.
  const miss = passMiss.get(c.gamepassId);
  if (miss && Date.now() - miss.at < MISS_TTL_MS) return { ok: false, reason: miss.reason };
  const guard = await assertOrderBuyable(prisma, c.id);
  if (guard.held) return { ok: false, reason: guard.reason };
  const pass = await checkPass(c);
  if (!pass.ok) {
    if (/скрыта|ник владельца|не видит пасс/.test(pass.reason)) passMiss.set(c.gamepassId, { at: Date.now(), reason: pass.reason });
    return { ok: false, reason: pass.reason };
  }
  // Пасс покупает ОДИН продавец ≤ нашего курса. Берём ёмкость из `usable` и списываем её:
  // второй пасс в том же проходе не уйдёт, если тот же продавец его уже не потянет —
  // иначе RBXRUBY отдаст его продавцу дороже (до курса из кабинета).
  const row = usable.filter((r) => r.maxInstantOrder >= pass.passPrice).sort((a, b) => a.rate - b.rate)[0];
  if (!row) {
    const instant = Math.max(0, ...usable.map((r) => r.maxInstantOrder));
    return { ok: false, reason: `нет продавца ≤ ${maxRate()} на ${pass.passPrice} R$ (макс. ${instant})` };
  }
  const reserve = rbxrubyReserveUsd(pass.passPrice, maxRate());
  if (reserve > money) return { ok: false, reason: `баланс $${money} < $${reserve}`, stop: true };
  row.maxInstantOrder -= pass.passPrice;
  row.totalRobuxAmount -= pass.passPrice;
  return { ok: true, pass, reserve };
}

const MISS_TTL_MS = 30 * 60_000; // 29.11: покупатель открыл игру — подхватываем быстро
const MAX_FRESH_CHECKS = 8;
const passMiss = new Map<string, { at: number; reason: string }>();

async function submit(c: Candidate, pass: Extract<PassCheck, { ok: true }>, actor: string, attempt = 1): Promise<boolean> {
  // У части разбитого заказа свой id: rb-<код>-p<номер части>.
  const extId = c.part ? rbxrubyOrderId(`${c.wbCode}-p${c.part.position + 1}`, attempt) : rbxrubyOrderId(c.wbCode, attempt);
  // Админ взял заказ руками между выборкой и отправкой — бронь побеждает (до записи
  // SUBMIT: иначе отменённая попытка навсегда выкинула бы заказ из автовыкупа).
  const locked = await prisma.orderEvent.findFirst({
    where: { orderId: c.id, type: MANUAL_BUY_LOCK, createdAt: { gte: new Date(Date.now() - MANUAL_LOCK_MS) } },
    select: { id: true },
  });
  if (locked) return false;
  // Сначала событие (уникальный ключ) — второй тик в гонке не отправит дубль.
  try {
    await prisma.orderEvent.create({
      data: {
        orderId: c.id, type: RBXRUBY_SUBMIT, idempotencyKey: `rbxruby:submit:${extId}`,
        payload: {
          extId, passPrice: pass.passPrice, placeId: pass.placeId, owner: pass.owner, gamepassId: c.gamepassId, actor, at: new Date().toISOString(),
          ...(c.part ? { partId: c.part.id, partPosition: c.part.position, partCount: c.part.count, partAmount: c.amount } : {}),
        },
      },
    });
  } catch {
    return false;
  }
  // Заказ выходит из «PENDING», чтобы человек не выкупил его параллельно руками.
  const moved = await prisma.wbOrder.updateMany({
    where: { id: c.id, status: "PENDING", heldAt: null },
    data: { status: "IN_PROGRESS", takenAt: new Date() },
  });
  if (moved.count === 0) {
    await recordResult(c.id, extId, { status: "Cancelled", error: { message: "заказ сменил статус до отправки" } });
    return false;
  }
  try {
    const created = await rbxrubyCreateGamepassOrder({
      orderId: extId, robloxUsername: pass.owner, robuxAmount: pass.passPrice,
      placeId: pass.placeId, gamepassId: Number(c.gamepassId),
    });
    await recordOrderStatusChange({ orderId: c.id, from: "PENDING", to: "IN_PROGRESS", actor: "worker:rbxruby", extra: { extId, status: created.status } });
    await addNote(c.id, `отправлен в RBXRUBY (${created.status}), ${pass.passPrice} R$${c.part ? ` — часть ${c.part.position + 1}/${c.part.count}` : ""}`);
    return true;
  } catch (e) {
    const msg = e instanceof RbxrubyError ? `${e.status} ${e.message}` : String(e);
    // 409 ORDER_ALREADY_EXISTS — заказ у площадки есть, доведёт синк.
    if (e instanceof RbxrubyError && e.code === "ORDER_ALREADY_EXISTS") return true;
    await recordResult(c.id, extId, { status: "Error", error: { message: msg } });
    await prisma.wbOrder.updateMany({ where: { id: c.id, status: "IN_PROGRESS" }, data: { status: "PENDING" } });
    await addNote(c.id, `RBXRUBY не принял заказ: ${msg}`);
    await alert("buyout", formatAdminNotice({
      marker: "action", zone: "ВЫКУП", title: "RBXRUBY не принял заказ",
      lines: [orderRef({ code: c.wbCode, denomination: c.amount }, []), esc(msg), "Заказ вернулся в «К выкупу»."],
      next: null,
    }));
    return false;
  }
}

async function recordResult(orderId: string, extId: string, state: Partial<RbxrubyOrder>): Promise<boolean> {
  try {
    await prisma.orderEvent.create({
      data: {
        orderId, type: RBXRUBY_RESULT, idempotencyKey: `rbxruby:result:${extId}`,
        payload: JSON.parse(JSON.stringify({ extId, ...state, at: new Date().toISOString() })),
      },
    });
    return true;
  } catch {
    return false; // итог уже записан (вебхук и тик пришли вместе)
  }
}

async function syncInFlight(): Promise<{ synced: number; completed: string[]; failed: string[] }> {
  const subs = await prisma.orderEvent.findMany({
    where: { type: RBXRUBY_SUBMIT, createdAt: { gte: new Date(Date.now() - 30 * 86400_000) } },
    select: { orderId: true, payload: true },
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
        await recordResult(s.orderId, extId, { status: "Error", error: { message: "RBXRUBY: заказ не найден" } });
        await prisma.wbOrder.updateMany({ where: { id: s.orderId, status: "IN_PROGRESS" }, data: { status: "PENDING" } });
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
      if (info.status === "Queued") {
        await rbxrubyCancel(info.orderId).catch(() => {});
        await recordResult(orderId, info.orderId, { status: "Cancelled", error: { message: `у нас заказ ${order.status}${order.heldAt ? " (заморожен)" : ""}` } });
        return "failed";
      }
    }
    return "open";
  }

  if (!(await recordResult(orderId, info.orderId, info))) return "noop";

  if (info.status === "Completed") {
    if (!["PENDING", "IN_PROGRESS", "ERROR"].includes(order.status)) {
      await alert("action", formatAdminNotice({
        marker: "urgent", zone: "ВЫКУП", title: "RBXRUBY выкупил закрытый заказ",
        lines: [orderRef({ code: order.wbCode, denomination: order.amount }, []), `У нас статус ${order.status} — проверьте, не двойной ли выкуп.`],
        next: null,
      }));
      return "completed";
    }
    let rate = Number(info.rate) > 0 ? Number(info.rate) : maxRate();
    let robuxUsed = info.robuxAmount || expectedPassPrice(order.amount);

    // Часть разбитого заказа: отмечаем часть; заказ закрываем только после последней.
    const sub = await prisma.orderEvent.findUnique({ where: { idempotencyKey: `rbxruby:submit:${info.orderId}` }, select: { payload: true } });
    const sp = (sub?.payload ?? {}) as { partId?: string; partPosition?: number; partCount?: number };
    if (sp.partId) {
      await prisma.wbOrderGamepass.update({ where: { id: sp.partId }, data: { purchasedAt: new Date(), chargedPrice: info.robuxAmount || null } }).catch(() => {});
      const parts = await prisma.wbOrderGamepass.findMany({ where: { orderId }, orderBy: { position: "asc" } });
      const next = parts.find((p) => !p.purchasedAt);
      await addNote(orderId, `RBXRUBY: часть ${(sp.partPosition ?? 0) + 1}/${sp.partCount ?? parts.length} выкуплена — $${info.price ?? "?"} по ${info.rate ?? "?"}${info.buyerRobloxUsername ? `, ${info.buyerRobloxUsername}` : ""}`);
      if (next) {
        await prisma.wbOrder.updateMany({
          where: { id: orderId, status: "IN_PROGRESS" },
          data: { status: "PENDING", gamepassUrl: `https://www.roblox.com/game-pass/${next.gamepassId}` },
        });
        await recordOrderStatusChange({ orderId, from: "IN_PROGRESS", to: "PENDING", actor: "worker:rbxruby", extra: { extId: info.orderId, part: (sp.partPosition ?? 0) + 1, next: next.position + 1 } });
        return "completed";
      }
      // Последняя часть: себестоимость — сумма частей, курс — средний по факту.
      const results = await prisma.orderEvent.findMany({ where: { orderId, type: RBXRUBY_RESULT }, select: { payload: true } });
      const usdAll = results.reduce((s, e) => s + ((e.payload as { status?: string; price?: number }).status === "Completed" ? Number((e.payload as { price?: number }).price) || 0 : 0), 0);
      robuxUsed = parts.reduce((s, p) => s + (Number(p.chargedPrice) || Math.ceil(p.amount / 0.7)), 0);
      if (robuxUsed > 0 && usdAll > 0) rate = Math.round((usdAll / robuxUsed) * 1000 * 1000) / 1000;
    }

    const settings = await prisma.globalSettings.findUnique({ where: { id: "global" } });
    const money = buildOrderProfitSnapshot(order, { purchaseRate: rate, usdToRub: settings?.usdToRub ?? null }, robuxUsed);
    await prisma.wbOrder.update({
      where: { id: orderId },
      data: {
        status: "COMPLETED", buyoutErrorCode: null, completedAt: new Date(), priorityAt: null, priorityBy: null,
        purchaserUsername: info.buyerRobloxUsername ?? ACTOR,
        ...(money ?? {}),
      },
    });
    await recordOrderStatusChange({
      orderId, from: order.status, to: "COMPLETED", actor: "worker:rbxruby",
      extra: { wbCode: order.wbCode, amount: order.amount, extId: info.orderId, usd: info.price, rate: info.rate, seller: info.buyerRobloxUsername },
    });
    await addNote(orderId, `выкуплен через RBXRUBY: $${info.price ?? "?"} по ${info.rate ?? "?"}$/1k${info.buyerRobloxUsername ? `, аккаунт ${info.buyerRobloxUsername}` : ""}`);
    const userDisplay = order.user?.username ? `@${order.user.username}` : order.user?.tgId ?? order.user?.vkId ?? "—";
    try {
      const notice = await notifyOrderCompleted(order.user, orderId, order.amount, order.isDirectOrder);
      await recordCompletedNotice({ orderId, wbCode: order.wbCode, amount: order.amount, userDisplay, robloxUsername: order.robloxUsername, completedAt: order.completedAt, result: notice });
    } catch (e) {
      console.error("[rbxruby] уведомление о выкупе упало:", e);
      await recordCompletedNotice({
        orderId, wbCode: order.wbCode, amount: order.amount, userDisplay, robloxUsername: order.robloxUsername, completedAt: order.completedAt,
        result: { delivered: false, bonusDelivered: false, kind: "thanks", channel: order.user?.tgId ? "tg" : order.user?.vkId ? "vk" : "none" },
      }).catch(() => {});
    }
    return "completed";
  }

  // Error / Cancelled: резерв освобождаем, заказ — обратно людям.
  if (info.status === "Error") await rbxrubyCancel(info.orderId).catch(() => {});
  const why = info.error?.message || info.error?.reason || info.status;
  await prisma.wbOrder.updateMany({ where: { id: orderId, status: "IN_PROGRESS" }, data: { status: "PENDING" } });
  await addNote(orderId, `RBXRUBY: ${info.status} — ${why}`);
  await alert("buyout", formatAdminNotice({
    marker: "action", zone: "ВЫКУП", title: `RBXRUBY: ${info.status === "Error" ? "ошибка" : "отменён"}`,
    lines: [orderRef({ code: order.wbCode, denomination: order.amount }, []), esc(String(why)), "Заказ вернулся в «К выкупу», автоматом повторно не пойдёт."],
    next: null,
  }));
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
  | { state: "open"; label: string; extId: string; at: string; reserve?: number }
  | { state: "done"; label: string; extId: string; at: string; usd?: number; rate?: number; seller?: string }
  | { state: "failed"; label: string; extId: string; at: string; why: string }
  | { state: "skipped"; label: string; why: string }
  | { state: "next"; label: string }
  | { state: "manual"; label: string; by?: string };

type Ev = { orderId: string; type: string; payload: unknown; createdAt: Date };

function stateFrom(events: Ev[], skipped: Map<string, string>, next: Set<string>, orderId: string): RbxrubyOrderState | null {
  const mine = events.filter((e) => e.orderId === orderId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const sub = mine.find((e) => e.type === RBXRUBY_SUBMIT);
  if (sub) {
    const p = sub.payload as { extId: string; passPrice?: number };
    const res = mine.find((e) => e.type === RBXRUBY_RESULT && (e.payload as { extId?: string }).extId === p.extId);
    if (!res) return { state: "open", label: "в RBXRUBY", extId: p.extId, at: sub.createdAt.toISOString(), reserve: p.passPrice ? rbxrubyReserveUsd(p.passPrice, maxRate()) : undefined };
    const r = res.payload as { status?: string; price?: number; rate?: number; buyerRobloxUsername?: string; error?: { message?: string; reason?: string } | null };
    if (r.status === "Completed") return { state: "done", label: "выкуплен RBXRUBY", extId: p.extId, at: res.createdAt.toISOString(), usd: r.price, rate: r.rate, seller: r.buyerRobloxUsername };
    return { state: "failed", label: `RBXRUBY: ${r.status === "Error" ? "ошибка" : "отменён"}`, extId: p.extId, at: res.createdAt.toISOString(), why: r.error?.message ?? r.error?.reason ?? String(r.status) };
  }
  const lock = mine.find((e) => e.type === MANUAL_BUY_LOCK && Date.now() - e.createdAt.getTime() < MANUAL_LOCK_MS);
  if (lock) return { state: "manual", label: "выкупает админ", by: (lock.payload as { by?: string }).by };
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
  const st = (await rbxrubyStates([orderId]).catch(() => ({} as Record<string, RbxrubyOrderState>)))[orderId];
  return st?.state === "open"
    ? "🤖 Этот заказ сейчас выкупает RBXRUBY — руками не покупайте. Дождитесь результата или нажмите «Отменить у RBXRUBY»."
    : null;
}

/**
 * Поставить ручную бронь. Если заказ уже у RBXRUBY — бронь не ставим и
 * возвращаем, почему покупать руками нельзя.
 */
export async function lockManualBuy(orderId: string, by: string): Promise<string | null> {
  const busy = await rbxrubyBusyMessage(orderId);
  if (busy) return busy;
  const at = new Date();
  await prisma.orderEvent.create({
    data: { orderId, type: MANUAL_BUY_LOCK, idempotencyKey: `manual-lock:${orderId}:${Math.floor(at.getTime() / 60_000)}`, payload: { by, at: at.toISOString() } },
  }).catch(() => undefined); // та же минута — бронь уже стоит
  return null;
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
      return { at, tone: "muted" as const, text: `Отправлен · ${p.extId} · ${price} R$ · резерв $${rbxrubyReserveUsd(price, maxRate())}${p.actor && p.actor !== "worker" ? ` · ${p.actor}` : ""}` };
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
    prisma.wbOrder.findMany({ where: { id: { in: ids } }, select: { id: true, amount: true, createdAt: true } }),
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
    const base = { id: c.id, code: c.wbCode, amount, lane: c.lane, ageH: o ? Math.round((Date.now() - o.createdAt.getTime()) / 3600_000) : 0, pass, usd: Math.round((pass / 1000) * rate * 100) / 100 };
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
          if (/скрыта|ник владельца|не видит пасс/.test(why)) passMiss.set(c.gamepassId, { at: Date.now(), reason: why });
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
  feed: Array<{ at: string; orderId: string; code: string; amount: number; ok: boolean; usd: number; rate: number | null; seller: string | null; why: string | null; ext: string | null; nick: string | null }>;
  active: Array<{ at: string; orderId: string; code: string; amount: number; pass: number }>;
  today: { robux: number; usd: number; saved: number; savingsBase: number };
  fit: { fit: number; total: number } | null;
  /** Проверка всей очереди: сколько в теории можно выкупить. */
  audit: RbxrubyAudit | null;
  /** Скрытые игры из проверки очереди: сколько, на сколько R$ и скольким покупателям уже написали. */
  hidden: { count: number; robux: number; nudged: number } | null;
  /** Всё время: с первого выкупа. */
  total: { completed: number; failed: number; usd: number; robux: number; avgRate: number | null; since: string | null };
  /** Заказы, которые ждут продавца: пасс больше, чем берёт один продавец (29.11.2026). */
  waiting: { count: number; minPass: number | null; codes: string[] };
  /** Автовыкуп стоит из-за наших ограничений (лимит $ в сутки, баланс) — показать крупно. */
  blocked: string | null;
};

/** «нет продавца ≤ 3.3 на 286 R$ (макс. 83)» из пропусков тика → кто ждёт продавца и на какой пасс. */
/** Тик остановился не из-за рынка, а из-за наших ограничений: суточный лимит $ или баланс. */
export function stopReasonOf(skipped: Array<{ code: string; reason: string }> | undefined): string | null {
  const hit = (skipped ?? []).find((s) => /^лимит \$|^баланс \$|^дневной потолок/.test(s.reason));
  return hit ? hit.reason : null;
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
      };
    });
  const active = recent
    .filter((e) => e.type === RBXRUBY_SUBMIT && !resultByExt.has(String((e.payload as { extId?: string }).extId)))
    .map((e) => ({ at: e.createdAt.toISOString(), orderId: e.order.id, code: e.order.wbCode, amount: e.order.amount, pass: Number((e.payload as { passPrice?: number }).passPrice) || 0 }));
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
    blocked: stopReasonOf(snap?.report?.skipped),
    settings,
    nextTickAt: snap?.at ? new Date(new Date(snap.at).getTime() + 60_000).toISOString() : null,
    feed,
    active,
    today: {
      robux: feed.filter((f) => new Date(f.at).getTime() >= since1).reduce((s, f) => s + f.amount, 0),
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
      return { audit, hidden: await hiddenStats(audit).catch(() => null) };
    })()),
    total: await totalStats().catch(() => ({ completed: 0, failed: 0, usd: 0, robux: 0, avgRate: null, since: null })),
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
export async function sendManyToRbxruby(orderIds: string[], by: string): Promise<{
  results: Array<{ orderId: string; code?: string; ok: boolean; message: string }>;
  error?: string;
}> {
  if (!rbxrubyKey()) return { results: [], error: "RBXRUBY не настроен" };
  if (process.env.RBXRUBY_MODE?.trim().toLowerCase() === "off") return { results: [], error: "RBXRUBY выключен рубильником" };
  await loadRbxrubySettings();
  const [balance, stock] = await Promise.all([rbxrubyBalance(), rbxrubyDetailedStock()]);
  const usable = usableStock(stock.map((r) => ({ ...r })));
  let money = balance;
  const results: Array<{ orderId: string; code?: string; ok: boolean; message: string }> = [];
  for (const id of orderIds.slice(0, 30)) {
    const r = await sendOne(id, by, usable, money);
    if (r.ok && r.reserve) money -= r.reserve;
    results.push({ orderId: id, code: r.code, ok: r.ok, message: r.message });
  }
  return { results };
}

async function sendOne(orderId: string, by: string, usable: Stock, money: number): Promise<{ ok: boolean; message: string; code?: string; reserve?: number }> {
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
  const prep = await prepare(c, usable, money);
  if (!prep.ok) return { ok: false, code: o.wbCode, message: prep.reason };
  await setRbxrubyExcluded(orderId, false, by);
  const ok = await submit(c, prep.pass, `admin:${by}`, attempt);
  return ok
    ? { ok: true, code: o.wbCode, reserve: prep.reserve, message: `отправлен, резерв ~$${prep.reserve}` }
    : { ok: false, code: o.wbCode, message: "RBXRUBY не принял — см. заметку заказа" };
}

/* ── План «что можно закрыть сейчас» для «Первым делом» (29.11.2026) ─────── */

export type RbxrubyPlanRow = { usd: number | null; rate: number | null; why: string | null; pass: number };
export type RbxrubyPlan = {
  rate: number;
  rows: Record<string, RbxrubyPlanRow>;
  can: { count: number; robux: number; usd: number };
  rates: Array<{ rate: number; robux: number; maxOne: number }>;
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
    if (miss && Date.now() - miss.at < MISS_TTL_MS) { no(/скрыта/.test(miss.reason) ? "игра скрыта — руками" : /ник/.test(miss.reason) ? "нет ника владельца — руками" : miss.reason); continue; }
    const row = caps.filter((r) => r.maxInstantOrder >= pass).sort((a, b) => a.rate - b.rate)[0];
    if (!row) { no(`нет продавца ≤ ${rate}`); continue; }
    row.maxInstantOrder -= pass;
    row.totalRobuxAmount -= pass;
    const usd = Math.round((pass / 1000) * row.rate * 100) / 100;
    rows[id] = { usd, rate: row.rate, why: partNote ? partNote.trim() : null, pass };
    can.count++;
    can.robux += o.amount;
    can.usd = Math.round((can.usd + usd) * 100) / 100;
  }
  return {
    rate,
    rows,
    can,
    rates: [...stock].sort((a, b) => a.rate - b.rate).filter((r) => r.totalRobuxAmount >= 50)
      .map((r) => ({ rate: r.rate, robux: r.totalRobuxAmount, maxOne: r.maxInstantOrder })),
  };
}

/** «Отменить у RBXRUBY»: площадка позволяет только Queued/Error. */
export async function cancelAtRbxruby(orderId: string, by: string, opts: { exclude?: boolean } = {}): Promise<{ ok: boolean; message: string }> {
  // Заморозка отменяет без «не отдавать»: после разморозки заказ снова уйдёт сам (повтор попыток).
  const exclude = opts.exclude ?? true;
  const sub = await prisma.orderEvent.findFirst({ where: { orderId, type: RBXRUBY_SUBMIT }, orderBy: { createdAt: "desc" }, select: { payload: true } });
  const extId = (sub?.payload as { extId?: string } | undefined)?.extId;
  if (!extId) return { ok: false, message: "заказ не отправлялся в RBXRUBY" };
  try {
    const info = await rbxrubyCancel(extId);
    await recordResult(orderId, extId, { ...info, status: "Cancelled", error: { message: `отменил ${by}` } });
    await prisma.wbOrder.updateMany({ where: { id: orderId, status: "IN_PROGRESS" }, data: { status: "PENDING" } });
    if (exclude) await setRbxrubyExcluded(orderId, true, by);
    await addNote(orderId, exclude ? `RBXRUBY: отменён вручную (${by}), автоматом больше не пойдёт` : `RBXRUBY: отменён (${by}) — после разморозки уйдёт снова сам`);
    return { ok: true, message: "отменён, резерв вернулся" };
  } catch (e) {
    const msg = e instanceof RbxrubyError ? e.message : String(e);
    return { ok: false, message: e instanceof RbxrubyError && e.status === 422 ? "RBXRUBY ищет продавца (Pending) — отменить пока нельзя" : msg };
  }
}
