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
 * С 14.12.2026 шаги квеста — ещё и копией в базе (`durable-map.ts`) и
 * переживают выкат: AWAITING_API_KEY и последняя просьба по ключу,
 * AWAITING_ROBLOX_NICK и показанный план (`quest-steps.ts`), шаги меню —
 * прямой заказ и «Сменить ник» (`menu-steps.ts`, `menu-step:vk:<id>`).
 */

import { createHeldApiKeyStore, createKeyOwnerSwitchStore } from "../shared/held-api-key";
import { saveDurable, type DurableDb } from "../shared/durable-map";
import { createKeyAskStore, durableKeyAsks, durableKeySteps } from "../shared/key-wait";
import { durableNickSteps, durableQuestPlans, type StoredQuestPlan } from "../shared/quest-steps";
import { durableVkMenuSteps, isVkMenuStepType, type VkMenuStepType } from "../shared/menu-steps";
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
  | { type: "AWAITING_API_KEY";        wbCode: string; denomination: number; nick: string; soft?: boolean }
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

/** Копии шагов ключа, ника и меню в базе; ссылка и отзыв — только в памяти (их поднимает база заказов). */
const keySteps = durableKeySteps("vk");
const nickSteps = durableNickSteps("vk");
/** Показанный план (квест «ник → план»): `quest-plan:vk:<id>`. */
const questStore = durableQuestPlans("vk");
/** Шаг меню — прямой заказ или «Сменить ник» — целиком: `menu-step:vk:<id>`. */
type VkMenuState = Extract<VKState, { type: VkMenuStepType }>;
const menuSteps = durableVkMenuSteps<VkMenuState>();

export function getState(vkUserId: number): VKState | undefined {
  return store.get(vkUserId);
}

export function setState(vkUserId: number, state: VKState): void {
  store.set(vkUserId, state);
  if (state.type === "AWAITING_API_KEY") {
    keySteps.set(vkUserId, { wbCode: state.wbCode, denomination: state.denomination, nick: state.nick, ...(state.soft ? { soft: true } : {}) });
  } else {
    keySteps.delete(vkUserId);
  }
  if (state.type === "AWAITING_ROBLOX_NICK") {
    nickSteps.set(vkUserId, { wbCode: state.wbCode, denomination: state.denomination });
  } else {
    nickSteps.delete(vkUserId);
  }
  if (isVkMenuStepType(state.type)) {
    menuSteps.set(vkUserId, state as VkMenuState);
  } else {
    menuSteps.delete(vkUserId);
  }
}

export function clearState(vkUserId: number): void {
  store.delete(vkUserId);
  keySteps.delete(vkUserId);
  nickSteps.delete(vkUserId);
  menuSteps.delete(vkUserId);
}

/**
 * Шаги — из базы после выката (Волна 2, 14.12.2026): ключ и последняя просьба
 * по ключу, ник, показанный план, шаг меню. Шаг, который человек успел сменить
 * за секунды старта, не перетираем; ключ важнее ника, ник важнее меню.
 */
export async function restoreSteps(
  db: DurableDb,
): Promise<{ steps: number; asks: number; nicks: number; plans: number; menu: number }> {
  const [, asks, , plans] = await Promise.all([
    keySteps.hydrate(db),
    keyAskMap.hydrate(db),
    nickSteps.hydrate(db),
    questStore.hydrate(db),
    menuSteps.hydrate(db),
  ]);
  let steps = 0;
  for (const [id, step] of keySteps) {
    if (store.has(id)) continue;
    store.set(id, { type: "AWAITING_API_KEY", wbCode: step.wbCode, denomination: step.denomination, nick: step.nick, ...(step.soft ? { soft: true } : {}) });
    steps += 1;
  }
  let nicks = 0;
  for (const [id, step] of nickSteps) {
    if (store.has(id)) {
      // Шаг уже другой (ключ поднят выше) — копия ника лишняя.
      if (store.get(id)?.type !== "AWAITING_ROBLOX_NICK") nickSteps.delete(id);
      continue;
    }
    store.set(id, { type: "AWAITING_ROBLOX_NICK", wbCode: step.wbCode, denomination: step.denomination });
    nicks += 1;
  }
  let menu = 0;
  for (const [id, step] of menuSteps) {
    if (store.has(id)) {
      // Шаг уже другой (ключ или ник подняты выше) — копия меню лишняя.
      if (store.get(id)?.type !== step.type) menuSteps.delete(id);
      continue;
    }
    store.set(id, step);
    menu += 1;
  }
  return { steps, asks, nicks, plans, menu };
}

/** Перед остановкой бота: дождаться записи шагов в базу (не дольше 3 с). */
export function saveSteps(): Promise<void> {
  return saveDurable([keySteps, keyAskMap, nickSteps, questStore, menuSteps]);
}

/**
 * Разбор аккаунта, показанный покупателю последним (квест «что нашли → как
 * сделаем»). Держим ЦЕЛИКОМ: подтверждение оформляет заказ по всему набору
 * (заказ на 2000 закрывается парой пассов), а ветка ключа пересчитывает план
 * по тому, что мы только что создали. С 14.12.2026 — с копией в базе.
 */
export type VkQuestPlan = StoredQuestPlan;

export function getQuestPlan(vkUserId: number): VkQuestPlan | undefined {
  return questStore.get(vkUserId);
}

export function setQuestPlan(vkUserId: number, plan: VkQuestPlan): void {
  questStore.set(vkUserId, plan);
}

export function clearQuestPlan(vkUserId: number): void {
  questStore.delete(vkUserId);
}
