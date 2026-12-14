/**
 * State machine for VK users.
 *
 * States:
 *  AWAITING_LINK            — user activated a WB code and must send a gamepass URL
 *  AWAITING_API_KEY         — user is in the "make it for me" branch; next text is the Open Cloud key
 *  AWAITING_REVIEW          — user's order was COMPLETED; waiting for review screenshot
 *  AWAITING_DIRECT_AMOUNT   — user opened direct order flow; waiting for robux amount
 *  AWAITING_DIRECT_CONFIRM  — amount entered; waiting for confirm/cancel button
 *  AWAITING_DIRECT_PAYMENT  — payment details sent; waiting for payment screenshot
 *
 * Storage: in-memory Map (VK numeric user ID → state).
 * On process restart the bot re-derives state from the DB (see handlers.ts).
 * AWAITING_API_KEY и последняя просьба по ключу с 14.12.2026 — ещё и копией
 * в базе (`durable-map.ts`): шаг ключа переживает выкат.
 */

import { createHeldApiKeyStore, createKeyOwnerSwitchStore } from "../shared/held-api-key";
import type { DurableDb } from "../shared/durable-map";
import { createKeyAskStore, durableKeyAsks, durableKeySteps } from "../shared/key-wait";
import type { OwnedPass, PlanPart } from "../shared/gamepass-plan";
import type { GamesVisibility } from "../shared/roblox-owned-games";

interface DirectFlowData {
  amount: number;
  totalAmount: number;
  bonus: number;
  rubleDiscount: number;
  rublePrice: number;
  /** Ф4 (О1): флоу 5 шагов с экраном «🎁 Бонус» (bonus>0) или 4 шага без него.
   *  Фиксируется при выборе пака и не меняется, даже если юзер выбрал «Без бонуса». */
  hasBonusStep: boolean;
  /**
   * Набор из НЕСКОЛЬКИХ пассов, которым закрывается заказ (как коридор ВБ:
   * 1500 + 500 под 2000). Пусто — одиночный пасс из `gamepassId`.
   */
  parts?: PlanPart[];
  /** Пассы найденного аккаунта — ключ и Pass ID достраивают план, а не начинают заново. */
  owned?: OwnedPass[];
  /** Видны ли игры аккаунта: пустой результат при «hidden» — «не видим», а не «нет». */
  gamesVisibility?: GamesVisibility | null;
}

export type VKState =
  // viaManualLink: покупателя привёл сюда провалившийся поиск по нику (кнопка
  // «🔗 Прислать ссылку» или ссылка, присланная вместо ника). Метка едет в
  // карточку админа — такой заказ почти всегда про скрытый плейс.
  | { type: "AWAITING_LINK";           wbCode: string; denomination: number; viaManualLink?: boolean }
  | { type: "AWAITING_REVIEW";         orderId: string }
  | { type: "AWAITING_DIRECT_AMOUNT" }
  | { type: "AWAITING_DIRECT_CONFIRM" } & DirectFlowData
  | { type: "AWAITING_DIRECT_NICK";       } & DirectFlowData
  | { type: "AWAITING_DIRECT_NICK_INPUT"; } & DirectFlowData
  | { type: "AWAITING_DIRECT_GAMEPASS";   robloxUsername: string } & DirectFlowData
  | { type: "AWAITING_DIRECT_SUMMARY";    robloxUsername: string; gamepassId: string; gamepassUrl: string; gamepassName: string; gamepassRobux?: number } & DirectFlowData
  | { type: "AWAITING_DIRECT_RECEIPT"; intentId: string; method: "SITE" | "BOT_ACQUIRING" | "MANUAL_TRANSFER" }
  | { type: "AWAITING_DIRECT_PAYMENT"; orderId: string }
  | { type: "AWAITING_ROBLOX_NICK";    wbCode: string; denomination: number }
  // Ветка «сделаем за тебя»: следующий текст — Open Cloud ключ покупателя, а не
  // ник и не ссылка. Отдельный стейт, потому что ключ — длинная строка, и в
  // разборе ника он получил бы «ник не похож на ник Roblox».
  | { type: "AWAITING_API_KEY";        wbCode: string; denomination: number; nick: string }
  /* То же для ПРЯМОГО заказа: кода WB у него нет, зато есть весь флоу — после
     создания пасса человек возвращается к подтверждению заказа, а не в квест. */
  | { type: "AWAITING_DIRECT_API_KEY"; robloxUsername: string; targets: number[] } & DirectFlowData
  | { type: "AWAITING_NICK_EDIT" };

