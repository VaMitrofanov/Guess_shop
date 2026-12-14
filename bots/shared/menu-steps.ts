/* ─────────────────────────────────────────────────────────────────────────────
   Шаги меню переживают выкат (Волна 2 «один сценарий», ветка 3, 14.12.2026).

   После веток ключа (`key-wait.ts`) и квеста (`quest-steps.ts`) в памяти
   оставались шаги, которые человек начинает из меню:
     • мастер прямого заказа «сумма → бонус → ник → пасс → итог» — после выката
       каждая его кнопка отвечала «Начните заново»;
     • ключ в прямом заказе — присланный после выката ключ уходил в общий
       разбор, а не в заказ;
     • почта для чека — присланный адрес бот не узнавал, оплата не создавалась;
     • «Сменить ник» — новый ник уходил в общий поиск.
   Теперь они пишутся сквозь память в базу тем же `DurableMap`: строки
   `WbSyncCursor` `direct-flow:tg:<id>`, `direct-key:tg:<id>`,
   `receipt-email:tg:<id>`, `nick-edit:tg:<id>` и одна строка ВК на человека
   `menu-step:vk:<id>`. Живут 6 часов: цена в итоге прямого заказа — та, что
   человек видел, и держать её дольше незачем.

   Скриншот оплаты и отзыв сюда не входят: их бот и так находит по базе
   (заказ PAYMENT_PENDING, выкупленный заказ без отзыва).
   ───────────────────────────────────────────────────────────────────────── */

import { DurableMap, parseUserIdKey } from "./durable-map";
import type { DirectRequote } from "./direct-requote";
import type { OwnedPass, PlanPart } from "./gamepass-plan";
import type { GamesVisibility } from "./roblox-owned-games";
import {
  MAX_PARTS,
  type Obj,
  isAmount,
  isCount,
  isNick,
  isObj,
  isOwnedList,
  isPartList,
  isPassId,
  isPrice,
  isShortText,
  parseVisibility,
} from "./step-shapes";

/** Шаги меню живут 6 часов после последней правки. */
export const MENU_STEP_TTL_MS = 6 * 3_600_000;

// ── Прямой заказ в TG ──────────────────────────────────────────────────────────

export type DirectFlowStep = "amount" | "bonus" | "nick" | "nick_input" | "gamepass" | "summary";

const DIRECT_FLOW_STEPS = new Set<DirectFlowStep>(["amount", "bonus", "nick", "nick_input", "gamepass", "summary"]);

export interface DirectFlowState {
  step: DirectFlowStep;
  /** Ф4 (О1): флоу 5 шагов с экраном «🎁 Бонус» (bonus>0) или 4 шага без него.
   *  Фиксируется при выборе пака и не меняется, даже если юзер выбрал «Без бонуса». */
  hasBonusStep?: boolean;
  amount?: number;
  bonus?: number;
  totalAmount?: number;
  passPrice?: number;
  rublePrice?: number;
  rubleDiscount?: number;
  robloxUsername?: string;
  gamepassId?: string;
  gamepassUrl?: string;
  gamepassName?: string;
  /** Actual price of the picked gamepass (may differ from expected passPrice). */
  gamepassRobux?: number;
  /** Пересчёт заказа под цену выбранного пасса — предложен, ещё не применён. */
  requote?: DirectRequote;
  /**
   * Набор из НЕСКОЛЬКИХ пассов, которым закрывается заказ (как коридор ВБ:
   * 1500 + 500 под 2000). Пусто — одиночный пасс из `gamepassId`.
   */
  parts?: PlanPart[];
  /** Пассы найденного аккаунта — чтобы ключ/ссылка достраивали план, а не начинали заново. */
  owned?: OwnedPass[];
  /** Видны ли игры аккаунта: пустой результат при «hidden» — «не видим», а не «нет». */
  gamesVisibility?: GamesVisibility | null;
}

/** Ключ в прямом заказе: ник и цены пассов, которые создадим. */
export interface DirectKeyStep {
  nick: string;
  targets: number[];
}

export type BotPaymentRoute = "SITE" | "BOT_ACQUIRING" | "MANUAL_TRANSFER";
const PAYMENT_ROUTES = new Set<BotPaymentRoute>(["SITE", "BOT_ACQUIRING", "MANUAL_TRANSFER"]);

