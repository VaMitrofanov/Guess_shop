/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Отложенный ключ (27.11.2026, владелец).

   «Если нам на любом этапе скинули ключ и он рабочий — сохраняем и применяем,
   как только есть возможность». Кейс 8L3JCD5: ключ годный, но у аккаунта нет
   ни одной игры. Раньше ключ жил 15 минут в памяти бота, и после создания
   плейса человека просили прислать его ещё раз — а он к тому моменту уже
   ушёл (4 часа на планшете ребёнка, ★1, «верните деньги»).

   Теперь годный ключ, который упёрся НЕ в себя (нет игры, игра скрыта, сбой
   Roblox), ложится в `RobloxApiKey` зашифрованным с `lastResult = parked:<код>`.
   Воркер TG-бота пробует его снова на заказе этого покупателя, который ждёт
   пасс. Получилось — пасс привязан, покупателю и админам сообщение. Ключ
   перестал работать (перевыпущен, отозван) — владельцу один алерт «ключ
   устарел». Ждёт дольше 30 дней — тоже алерт.

   Проходов два (25.12.2026):
   • `runParkedKeySweep`, раз в час — все отложенные ключи, пробуем создать.
     Чем дольше ключ лежит негодным, тем реже (`parkedPause`, 27.12.2026):
     сутки — раз в час, до трёх дней — раз в 6 часов, дальше — раз в сутки;
   • `runFreshKeyWatch`, раз в минуту — ключи, которым не хватило прав за
     последние сутки. Права правят тому же ключу, поэтому спрашиваем у Roblox
     только список прав: на месте оба — создаём сразу, поправили не то — один
     раз говорим, чего ещё не хватает. Бот обещает это в отказе: «или просто
     подождите пару минут: увидим сами и напишем». Через час после отказа —
     раз в 5 минут: человек уже ушёл.

   Ключ не логируется и не попадает ни в одно сообщение.
   ───────────────────────────────────────────────────────────────────────── */

import type { NoticeArgs } from "./admin-notice";
import { createPassesByKey, recordAutocreateTrace } from "./gamepass-autocreate";
import { createTargetsFor } from "./gamepass-plan";
import { passUrl, putPassesOnOrder } from "./flows/order-passes";
import { withKeyClaim } from "./key-claim";
import { factsOf, introspectApiKey, keyScopeList } from "./key-introspect";
import { keyExpiredNotice, keyPartialNotice, keyStaleNotice } from "./key-notices";
import { keyComplete } from "./key-scopes";
import { keyFixText } from "./key-steps";
import { keyResultData, rememberRobloxApiKey } from "./roblox-api-key-store";
import { decryptWbSecret, wbSecretHmac } from "./wb-delivery-crypto";
import { keyStillWaitsScreen, passCreatedScreen } from "./client-notices";
import { heldOrderScreen } from "./flows/gamepass-answers";
import { heldOrderBuyerHtml, isOrderHeld } from "./held-order-notice";
import { plainText } from "./screen-look";
import type { BuyerMessage } from "./wb-chat-key";
import { CODE_VIAS } from "./order-contacts";
import { isMoneyBackHold } from "./order-hold";
import { exactCode } from "./search-keys";

/** Строка в заметку заказа (как `appendOrderAudit` веба: свежие строки внизу). */
function appendNote(note: string | null | undefined, line: string): string {
  const current = note?.trim() ?? "";
  const combined = current ? `${current}\n${line}` : line;
  return combined.length <= 2000 ? combined : combined.slice(combined.length - 2000);
}

export const PARKED_PREFIX = "parked:";
export const STALE_PREFIX = "stale:";
export const PARKED_GAVE_UP = "parked_expired";
const HOUR_MS = 60 * 60 * 1000;
export const PARKED_MAX_AGE_MS = 30 * 24 * HOUR_MS;

