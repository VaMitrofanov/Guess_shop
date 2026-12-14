/**
 * In-memory session state for the Telegram bot.
 *
 * Survives within a single process lifetime. On restart the user simply
 * re-sends /start CODE to re-enter the flow. For HA/multi-replica deployments
 * replace this with a Redis-backed store.
 *
 * Шаги квеста (ключ, просьба по ключу, ник, показанный план) с 14.12.2026
 * пишутся ещё и в базу (`durable-map.ts`) и переживают выкат — `restoreSteps`.
 */

import { createHeldApiKeyStore, createKeyOwnerSwitchStore } from "../shared/held-api-key";
import type { DurableDb } from "../shared/durable-map";
import { createKeyAskStore, createMissCounter, durableKeyAsks, durableKeySteps } from "../shared/key-wait";
import { durableNickSteps, durableQuestPlans, type StoredQuestPlan } from "../shared/quest-steps";
import type { DirectRequote } from "../shared/direct-requote";
import type { OwnedPass, PlanPart } from "../shared/gamepass-plan";
import type { GamesVisibility } from "../shared/roblox-owned-games";

export interface LinkState {
  wbCode:      string;
  denomination: number;
  /**
   * Покупателя привёл сюда провалившийся поиск по нику (кнопка «🔗 Прислать
   * ссылку» или вставленная ссылка вместо ника). Метка едет в карточку админа:
   * такой заказ почти всегда про скрытый плейс и стоит проверки глазами.
   */
  viaManualLink?: boolean;
}

/**
 * Users currently waiting to send their gamepass URL.
 * Key: Telegram numeric user ID.
 */
export const pendingLink = new Map<number, LinkState>();

/**
 * Users who have been asked to send a review screenshot.
 * Key: Telegram numeric user ID → WbOrder.id they should review.
 */
export const pendingReview = new Map<number, string>();
/** Человек САМ нажал «📸 Прислать отзыв» (или «пришли новый» после отказа):
 *  tgId → момент нажатия. Только тогда фото сразу идёт как отзыв; иначе бот
 *  спрашивает «что на скриншоте?» (26.10.2026, YS3NU3X). `pendingReview`
 *  ставится и автоматически после выкупа, поэтому сигналом не служит. */
export const explicitReviewAt = new Map<number, number>();
/** Фото, ждущее ответа «что на нём»: tgId → file_id + заказ + момент. */
export const pendingPhotoKind = new Map<number, { fileId: string; orderId: string; at: number }>();

// ── Direct order session states ───────────────────────────────────────────────

export type DirectFlowStep = "amount" | "bonus" | "nick" | "nick_input" | "gamepass" | "summary";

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
export const pendingDirectFlow = new Map<number, DirectFlowState>();

export const pendingNickEdit = new Map<number, true>();

/**
 * Admin is typing payment details for a direct order.
 * Key: admin tgId (number) → WbOrder.id
 */
export const pendingPaymentDetails = new Map<number, string>();

/**
 * User is expected to send a payment screenshot.
 * Key: user tgId (number) → WbOrder.id
 */
export const pendingPaymentScreenshot = new Map<number, string>();

/** Customer is entering the fiscal-receipt email after choosing a bot payment route. */
export const pendingDirectPaymentEmail = new Map<number, {
  intentId: string;
  method: "SITE" | "BOT_ACQUIRING" | "MANUAL_TRANSFER";
}>();
/**
 * Admins currently writing a rejection reason for an order.
 * Key: Admin Telegram ID → WbOrder.id
 */
export const pendingRejectionReason = new Map<number, string>();
/**
 * Админ пишет свою причину отказа по скриншоту отзыва («✏️ Своя причина»).
 * Key: Admin Telegram ID → заказ и покупатель из карточки отзыва.
 */
export const pendingReviewRejectReason = new Map<number, { orderId: string; userId: string }>();

// ── Admin dashboard session states ───────────────────────────────────────────



// ── Progressive Disclosure: per-session failure counters ─────────────────────
// Tracks how many times a user has hit each validation error in their current
// active session. Reset when pendingLink is cleared (success or new session).