/** Ждём почту для чека: платёж и выбранный способ оплаты. */
export interface ReceiptEmailStep {
  intentId: string;
  method: BotPaymentRoute;
}

/** Поле есть — проверяем; нет — тоже годится (необязательные поля шага). */
function optional(raw: Obj, field: string, check: (value: unknown) => boolean): boolean {
  return raw[field] === undefined || check(raw[field]);
}

const isName = (raw: unknown): boolean => typeof raw === "string" && raw.length <= 300;
const isBool = (raw: unknown): boolean => typeof raw === "boolean";

function isRequote(raw: unknown): boolean {
  return isObj(raw) && isAmount(raw.totalAmount) && isAmount(raw.amount) && isAmount(raw.passPrice) && isPrice(raw.rublePrice);
}

function isTargets(raw: unknown): boolean {
  return Array.isArray(raw) && raw.length >= 1 && raw.length <= MAX_PARTS && raw.every(isAmount);
}

/** Мастер прямого заказа из базы: знакомый шаг и поля нужной формы; иначе null. */
export function parseDirectFlow(raw: unknown): DirectFlowState | null {
  if (!isObj(raw) || typeof raw.step !== "string" || !DIRECT_FLOW_STEPS.has(raw.step as DirectFlowStep)) return null;
  const ok =
    optional(raw, "hasBonusStep", isBool) &&
    optional(raw, "amount", isAmount) &&
    optional(raw, "bonus", isCount) &&
    optional(raw, "totalAmount", isAmount) &&
    optional(raw, "passPrice", isAmount) &&
    optional(raw, "rublePrice", isPrice) &&
    optional(raw, "rubleDiscount", isPrice) &&
    optional(raw, "robloxUsername", isNick) &&
    optional(raw, "gamepassId", isPassId) &&
    optional(raw, "gamepassUrl", (v) => isShortText(v)) &&
    optional(raw, "gamepassName", isName) &&
    optional(raw, "gamepassRobux", isPrice) &&
    optional(raw, "requote", isRequote) &&
    optional(raw, "parts", (v) => isPartList(v)) &&
    optional(raw, "owned", isOwnedList) &&
    parseVisibility(raw.gamesVisibility).ok;
  return ok ? (raw as unknown as DirectFlowState) : null;
}

export function parseDirectKeyStep(raw: unknown): DirectKeyStep | null {
  if (!isObj(raw) || !isNick(raw.nick) || !isTargets(raw.targets)) return null;
  return { nick: raw.nick, targets: raw.targets as number[] };
}

export function parseReceiptEmailStep(raw: unknown): ReceiptEmailStep | null {
  if (!isObj(raw) || !isShortText(raw.intentId, 64) || typeof raw.method !== "string") return null;
  if (!PAYMENT_ROUTES.has(raw.method as BotPaymentRoute)) return null;
  return { intentId: raw.intentId, method: raw.method as BotPaymentRoute };
}

export function parseNickEdit(raw: unknown): true | null {
  return raw === true ? true : null;
}

/** Мастер прямого заказа TG с копией в базе: `direct-flow:tg:<id>`. */
export function durableDirectFlows(): DurableMap<number, DirectFlowState> {
  return new DurableMap<number, DirectFlowState>({
    prefix: "direct-flow:tg",
    ttlMs: MENU_STEP_TTL_MS,
    parseKey: parseUserIdKey,
    parseValue: parseDirectFlow,
  });
}

/** Ключ в прямом заказе TG: `direct-key:tg:<id>`. */
export function durableDirectKeys(): DurableMap<number, DirectKeyStep> {
  return new DurableMap<number, DirectKeyStep>({
    prefix: "direct-key:tg",
    ttlMs: MENU_STEP_TTL_MS,
    parseKey: parseUserIdKey,
    parseValue: parseDirectKeyStep,
  });
}

/** Почта для чека TG: `receipt-email:tg:<id>`. */
export function durableReceiptEmails(): DurableMap<number, ReceiptEmailStep> {
  return new DurableMap<number, ReceiptEmailStep>({
    prefix: "receipt-email:tg",
    ttlMs: MENU_STEP_TTL_MS,
    parseKey: parseUserIdKey,
    parseValue: parseReceiptEmailStep,
  });
}

