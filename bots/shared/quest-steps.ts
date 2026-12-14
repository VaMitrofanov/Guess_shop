/* ─────────────────────────────────────────────────────────────────────────────
   Ник и план переживают выкат (Волна 2 «один сценарий», ветка 2, 14.12.2026).

   После ветки ключа (`key-wait.ts`) в памяти оставались два шага квеста:
   «ждём ник Roblox» и показанный покупателю разбор аккаунта — план «что нашли
   → как сделаем». Выкат стирал план, и «Подтвердить» / «Сделайте за меня» на
   карточке, присланной минуту назад, отвечали «Проверка устарела — пришлите
   ник ещё раз»: человек проходил проверку аккаунта второй раз.

   Теперь обе карты пишутся сквозь память в базу тем же `DurableMap`: строки
   `WbSyncCursor` `nick-step:<tg|vk>:<id>` и `quest-plan:<tg|vk>:<id>`, без
   миграции. Перед обработкой шага боты и так перепроверяют заказ по базе
   (`sweepStaleOrderState`), а подтверждение плана идёт через обычный приём
   пасса — поднятый после выката шаг ничего не оформит по уехавшему заказу.
   ───────────────────────────────────────────────────────────────────────── */

import { DurableMap, parseUserIdKey } from "./durable-map";
import type { CheckPlan, OwnedPass } from "./gamepass-plan";
import type { GamesVisibility } from "./roblox-owned-games";

const DAY_MS = 24 * 3_600_000;

/** Шаг ника и план живут двое суток — как шаг ключа (`KEY_STEP_TTL_MS`). */
export const QUEST_STEP_TTL_MS = 2 * DAY_MS;

/** Сколько пассов аккаунта держим в плане: больше — чужое или битое. */
const MAX_OWNED = 1_000;
const MAX_PARTS = 20;

/** «Ждём ник Roblox» по заказу WB. */
export interface NickStepState {
  wbCode: string;
  denomination: number;
  /** Покупателя привёл провалившийся поиск по нику — метка для карточки админа. */
  viaManualLink?: boolean;
}

/** Разбор аккаунта, показанный покупателю последним (квест «ник → план»). */
export interface StoredQuestPlan {
  wbCode: string;
  denomination: number;
  nick: string;
  plan: CheckPlan;
  /** Всё, что нашли на аккаунте, — по нему план пересчитывается после ключа. */
  owned: OwnedPass[];
  /** Видны ли игры по нику — от этого зависят права ключа (`key-scopes.ts`). */
  gamesVisibility?: GamesVisibility | null;
}

type Obj = Record<string, unknown>;

const isObj = (raw: unknown): raw is Obj => Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);
const isWbCode = (raw: unknown): raw is string => typeof raw === "string" && /^[A-Z0-9-]{4,32}$/i.test(raw);
const isAmount = (raw: unknown): raw is number => typeof raw === "number" && Number.isInteger(raw) && raw > 0;
const isPrice = (raw: unknown): raw is number => typeof raw === "number" && Number.isFinite(raw) && raw >= 0;
const isPassId = (raw: unknown): raw is string => typeof raw === "string" && /^\d{1,20}$/.test(raw);
const isNick = (raw: unknown): raw is string => typeof raw === "string" && raw.trim().length > 0 && raw.length <= 64;

const VISIBILITY = new Set<GamesVisibility>(["ok", "hidden", "none", "error"]);

function isPart(raw: unknown): boolean {
  return isObj(raw) && isPassId(raw.gamepassId) && isPrice(raw.price) && isAmount(raw.amount);
}

function isTarget(raw: unknown): boolean {
  return isObj(raw) && isAmount(raw.price) && isAmount(raw.amount);
}

/** Пасс аккаунта: id обязателен, цена — число или пусто (Roblox не всегда её отдаёт). */
function isOwned(raw: unknown): boolean {
  return isObj(raw) && isPassId(raw.gamepassId) && (raw.price === null || raw.price === undefined || isPrice(raw.price));
}

/** План из базы: только знакомые виды и части с id, ценой и номиналом. */
function parsePlan(raw: unknown): CheckPlan | null {
  if (!isObj(raw)) return null;
  const parts = Array.isArray(raw.parts) ? raw.parts : null;
  const partsOk = (min: number) => parts !== null && parts.length >= min && parts.length <= MAX_PARTS && parts.every(isPart);
  switch (raw.kind) {
    case "ready":
    case "assembled":
      return partsOk(1) ? (raw as unknown as CheckPlan) : null;
    case "build":
      return partsOk(0) && isTarget(raw.create) ? (raw as unknown as CheckPlan) : null;
    case "empty":
      return Array.isArray(raw.create) && raw.create.length >= 1 && raw.create.length <= MAX_PARTS && raw.create.every(isTarget)
        ? (raw as unknown as CheckPlan)
        : null;
    default:
      return null;
  }
}

/** Шаг ника из базы: чужое или битое — null (`DurableMap` такую строку удалит). */
export function parseNickStep(raw: unknown): NickStepState | null {
  if (!isObj(raw) || !isWbCode(raw.wbCode) || !isAmount(raw.denomination)) return null;
  return {
    wbCode: raw.wbCode,
    denomination: raw.denomination,
    ...(raw.viaManualLink === true ? { viaManualLink: true } : {}),
  };
}

/** План из базы: заказ, ник, план и найденные пассы; что-то не так — null. */
export function parseQuestPlan(raw: unknown): StoredQuestPlan | null {
  if (!isObj(raw) || !isWbCode(raw.wbCode) || !isAmount(raw.denomination) || !isNick(raw.nick)) return null;
  const plan = parsePlan(raw.plan);
  if (!plan) return null;
  if (!Array.isArray(raw.owned) || raw.owned.length > MAX_OWNED || !raw.owned.every(isOwned)) return null;
  const visibility = raw.gamesVisibility;
  return {
    wbCode: raw.wbCode,
    denomination: raw.denomination,
    nick: raw.nick,
    plan,
    owned: raw.owned as OwnedPass[],
    ...(typeof visibility === "string" && VISIBILITY.has(visibility as GamesVisibility)
      ? { gamesVisibility: visibility as GamesVisibility }
      : visibility === null ? { gamesVisibility: null } : {}),
  };
}

/** Карта «человек на шаге ника» с копией в базе: `nick-step:<канал>:<id>`. */
export function durableNickSteps(channel: "tg" | "vk"): DurableMap<number, NickStepState> {
  return new DurableMap<number, NickStepState>({
    prefix: `nick-step:${channel}`,
    ttlMs: QUEST_STEP_TTL_MS,
    parseKey: parseUserIdKey,
    parseValue: parseNickStep,
  });
}

/** Карта «показанный план» с копией в базе: `quest-plan:<канал>:<id>`. */
export function durableQuestPlans(channel: "tg" | "vk"): DurableMap<number, StoredQuestPlan> {
  return new DurableMap<number, StoredQuestPlan>({
    prefix: `quest-plan:${channel}`,
    ttlMs: QUEST_STEP_TTL_MS,
    parseKey: parseUserIdKey,
    parseValue: parseQuestPlan,
  });
}