export interface LinkFailState {
  priceMismatch: number; // wrong game-pass price
  formatError:   number; // text didn't parse as a gamepass URL/ID
  notActive:     number; // gamepass not published/active
}

export const linkFailCounts = new Map<number, LinkFailState>();


// ── Client-side: gamepass search by Roblox nick (item 7) ─────────────────────

/**
 * User clicked "🔎 Найти по моему нику Roblox" on the provisional welcome and
 * is now expected to type their Roblox username. Carries the order context
 * so we know which `wbCode` / `denomination` to validate the price against.
 *
 * С 14.12.2026 шаг переживает выкат: копия в базе (`quest-steps.ts`), на
 * старте `restoreSteps` поднимает её обратно.
 */
export const pendingRobloxNick = durableNickSteps("tg");

// ── Квест «ник → что нашли → как сделаем» (общий с сайтом) ───────────────────

/**
 * Разбор аккаунта, показанный покупателю последним.
 *
 * Держим ЦЕЛИКОМ, а не один выбранный пасс: подтверждение оформляет заказ по
 * всему набору (заказ на 2000 закрывается парой пассов), а ветка ключа
 * пересчитывает план по тому, что мы только что создали. Без сохранённого
 * плана «Подтвердить» пришлось бы гонять поиск по нику заново.
 *
 * С 14.12.2026 план переживает выкат (`quest-steps.ts`): «Подтвердить» на
 * карточке, присланной до выката, больше не отвечает «Проверка устарела».
 */
export type QuestPlanState = StoredQuestPlan;

export const questPlans = durableQuestPlans("tg");

/**
 * Покупатель в ветке «сделаем за тебя»: следующее текстовое сообщение — это
 * Open Cloud ключ, а не ник и не ссылка. Стейт отдельный, потому что ключ
 * приходит обычным текстом и его нельзя спутать с чем-то ещё: сообщение с ним
 * бот удаляет сразу после чтения.
 *
 * С 14.12.2026 шаг переживает выкат: копия в базе (`durable-map.ts`), на
 * старте `restoreSteps` поднимает её обратно. `soft` — ключ попросили прямо
 * в карточке «Проверили аккаунт» (13.12.2026): вопрос своими словами идёт
 * обычным маршрутом, без «это не похоже на ключ».
 */
export const pendingApiKey = durableKeySteps("tg");

/**
 * То же, но для ПРЯМОГО заказа: у него ещё нет ни кода, ни заказа в базе —
 * только цена пасса, который надо создать, и ник. Отдельный стейт, потому что
 * возврат после создания идёт не в квест WB, а в итог прямого заказа.
 */
export const pendingDirectKey = new Map<number, { nick: string; targets: number[] }>();

/** Ключ, ждущий ссылку на игру (игры по нику не видны). Только память, 15 минут. */
export const heldGameKeys = createHeldApiKeyStore();

/** Ключ с другого аккаунта ждёт «робуксы на владельца ключа?» (11.12.2026). */
export const keyOwnerSwitch = createKeyOwnerSwitchStore();

/**
 * О чём бот просил последним отказом по ключу (13.12.2026, `key-wait.ts`):
 * повтор на «не то» — про то же самое, а не всегда «жду ссылку на игру».
 */
const keyAskMap = durableKeyAsks("tg");
export const keyAsks = createKeyAskStore(undefined, undefined, keyAskMap);

/**
 * Шаги квеста — из базы после выката (Волна 2, 14.12.2026): ключ и последняя
 * просьба по ключу, ник, показанный план. Не вышло — работаем на памяти.
 */
export async function restoreSteps(db: DurableDb): Promise<{ steps: number; asks: number; nicks: number; plans: number }> {
  const [steps, asks, nicks, plans] = await Promise.all([
    pendingApiKey.hydrate(db),
    keyAskMap.hydrate(db),
    pendingRobloxNick.hydrate(db),
    questPlans.hydrate(db),
  ]);
  return { steps, asks, nicks, plans };
}

/** Промахи подряд на шаге ключа: второй — менеджер (`KEY_WAIT_MAX_MISSES`). */
export const keyWaitMisses = createMissCounter();