/** «Сменить ник» TG: `nick-edit:tg:<id>`. */
export function durableNickEdits(): DurableMap<number, true> {
  return new DurableMap<number, true>({
    prefix: "nick-edit:tg",
    ttlMs: MENU_STEP_TTL_MS,
    parseKey: parseUserIdKey,
    parseValue: parseNickEdit,
  });
}

// ── Шаги меню ВК ───────────────────────────────────────────────────────────────

/** Шаги ВК, которые человек начинает из меню: прямой заказ и «Сменить ник». */
export const VK_MENU_STEP_TYPES = [
  "AWAITING_DIRECT_AMOUNT",
  "AWAITING_DIRECT_CONFIRM",
  "AWAITING_DIRECT_NICK",
  "AWAITING_DIRECT_NICK_INPUT",
  "AWAITING_DIRECT_GAMEPASS",
  "AWAITING_DIRECT_SUMMARY",
  "AWAITING_DIRECT_RECEIPT",
  "AWAITING_DIRECT_PAYMENT",
  "AWAITING_DIRECT_API_KEY",
  "AWAITING_NICK_EDIT",
] as const;

export type VkMenuStepType = (typeof VK_MENU_STEP_TYPES)[number];

const VK_MENU_TYPES = new Set<string>(VK_MENU_STEP_TYPES);

export function isVkMenuStepType(type: string): type is VkMenuStepType {
  return VK_MENU_TYPES.has(type);
}

/** Данные прямого заказа ВК (`DirectFlowData` в `bots/vk/session.ts`). */
function isVkDirectData(raw: Obj): boolean {
  return (
    isAmount(raw.amount) &&
    isAmount(raw.totalAmount) &&
    isCount(raw.bonus) &&
    isPrice(raw.rubleDiscount) &&
    isPrice(raw.rublePrice) &&
    isBool(raw.hasBonusStep) &&
    optional(raw, "parts", (v) => isPartList(v)) &&
    optional(raw, "owned", isOwnedList) &&
    parseVisibility(raw.gamesVisibility).ok
  );
}

/** Шаг меню ВК из базы: знакомый тип и поля нужной формы; иначе null. */
export function parseVkMenuStep(raw: unknown): ({ type: VkMenuStepType } & Obj) | null {
  if (!isObj(raw) || typeof raw.type !== "string" || !isVkMenuStepType(raw.type)) return null;
  let ok = false;
  switch (raw.type as VkMenuStepType) {
    case "AWAITING_DIRECT_AMOUNT":
    case "AWAITING_NICK_EDIT":
      ok = true;
      break;
    case "AWAITING_DIRECT_CONFIRM":
    case "AWAITING_DIRECT_NICK":
    case "AWAITING_DIRECT_NICK_INPUT":
      ok = isVkDirectData(raw);
      break;
    case "AWAITING_DIRECT_GAMEPASS":
      ok = isVkDirectData(raw) && isNick(raw.robloxUsername);
      break;
    case "AWAITING_DIRECT_SUMMARY":
      ok =
        isVkDirectData(raw) &&
        isNick(raw.robloxUsername) &&
        isPassId(raw.gamepassId) &&
        isShortText(raw.gamepassUrl) &&
        isName(raw.gamepassName) &&
        optional(raw, "gamepassRobux", isPrice);
      break;
    case "AWAITING_DIRECT_RECEIPT":
      ok = parseReceiptEmailStep(raw) !== null;
      break;
    case "AWAITING_DIRECT_PAYMENT":
      ok = isShortText(raw.orderId, 64);
      break;
    case "AWAITING_DIRECT_API_KEY":
      ok = isVkDirectData(raw) && isNick(raw.robloxUsername) && isTargets(raw.targets);
      break;
  }
  return ok ? (raw as { type: VkMenuStepType } & Obj) : null;
}

/**
 * Шаг меню ВК с копией в базе: `menu-step:vk:<id>`. Тип состояния —
 * `VKState` из `bots/vk/session.ts`; форму проверяет `parseVkMenuStep`.
 */
export function durableVkMenuSteps<T extends { type: VkMenuStepType }>(): DurableMap<number, T> {
  return new DurableMap<number, T>({
    prefix: "menu-step:vk",
    ttlMs: MENU_STEP_TTL_MS,
    parseKey: parseUserIdKey,
    parseValue: (raw) => parseVkMenuStep(raw) as T | null,
  });
}
