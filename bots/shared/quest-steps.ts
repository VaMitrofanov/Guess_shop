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
import { passPricesFor, targetsToCreate, type CheckPlan, type OwnedPass } from "./gamepass-plan";
import type { GamesVisibility } from "./roblox-owned-games";
import { MAX_PARTS, isAmount, isNick, isObj, isOwnedList, isPartList, isTarget, isWbCode, parseVisibility } from "./step-shapes";

const DAY_MS = 24 * 3_600_000;

/** Шаг ника и план живут двое суток — как шаг ключа (`KEY_STEP_TTL_MS`). */
export const QUEST_STEP_TTL_MS = 2 * DAY_MS;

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

/**
 * Пассы, которые покупатель уже прислал сам по ЭТОМУ заказу и с ЭТОГО аккаунта,
 * свежий — первым. Набор (1500 + 500) присылают двумя сообщениями, и первый пасс
 * не должен пропасть, даже если поиск по нику его не видит (27.12.2026).
 */
export function sentPassesOf(quest: StoredQuestPlan | undefined, order: { wbCode: string; denomination: number }, nick: string): OwnedPass[] {
  if (!quest || quest.denomination !== order.denomination) return [];
  if (quest.wbCode.toUpperCase() !== order.wbCode.toUpperCase()) return [];
  if (quest.nick.trim().toLowerCase() !== nick.trim().toLowerCase()) return [];
  return quest.owned.filter((pass) => pass.sent === true);
}

/**
 * Цены пассов, которых заказу ещё не хватает: по последнему разбору аккаунта
 * (из 2000 уже есть 1500 → нужен один за 715), иначе весь набор под номинал.
 */
export function missingPassPrices(quest: StoredQuestPlan | undefined, order: { wbCode: string; amount: number }): number[] {
  const targets = quest && quest.wbCode === order.wbCode && quest.denomination === order.amount ? targetsToCreate(quest.plan) : [];
  return targets.length > 0 ? targets.map((target) => target.price) : passPricesFor(order.amount);
}

/** План из базы: только знакомые виды и части с id, ценой и номиналом. */
function parsePlan(raw: unknown): CheckPlan | null {
  if (!isObj(raw)) return null;
  const partsOk = (min: number) => isPartList(raw.parts, min);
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
  if (!isOwnedList(raw.owned)) return null;
  const visibility = parseVisibility(raw.gamesVisibility);
  return {
    wbCode: raw.wbCode,
    denomination: raw.denomination,
    nick: raw.nick,
    plan,
    owned: raw.owned as OwnedPass[],
    // Незнакомое слово видимости — как и раньше, просто без поля.
    ...(visibility.ok && visibility.value !== undefined ? { gamesVisibility: visibility.value } : {}),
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