/** Через сколько пробовать отложенный ключ снова. Прислали ключ заново — счёт с начала. */
export function parkedPause(ageMs: number): number {
  if (ageMs < 24 * HOUR_MS) return HOUR_MS;
  return ageMs < 72 * HOUR_MS ? 6 * HOUR_MS : 24 * HOUR_MS;
}
/** Проход идёт раз в час и на минуты плавает: ключ, которому «пора через 5 минут», берём сейчас. */
const PAUSE_SLACK_MS = 5 * 60_000;

/**
 * Отказы, после которых ключ ждать бессмысленно: Roblox его не знает, он
 * выключен или выпущен на другом аккаунте.
 *
 * 12.12.2026: «не те права» (`bad_scope`, `bad_scope_write`,
 * `scope_wrong_universe`) сюда больше НЕ входят. Права добавляют тому же ключу,
 * и кнопка «✅ Право добавил» должна повторить именно ЭТОТ ключ, а не прошлый.
 * Раньше такой ключ не сохранялся, и кнопка повторяла старый: клиент слышал
 * «ключ не принят» про ключ, который сам уже удалил.
 */
const KEY_FAULTS = new Set(["bad_key", "key_disabled", "key_other_account", "not_authorized"]);

/** Ключ годный, а мешает что-то другое — его стоит сохранить и повторить. */
export function keyWorthParking(error: string | null | undefined): boolean {
  if (!error) return false;
  if (KEY_FAULTS.has(error)) return false;
  // Ник не найден — неизвестно, чей это ключ; без ника применять некуда.
  return error !== "nick_not_found";
}

export function isKeyFault(error: string | null | undefined): boolean {
  return Boolean(error && KEY_FAULTS.has(error));
}


type Db = any;

/**
 * Отложить годный ключ. Покупатель — по Telegram/VK id или по `userId`, заказ —
 * по коду. Никогда не бросает: это удобство, а не часть заказа.
 */