const store = new Map<number, VKState>();

/** Ключ, ждущий ссылку на игру (игры по нику не видны). Только память, 15 минут. */
export const heldGameKeys = createHeldApiKeyStore();

/** Ключ с другого аккаунта ждёт «робуксы на владельца ключа?» (11.12.2026). */
export const keyOwnerSwitch = createKeyOwnerSwitchStore();

/**
 * О чём бот просил последним отказом по ключу (13.12.2026, `key-wait.ts`):
 * повтор на «не то» — про то же самое, а не всегда «жду ссылку на игру».
 */
const keyAskMap = durableKeyAsks("vk");
export const keyAsks = createKeyAskStore(undefined, undefined, keyAskMap);

/** Копия шага ключа в базе: остальные шаги ВК по-прежнему только в памяти. */
const keySteps = durableKeySteps("vk");

export function getState(vkUserId: number): VKState | undefined {
  return store.get(vkUserId);
}

export function setState(vkUserId: number, state: VKState): void {
  store.set(vkUserId, state);
  if (state.type === "AWAITING_API_KEY") {
    keySteps.set(vkUserId, { wbCode: state.wbCode, denomination: state.denomination, nick: state.nick });
  } else {
    keySteps.delete(vkUserId);
  }
}

export function clearState(vkUserId: number): void {
  store.delete(vkUserId);
  keySteps.delete(vkUserId);
}

/**
 * Шаг ключа и последняя просьба — из базы после выката (Волна 2, 14.12.2026).
 * Шаг, который человек успел сменить за секунды старта, не перетираем.
 */
export async function restoreKeySteps(db: DurableDb): Promise<{ steps: number; asks: number }> {
  const [, asks] = await Promise.all([keySteps.hydrate(db), keyAskMap.hydrate(db)]);
  let steps = 0;
  for (const [id, step] of keySteps) {
    if (store.has(id)) continue;
    store.set(id, { type: "AWAITING_API_KEY", wbCode: step.wbCode, denomination: step.denomination, nick: step.nick });
    steps += 1;
  }
  return { steps, asks };
}

/**
 * Разбор аккаунта, показанный покупателю последним (квест «что нашли → как
 * сделаем»). Держим ЦЕЛИКОМ: подтверждение оформляет заказ по всему набору
 * (заказ на 2000 закрывается парой пассов), а ветка ключа пересчитывает план
 * по тому, что мы только что создали.
 */
export interface VkQuestPlan {
  wbCode: string;
  denomination: number;
  nick: string;
  plan: import("../shared/gamepass-plan").CheckPlan;
  owned: import("../shared/gamepass-plan").OwnedPass[];
  /** Видны ли игры по нику — от этого зависят права ключа (`key-scopes.ts`). */
  gamesVisibility?: import("../shared/roblox-owned-games").GamesVisibility | null;
}

const questStore = new Map<number, VkQuestPlan>();

export function getQuestPlan(vkUserId: number): VkQuestPlan | undefined {
  return questStore.get(vkUserId);
}

export function setQuestPlan(vkUserId: number, plan: VkQuestPlan): void {
  questStore.set(vkUserId, plan);
}

export function clearQuestPlan(vkUserId: number): void {
  questStore.delete(vkUserId);
}
