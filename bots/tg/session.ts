/**
 * In-memory session state for the Telegram bot.
 *
 * Survives within a single process lifetime. On restart the user simply
 * re-sends /start CODE to re-enter the flow. For HA/multi-replica deployments
 * replace this with a Redis-backed store.
 *
 * Шаги квеста (ключ, просьба по ключу, ник, показанный план) и шаги меню
 * (мастер прямого заказа, ключ в нём, почта для чека, «Сменить ник») с 14.12.2026
 * пишутся ещё и в базу (`durable-map.ts`) и переживают выкат — `restoreSteps`;
 * правки «на месте» дописывает `syncSteps`, перед остановкой — `saveSteps`.
 */

import { createHeldApiKeyStore, createKeyOwnerSwitchStore } from "../shared/held-api-key";
import { saveDurable, syncDurable, type DurableDb } from "../shared/durable-map";
import { createKeyAskStore, createMissCounter, durableKeyAsks, durableKeySteps } from "../shared/key-wait";
import { durableNickSteps, durableQuestPlans, type StoredQuestPlan } from "../shared/quest-steps";
import {
  durableDirectFlows,
  durableDirectKeys,
  durableNickEdits,
  durableReceiptEmails,
} from "../shared/menu-steps";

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

export type { DirectFlowState, DirectFlowStep } from "../shared/menu-steps";

/**
 * Мастер прямого заказа «сумма → бонус → ник → пасс → итог». Роутер правит шаг
 * «на месте» (`flow.step = "summary"`) — в базу такие правки дописывает
 * `syncSteps` (раз в 5 с и перед остановкой). С 14.12.2026 переживает выкат:
 * кнопки итога, присланного до выката, больше не отвечают «Начните заново».
 */
export const pendingDirectFlow = durableDirectFlows();

/** «Сменить ник» из меню: следующий текст — новый ник (с 14.12.2026 — с копией в базе). */
export const pendingNickEdit = durableNickEdits();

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

/**
 * Customer is entering the fiscal-receipt email after choosing a bot payment route.
 * С 14.12.2026 — с копией в базе: почта, присланная после выката, создаёт оплату.
 */
export const pendingDirectPaymentEmail = durableReceiptEmails();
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
 * С 14.12.2026 — с копией в базе (`menu-steps.ts`).
 */
export const pendingDirectKey = durableDirectKeys();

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

/** Все карты шага с копией в базе — для подъёма, `syncSteps` и `saveSteps`. */
const durableSteps = [
  pendingApiKey,
  keyAskMap,
  pendingRobloxNick,
  questPlans,
  pendingDirectFlow,
  pendingDirectKey,
  pendingDirectPaymentEmail,
  pendingNickEdit,
] as const;

/**
 * Шаги — из базы после выката (Волна 2, 14.12.2026): ключ и последняя просьба
 * по ключу, ник, показанный план, шаги меню. Не вышло — работаем на памяти.
 */
export async function restoreSteps(
  db: DurableDb,
): Promise<{ steps: number; asks: number; nicks: number; plans: number; menu: number }> {
  const [steps, asks, nicks, plans, flows, directKeys, emails, nickEdits] = await Promise.all([
    pendingApiKey.hydrate(db),
    keyAskMap.hydrate(db),
    pendingRobloxNick.hydrate(db),
    questPlans.hydrate(db),
    pendingDirectFlow.hydrate(db),
    pendingDirectKey.hydrate(db),
    pendingDirectPaymentEmail.hydrate(db),
    pendingNickEdit.hydrate(db),
  ]);
  return { steps, asks, nicks, plans, menu: flows + directKeys + emails + nickEdits };
}

/** Дописать в базу правки шага «на месте» (мастер прямого заказа). Бот зовёт раз в 5 с. */
export function syncSteps(): number {
  return syncDurable(durableSteps);
}

/** Перед остановкой бота: дописать и дождаться записи шагов (не дольше 3 с). */
export function saveSteps(): Promise<void> {
  return saveDurable(durableSteps);
}

/** Промахи подряд на шаге ключа: второй — менеджер (`KEY_WAIT_MAX_MISSES`). */
export const keyWaitMisses = createMissCounter();