export async function parkRobloxKey(
  db: Db,
  input: {
    key: string;
    nick: string;
    error: string | null | undefined;
    tgId?: string | number | null;
    vkId?: string | number | null;
    userId?: string | null;
    wbCode?: string | null;
    /**
     * Права ключа по introspect (`keyScopes` исхода). Без них у отложенного ключа
     * в базе пустой список, и «чего не хватает» видно только ручной проверкой
     * (14.12.2026, AYCJDZJ: ключ ждал universe → write, а в базе — `{}`).
     */
    scopes?: string[] | null;
  },
): Promise<boolean> {
  try {
    if (!keyWorthParking(input.error) || !input.nick?.trim()) return false;
    let userId = input.userId ?? null;
    if (!userId && (input.tgId || input.vkId)) {
      const user = await db.user.findFirst({
        where: input.tgId ? { tgId: String(input.tgId) } : { vkId: String(input.vkId) },
        select: { id: true },
      });
      userId = user?.id ?? null;
    }
    const order = input.wbCode
      ? await db.wbOrder.findFirst({
          where: { wbCode: exactCode(input.wbCode) },
          select: { id: true, userId: true },
        })
      : null;
    userId = userId ?? order?.userId ?? null;
    if (!userId) return false;
    const saved = await rememberRobloxApiKey(db, {
      key: input.key,
      robloxUsername: input.nick,
      userId,
      orderId: order?.id ?? null,
      result: `${PARKED_PREFIX}${input.error}`,
      createdPasses: 0,
      ...(Array.isArray(input.scopes) ? { scopes: input.scopes } : {}),
    });
    if (saved === "skipped") return false;
    // Новый ключ главнее прошлых (12.12.2026): прежние отложенные ключи того же
    // покупателя и ника больше не повторяем — ни воркером, ни кнопкой.
    await retireOlderParkedKeys(db, { key: input.key, nick: input.nick, userId });
    return true;
  } catch (err) {
    console.warn("[parked-key] не отложен:", err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * Причина ожидания: ключ от другого аккаунта, чем ник заказа. Лежит под ником
 * СВОЕГО владельца — сменят ник заказа на него, и ключ применится сам.
 */
export const OTHER_ACCOUNT_PARK_REASON = "other_account";

/**
 * Чей аккаунт у заказа: его ник, иначе владелец, зашитый в самом ключе. Догадка
 * (`probableNick`) и ник профиля — последними: ключ точнее.
 */
export async function nickForKey(
  order: { robloxUsername?: string | null; probableNick?: string | null; user?: { robloxUsername?: string | null } | null },
  key: string,
  ownerOf: (key: string) => Promise<string | null>,
): Promise<string> {
  const given = order.robloxUsername?.trim();
  if (given) return given;
  const owner = await ownerOf(key).catch(() => null);
  return owner?.trim() || (order.probableNick ?? order.user?.robloxUsername ?? "").trim();
}

/** Метка ключа, вместо которого покупатель прислал новый. */
export const REPLACED_RESULT = "replaced";

async function retireOlderParkedKeys(db: Db, input: { key: string; nick: string; userId: string }): Promise<void> {
  try {
    await db.robloxApiKey.updateMany({
      where: {
        userId: input.userId,
        robloxUsername: input.nick.trim().toLowerCase(),
        keyHmac: { not: wbSecretHmac(input.key.trim(), "roblox-api-key") },
        lastResult: { startsWith: PARKED_PREFIX },
      },
      data: keyResultData(REPLACED_RESULT),
    });
  } catch (err) {
    console.warn("[parked-key] прежние ключи не сняты:", err instanceof Error ? err.message : err);
  }
}

/** Заказ, которому можно отдать отложенный ключ. */
export function orderTakesParkedKey(order: {
  status: string;
  gamepassUrl?: string | null;
  isDirectOrder?: boolean | null;
  paidAt?: Date | string | null;
  heldBy?: string | null;
  heldReason?: string | null;
}): boolean {
  if (!["AWAITING_GAMEPASS", "REJECTED"].includes(order.status)) return false;
  if (order.gamepassUrl) return false;
  if (order.isDirectOrder && !order.paidAt) return false;
  // Деньги ушли покупателю: выкупа не будет, пасс не нужен.
  return !isMoneyBackHold(order);
}

export interface ParkedSweepDeps {
  /** Сообщение покупателю. `wbCode` — для запасного канала, чата WB. */
  sendBuyer: (user: { tgId: string | null; vkId: string | null }, message: BuyerMessage, wbCode: string) => Promise<void>;
  /** Увед админам (`sendAdminNotice`). */
  alertAdmins: (...notice: NoticeArgs) => Promise<unknown>;
  /** Карточка выкупа (как у бота после привязки). */
  orderCard?: (order: KeyOrder & { gamepassUrl: string }, opts: { heldReason: string | null; parts: number }) => Promise<void>;
  now?: () => Date;
}

export interface ParkedSweepResult {
  checked: number;
  applied: number;
  stale: number;
  expired: number;
}

/** Поля заказа, которые нужны `applyKeyToOrder` и уведомлениям после него. */
export const KEY_ORDER_SELECT = {
  id: true, wbCode: true, amount: true, status: true, gamepassUrl: true, isDirectOrder: true, paidAt: true,
  heldAt: true, heldReason: true, heldBy: true, orderSource: true, robloxUsername: true, adminNote: true,
  platform: true, createdAt: true,
} as const;

/** Заказ, на который пробуем ключ, — ровно поля `KEY_ORDER_SELECT`. */
export interface KeyOrder {
  id: string; wbCode: string; amount: number; status: string; gamepassUrl: string | null;
  isDirectOrder: boolean; paidAt: Date | null; heldAt: Date | null; heldReason: string | null; heldBy: string | null;
  orderSource: string; robloxUsername: string | null; adminNote: string | null; platform: string | null; createdAt: Date;
  /** Чат WB и поддержка читают заказ вместе с хозяином. */
  userId?: string | null;
}

export type KeyApplyResult =
  | { kind: "applied"; complete: boolean; created: { gamePassId: number; priceInRobux: number }[]; targets: { price: number; amount: number }[]; headUrl: string; error?: string }
  | { kind: "failed"; error: string | undefined; scopes?: string[] }
  /** Пассы этому заказу прямо сейчас создаёт другая попытка (`busy`), они у него уже есть или он ушёл из «ждём пасс» (`served`). */
  | { kind: "skipped"; why: "busy" | "served" };

type KeyApplyInput = { key: string; nick: string; order: KeyOrder; now?: Date; quiet?: boolean; noteTag: string };

/**
 * Ключ → пассы → заказ. Одно ядро для отложенного ключа и для ключа из чата WB
 * (29.11.2026, TM6MZJ3): создаём эталонный набор, пишем след, привязываем пасс;
 * полный набор переводит заказ в очередь на выкуп. Уведомления — у вызывающего.
 */
export async function applyKeyToOrder(db: Db, input: KeyApplyInput): Promise<KeyApplyResult> {
  const claimed = await withKeyClaim(db, { wbCode: input.order.wbCode }, async (): Promise<KeyApplyResult> => {
    // Пока ждали очереди к Roblox, пасс мог поставить сам человек или другой бот.
    const current = await db.wbOrder.findUnique({ where: { id: input.order.id }, select: { status: true, gamepassUrl: true, heldBy: true, heldReason: true } });
    const gotPass = Boolean(current?.gamepassUrl && !input.order.gamepassUrl);
    if (current && (gotPass || !orderTakesParkedKey({ ...input.order, ...current }))) return { kind: "skipped", why: "served" };
    return createAndAttach(db, { ...input, order: { ...input.order, ...current } });
  });
  return claimed.kind === "done" ? claimed.value : { kind: "skipped", why: claimed.kind };
}

async function createAndAttach(db: Db, input: KeyApplyInput): Promise<KeyApplyResult> {
  const { key, nick, order } = input;
  const now = input.now ?? new Date();
  const targets = createTargetsFor(order.amount);
  const outcome = await createPassesByKey({ apiKey: key, nick, targets: targets.map((t) => t.price), quiet: input.quiet, wbCode: order.wbCode });
  if (outcome.created.length === 0) return { kind: "failed", error: outcome.error, scopes: outcome.keyScopes };

  // Пассы созданы: след, ключ → ok, привязка к заказу.
  await recordAutocreateTrace(db, { wbCode: order.wbCode, nick, apiKey: key, created: outcome.created, partial: Boolean(outcome.error), scopes: outcome.keyScopes }).catch(() => {});
  const complete = outcome.created.length === targets.length;
  const headUrl = passUrl(outcome.created[0].gamePassId);
  const fresh = await db.wbOrder.findUnique({ where: { id: order.id }, select: { adminNote: true } });
  const stamp = now.toISOString().slice(0, 10);
  const note = `[${input.noteTag} ${stamp}] создано ${outcome.created.map((c) => `${c.gamePassId} (${c.priceInRobux} R$)`).join(", ")}${complete ? "" : ` — набор НЕ полный (${outcome.created.length} из ${targets.length})`}`;
  const put = await putPassesOnOrder(db, {
    order, partial: !complete, now,
    passes: outcome.created.map((pass, index) => ({ gamepassId: pass.gamePassId, amount: targets[index].amount })),
    data: {
      adminNote: appendNote(fresh?.adminNote ?? order.adminNote, note),
      ...(order.robloxUsername ? {} : { robloxUsername: nick }),
    },
    actor: "bot:key", reason: "пассы созданы ключом покупателя",
    extra: { wbCode: order.wbCode, created: outcome.created.length },
  });
  if (!put) return { kind: "skipped", why: "served" };
  return { kind: "applied", complete, created: outcome.created, targets, headUrl, error: outcome.error };
}

interface ParkedRow {
  id: string;
  robloxUsername: string;
  encryptedValue: string;
  userId: string;
  lastUsedAt: Date | string | null;
  lastResult: string | null;
  scopes?: string[];
  retriedAt?: Date | string | null;
  user: { tgId: string | null; vkId: string | null } | null;
}

const ROW_SELECT = {
  id: true, robloxUsername: true, encryptedValue: true, userId: true, lastUsedAt: true, lastResult: true, scopes: true, retriedAt: true,
  user: { select: { tgId: true, vkId: true } },
} as const;

/**
 * Куда ключу лечь: заказ его хозяина (или заказ, к которому он подключён по
 * коду) ждёт пасс, и ник в заказе — тот же или не указан. Нет такого — ключ
 * подождёт следующего (или пригодится в `createPassesWithStoredKey`).
 */
async function orderForRow(db: Db, row: ParkedRow): Promise<KeyOrder | null> {
  const orders: KeyOrder[] = await db.wbOrder.findMany({
    where: {
      OR: [{ userId: row.userId }, { contacts: { some: { userId: row.userId, removedAt: null, via: { in: CODE_VIAS } } } }],
      status: { in: ["AWAITING_GAMEPASS", "REJECTED"] },
      gamepassUrl: null,
    },
    orderBy: { createdAt: "desc" },
    select: KEY_ORDER_SELECT,
  });
  return orders.find((o) =>
    orderTakesParkedKey(o) && (!o.robloxUsername || o.robloxUsername.trim().toLowerCase() === row.robloxUsername.toLowerCase())) ?? null;
}

function keyOfRow(row: ParkedRow): string | null {
  try {
    return decryptWbSecret(row.encryptedValue, "roblox-api-key");
  } catch {
    return null;
  }
}

/** Попробовать ключ на заказе и сказать об итоге: клиенту — если готово, админам — если нужны руки. */
async function applyRow(
  db: Db,
  deps: ParkedSweepDeps,
  input: { row: ParkedRow; order: KeyOrder; key: string; now: Date; head: string },
): Promise<KeyApplyResult> {
  const { row, order, key, now } = input;
  const applied = await applyKeyToOrder(db, { key, nick: row.robloxUsername, order, now, quiet: true, noteTag: "КЛЮЧ-ОТЛОЖЕН" });
  if (applied.kind === "skipped") return applied;
  if (applied.kind === "failed") {
    if (isKeyFault(applied.error)) {
      await db.robloxApiKey.update({ where: { id: row.id }, data: keyResultData(`${STALE_PREFIX}${applied.error}`) });
      await deps.alertAdmins(...keyStaleNotice({ order, nick: row.robloxUsername, error: applied.error })).catch(() => {});
    }
    return applied;
  }
  const { complete, created, targets, headUrl } = applied;
  if (!complete) {
    await deps.alertAdmins(...keyPartialNotice({ order, nick: row.robloxUsername, from: "отложенный", created: created.length, needed: targets.length })).catch(() => {});
    return applied;
  }
  const heldReason = isOrderHeld(order) ? (order.heldReason ?? "заморожен") : null;
  // Без цен и числа пассов (владелец 14.12.2026: «приняли, создали, выкупили»).
  const many = created.length > 1;
  const message: BuyerMessage = heldReason
    ? { screen: heldOrderScreen(heldReason, order.wbCode), chat: plainText(heldOrderBuyerHtml(heldReason, order.wbCode)) }
    : {
      screen: passCreatedScreen({ code: order.wbCode, nick: row.robloxUsername, many }),
      chat: `🔑 ${input.head} — ${many ? "геймпассы создали" : "геймпасс создали"} сами по вашему ключу на аккаунте ${row.robloxUsername}.\n\n` +
        `👍 От вас больше ничего не нужно: заказ в очереди на выкуп, как только выкупим — напишем сюда.\n\nКод ВБ: ${order.wbCode}`,
    };
  await deps.sendBuyer(row.user ?? { tgId: null, vkId: null }, message, order.wbCode).catch(() => {});
  await deps.orderCard?.({ ...order, gamepassUrl: headUrl, robloxUsername: order.robloxUsername ?? row.robloxUsername }, { heldReason, parts: created.length }).catch(() => {});
  return applied;
}

/** Один проход по всем отложенным ключам, свежие — первыми. */
export async function runParkedKeySweep(db: Db, deps: ParkedSweepDeps, signal?: AbortSignal): Promise<ParkedSweepResult> {
  const now = deps.now?.() ?? new Date();
  const result: ParkedSweepResult = { checked: 0, applied: 0, stale: 0, expired: 0 };
  const rows: ParkedRow[] = await db.robloxApiKey.findMany({
    where: { lastResult: { startsWith: PARKED_PREFIX }, userId: { not: null } },
    select: ROW_SELECT,
    orderBy: { lastUsedAt: "desc" },
  });

  for (const row of rows) {
    if (signal?.aborted) break;
    result.checked += 1;
    const parkedAt = row.lastUsedAt ? new Date(row.lastUsedAt) : now;
    const age = now.getTime() - parkedAt.getTime();
    if (age > PARKED_MAX_AGE_MS) {
      await db.robloxApiKey.update({ where: { id: row.id }, data: keyResultData(PARKED_GAVE_UP) });
      await deps.alertAdmins(...keyExpiredNotice({ nick: row.robloxUsername, error: String(row.lastResult).slice(PARKED_PREFIX.length) })).catch(() => {});
      result.expired += 1;
      continue;
    }
    const tried = row.retriedAt ? new Date(row.retriedAt) : null;
    if (tried && tried > parkedAt && now.getTime() - tried.getTime() < parkedPause(age) - PAUSE_SLACK_MS) continue;
    const order = await orderForRow(db, row);
    const key = order && keyOfRow(row);
    if (!key) continue;
    await db.robloxApiKey.update({ where: { id: row.id }, data: { retriedAt: now } });
    const head = /no_universe|games_hidden/.test(String(row.lastResult)) ? "Игра появилась" : "Ключ сработал";
    const applied = await applyRow(db, deps, { row, order, key, now, head });
    if (applied.kind === "applied") result.applied += 1;
    else if (applied.kind === "failed" && isKeyFault(applied.error)) result.stale += 1;
  }
  return result;
}

/* ── Права поправили — видим сами ──────────────────────────────────────── */

/** Отказ был про игру — он верен и после правки прав. Остальные описывали старый список прав. */
const gameFault = (lastResult: string | null): string | null =>
  ["no_universe", "games_hidden"].find((code) => lastResult === `${PARKED_PREFIX}${code}`) ?? null;

/** Отказы, которые лечатся правкой прав у того же ключа. */
const SCOPE_WAITS = ["no_universe", "games_hidden", "scope_wrong_universe", "bad_scope", "bad_scope_write"].map((code) => `${PARKED_PREFIX}${code}`);
/** Дольше человек ключ обычно не правит; остальное подберёт часовой проход. */
export const FRESH_KEY_MS = 24 * HOUR_MS;
/** Первый час после отказа — раз в минуту, дальше — раз в 5 минут. */
const FRESH_SLOW_MS = 5 * 60_000;
/** Когда ключ спрашивали в последний раз: только этот процесс, после рестарта — сразу. */
const freshAskedAt = new Map<string, number>();

export interface FreshKeyDeps extends ParkedSweepDeps {
  /** Клиента сейчас ведёт менеджер — о ключе с ним не спорим (`key-quiet.ts`). */
  managerOnLine?: (user: { tgId: string | null; vkId: string | null }) => Promise<boolean>;
  introspect?: typeof introspectApiKey;
}

export interface FreshKeyResult { checked: number; applied: number; nudged: number }

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * Ключи, которым за последние сутки не хватило прав: спрашиваем у Roblox только
 * список прав (один лёгкий запрос, ничего не создаёт).
 *
 * • Оба права появились — создаём пассы сразу.
 * • Список изменился, но прав всё ещё мало — человек только что правил ключ и
 *   ждёт. Один раз на каждую правку говорим, чего ещё не хватает.
 * • Права на месте и не менялись, а пасс не вышел — причина не в правах, каждую
 *   минуту не долбим: повторит часовой проход.
 */
export async function runFreshKeyWatch(db: Db, deps: FreshKeyDeps): Promise<FreshKeyResult> {
  const now = deps.now?.() ?? new Date();
  const introspect = deps.introspect ?? introspectApiKey;
  const result: FreshKeyResult = { checked: 0, applied: 0, nudged: 0 };
  const rows: ParkedRow[] = await db.robloxApiKey.findMany({
    where: { lastResult: { in: SCOPE_WAITS }, userId: { not: null }, lastUsedAt: { gte: new Date(now.getTime() - FRESH_KEY_MS) } },
    select: ROW_SELECT,
    orderBy: { lastUsedAt: "desc" },
  });

  const live = new Set(rows.map((row) => row.id));
  for (const id of freshAskedAt.keys()) if (!live.has(id)) freshAskedAt.delete(id);
  for (const row of rows) {
    const at = now.getTime();
    const quiet = at - (row.lastUsedAt ? new Date(row.lastUsedAt).getTime() : at) > HOUR_MS;
    if (quiet && at - (freshAskedAt.get(row.id) ?? 0) < FRESH_SLOW_MS) continue;
    freshAskedAt.set(row.id, at);
    const known = row.scopes ?? [];
    const order = await orderForRow(db, row);
    const key = order && keyOfRow(row);
    if (!key) continue;
    result.checked += 1;
    const intro = await introspect(key);
    const facts = intro.status === "ok" ? factsOf(intro) : null;
    const scopes = facts && keyScopeList(intro);
    // Не ответил или ключ удалён: решает часовой проход, он же скажет «ключ устарел».
    if (!facts || !scopes || (known.length > 0 && sameList(scopes, known))) continue;

    if (keyComplete(facts)) {
      const applied = await applyRow(db, deps, { row, order, key, now, head: "Права ключа на месте" });
      if (applied.kind === "applied") result.applied += 1;
      // Запомнить права: иначе «изменились» было бы правдой и через минуту.
      if (applied.kind === "failed") await noteScopes(db, row.id, scopes, now);
      continue;
    }
    await noteScopes(db, row.id, scopes, now);
    // Прежнего списка не было — не знаем, правил ли человек ключ: молчим.
    if (known.length === 0) continue;
    const user = row.user ?? { tgId: null, vkId: null };
    if (await deps.managerOnLine?.(user).catch(() => false)) continue;
    const fault = gameFault(row.lastResult);
    await deps.sendBuyer(user, {
      screen: keyStillWaitsScreen({ code: order.wbCode, fault, scopes }),
      chat: `🔑 Видим, что вы поправили ключ, но он ещё не готов.\n\n${keyFixText(fault, scopes)}\n\nДальше увидим сами и напишем.`,
    }, order.wbCode).catch(() => {});
    result.nudged += 1;
  }
  return result;
}

async function noteScopes(db: Db, id: string, scopes: string[], now: Date): Promise<void> {
  await db.robloxApiKey
    .update({ where: { id }, data: { scopes, introspectedAt: now, lastUsedAt: now } })
    .catch((err: unknown) => console.warn("[parked-key] права не записаны:", err instanceof Error ? err.message : err));
}
