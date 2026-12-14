import path from "node:path";
/**
 * All Telegraf handler registrations for the TG bot.
 *
 * Import order matters: register command/text/photo handlers BEFORE the
 * generic fallback so Telegraf's middleware chain routes correctly.
 */

import { offerInBot } from "./order-contacts-tg";
import { CODE_VIAS, notifyOrderWatchers, statusWord } from "../shared/order-contacts";
import { BIND_STALE_TEXT, bindFailureText, consumeBindToken, parseBindStart } from "../shared/bot-bind";
import { linkOrMergeVerifiedIdentity } from "../shared/account-merge";
import { codeOrdersStatusText } from "../shared/customer-orders";
import { Telegraf, Markup, type Context } from "telegraf";
// telegraf/types re-exports the full typegram surface (official subpath export)
import type { User as TGUser } from "telegraf/types";
import { orderPinMarkupTg, orderPinText, recordOrderPin } from "../shared/order-pin";
import { db, getCustomerStatus, getGreeting, getIdleGreeting } from "../shared/db";
import { vkSend, vkSendPhoto, stripHtml, tgSend, tgMessageId, escapeHtml } from "../shared/notify";
import { getSbpQrBuffer } from "../shared/sbp";
import { grantDirectDiscountOnCompletion } from "../shared/direct-discount";
import { sendAdminReviewCard, notifySupportShown, notifyUserHurdle, notifyAdminsRetailBuyout, sendAdminPaymentCard, CB, ADMIN_IDS, DIRECT_PACKS, directPrice, customRate, BONUS_MIN_PACK, CUSTOM_MIN, CUSTOM_MAX, ROBLOX_NICK_RE, generateDirectCode, formatUserHandleHtml, orderCode } from "../shared/admin";
import { assertOrderBuyable } from "../shared/order-hold";
import {
  cancelIntake,
  clipProblemText,
  intakeAckText,
  intakeCancelText,
  intakePromptText,
  intakeRepeatText,
  isIntakeCancel,
  isUsableProblem,
  looksLikeFlowInput,
  openIntake,
  readIntake,
  takeIntake,
  type SupportIntakeDb,
} from "../shared/support-intake";
import { REVOKED_CODE_REFUSAL, isRevokedCode } from "../shared/wb-code-revocation";
import { pendingLink, pendingReview, explicitReviewAt, pendingPhotoKind, pendingRejectionReason, pendingReviewRejectReason, linkFailCounts, pendingDirectFlow, pendingDirectPaymentEmail, pendingNickEdit, pendingPaymentDetails, pendingPaymentScreenshot, pendingRobloxNick, pendingApiKey, pendingDirectKey, heldGameKeys, keyOwnerSwitch, keyAsks, keyWaitMisses, questPlans, type LinkFailState, type DirectFlowState, type LinkState } from "./session";
import { getGamepassDetails, getGamepassProductInfo, purchaseGamepassVerified, getRobuxBalance, resetPurchaseCsrf, keyOwnerName, verifyGamePassKeyBridgeFirst } from "../shared/roblox";
import { buildGamepassPurchaseScript, gamepassPageUrl } from "../shared/roblox-purchase-script";
import { searchGamepassesByNick, type GamepassSearchOutcome } from "../shared/gamepass-search";
import { parseExperienceRef, type GamesVisibility } from "../shared/roblox-owned-games";
import {
  createTargetsFor,
  isAllowedPartAmount,
  netFromPrice,
  planFromOwned,
  targetsToCreate,
  type CheckPlan,
  type OwnedPass,
  type PlanPart,
} from "../shared/gamepass-plan";
import {
  QUEST,
  guideUrlFor,
  keyStartScreen,
  planIsReady,
  questForkScreen,
  questKeyFailScreen,
  questKeyScreen,
  questKeyWorkingText,
  questStoredKeyWorkingText,
  questNoAccountScreen,
  questResultScreen,
  type AccountFacts,
  type QuestScreen,
} from "../shared/gamepass-quest";
import { gamepassAutocreateEnabled } from "../shared/gamepass-autocreate-flag";
import { gateCheckLines, SUB_GATE_WHY, subGateOrderText } from "../shared/sub-gate";
import {
  createPassesByKey,
  createPassesWithStoredKey,
  hasStoredKeyFor,
  looksLikeApiKey,
  recordAutocreateTrace,
} from "../shared/gamepass-autocreate";
import { keyCreateSuccessText, keyCreateVerdict, keyOtherAccountVerdict, keyParkedVerdict, keyStoredVerdict } from "../shared/gamepass-create-messages";
import { operatorWroteRecently, quietKeyAdminText, quietKeyBuyerText } from "../shared/key-quiet";
import { BUYOUT_QUEUE_STATUSES, PROBLEM_ORDER_STATUSES, moveOrder, planOrderMove, recordOrderMove, type OrderMoveDb } from "../shared/order-status";
import { scopeHelp } from "../shared/no-place";
import { adminTargets, adminTargetsForNotice, chronicleInChat, groupSafeMarkup, replyToRootFor } from "../shared/admin-route";
import { parseGamepassRef, parseGamepassUrl } from "../shared/gamepass-id";
import { noteProbableNick } from "../shared/nick";
import { placeHelpAdminText, recordPlaceHelp, shouldNotifyPlaceHelp, type PlaceHelpClient } from "../shared/no-place-notice";
import { clearGamepassFails, reportGamepassFail, type GamepassFailReason } from "../shared/gamepass-stuck-notice";
import { heldOrderBuyerText, isOrderHeld } from "../shared/held-order-notice";
import { parkRobloxKey } from "../shared/parked-key";
import { checkKeyWithoutOrder, keyNoOrderAdminText, keyNoOrderBuyerText, NO_ORDER_PARK_REASON } from "../shared/key-no-order";
import { forgetTgKeyAlbum, keyAlbumBuffers, rememberTgKeyAlbum, tgKeyAlbumFileIds } from "../shared/key-album";
import { createChangeNickWindow, nickChangeAllowedFor, nickChangeTooLateText } from "../shared/change-nick-window";
import { RBXRUBY_BUSY_TEXT, lockManualBuyBot, rbxrubyOpenFor } from "../shared/rbxruby-guard";
import { grantReviewBonusTx, processReviewClaim } from "../shared/review-claim";
import { classifyBuyerInput, errText, recordBuyerDeadEnd, STRAY_KEY_STATUSES, type BuyerStepClient, type StrayKeyDb } from "../shared/buyer-step";
import { escapeReviewReason, normalizeCustomReviewReason, REVIEW_REJECT_REASONS, reviewRejectReasonText } from "../shared/review-reject";

/** Узкие представления `db` для шага геймпасса — без `any`. */
const stepDb = db as unknown as BuyerStepClient;
const strayKeyDb = db as unknown as StrayKeyDb;
/** Статус заказа меняем через `moveOrder` (статус + журнал + проверка перехода). */
const moveDb = (): OrderMoveDb => db as unknown as OrderMoveDb;
/** Кто меняет статус кнопкой из бота: админ — ручное действие, переход любой. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tgAdminActor(ctx: any): string {
  const f = ctx?.from;
  return `admin:${f?.username ? `@${f.username}` : f?.first_name ?? f?.id ?? "?"}`;
}
import { auditGamepassSubmitted, ORDER_AUDIT_TYPE, type OrderAuditClient } from "../shared/order-audit";
import { countPreviousOrders } from "../shared/order-loyalty";
import { corridorHoldText, createCorridorOverride, findUnfinishedCorridorOrder, type CorridorGuardClient } from "../shared/corridor-guard";
import { resolveWbOrderSource, wbDbsBadgeLine, wbOrderSourceLabel } from "../shared/wb-order-source";
import { resolveReviewEligibility, reviewIneligibleMessage, REVIEW_BONUS_AMOUNT, REVIEW_BONUS_EXPIRY_DAYS } from "../shared/review-eligibility";
import { buildCompletedMessages, COMPLETED_IMAGE, COMPLETED_MSG1_BUTTON, completedMsg1Keyboard } from "../shared/completed-messages";
import { effectExtra, withoutEffectOnError, TG_REACTION, reactionPayload } from "../shared/tg-flair";
import { vkUploadMessagePhoto } from "../shared/vk-photo";
import { readFile } from "node:fs/promises";
import { checkPendingScreenshot, pendingOkReplyText, isWrongPage, wrongPageReplyText, type PendingCheck } from "../shared/pending-ocr";
import { PENDING_MENU_BUTTON, PENDING_PAGE_BUTTON, PENDING_PAGE_URL, pendingInfoText } from "../shared/pending-info";
import { robuxWaitText } from "../shared/robux-wait";
import { PASS_ID_IMAGE, PASS_ID_IMAGE_CAPTION, passIdHelpText } from "../shared/passid-help";
import { tryTgAi } from "./tg-ai";
import { fetchSupportImage, isConversationalText, SCREENSHOT_OWN_FLOW_RE } from "../shared/support-ai";
import { KEY_WAIT_MAX_MISSES, STEP_SCREENSHOT_TEXT, keyStepForAi, keyWaitOffersStoredRetry, keyWaitRepromptText, textStepForAi, type TextStep } from "../shared/key-wait";
import { reviewPitchDue, robuxGotCardText } from "../shared/robux-got-card";
import { GP_HIDDEN_ITEM, STAGE_KEYS, faqContextLines, faqStage, gpPassPrice, personalFaqAnswer, priceLabelSuffix, stageNextLine, type FaqStage } from "../shared/smart-faq";
import {
  buildRobuxEtaReply, buildRobuxEtaShort, isRepeatEtaQuestion, NO_ROBUX_BUTTON,
  loadRobuxEtaOrders, ROBLOX_TRANSACTIONS_URL, type RobuxEtaDb,
  robuxSelfCheckText, robuxPendingSeenText, isArrivalQuestion,
  selfCheckTarget, selfCheckButtons, robuxPendingWhereText, robuxScreenshotRequestText,
  robuxScreenshotRepeatText, intakeNeedsScreenshot, ROBUX_LOW_PENDING_CONTEXT,
  activeOrderLeadText, type SelfCheckContext, SURVEY_CMD, ROBUX_CONFIRM,
  isPendingScreenshotContext, ROBUX_LOW_PENDING_RETRY_CONTEXT,
  PHOTO_KIND_CMD, PHOTO_KIND_BUTTONS, PHOTO_KIND_TTL_MS, EXPLICIT_REVIEW_TTL_MS, photoKindQuestionText, pendingPhotoReplyText,
} from "../shared/robux-eta";
import { recordCompletedNotice } from "../shared/notice-delivery";
import { requoteForPass } from "../shared/direct-requote";
import { priceMismatchText } from "../shared/direct-gamepass-copy";
import { expectedGamepassPrice } from "../shared/gamepass-plan";
import {
  acceptDirectSelection,
  directKeyTargets,
  directNeedsScreen,
  directPartsLines,
  directPlan,
  intentPartsJson,
  mergeOwned,
  readyParts,
  type DirectPlanScreen,
} from "../shared/direct-plan";
import { intentPartsRows, passChecklist, priceMismatchMessage } from "../shared/gamepass-acceptance";
import { buildBuyerMenuText } from "../shared/buyer-menu";
import { passFitsAmount } from "../shared/direct-requote";
import { loadRobloxApiKeyForUser, rememberRobloxApiKey, type RobloxApiKeyClient } from "../shared/roblox-api-key-store";
import { formatOrderAge } from "../shared/order-age";
import { confirmGpWatch, declineGpWatch } from "../shared/gp-watch-confirm";
import { twaLaunchUrl } from "../shared/twa-link";
import { tgActor, assertOwnsIntent } from "../shared/ownership";
import { applyBonusDeltaTx, revertOrderBenefits, BONUS_REASONS, directOrderBonusKey } from "../shared/order-benefits";
import { extractGamepassId } from "../shared/gamepass-id";
import { buildAdminKeyboard } from "./admin";
import { buildOrderProfitSnapshot } from "../shared/order-profit";
import { WEB_LOGIN_APPROVE_CB, WEB_LOGIN_ASK_TEXT, WEB_LOGIN_DONE_TEXT, WEB_LOGIN_STALE_TEXT, approveWebLogin, buildTelegramWebLoginUrl, parseTelegramWebLoginStart, parseWebLoginApprove } from "../shared/telegram-web-login";
import { browserFailureMessage, getBrowserSession, isBrowserInfrastructureFailure } from "../shared/browser-purchase";
import { createBotPayment, isTerminalBotPaymentError, type BotPaymentMethod } from "../shared/bot-payment-api";
import {
  allowDeliveryCodeAttempt,
  findDbsOrderByDeliveryCode,
  isServiceOwned,
  linkWbOrderToBuyer,
} from "../shared/wb-buyer-link";
import { notifyDbsBuyerFoundLate, notifyDbsUnknownDeliveryCode } from "../shared/wb-delivery-admin-notify";
import { dbsRef, noteDbsBuyerSignedIn, refreshDbsCardByCode } from "../shared/wb-dbs-thread";
import { recordOrderCardRoot, orderThreadRoots, replyToRoot } from "../shared/order-thread";
import { formatAdminNotice, orderRef } from "../shared/notify-format";
import { TG_HELP_START } from "../shared/bot-links";
import { wbGateUrl } from "../shared/wb-gate-link";
import {
  allowConflictAlert,
  buildXlinkPayload,
  confirmXlink,
  linkClaimantToCodeOwner,
  parseXlinkPayload,
  resolveCodeClaim,
  type CodeOwner,
  type ConflictReason,
} from "../shared/cross-platform-claim";
import {
  xlinkAdminNotice,
  xlinkConflictText,
  xlinkLinkedText,
  xlinkOwnerAskText,
  xlinkOwnerConfirmedText,
  xlinkWaitingText,
} from "../shared/cross-platform-notify";
import { SUPPORT_METRIC_EVENT, isRobuxSupportContext, recordSupportMetric } from "../shared/support-metric";
import { CODES_CB, CODES_MENU_BTN } from "../shared/codes-shop";
import {
  BUYER_HINT_CONTEXT, BUYER_HINT_REQUEST_TEXT, extractBuyerHints, findOrderByBuyerHints, matchedByLabel,
} from "../shared/buyer-contact";
import {
  ACTIVE_ORDER_STATUSES as ACTIVE_STATUSES,
  CHANGEABLE_ORDER_STATUSES,
  findLiveOrders,
  findRelevantOrder as findRelevantOrderIn,
  orderPickerLabel,
  pickRelevantLiveOrder,
} from "../shared/active-order";

// ── Constants ─────────────────────────────────────────────────────────────────

const SUPPORT_URL = "https://t.me/RobloxBank_PA";

// Persistent reply keyboard labels (shown below TG input field)
const MENU_BTN = {
  direct: "💎 Купить напрямую",
  order:  "📦 Мой заказ",
  guide:  "📖 Инструкция",
  faq:    "❓ Частые вопросы",
  pending: PENDING_MENU_BUTTON,
} as const;

function menuReplyKb() {
  // 15.11.2026: коды и приглашения — первым рядом (обработчики в ./codes-shop.ts).
  return Markup.keyboard([
    [CODES_MENU_BTN.codes, CODES_MENU_BTN.invite],
    [MENU_BTN.direct, MENU_BTN.order],
    [MENU_BTN.guide,  MENU_BTN.faq],
    [MENU_BTN.pending],
  ]).resize();
}

/** Format a ruble amount with thousands separator, e.g. 3500 → "3 500 ₽". */
function fmtRub(n: number): string {
  if (n >= 1000) return `${Math.floor(n / 1000)} ${String(n % 1000).padStart(3, "0")} ₽`;
  return `${n} ₽`;
}

const RECEIPT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function botPaymentChoiceKb(intentId: string) {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "https://robloxbank.ru").replace(/\/$/, "");
  return Markup.inlineKeyboard([
    [Markup.button.callback("🌐 Оплатить на сайте", CB.directPaySite(intentId))],
    [Markup.button.callback("🏦 Эквайринг в боте", CB.directPayBank(intentId))],
    [Markup.button.callback("💳 Перевод по реквизитам", CB.directPayManual(intentId))],
    [Markup.button.url("Оферта", `${base}/legal/offer`), Markup.button.url("Политика", `${base}/legal/policy`)],
    [Markup.button.callback("❌ Отменить", CB.userCancelIntent(intentId))],
  ]);
}

async function completeTelegramBotPayment(ctx: any, intentId: string, method: BotPaymentMethod, receiptEmail: string) {
  const result = await createBotPayment({
    intentId,
    method,
    receiptEmail: receiptEmail.toLowerCase(),
    platform: "TG",
    subject: String(ctx.from.id),
  });
  const amount = fmtRub(result.amountKopecks / 100);
  if (method === "MANUAL_TRANSFER" && result.manual) {
    pendingPaymentScreenshot.set(ctx.from.id, result.orderId);
    await ctx.reply(
      `💳 <b>Перевод по реквизитам</b>\n\n` +
      `Банк: <b>${escapeHtml(result.manual.bank)}</b>\n` +
      `Получатель: <b>${escapeHtml(result.manual.recipient)}</b>\n` +
      `Телефон: <code>${escapeHtml(result.manual.phone)}</code>\n` +
      `Сумма: <b>${amount}</b>\n\n` +
      `Переведи точную сумму и пришлите сюда скриншот чека фотографией. Менеджер подтвердит оплату вручную.`,
      { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.url("📊 Статус заказа", result.statusUrl)]]) },
    );
  } else if (method === "SITE") {
    await ctx.reply(
      `🌐 <b>Оплатить на сайте будет удобнее</b>\n\nВсё уже подгружено: заказ, геймпасс, сумма ${amount} и email для чека. Откройте страницу — останется только нажать «Оплатить».`,
      { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.url("🌐 Открыть готовый заказ", result.statusUrl)]]) },
    );
  } else {
    await ctx.reply(
      `🏦 <b>Оплата через Т‑Банк</b>\n\nСумма: <b>${amount}</b>. Оплата подтверждается автоматически — скриншот не нужен.`,
      { parse_mode: "HTML", ...Markup.inlineKeyboard([
        [Markup.button.url("🔐 Оплатить в Т‑Банке", result.paymentUrl!)],
        [Markup.button.url("📊 Статус на сайте", result.statusUrl)],
      ]) },
    );
  }
}

/* Email, уже присланный в этой сессии: повторный выбор способа после отказа
   не должен снова просить email (см. VK, 05.11.2026). */
const tgReceiptEmails = new Map<number, string>();

/**
 * Отказ подготовить оплату. Неповторяемый (пасс, срок, бонус) — «Оформить
 * заново», а не кнопки способов: те вели в петлю «способ → email → отказ».
 */
async function replyTelegramPaymentFailure(ctx: any, intentId: string, error: unknown, afterEmail: boolean) {
  const reason = escapeHtml(error instanceof Error ? error.message : "Не удалось подготовить оплату");
  const emailOk = afterEmail ? "✅ Email принят.\n\n" : "";
  if (isTerminalBotPaymentError(error)) {
    await ctx.reply(`${emailOk}❌ ${reason}.`, {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([[Markup.button.callback("💎 Оформить заново", CB.startDirect)]]),
    });
    return;
  }
  await ctx.reply(`${emailOk}❌ ${reason}. Выберите способ ещё раз — email вводить заново не нужно.`, {
    parse_mode: "HTML",
    ...botPaymentChoiceKb(intentId),
  });
}

async function startTelegramBotPayment(ctx: any, intentId: string, method: BotPaymentMethod) {
  const user = await db.user.findUnique({ where: { tgId: String(ctx.from.id) }, select: { email: true } });
  const knownEmail = user?.email ?? tgReceiptEmails.get(ctx.from.id);
  if (knownEmail) {
    await completeTelegramBotPayment(ctx, intentId, method, knownEmail);
    return;
  }
  pendingDirectPaymentEmail.set(ctx.from.id, { intentId, method });
  await ctx.reply(
    `🧾 <b>Email для электронного чека</b>\n\nПришлите email одним сообщением. После этого подготовлю оплату автоматически.\n\nПродолжая, вы принимаете оферту и политику конфиденциальности.`,
    { parse_mode: "HTML" },
  );
}

/** Visual step indicator: ● ● ○ ○ ○  Шаг 2 · Подтверждение */
// Ф4: число шагов динамическое — 4 без экрана «Бонус», 5 с ним (О1).
function stepBar(current: number, total: number, label: string): string {
  const bar = Array.from({ length: total }, (_, i) => i < current ? "●" : "○").join(" ");
  return `${bar}  <b>Шаг ${current}/${total} · ${label}</b>`;
}

/** Номер и total шага для фаз после выбора пака (сдвиг на −1 без экрана «Бонус»). */
function dirStep(flow: { hasBonusStep?: boolean }, phase: "nick" | "gamepass" | "summary"): [number, number] {
  const base = { nick: 3, gamepass: 4, summary: 5 }[phase];
  return flow.hasBonusStep ? [base, 5] : [base - 1, 4];
}

// ── Клавиатура паков прямого заказа (PLAN +5.C) ──────────────────────────
// Шаг 1 компактный: [🔄 прошлый пак] + топ-3 (500/1000/2000) + «📋 Все паки»
// + [✏️ Своё][❌ Отменить]. Полный каталог раскрывается редактированием
// того же сообщения.

const FEATURED_PACKS = [500, 1000, 2000];

function packBtnLabel(amt: number, userBonus: number, rubleDiscount: number): string {
  const tag = userBonus > 0 && amt >= BONUS_MIN_PACK ? ` +${userBonus}🎁` : "";
  const basePrice = directPrice(amt);
  const price = rubleDiscount > 0 ? Math.max(0, basePrice - rubleDiscount) : basePrice;
  return `${amt}${tag} R$ — ${fmtRub(price)}`;
}

/** Компактный первый экран выбора пака. */
function buildPackKb(userBonus = 0, rubleDiscount = 0, lastOrderAmount?: number) {
  const buttons: ReturnType<typeof Markup.button.callback>[][] = [];
  if (lastOrderAmount && DIRECT_PACKS.includes(lastOrderAmount)) {
    buttons.push([Markup.button.callback(
      `🔄 ${packBtnLabel(lastOrderAmount, userBonus, rubleDiscount)}`,
      CB.directPack(lastOrderAmount)
    )]);
  }
  buttons.push(FEATURED_PACKS.map(amt =>
    Markup.button.callback(packBtnLabel(amt, userBonus, rubleDiscount), CB.directPack(amt))
  ));
  buttons.push([Markup.button.callback("📋 Все паки (100–2000)", CB.directCatalog)]);
  buttons.push([
    Markup.button.callback("✏️ Своё количество", CB.customDirect),
    Markup.button.callback("❌ Отменить", CB.cancelDirect),
  ]);
  return Markup.inlineKeyboard(buttons);
}

/** Полный каталог: все 10 паков по 2 в ряд + сервисные ряды. */
function buildPackCatalogKb(userBonus = 0, rubleDiscount = 0) {
  const buttons: ReturnType<typeof Markup.button.callback>[][] = [];
  for (let i = 0; i < DIRECT_PACKS.length; i += 2) {
    buttons.push(DIRECT_PACKS.slice(i, i + 2).map((amt: number) =>
      Markup.button.callback(packBtnLabel(amt, userBonus, rubleDiscount), CB.directPack(amt))
    ));
  }
  buttons.push([
    Markup.button.callback("✏️ Своё количество", CB.customDirect),
    Markup.button.callback("❌ Отменить", CB.cancelDirect),
  ]);
  buttons.push([Markup.button.callback("◀️ Назад", CB.directCompact)]);
  return Markup.inlineKeyboard(buttons);
}

/** Параметры клавиатуры паков (бонус/скидка/прошлый пак) — для катал./возврата. */
async function getDirectKbParams(tgId: string): Promise<{ bonus: number; rubleDiscount: number; lastOrderAmount?: number }> {
  const u = await db.user.findUnique({
    where: { tgId },
    select: { id: true, balance: true, bonusExpiresAt: true, rubleDiscount: true },
  }).catch(() => null);
  const now = new Date();
  const rawBonus = u?.balance ?? 0;
  const bonusExpired = u?.bonusExpiresAt ? u.bonusExpiresAt <= now : false;
  const bonus = rawBonus > 0 && !bonusExpired ? rawBonus : 0;
  const rubleDiscount = u?.rubleDiscount ?? 0;
  let lastOrderAmount: number | undefined;
  if (u?.id) {
    const lastOrder = await db.wbOrder.findFirst({
      where: { userId: u.id, status: "COMPLETED", isDirectOrder: true },
      orderBy: { createdAt: "desc" },
      select: { amount: true },
    }).catch(() => null);
    if (lastOrder) lastOrderAmount = lastOrder.amount;
  }
  return { bonus, rubleDiscount, lastOrderAmount };
}


// ── FAQ / Self-service (replaces support in the first 24h) ────────────────

const FAQ_ITEMS: { key: string; label: string; answer: string; buttons?: { label: string; cb: string }[][] }[] = [
  { key: "when_buy",  label: "⏳ Когда выкупят?",           answer: "Сейчас у Roblox задержки, поэтому выкуп может занять до нескольких суток — часто получается быстрее. Заказ стоит в очереди и никуда не пропадёт.\nКак только выкупим — бот пришлёт уведомление прямо сюда. Ничего делать не нужно, просто ждите 👌" },
  { key: "when_rbx",  label: "💎 Когда придут робуксы?",    answer: "После выкупа робуксы сразу на вашем аккаунте — в статусе <b>Pending</b>. Так Roblox делает с каждой покупкой геймпасса.\n\n<b>Если робуксы в Pending — с нашей стороны всё сделано.</b> Дальше всё зависит от Roblox: когда перевести их на баланс, он решает сам, и ускорить это нельзя. " + robuxWaitText("vy") + "\n\nПроверить: <a href=\"https://www.roblox.com/transactions\">roblox.com/transactions</a> → строка <b>Pending Robux (Ожидание робуксов)</b>, там должна быть сумма заказа.\n⚠️ Страница открывается только в браузере — в приложении Roblox её нет." },
  // Ф6.1 (2026-07-12): механика бонуса — одно место правды review-eligibility.ts.
  { key: "bonus",     label: "🎁 Бонус за отзыв",           answer: `За отзыв на Wildberries дарим <b>+${REVIEW_BONUS_AMOUNT} R$</b> к следующей прямой покупке в RobloxBank.\n\nКак получить:\n1. Оставьте отзыв <b>с текстом и фото</b> (только оценка не подойдёт).\n2. Пришлите скриншот сюда фотографией (не файлом).\n3. После проверки бонус появится на балансе на ${REVIEW_BONUS_EXPIRY_DAYS} дней.\n\nВажно: отдельно ${REVIEW_BONUS_AMOUNT} R$ не выдаются и к покупке на WB не добавляются. Оформите следующий прямой заказ в боте или на robloxbank.ru — бонус автоматически увеличит его номинал.`,
    buttons: [[{ label: "📸 Прислать отзыв", cb: "review_hint" }, { label: "💎 Купить напрямую", cb: "start_direct" }]] },
  { key: "what_now",  label: "🤔 Что мне делать сейчас?",   answer: "Если заказ <b>оформлен</b> — просто ждите. Бот сам пришлёт уведомление, когда геймпасс будет выкуплен.\n\nЕсли ещё <b>не создал геймпасс</b> — откройте 📖 Инструкцию и пройди все шаги." },
  { key: "wrong_gp",  label: "✏️ Не тот геймпасс/ник",     answer: "Нажмите кнопку <b>«✏️ Сменить ник Roblox»</b> в карточке заказа — можно перевыбрать ник и геймпасс в любой момент до выкупа." },
  // 🧭 15.11.2026: ответ строится под заказ (`personalFaqAnswer`).
  { key: GP_HIDDEN_ITEM.key, label: GP_HIDDEN_ITEM.label, answer: personalFaqAnswer(GP_HIDDEN_ITEM.key, null, "none", "html", "tg") ?? "" },
  { key: "how_gp",    label: "📖 Как создать геймпасс?",    answer: "Полная пошаговая инструкция — по кнопке 📖 ИНСТРУКЦИЯ в меню.\n\nВкратце: зайдите на create.roblox.com → выберите свою игру → Monetization → Passes → Create Pass → поставьте нужную цену → сохраните." },
  { key: "price",     label: "💰 Какую цену ставить?",      answer: "Цена геймпасса = <b>номинал ÷ 0.7</b> (округлённо вверх).\n\nНапример: 500 R$ → <b>715 R$</b>, 1000 R$ → <b>1429 R$</b>.\n\nТочная цена написана в карточке заказа и в инструкции." },
  { key: "managed",   label: "⚠️ Managed pricing?",         answer: "<b>Managed pricing</b> (региональные цены) должен быть <b>ОТКЛЮЧЁН</b>.\n\nЕсли он включён — Roblox автоматически меняет цену геймпасса и мы <b>не сможем</b> его выкупить. Робуксы вы получите только когда всё будет сделано правильно.\n\nПроверьте: Passes → ваш пасс → ☰ → Sales → переключатель <b>Managed pricing = OFF</b>.\n\nПо умолчанию он отключён, но если случайно включил — отключите и нажмите <b>Save Changes</b>." },
];

function faqBtn() {
  return Markup.button.callback("❓ Частые вопросы", CB.faq);
}

function orderAgeMsFromOrder(order: any): number {
  if (!order?.createdAt) return Infinity;
  return Date.now() - new Date(order.createdAt).getTime();
}

const SUPPORT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function faqOrSupportBtn(order: any, label?: string, ctxKey = "general", ctx?: any) {
  if (order && orderAgeMsFromOrder(order) < SUPPORT_COOLDOWN_MS) {
    return faqBtn();
  }
  return supportBtn(label, ctxKey, ctx);
}

// ── Support contact (Progressive Disclosure) ────────────────────────────────

/** In-bot support button.
 *
 *  Wired as a `callback_data` button (not URL) so a real tap lands the
 *  `sup:<ctxKey>` callback in the bot; only THEN we send the full SOS alert
 *  to admins. At show-time, if `ctx` is provided, we fire a much smaller
 *  "user hurdle" heads-up (one line, no 🆘) so admins can react proactively
 *  to a stuck user without being misled by a false-positive SOS.
 *
 *  The previous URL-button design fired SOS at show-time because URL buttons
 *  give the bot no callback to hook — that's been replaced with the explicit
 *  callback flow handled in the `sup:` branch of the cbq handler. */
function supportBtn(label = "💬 Написать в поддержку", ctxKey = "general", ctx?: any) {
  if (ctx?.from) void fireHurdleAlert(ctx, ctxKey);
  return Markup.button.callback(label, CB.supTap(ctxKey));
}

/**
 * Закреп «Код вашего заказа» (01.11.2026). Уходит ДО приветствия, чтобы
 * кнопка инструкции оставалась последним сообщением. Не вышло закрепить —
 * карточка всё равно в чате; ошибка не мешает активации.
 */
async function pinOrderCodeTg(ctx: any, code: string, denomination: number): Promise<void> {
  try {
    const sent = await ctx.reply(orderPinText({ code, amount: denomination, stage: "wait", format: "html" }), { parse_mode: "HTML", reply_markup: orderPinMarkupTg("wait", code) });
    if (sent?.message_id && ctx.chat?.id) {
      await ctx.telegram.pinChatMessage(ctx.chat.id, sent.message_id, { disable_notification: true });
      // Дальше карточку правит свип (bots/shared/order-pin.ts) по мере выкупа.
      await recordOrderPin(db, code, { platform: "TG", chatId: String(ctx.chat.id), messageId: sent.message_id, stage: "wait" });
    }
  } catch (err) {
    console.warn("[TG] закреп кода заказа:", (err as Error)?.message ?? err);
  }
}

/** Клиент БД для ожидания описания проблемы (`User.supportIntakeAt/Ctx`). */
const intakeDb = db as unknown as SupportIntakeDb;

/** Код и номинал заказа, о котором почти наверняка пойдёт разговор. */
async function supportOrderHint(ctx: any): Promise<{ wbCode?: string; denomination?: number }> {
  let wbCode = pendingLink.get(ctx.from.id)?.wbCode ?? pendingRobloxNick.get(ctx.from.id)?.wbCode;
  let denomination = pendingLink.get(ctx.from.id)?.denomination;
  if (!wbCode) {
    try {
      const u = await db.user.findUnique({ where: { tgId: String(ctx.from.id) }, select: { id: true } });
      if (u) {
        const o = await db.wbOrder.findFirst({
          where: { userId: u.id }, orderBy: { updatedAt: "desc" }, select: { wbCode: true, amount: true },
        });
        if (o) { wbCode = o.wbCode; denomination = o.amount; }
      }
    } catch {}
  }
  return { wbCode, denomination };
}

/**
 * Описание проблемы получено — вот теперь алерт в админку.
 *
 * До 18.10.2026 алерт уходил в момент нажатия кнопки «Поддержка», и в нём была
 * только «📍 Причина» — ЭТАП, с которого человек позвал помощь. Теперь кнопка
 * ставит ожидание (`support-intake`), а сюда приходит то, что человек написал.
 */
async function deliverSupportIntakeTg(
  bot: Telegraf,
  ctx: any,
  text: string,
  photoFileId?: string,
): Promise<void> {
  const tgId = String(ctx.from.id);
  const intake = await takeIntake(intakeDb, { tgId });
  let hint: { wbCode?: string; denomination?: number } = intake?.wbCode
    ? { wbCode: intake.wbCode, denomination: intake.denomination }
    : await supportOrderHint(ctx);
  let said = clipProblemText(text) || (photoFileId ? "(прислал скриншот без текста)" : "(без описания)");
  // Заказа за аккаунтом нет — ищем по тому, что человек написал (01.11.2026).
  const matched = hint.wbCode ? null : await findOrderByBuyerHints(db, extractBuyerHints(text));
  if (matched) {
    hint = { wbCode: matched.wbCode, denomination: matched.amount };
    said = `${said}\n\n🔎 Заказ найден ${matchedByLabel(matched.by)}`;
  }
  const display = ctx.from.username ? `@${ctx.from.username}` : escapeHtml(ctx.from.first_name ?? `tg:${tgId}`);

  // Скрин Transactions после «в Pending меньше суммы» — сначала читаем сами
  // (локальный Tesseract, 27.10.2026). Менеджер получает его в любом случае.
  let ocr: PendingCheck | null = null;
  if (photoFileId && isPendingScreenshotContext(intake?.contextKey)) {
    try {
      const order = hint.wbCode
        ? await db.wbOrder.findFirst({ where: { wbCode: hint.wbCode }, select: { amount: true, robloxUsername: true } })
        : null;
      const link = await bot.telegram.getFileLink(photoFileId);
      ocr = await checkPendingScreenshot(String(link), order?.amount ?? hint.denomination, order?.robloxUsername);
      said = `${said}\n\n${ocr.note}`;
      // Не та страница — один раз просим Transactions, менеджера пока не зовём.
      if (isWrongPage(ocr) && intake?.contextKey === ROBUX_LOW_PENDING_CONTEXT) {
        await openIntake(intakeDb, { tgId }, {
          platform: "TG", contextKey: ROBUX_LOW_PENDING_RETRY_CONTEXT,
          wbCode: hint.wbCode ?? undefined, denomination: hint.denomination ?? undefined,
        });
        await ctx.reply(wrongPageReplyText("html"), { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
        return;
      }
    } catch (err) {
      console.warn("[TG] автопроверка скрина Pending:", (err as Error)?.message ?? err);
    }
  }

  await notifySupportShown({
    platform: "TG",
    userDisplay: display,
    tgId,
    contextKey: intake?.contextKey ?? "general",
    wbCode: hint.wbCode,
    denomination: hint.denomination,
    problemText: said,
  });
  void recordSupportMetric(db as any, {
    type: SUPPORT_METRIC_EVENT.DELIVERED, wbCode: hint.wbCode, via: "tg-bot",
    payload: {
      contextKey: intake?.contextKey ?? "general",
      // Текст — для «Торопят» и стопа по просьбе вернуть деньги (buyer-contact.ts).
      text: clipProblemText(text)?.slice(0, 300) || null,
      robux: isRobuxSupportContext(intake?.contextKey) || isArrivalQuestion(text),
      photo: !!photoFileId,
      ...(ocr ? { ocr: ocr.verdict, ocrPending: ocr.read.pending } : {}),
    },
  });
  // Скриншот — отдельным сообщением тем же админам: половина обращений «не
  // вижу геймпасс» объясняется картинкой, а не словами.
  if (photoFileId) {
    for (const t of await adminTargets("action", { loud: false })) {
      try {
        await bot.telegram.sendPhoto(t.chatId, photoFileId, {
          caption: `🖼 Скриншот к обращению ${display}${ocr ? `\n${ocr.note}` : ""}`,
          ...t.extra,
        });
      } catch {}
    }
  }
  if (ocr?.verdict === "ok" && ocr.read.pending !== null) {
    await ctx.reply(pendingOkReplyText(ocr.read.pending), {
      ...Markup.inlineKeyboard([[Markup.button.callback(ROBUX_CONFIRM.label, ROBUX_CONFIRM.command)]]),
    });
    return;
  }
  await ctx.reply(intakeAckText("TG"), {
    parse_mode: "HTML",
    ...Markup.inlineKeyboard([[Markup.button.url("📩 Написать в @RobloxBank_PA", SUPPORT_URL)]]),
  });
  // Заказ так и не нашли — один раз просим то, что человек точно помнит.
  // Следующее сообщение уйдёт менеджеру дополнением и найдёт заказ само.
  if (!hint.wbCode && intake?.contextKey !== BUYER_HINT_CONTEXT) {
    await openIntake(intakeDb, { tgId }, { platform: "TG", contextKey: BUYER_HINT_CONTEXT, nudged: true });
    await ctx.reply(BUYER_HINT_REQUEST_TEXT);
  }
}

/** Fire-and-forget deduped "user is stuck" heads-up — sent when the bot puts
 *  a support button in front of the user after a dead-end branch. Distinct
 *  from the full SOS alert, which only fires when the user actually taps. */
async function fireHurdleAlert(ctx: any, ctxKey: string): Promise<void> {
  try {
    const tgId        = String(ctx.from.id);
    const userDisplay = ctx.from.username ? `@${ctx.from.username}` : escapeHtml(ctx.from.first_name ?? `tg:${tgId}`);
    let wbCode = pendingLink.get(ctx.from.id)?.wbCode;
    let denom  = pendingLink.get(ctx.from.id)?.denomination;
    if (!wbCode) {
      const u = await db.user.findUnique({ where: { tgId }, select: { id: true } });
      if (u) {
        const o = await db.wbOrder.findFirst({
          where: { userId: u.id }, orderBy: { updatedAt: "desc" }, select: { wbCode: true, amount: true },
        });
        if (o) { wbCode = o.wbCode; denom = o.amount; }
      }
    }
    await notifyUserHurdle({ platform: "TG", userDisplay, tgId, contextKey: ctxKey, wbCode, denomination: denom });
  } catch (e) {
    console.error("[TG] fireHurdleAlert failed:", e);
  }
}

/** Returns an inlineKeyboard with a single support button row. */
function withSupportKb(label?: string, ctxKey = "general", ctx?: any): ReturnType<typeof Markup.inlineKeyboard> {
  return Markup.inlineKeyboard([[supportBtn(label, ctxKey, ctx)]]);
}

/** Get or init the fail-counter object for a user's current session. */
function getFailCounts(userId: number): LinkFailState {
  if (!linkFailCounts.has(userId)) {
    linkFailCounts.set(userId, { priceMismatch: 0, formatError: 0, notActive: 0 });
  }
  return linkFailCounts.get(userId)!;
}

/** Clear fail counters when a session ends (success or new /start). */
function clearFailCounts(userId: number): void {
  linkFailCounts.delete(userId);
}

// ── Gamepass ID extractor ─────────────────────────────────────────────────────

/**
 * Extract a Roblox game-pass ID from user input — единый разбор с сайтом
 * (`bots/shared/gamepass-id.ts`). Accepts:
 *   - Pure numeric ID:           "12345678"
 *   - Standard URL:              "https://www.roblox.com/game-pass/12345678/..."
 *   - Creator dashboard URL:     "https://create.roblox.com/dashboard/creations/passes/12345678/..."
 * Returns the ID string, or null if nothing was recognised.
 */
function extractPassId(input: string): string | null {
  return parseGamepassRef(input);
}

// ── Small helpers ─────────────────────────────────────────────────────────────

function userDisplay(from: TGUser): string {
  // first_name is user-controlled and ends up in HTML admin cards — escape it.
  const name = from.username ? `@${from.username}` : escapeHtml(from.first_name);
  return `${name} (ID: ${from.id})`;
}

async function checkSubscription(bot: Telegraf, userId: number): Promise<boolean> {
  const channelId = process.env.TG_CHANNEL_ID;
  if (!channelId) return true;
  try {
    const m = await bot.telegram.getChatMember(channelId, userId);
    const passed = ["member", "administrator", "creator"].includes(m.status);
    console.log(passed ? `[Gate] User ${userId} passed sub check` : `[Gate] User ${userId} failed sub check`);
    return passed;
  } catch (err) {
    console.error(`[Gate] getChatMember error for user ${userId}:`, err);
    return true; // fail-open: don't block users if the check itself fails
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// /start [CODE]
// ─────────────────────────────────────────────────────────────────────────────

/** 🎨 Картинка «Профиль собран» — в образе TG-бота вместе с bots/shared. */
const PROFILE_ASSEMBLED_PNG = path.resolve(__dirname, "../shared/assets/brand/profile-assembled.png");
/**
 * ✨ Реакция бота на сообщение клиента (З7): 👀 «смотрю», 🔥/👍 «готово», 🙏 «спасибо».
 * Тихая: ошибку глотаем — реакция не стоит сломанного ответа.
 */
async function reactTo(telegram: { callApi: (m: string, p: Record<string, unknown>) => Promise<unknown> }, chatId: number | string | undefined, messageId: number | undefined, emoji: string): Promise<void> {
  if (!chatId || !messageId) return;
  await telegram.callApi("setMessageReaction", { chat_id: chatId, message_id: messageId, reaction: reactionPayload(emoji) } as never).catch(() => undefined);
}

/** 🎉 Картинка «Заказ выкуплен» (З3). */
const ORDER_DONE_JPG = path.resolve(__dirname, "../shared/assets/brand", COMPLETED_IMAGE);

/** Диплинк на карточку «Мой заказ»: t.me/RobloxBankBot?start=order. */
const ORDER_START = "order";
const KEY_START = "key";
/** Диплинки кольца Pending в ЛК — `ROBUX_SURVEY_LINKS` в src/lib/bot-links.ts. */
const ROBUX_SURVEY_STARTS: Record<string, "got" | "low" | undefined> = { rbx_got: "got", rbx_low: "low" };

const startRateLimiter = new Map<string, { attempts: number, resetAt: number }>();
// Tracks users who recently sent /start with a code — suppresses the duplicate
// plain /start that iOS Telegram sends right after opening a deep link.
const recentCodeStarts = new Map<number, number>(); // userId → timestamp

export function registerStart(bot: Telegraf): void {
  // 🔐 «✅ Да, войти» — одобрить вход на сайт для вкладки, которая ждёт (18.11.2026).
  bot.action(/^wla:/, async (ctx) => {
    const state = parseWebLoginApprove((ctx.callbackQuery as { data?: string })?.data);
    const ok = state ? await approveWebLogin(db, state, String(ctx.from.id)).catch(() => false) : false;
    await ctx.answerCbQuery(ok ? "Вход подтверждён" : "Вход устарел").catch(() => undefined);
    await ctx.editMessageText(ok ? WEB_LOGIN_DONE_TEXT : WEB_LOGIN_STALE_TEXT, { parse_mode: "HTML" }).catch(() => undefined);
    console.log(`[web-login] ${ok ? "одобрен" : "устарел"} вход для tg ${ctx.from.id}`);
  });

  bot.start(async (ctx) => {
    const tgId = String(ctx.from.id);
    const rawPayload = ctx.startPayload?.trim() ?? "";
    const webLogin = parseTelegramWebLoginStart(rawPayload);
    let code = rawPayload.toUpperCase();
    let sessionId: string | null = null;
    let isGuideMode = false;

    if (rawPayload.toLowerCase().startsWith("wbg_")) {
      const parts = rawPayload.split("_");
      code = (parts[1] || "").toUpperCase();
      sessionId = parts[2] || null;
      isGuideMode = true;
    } else if (rawPayload.toLowerCase().startsWith("wb_")) {
      const parts = rawPayload.split("_");
      code = (parts[1] || "").toUpperCase();
      sessionId = parts[2] || null;
    }

    /**
     * Гость со страницы инструкции, у которого кода при себе нет.
     *
     * До 07.09.2026 кнопка «Telegram» без кода вела на ГОЛЫЙ `t.me/RobloxBankBot`,
     * и такой человек попадал в бота, который его не знает: постоянный клиент
     * получал велком «купи напрямую», новый — общий велком. Оба ответа мимо:
     * человек пришёл ЗА ЗАКАЗОМ. `wbhelp` — признак «пришёл из инструкции без
     * кода», ничего не активирует и в базу не ходит (`code` остаётся пустым,
     * дальше работает обычная ветка «без кода»: сначала ищем его заказ).
     */
    const helpMode = rawPayload.toLowerCase() === TG_HELP_START;
    if (helpMode) code = "";

    // ⏳ Кольцо Pending в ЛК сайта (13.12.2026): «Робуксы на месте» / «Не вижу» —
    // те же ответы, что на кнопки бота.
    const surveyStart = ROBUX_SURVEY_STARTS[rawPayload.toLowerCase()];
    if (surveyStart) {
      await replyRobuxSurvey(ctx, tgId, surveyStart);
      return;
    }

    // 🔑 `?start=key` — шаги ключа без заказа (13.12.2026, пост «Игру и геймпасс
    // создаём за вас»). Присланный потом ключ бот сохранит за аккаунтом.
    if (rawPayload.toLowerCase() === KEY_START) {
      // Кадры альбомом над шагами: пост обещает инструкцию с картинками в боте.
      await sendTgKeyAlbum(ctx);
      await showQuest(ctx, keyStartScreen());
      return;
    }

    // 📦 `?start=order` — сразу карточка «Мой заказ» (15.11.2026): по этой ссылке
    // ведут закреп и автоответ в чате поддержки @RobloxBank_PA.
    if (rawPayload.toLowerCase() === ORDER_START) {
      const { text, keyboard } = await buildStatusMessage(tgId);
      await ctx.reply(text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...keyboard });
      return;
    }

    // 🔗 `?start=ln_<токен>` — связка в один тап (Э1, 18.11.2026): профиль сайта
    // или ВК получает этот Telegram, бот сразу показывает заказы.
    const bindState = parseBindStart(rawPayload);
    if (bindState) {
      recentCodeStarts.set(ctx.from.id, Date.now());
      setTimeout(() => recentCodeStarts.delete(ctx.from.id), 30_000);
      const targetUserId = await consumeBindToken(db, bindState).catch(() => null);
      if (!targetUserId) {
        await ctx.reply(BIND_STALE_TEXT);
        return;
      }
      const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || null;
      try {
        const res = await linkOrMergeVerifiedIdentity(db as never, targetUserId, { provider: "TG", subject: tgId, name }, "bot-bind-token");
        if (ctx.from.username) await db.user.update({ where: { id: res.userId }, data: { username: ctx.from.username } }).catch(() => undefined);
        console.log(`[bind] Telegram ${tgId} → профиль ${res.userId} (${res.merged ? "склейка" : res.alreadyLinked ? "уже был" : "привязан"})`);
        const { text, keyboard } = await buildStatusMessage(tgId);
        const welcome =
          `✅ <b>Узнали вас${ctx.from.first_name ? `, ${escapeHtml(ctx.from.first_name)}` : ""}!</b>\n\n` +
          "Этот Telegram теперь в вашем профиле. Статус заказов будет приходить сюда — даже тех, что оформлены на сайте или во ВКонтакте.";
        // 🎨 И3: карточка-билет «Профиль собран» (scripts/render-brand-cards.mjs); не ушла — текстом.
        await ctx.replyWithPhoto({ source: PROFILE_ASSEMBLED_PNG }, { caption: welcome, parse_mode: "HTML" })
          .catch(() => ctx.reply(welcome, { parse_mode: "HTML" }));
        await ctx.reply(text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...keyboard });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`[bind] склейка не прошла для ${tgId}: ${message}`);
        await ctx.reply(bindFailureText(message));
      }
      return;
    }

    // If this /start carries a code, mark the user immediately so a concurrent
    // plain /start (iOS deep-link duplicate) is suppressed below.
    if (code) {
      recentCodeStarts.set(ctx.from.id, Date.now());
      setTimeout(() => recentCodeStarts.delete(ctx.from.id), 30_000);
    }

    // Rate Limiting
    const rateKey = sessionId || tgId;
    const now = Date.now();
    if (startRateLimiter.size > 500) {
      for (const [k, v] of startRateLimiter) { if (v.resetAt < now) startRateLimiter.delete(k); }
    }
    const rateData = startRateLimiter.get(rateKey) || { attempts: 0, resetAt: now + 60000 };
    if (rateData.resetAt < now) {
      rateData.attempts = 0;
      rateData.resetAt = now + 60000;
    }
    rateData.attempts++;
    startRateLimiter.set(rateKey, rateData);
    if (rateData.attempts > 5) {
      console.warn(`[TG] Rate limit exceeded for start command by ${rateKey}`);
      if (rateData.attempts === 6) {
        await ctx.reply(
          "⏳ Слишком много попыток — подождите минуту и попробуйте снова.",
          { parse_mode: "HTML", ...withSupportKb("💬 Нужна помощь?") }
        );
      }
      return;
    }

    if (webLogin) {
      const botToken = process.env.TG_TOKEN;
      if (!botToken) {
        await ctx.reply("Не удалось подготовить вход. Попробуйте позже.");
        return;
      }
      const callbackUrl = buildTelegramWebLoginUrl(ctx.from, webLogin.mode, webLogin.state, {
        botToken,
        baseUrl: process.env.WEB_BASE_URL ?? process.env.NEXT_PUBLIC_APP_URL,
      });
      if (webLogin.mode === "login") {
        // Вход «вернитесь в браузер»: главная кнопка одобряет вход для вкладки,
        // которая ждёт; ссылка — запасной путь (откроет кабинет прямо здесь).
        await ctx.reply(WEB_LOGIN_ASK_TEXT, {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            [Markup.button.callback("✅ Да, войти", `${WEB_LOGIN_APPROVE_CB}:${webLogin.state}`)],
            [Markup.button.url("🌐 Открыть кабинет здесь", callbackUrl)],
          ]),
        });
        return;
      }
      await ctx.reply(
        "Подтвердите привязку Telegram к личному кабинету RobloxBank. Ссылка действует 5 минут.",
        Markup.inlineKeyboard([[Markup.button.url("✅ Привязать Telegram", callbackUrl)]]),
      );
      return;
    }

    // No code payload — IDLE greeting
    if (!code) {
      // Suppress the duplicate plain /start that iOS Telegram sends after a deep link
      const recentTs = recentCodeStarts.get(ctx.from.id);
      if (recentTs && Date.now() - recentTs < 15_000) return;
      const isAdmin = ADMIN_IDS.includes(tgId);
      const custStatus = await getCustomerStatus(tgId, "TG");
      const firstName = ctx.from.first_name || undefined;

      // Check for active AWAITING_GAMEPASS order — show personalized instruction
      if (!isAdmin) {
        const startUser = await db.user.findUnique({ where: { tgId } });
        if (startUser) {
          const awaitingOrders = await db.wbOrder.findMany({
            where: { userId: startUser.id, status: "AWAITING_GAMEPASS" },
            orderBy: { createdAt: "desc" },
          });
          // Две карточки — два незаконченных заказа. Раньше приветствие молча
          // брало свежий и закрепляло его в сессии: ник, введённый после этого,
          // уходил не в тот заказ.
          if (awaitingOrders.length > 1) {
            pendingLink.delete(ctx.from.id);
            const picker = buildOrderPicker(awaitingOrders);
            await ctx.reply(picker.text, {
              parse_mode: "HTML",
              link_preview_options: { is_disabled: true },
              ...picker.keyboard,
            });
            return;
          }
          const awaitingOrder = awaitingOrders[0];
          if (awaitingOrder) {
            const passPrice = Math.ceil(awaitingOrder.amount / 0.7);
            const isDirect = (awaitingOrder.wbCode as string).startsWith("DIR-");
            const startGuideUrl = isDirect
              ? `https://robloxbank.ru/guide?source=direct`
              : `https://robloxbank.ru/guide?source=wb&skip=1&code=${awaitingOrder.wbCode}`;
            pendingLink.set(ctx.from.id, { wbCode: awaitingOrder.wbCode, denomination: awaitingOrder.amount });
            // One-tap: gamepass already picked on the website → offer confirm.
            if (await offerPreselectedGamepass(ctx, awaitingOrder.wbCode, passPrice, startGuideUrl)) return;
            const startNick = startUser.robloxUsername;
            const startNickLine = startNick ? `\n🎮 Ник: <b>${escapeHtml(startNick)}</b>` : "";
            const startSearchBtns = startNick
              ? [[Markup.button.callback(`✅ Найти геймпассы у ${startNick}`, CB.findGpSaved)],
                 [Markup.button.callback("🔎 Другой ник", CB.findGpStart)]]
              : [[Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)]];
            await ctx.reply(
              `С возвращением! 👋 Заказ на <b>${awaitingOrder.amount} R$</b> ждёт геймпасс${startNickLine}\n\n` +
              `🔎 Начнём с ника Roblox: посмотрю, что у вас уже выставлено — часто заказ собирается из готового и создавать ничего не нужно.\n` +
              `Если создавать всё-таки придётся — покажу, что именно, и дам выбрать способ.\n\n` +
              `🔔 Здесь же придут <b>уведомления о заказе</b> — приняли → выкупаем → готово.`,
              {
                parse_mode: "HTML",
                link_preview_options: { is_disabled: true },
                ...Markup.inlineKeyboard([
                  ...startSearchBtns,
                  [Markup.button.url("📖 Открыть инструкцию", startGuideUrl)],
                ]),
              }
            );
            return;
          }
        }
      }

      // A customer with a LIVE order (placed / in payment / being processed) must
      // not get the idle/upsell greeting — show their real order status instead.
      // Mirrors the VK fix for order 5Q8V6LJ: only AWAITING_GAMEPASS was surfaced
      // above, so a website one-tap order (PENDING) fell through to the «рады снова,
      // покупай напрямую» upsell — stale info for someone mid-order.
      if (!isAdmin) {
        const liveUser = await db.user.findUnique({ where: { tgId }, select: { id: true } });
        if (liveUser) {
          const liveOrder = await db.wbOrder.findFirst({
            where: { userId: liveUser.id, status: { in: ["AWAITING_PAYMENT", "PAYMENT_PENDING", "PENDING", "IN_PROGRESS"] } },
            select: { id: true },
          });
          if (liveOrder) {
            const { text, keyboard } = await buildStatusMessage(tgId);
            await ctx.reply(text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...keyboard });
            return;
          }
        }
      }

      // Пришёл из инструкции без кода, а заказа за ним не нашлось (ветки выше
      // ничего не вернули). Единственный полезный ответ — попросить то, чем его
      // заказ находится: код с карточки или код доставки из чата WB. Апселл
      // «купи напрямую» здесь читается как «твоего заказа у нас нет».
      if (helpMode && !isAdmin) {
        // Видно в логах бота: сколько людей доходит до нас без кода. Тревогу
        // «человек застрял» при этом НЕ поднимаем — он ещё ничего не пробовал,
        // мы только просим код, и алерт на каждый такой заход был бы шумом.
        console.log(`[TG] wbhelp: гость без кода tgId=${tgId}`);
        await ctx.reply(
          `Привет! 👋 Вы открыли меня со страницы инструкции — заказа за вами я пока не вижу.\n\n` +
          `Пришлите сюда одно из двух, и я его найду:\n` +
          `🔑 <b>код с карточки WB</b> — 7 символов, буквы и цифры\n` +
          `📦 <b>код доставки</b> — цифры из чата Wildberries, тот самый, которым закрывают доставку\n\n` +
          `Просто отправьте его сообщением — разберусь сам.`,
          {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            ...Markup.inlineKeyboard([
              [Markup.button.url("📖 Где взять код", "https://robloxbank.ru/guide?source=wb")],
              [supportBtn("💬 Не нашёл код — помогите", "wbhelp_no_code")],
            ]),
          },
        );
        return;
      }

      if (custStatus.isReturning && !isAdmin) {
        // IDLE state: upsell to direct sales, no gamepass instructions
        const idleMsg = getIdleGreeting(custStatus, firstName);
        await ctx.reply(
          idleMsg,
          {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            ...menuReplyKb(),
          }
        );
      } else if (isAdmin) {
        const greeting = getGreeting(custStatus, firstName);
        const adminKb = await getAdminKeyboard(ctx.from.id);
        await ctx.reply(
          `${greeting}Ваш личный проводник в мир робуксов.\n\n` +
          `Есть код с WB-карты? Напишите его прямо сюда — я всё оформлю.`,
          adminKb
        );
      } else {
        const greeting = getGreeting(custStatus, firstName);
        const channelUrl = "https://t.me/Roblox_Bank_Tg";
        await ctx.reply(
          `${greeting}Я бот RobloxBank — помогу получить робуксы 💎\n\n` +
          `⭐ Подпишитесь на наш канал 👇 ${SUB_GATE_WHY}\n\n` +
          `🔑 Есть код с WB-карты? Напишите его прямо сюда.\n` +
          `💎 Нет кода? Можно купить Robux <b>напрямую</b> — без карты WB, быстрее и выгоднее.`,
          {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            ...Markup.inlineKeyboard([
              [Markup.button.url("🔔 Подписаться", channelUrl)],
              [Markup.button.callback("💎 Купить напрямую", CB.startDirect)],
            ]),
          }
        );
      }
      return;
    }

    // Case-insensitive code lookup (handles any stored-case variations)
    const wbCode = await db.wbCode.findFirst({
      where: { code: { equals: code, mode: "insensitive" } },
    });
    if (!wbCode) {
      await ctx.reply(
        "❌ Код не найден. Проверьте правильность ввода.\n💡 Часто путают букву «О» и цифру «0» — проверьте эти символы в коде.\n\nЕсли уверен, что код верный — напишите нам: @RobloxBank_PA",
        { parse_mode: "HTML", ...withSupportKb(undefined, "code_not_found", ctx) }
      );
      return;
    }

    // Заказ на WB отменён, деньги вернулись покупателю: активировать нечего.
    if (isRevokedCode(wbCode)) {
      await ctx.reply(
        `🚫 ${REVOKED_CODE_REFUSAL}`,
        { parse_mode: "HTML", ...withSupportKb("💬 Написать нам", "code_revoked", ctx) }
      );
      return;
    }

    // Block only when the code was actually completed in the bot (isUsed + userId set).
    // isUsed=true with userId=null means the website reserved it but the bot flow
    // never finished — allow those through so users aren't silently stuck.
    if (wbCode.isUsed && wbCode.userId) {
      // If THIS user owns the code and already has a placed order (e.g. they
      // materialised it from the website one-tap), greet with the order status
      // instead of the "уже активирован" dead-end.
      const greetOwnerIfPlaced = async (ownerId: string): Promise<boolean> => {
        const placedOrder = await db.wbOrder.findFirst({
          where: { userId: ownerId, wbCode: { equals: code, mode: "insensitive" } },
          orderBy: { createdAt: "desc" },
          select: { id: true, status: true },
        });
        if (!placedOrder || !["PENDING", "IN_PROGRESS", "COMPLETED"].includes(placedOrder.status)) return false;
        const done = placedOrder.status === "COMPLETED";
        await ctx.reply(
          (done
            ? `✅ <b>Заказ выполнен</b> — спасибо! 🎉\n\nХотите ещё робуксов? 💎`
            : `✅ <b>Заказ оформлен</b> — ваш геймпасс с сайта принят! 🙌\n\n` +
              `🔑 Код ВБ: <code>${code}</code>\n` +
              `📊 Слежу за статусом: приняли → выкупаем → готово ✨\n\n` +
              `Как только выкупим — сразу напишу сюда.`),
          {
            parse_mode: "HTML",
            link_preview_options: { is_disabled: true },
            ...Markup.inlineKeyboard([
              [Markup.button.callback("📊 Мой заказ", CB.refreshStatus)],
              [Markup.button.callback("💎 Купить напрямую", CB.startDirect)],
            ]),
          }
        );
        return true;
      };

      const owner = await db.user.findUnique({ where: { tgId }, select: { id: true } });
      let justLinked = false;
      if (owner && owner.id === wbCode.userId) {
        if (await greetOwnerIfPlaced(owner.id)) return;
      } else {
        // Б1: код за другим профилем — это чаще всего тот же человек, пришедший
        // со второй площадки. Разбираем, а не упираемся в тупик.
        if (await settleForeignCodeClaim(ctx, tgId, wbCode.code, wbCode.denomination) === "handled") return;
        justLinked = true;
        // Площадки связаны: заказ теперь и здесь — показываем его статус.
        const linked = await db.user.findUnique({ where: { tgId }, select: { id: true } });
        if (linked && await greetOwnerIfPlaced(linked.id)) return;
      }
      // Заказ есть, но он не в тех статусах, которые умеет показать приветствие
      // (ERROR, REJECTED). Человеку, которому секунду назад сказали «нашёл твой
      // заказ», нельзя отвечать «код уже активирован ранее» — это противоречие
      // читается как сбой. Ведём его в «Мой заказ», где видно настоящее.
      if (justLinked) {
        await ctx.reply(
          "📊 Заказ открыт здесь. Нажмите «Мой заказ» — покажу, на чём он сейчас.",
          { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("📊 Мой заказ", CB.refreshStatus)]]) },
        );
        return;
      }
      await ctx.reply("⚠️ Этот код уже был активирован ранее.", { parse_mode: "HTML", ...withSupportKb("💬 Это не мой заказ?", "code_mine", ctx) });
      return;
    }

    if (wbCode.status === "RESERVED" && wbCode.sessionId && sessionId && wbCode.sessionId !== sessionId) {
      // SessionId mismatch — user likely opened the site on two devices. Since they
      // possess both the physical card and this deep link, proceed instead of blocking.
      console.warn(
        `[TG] SessionId mismatch for code=${code}: db=${wbCode.sessionId} link=${sessionId}. Proceeding.`
      );
    }

    // Lazy registration: find or create user
    let user = await db.user.findUnique({ where: { tgId } });
    /** Покупателя завели прямо сейчас — строка «новый клиент» в карточке DBS. */
    let userIsNew = false;
    if (!user) {
      userIsNew = true;
      user = await db.user.create({
        data: {
          tgId,
          name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || null,
          username: ctx.from.username ?? null,
        },
      });
    } else if (ctx.from.username && user.username !== ctx.from.username) {
      // Backfill @handle for existing users so TWA "Написать" button works
      user = await db.user.update({ where: { id: user.id }, data: { username: ctx.from.username } });
    }

    // Код числится за другим профилем — Б1 решает, тупик это или вторая площадка.
    if (wbCode.status === "CLAIMED" && wbCode.userId && wbCode.userId !== user.id) {
      if (await settleForeignCodeClaim(ctx, tgId, wbCode.code, wbCode.denomination) === "handled") return;
      user = await db.user.findUnique({ where: { tgId } });
      if (!user) return;
    }

    // Bonus balance is NOT applied to WB-code orders — strictly for direct bot orders only.
    const totalAmount = wbCode.denomination;

    // ── Set pendingLink BEFORE the sub-gate ───────────────────────────────
    // The session must survive the "please subscribe" detour. If the gate fires
    // and the user later subscribes and sends a gamepass, registerText picks up
    // this state and processes it immediately — no silent dead-end.
    pendingLink.set(ctx.from.id, { wbCode: wbCode.code, denomination: totalAmount });
    clearFailCounts(ctx.from.id); // fresh session — reset progressive disclosure counters
    pendingRejectionReason.delete(ctx.from.id); // discard any in-flight admin rejection reason

    const passPrice = Math.ceil(totalAmount / 0.7);

    // ── Provisional order: claim code + notify admins BEFORE any gates ───────────
    // Must happen first so we always capture user identity even if they skip
    // the subscription step or close Telegram immediately after landing.
    let provisionalOrder: any = null;
    let provisionalCreated = false;
    /** Заказ существовал и висел на служебном аккаунте — мы его перевесили. */
    let adoptedExistingOrder = false;
    try {
      // Use the DB-cased wbCode.code (not the payload-cased `code`) so the
      // unique-where update can't silently miss a code stored in another case.
      provisionalOrder = await db.$transaction(async (tx: any) => {
        const existingOrder = await tx.wbOrder.findUnique({
          where: { wbCode: wbCode.code },
          include: { user: { select: { tgId: true } } },
        });
        if (existingOrder) {
          // Заказ уже есть — обычно потому, что оператор открыл выкуп вручную
          // из консоли DBS, пока покупатель ещё не пришёл. Такой заказ висит на
          // служебном `admin`, и раньше приход настоящего человека ничего не
          // менял: `return existingOrder` оставлял владельца прежним, и клиент
          // так и не получал ни уведомлений, ни «Мой заказ» (F3).
          if (isServiceOwned(existingOrder.user)) {
            await tx.wbOrder.update({
              where: { id: existingOrder.id },
              data: {
                userId: user.id,
                adminNote: `[ПРИВЯЗКА ${new Date().toISOString().slice(0, 10)} авто] покупатель пришёл по коду сам`
                  + (existingOrder.adminNote ? `\n${existingOrder.adminNote}` : ""),
              },
            });
            await tx.wbCode.update({ where: { code: wbCode.code }, data: { userId: user.id } });
            adoptedExistingOrder = true;
          }
          return existingOrder; // re-activation — order already exists
        }
        await tx.wbCode.update({
          where: { code: wbCode.code },
          data: { userId: user.id, status: "CLAIMED", isUsed: false },
        });
        const createdOrder = await tx.wbOrder.create({
          data: {
            amount: totalAmount,
            gamepassUrl: null,
            status: "AWAITING_GAMEPASS",
            platform: "TG",
            userId: user.id,
            wbCode: wbCode.code,
            orderSource: await resolveWbOrderSource(tx, wbCode.code),
            // Ник сюда НЕ подставляется. `robloxUsername` — это «робуксы придут
            // на этот аккаунт», и заполнять его прошлой покупкой нельзя: у
            // покупателя двух карточек второй заказ обычно для другого аккаунта
            // Roblox, и карточка заказа врала бы про получателя (кейс 21.08). Прошлый
            // ник остаётся подсказкой в кнопке — там его видно и можно сменить.
          },
        });
        provisionalCreated = true;
        return createdOrder;
      });
    } catch (err) {
      console.error("[TG] Provisional order creation failed:", err);
    }

    // Admin notification — sent immediately so we have contact data regardless of sub gate
    // Telegram may redeliver /start or a customer can reopen the same deep link.
    // The order is idempotent by wbCode, so the admin card must be too: notify
    // only the transaction that created the provisional order, never a replay.
    // 15.11.2026: увед «покупатель нашёлся сам» (🟢) убран — заказ перевесился сам.

    // DBS-заказ уже ведёт живую карточку: активация кода для него — шаг
    // воронки, а не задача, и уходит строкой в её таймлайн вместо второго
    // сообщения об одном и том же заказе.
    const foldedIntoDbsCard = provisionalCreated
      ? await noteDbsBuyerSignedIn(db, code, "TG", {
          display: ctx.from.username ? `@${ctx.from.username}` : (ctx.from.first_name || `tg:${tgId}`),
          url: `tg://user?id=${ctx.from.id}`,
          isNew: userIsNew,
        }).catch(() => false)
      : false;
    // «Код активирован» — хроника, в беседы с 30.11.2026 не пишется (chronicleInChat).
    if (provisionalCreated && !foldedIntoDbsCard && provisionalOrder?.status === "AWAITING_GAMEPASS" && chronicleInChat()) {
      try {
        const tgDisplay = ctx.from.username ? `@${ctx.from.username}` : escapeHtml(ctx.from.first_name || "Пользователь");
        // Единый язык уведомлений админам. Мяч на стороне покупателя — он ушёл
        // создавать геймпасс, делать нечего: 🟡 «waiting».
        const notifyText = formatAdminNotice({
          marker: "waiting",
          zone: provisionalOrder?.orderSource === "WB_DBS" ? "DBS" : "WB",
          title: "код активирован — ждём геймпасс",
          lines: [
            orderRef({ code, denomination: totalAmount }, [`геймпасс ${passPrice} R$`]),
            wbDbsBadgeLine(provisionalOrder?.orderSource).trim() || null,
            isGuideMode ? `📖 Режим: <b>Инструкция</b>` : null,
            `📱 TG · <a href="tg://user?id=${ctx.from.id}">${tgDisplay}</a>`,
          ],
          next: "покупатель присылает ссылку на геймпасс — бот напомнит трижды",
        });

        // Карточка активации — КОРЕНЬ ветки обычного WB-заказа: карточка выкупа
        // придёт ответом на неё, а не вторым отдельным делом об одном коде.
        const roots: Record<string, number> = {};
        for (const t of await adminTargetsForNotice({ marker: "waiting", zone: "WB" })) {
          try {
            const sent = await bot.telegram.sendMessage(t.chatId, notifyText, {
              parse_mode: "HTML",
              link_preview_options: { is_disabled: true },
              ...t.extra,
            });
            if (sent?.message_id) roots[t.key] = sent.message_id;
          } catch { /* non-fatal */ }
        }

        const tgChatId = process.env.TG_CHAT_ID?.split(",")[0]?.trim();
        if (tgChatId && !ADMIN_IDS.includes(tgChatId)) {
          const sent = await tgSend(tgChatId, notifyText).catch((e) => {
            console.warn("[TG] provisional notify to TG_CHAT_ID failed:", e?.message);
            return null;
          });
          const id = tgMessageId(sent);
          if (id) roots[tgChatId] = id;
        }

        if (provisionalOrder?.id) await recordOrderCardRoot(db, provisionalOrder.id, roots);
      } catch (err) {
        console.error("[TG] Admin provisional notify error:", err);
      }
    }

    // ── Subscription gate (optional — skip if TG_CHANNEL_ID not set) ─────────────
    // Order is already created above — user data is captured even if they bail here.
    const subscribed = await checkSubscription(bot, ctx.from.id);
    if (!subscribed) {
      // Ник введён на странице кода (11.12.2026): аккаунт проверяем ДО
      // подписки и показываем итог прямо здесь (13.12.2026).
      await sendOrderSubGate(ctx, code, wbCode.denomination, wbCode.selectedGamepassId ? null : wbCode.robloxNick);
      return;
    }

    const isAdmin = ADMIN_IDS.includes(tgId);
    const adminKb = isAdmin ? await getAdminKeyboard(tgId) : {};

    // Loyalty-aware greeting for code activation
    const custStatus = await getCustomerStatus(tgId, "TG");
    const greetLine = getGreeting(custStatus, ctx.from.first_name || undefined);

    const guideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${code}`;

    // One-tap: if the user already picked a gamepass on the website, offer the
    // confirm instead of the standard "напиши ник" welcome.
    if (!isAdmin && await offerPreselectedGamepass(ctx, code, passPrice, guideUrl)) return;

    // Ник введён на странице кода (11.12.2026, ревью пути клиента): первое
    // сообщение — сразу разбор аккаунта и одна кнопка, без «введите ник».
    if (!isAdmin && await runGateNickSearch(bot, ctx, wbCode.code, wbCode.denomination)) {
      await pinOrderCodeTg(ctx, code, wbCode.denomination);
      return;
    }

    // Returning user with a saved nick — offer auto-search shortcut.
    //
    // Но только когда заказ у человека один. Вторая карточка почти всегда берётся
    // на другой аккаунт Roblox, и зелёная кнопка «✅ Найти геймпассы у <прошлый
    // ник>» толкает оформить её на тот же — ровно то, на что пожаловалась
    // покупательница 21.08. При нескольких живых заказах ник спрашиваем заново.
    const parallelOrders = await findActiveOrders(user.id);
    const multiOrder = parallelOrders.length > 1;
    const savedNick = multiOrder ? null : user.robloxUsername;
    const nickLine = savedNick ? `\n🎮 Ник: <b>${escapeHtml(savedNick)}</b>` : "";
    const multiOrderLine = multiOrder
      ? `\n\n📦 Активных заказов: <b>${parallelOrders.length}</b> — они <b>независимы</b>. Для этого кода укажите ник Roblox, на который придут робуксы именно по нему.`
      : "";
    const clientInline = !isAdmin
      ? Markup.inlineKeyboard([
          [Markup.button.url("📖 ОТКРЫТЬ ИНСТРУКЦИЮ", guideUrl)],
          ...(savedNick
            ? [[Markup.button.callback(`✅ Найти геймпассы у ${savedNick}`, CB.findGpSaved)],
               [Markup.button.callback("🔎 Другой ник", CB.findGpStart)]]
            : [[Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)]]),
          ...(multiOrder ? [[Markup.button.callback("📦 Мои заказы", CB.ordersList)]] : []),
        ])
      : {};
    if (!isAdmin) await pinOrderCodeTg(ctx, code, wbCode.denomination);
    const activatedText =
      `${greetLine}\n` +
      `✅ Код <b>${code}</b> активирован · номинал <b>${wbCode.denomination} R$</b> → геймпасс <b>${passPrice} R$</b>${nickLine}\n\n` +
      `📖 Откройте <b>инструкцию</b> по кнопке ниже — она проведёт вас по шагам. Заказ оформляется прямо там 👇` +
      multiOrderLine;
    // ✨ З7: 👍 — эффект на «код активирован» (не админам; тихие часы — без него).
    await withoutEffectOnError(
      { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(isAdmin ? adminKb : clientInline), ...(isAdmin ? {} : effectExtra("like")) },
      (x) => ctx.reply(activatedText, x as never),
    );
  });
}

const _kbCache = new Map<string, { kb: any; timer: ReturnType<typeof setTimeout> }>();
async function getAdminKeyboard(uid?: string | number) {
  const key = String(uid ?? "");
  const cached = _kbCache.get(key);
  if (cached) return cached.kb;
  const kb = await buildAdminKeyboard(uid);
  _kbCache.set(key, { kb, timer: setTimeout(() => _kbCache.delete(key), 30_000) });
  return kb;
}

// ─────────────────────────────────────────────────────────────────────────────
// /status — last order info with comforting text for PENDING
// ─────────────────────────────────────────────────────────────────────────────

// ── Direct intent flow helpers ────────────────────────────────────────────────

async function handleDirectPackChosen(bot: Telegraf, ctx: any, amt: number): Promise<void> {
  const tgId = String(ctx.from.id);
  const dirUser = await db.user.findUnique({
    where: { tgId },
    select: { balance: true, bonusExpiresAt: true, rubleDiscount: true },
  });
  const rawBonus = dirUser?.balance ?? 0;
  const bonusExpired = dirUser?.bonusExpiresAt ? dirUser.bonusExpiresAt <= new Date() : false;
  const bonus = rawBonus > 0 && !bonusExpired && amt >= BONUS_MIN_PACK ? rawBonus : 0;
  const totalAmount = amt + bonus;
  const passPrice = Math.ceil(totalAmount / 0.7);
  const baseRublePrice = directPrice(amt);
  const discount = dirUser?.rubleDiscount ?? 0;
  const rublePrice = discount > 0 ? Math.max(0, baseRublePrice - discount) : baseRublePrice;

  const flow: DirectFlowState = {
    step: "bonus", amount: amt, bonus, totalAmount, passPrice,
    rublePrice, rubleDiscount: discount, hasBonusStep: bonus > 0,
  };
  pendingDirectFlow.set(ctx.from.id, flow);

  // О1: без бонуса экран «Подтверждение» был пустым лишним кликом — сразу к нику
  // (4 шага). Решение о бонусе обязано быть ДО геймпасса: passPrice зависит от него.
  if (bonus === 0) {
    await showNickStep(bot, ctx);
    return;
  }

  const discountLine = discount > 0 ? `💰 Скидка:          −${discount} ₽\n` : "";
  const customerRate = totalAmount > 0 ? rublePrice / totalAmount : customRate(amt);
  const rateLine = `📊 Ваш курс:       ${customerRate.toFixed(3)} ₽/R$\n`;
  const bonusText =
    `${stepBar(2, 5, "Бонус")}\n\n` +
    `🎁 У вас бонус <b>+${bonus} R$</b> — использовать в этом заказе?\n\n` +
    `💎 Запрос:          ${amt} R$\n` +
    `🎁 Ваш бонус:     +${bonus} R$\n` +
    `━━━━━━━━━━━━━━━━\n` +
    `📦 Итого получите:  ${totalAmount} R$\n` +
    rateLine + discountLine +
    `💰 К оплате:       ${fmtRub(rublePrice)} (бонус бесплатный)\n\n` +
    `📌 С бонусом цена геймпасса — <b>${passPrice} R$</b> (без бонуса — ${Math.ceil(amt / 0.7)} R$).`;

  const bonusKb = Markup.inlineKeyboard([
    [Markup.button.callback(`✅ С бонусом (+${bonus} R$)`, CB.confirmDirect)],
    [Markup.button.callback("Без бонуса", CB.confirmDirectNb)],
    [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
  ]);
  try {
    await ctx.editMessageText(bonusText, { parse_mode: "HTML", ...bonusKb });
  } catch {
    await ctx.reply(bonusText, { parse_mode: "HTML", ...bonusKb });
  }
}

async function showNickStep(bot: Telegraf, ctx: any): Promise<void> {
  const tgId = String(ctx.from.id);
  const flow = pendingDirectFlow.get(ctx.from.id);
  if (!flow) return;
  const user = await db.user.findUnique({
    where: { tgId }, select: { robloxUsername: true },
  });
  const savedNick = user?.robloxUsername;
  flow.step = "nick";

  const nickHeader = stepBar(...dirStep(flow, "nick"), "Ник Roblox");

  if (savedNick) {
    flow.robloxUsername = savedNick;
    const nickBtns = Markup.inlineKeyboard([
      [Markup.button.callback(`✅ ${savedNick}`, CB.directNickOk)],
      [Markup.button.callback("✏️ Другой ник", CB.directNickNew)],
      [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
    ]);
    const nickText = `${nickHeader}\n\nВаш сохранённый ник: <b>${escapeHtml(savedNick)}</b>\n\nПродолжить с ним?`;
    try {
      await ctx.editMessageText(nickText, { parse_mode: "HTML", ...nickBtns });
    } catch {
      await ctx.reply(nickText, { parse_mode: "HTML", ...nickBtns });
    }
  } else {
    flow.step = "nick_input";
    const nickInputBtns = Markup.inlineKeyboard([
      [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
    ]);
    const nickInputText = `${nickHeader}\n\nВведите свой ник Roblox — напишите его в чат:`;
    try {
      await ctx.editMessageText(nickInputText, { parse_mode: "HTML", ...nickInputBtns }
      );
    } catch {
      await ctx.reply(
        nickInputText, { parse_mode: "HTML", ...nickInputBtns }
      );
    }
  }
}

async function showSummary(ctx: any, flow: DirectFlowState, gpRobux: number, gpName: string, editTarget?: { chatId: number; messageId: number }): Promise<void> {
  const bonusLine = flow.bonus && flow.bonus > 0 ? `\n🎁 Бонус:       +${flow.bonus} R$` : "";
  const discountLine = flow.rubleDiscount && flow.rubleDiscount > 0 ? `\n💰 Скидка:      −${flow.rubleDiscount} ₽` : "";

  /* Набор из нескольких пассов (как коридор ВБ): каждая часть сверена со своим
     номиналом при разборе, общая «цена пасса» к набору неприменима. */
  const set = flow.parts && flow.parts.length > 1 ? flow.parts : null;
  let mpLine = "";
  if (!set) try {
    const info = await getGamepassProductInfo(flow.gamepassId!);
    if (info && info.priceInRobux !== info.userBasePriceInRobux) {
      mpLine = `\n⚠️ <b>Managed pricing ВКЛЮЧЁН</b> — выкуп может задержаться`;
    } else if (info) {
      mpLine = `\n✅ Managed pricing отключён`;
    }
  } catch { /* non-critical */ }

  /* Цена пасса ≠ расчётной. До 08.09.2026 здесь стояло предупреждение, а кнопка
     «✅ Оформить» оставалась живой — так заказ DIR-39544969 уехал в очередь с
     пассом на 715 R$ вместо 286. Отказывать тоже неправильно: у пасса есть своя
     честная цена заказа, и её надо назвать. Поэтому вместо одной кнопки —
     развилка, и «оформить не то» среди вариантов больше нет. */
  const expectedGp = flow.passPrice ?? expectedGamepassPrice(flow.totalAmount ?? 0);
  const mismatch = !set && expectedGp > 0 && Math.abs(gpRobux - expectedGp) > 2;
  const requote = mismatch
    ? requoteForPass({ passPrice: gpRobux, bonus: flow.bonus ?? 0, rubleDiscount: flow.rubleDiscount ?? 0 })
    : null;

  if (mismatch) {
    flow.requote = requote ?? undefined;
    const rows: any[] = [];
    if (requote) {
      rows.push([Markup.button.callback(
        `✅ Едем на ${requote.totalAmount} R$ — ${fmtRub(requote.rublePrice)}`,
        CB.directRequote,
      )]);
    }
    // Ключ — только когда метод включён: иначе кнопка вела в «способ недоступен».
    if (gamepassAutocreateEnabled()) rows.push([Markup.button.callback("🔑 Сделайте пасс за меня", CB.directKey)]);
    rows.push([Markup.button.url("📖 Создам сам (инструкция)", "https://robloxbank.ru/guide?source=direct")]);
    rows.push([Markup.button.callback("✏️ Другой ник", CB.directNickNew)]);
    rows.push([Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)]);
    const text = priceMismatchText({ passRobux: gpRobux, totalAmount: flow.totalAmount!, requote });
    const kb = Markup.inlineKeyboard(rows);
    try {
      if (editTarget) {
        await ctx.telegram.editMessageText(editTarget.chatId, editTarget.messageId, undefined, text, { parse_mode: "HTML", ...kb });
      } else {
        await ctx.editMessageText(text, { parse_mode: "HTML", ...kb });
      }
    } catch {
      await ctx.reply(text, { parse_mode: "HTML", ...kb });
    }
    return;
  }

  const summaryText =
    `${stepBar(...dirStep(flow, "summary"), "Подтверждение")}\n\n` +
    `📦 Получите:    <b>${flow.totalAmount} R$</b>${bonusLine}\n` +
    `🎮 Ник:         <b>${escapeHtml(flow.robloxUsername!)}</b>\n` +
    (set
      ? `🧩 Соберём из ${set.length} геймпассов — каждую часть выкупаем отдельно:\n${directPartsLines(set.map((p) => ({ ...p, name: escapeHtml(p.name) }))).join("\n")}${discountLine}\n`
      : `🎫 Геймпасс:    <b>${gpRobux} R$</b> · "${escapeHtml(gpName.slice(0, 30))}"${discountLine}\n`) +
    `📊 Ваш курс:   <b>${(flow.rublePrice! / flow.totalAmount!).toFixed(3)} ₽/R$</b>\n` +
    `💰 К оплате:    <b>${fmtRub(flow.rublePrice!)}</b>` +
    mpLine;

  const summaryKb = Markup.inlineKeyboard([
    [Markup.button.callback("✅ Оформить", CB.directSubmit)],
    [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
  ]);
  try {
    if (editTarget) {
      // Текстовый путь (автопропуск после поиска): итог редактируется в пузырь
      // «Ищу…», чтобы ответ был виден без пролистывания.
      await ctx.telegram.editMessageText(editTarget.chatId, editTarget.messageId, undefined, summaryText, { parse_mode: "HTML", ...summaryKb });
    } else {
      await ctx.editMessageText(summaryText, { parse_mode: "HTML", ...summaryKb });
    }
  } catch {
    await ctx.reply(summaryText, { parse_mode: "HTML", ...summaryKb });
  }
}

async function handleDirectNickResolved(bot: Telegraf, ctx: any, nick: string): Promise<void> {
  const flow = pendingDirectFlow.get(ctx.from.id);
  if (!flow || !flow.passPrice) return;
  flow.robloxUsername = nick;
  flow.step = "gamepass";

  const tgId = String(ctx.from.id);

  const searchingMsg = await ctx.reply(`🔎 Ищу геймпассы у <b>${escapeHtml(nick)}</b>…`, { parse_mode: "HTML" });

  // Edit-in-place: результат появляется в том же видимом пузыре «Ищу…»
  // (см. handleRobloxNickInput — та же жалоба «ответа не видно»).
  const showResult = async (text: string, extra: Record<string, unknown>): Promise<void> => {
    try {
      await ctx.telegram.editMessageText(ctx.chat.id, searchingMsg.message_id, undefined, text, extra as any);
    } catch {
      try { await ctx.telegram.deleteMessage(ctx.chat.id, searchingMsg.message_id); } catch {}
      await ctx.reply(text, extra);
    }
  };

  let result: GamepassSearchOutcome;
  try {
    result = await searchGamepassesByNick(nick, flow.passPrice);
  } catch (err: any) {
    // Инфра-сбой (Roblox/мост) ≠ «ника нет» — честный ответ + возврат к вводу
    // ника, как в WB-коридоре. Раньше исключение улетало в bot.catch.
    console.error("[TG/direct] searchGamepassesByNick failed:", err?.message ?? err);
    flow.step = "nick_input";
    await showResult(
      "⚠️ Поиск по нику временно недоступен — не получилось связаться с Roblox.\n\nПодождите минуту и пришлите ник ещё раз:",
      { parse_mode: "HTML", ...Markup.inlineKeyboard([
        [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
      ]) }
    );
    return;
  }

  if (result.status !== "user_not_found") {
    // Nick confirmed by Roblox (userId resolved) — only now persist it.
    await db.user.updateMany({ where: { tgId }, data: { robloxUsername: nick } });
  }

  if (result.status === "user_not_found") {
    flow.step = "nick_input";
    await showResult(
      `❌ Пользователь <b>${escapeHtml(nick)}</b> не найден на Roblox.\n\n` +
      `Проверьте написание и отправьте ещё раз — или пришли <b>ссылку на геймпасс</b>, этого тоже достаточно:`,
      { parse_mode: "HTML", ...Markup.inlineKeyboard([
        [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
      ]) }
    );
    return;
  }
  // ── Дальше решает разбор плана, как в коридоре ВБ ────────────────────────
  // До 24.09.2026 здесь искался ОДИН пасс ровно на всю сумму: пак 2000 требовал
  // пасс за 2858, который не выкупит ни один донор, а выставленные пассы
  // покупателя не засчитывались. Теперь заказ собирается из того, что есть, и
  // просит создать только недостающее — тем же модулем, что квест ВБ.
  flow.gamesVisibility = result.games?.visibility ?? null;
  const owned = result.status === "no_gamepasses" ? [] : ownedFromSearch(result.all);
  await showDirectPlan(ctx, flow, owned, { chatId: ctx.chat.id, messageId: searchingMsg.message_id });
}

/** Кнопки экрана прямого плана → callback'и Telegram. */
function directPlanKb(screen: DirectPlanScreen) {
  return Markup.inlineKeyboard(screen.rows.map((row) => row.map((button) => {
    switch (button.action) {
      case "guide": return Markup.button.url(button.label, button.url ?? "https://robloxbank.ru/guide?source=direct");
      case "keyStored": return Markup.button.callback(button.label, CB.directKeyStored);
      case "key": return Markup.button.callback(button.label, CB.directKey);
      case "pick": return Markup.button.callback(button.label, CB.directGpPick(button.gamepassId ?? ""));
      case "nick": return Markup.button.callback(button.label, CB.directNickNew);
      case "back": return Markup.button.callback(button.label, CB.directBack);
      default: return Markup.button.callback(button.label, CB.directCancel);
    }
  })));
}

type EditTarget = { chatId: number; messageId: number };
/** Контекст Telegraf, с которым работает итог прямого заказа (`showSummary`). */
type DirectCtx = Parameters<typeof showSummary>[0];
/** Клиент хранилища ключей поверх общего `db` ботов. */
const keyStore = db as unknown as RobloxApiKeyClient;

/** Показать экран: переписать пузырь «Ищу…», если он есть, иначе новым сообщением. */
async function directShow(ctx: DirectCtx, text: string, extra: Record<string, unknown>, editTarget?: EditTarget): Promise<void> {
  if (editTarget) {
    try {
      await ctx.telegram.editMessageText(editTarget.chatId, editTarget.messageId, undefined, text, extra);
      return;
    } catch { /* сообщение устарело — ниже новым */ }
  }
  await ctx.reply(text, extra);
}

/**
 * Готовый план → итог прямого заказа. Одна часть — обычный пасс; несколько —
 * набор (ляжет в `DirectIntent.parts`, потом в `WbOrderGamepass`).
 */
async function applyDirectParts(ctx: DirectCtx, flow: DirectFlowState, parts: PlanPart[], editTarget?: EditTarget): Promise<void> {
  const head = parts[0];
  flow.parts = parts.length > 1 ? parts : undefined;
  flow.gamepassId = head.gamepassId;
  flow.gamepassUrl = `https://www.roblox.com/game-pass/${head.gamepassId}`;
  flow.gamepassName = head.name;
  flow.gamepassRobux = head.price;
  flow.requote = undefined;
  flow.step = "summary";
  await showSummary(ctx, flow, head.price, head.name, editTarget);
}

/**
 * Разбор аккаунта в прямом заказе: готово — итог, нет — экран «чего не хватает»
 * теми же словами, что квест ВБ. Пока экран открыт, текстом принимается ник,
 * ссылка или Pass ID.
 */
async function showDirectPlan(ctx: DirectCtx, flow: DirectFlowState, owned: OwnedPass[], editTarget?: EditTarget): Promise<void> {
  flow.owned = owned;
  const total = flow.totalAmount ?? 0;
  const plan = directPlan(total, owned);
  const parts = readyParts(plan);
  if (parts) {
    await applyDirectParts(ctx, flow, parts, editTarget);
    return;
  }
  flow.parts = undefined;
  flow.step = "nick_input";
  const nick = flow.robloxUsername ?? "";
  const keyEnabled = gamepassAutocreateEnabled();
  const userId = keyEnabled && nick ? await dbUserIdFor(ctx) : null;
  const storedKey = userId ? await hasStoredKeyFor(keyStore, userId, nick) : false;
  const screen = directNeedsScreen({
    totalAmount: total,
    nick: escapeHtml(nick),
    plan,
    owned,
    keyEnabled,
    storedKey,
    gamesVisibility: flow.gamesVisibility,
    bonus: flow.bonus,
    guideUrl: `https://robloxbank.ru/guide?source=direct${nick ? `&username=${encodeURIComponent(nick)}` : ""}`,
  });
  const header = stepBar(...dirStep(flow, "gamepass"), "Геймпасс");
  await directShow(ctx, `${header}\n\n${screen.text}`, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...directPlanKb(screen),
  }, editTarget);
}

/**
 * Итог работы ключа в прямом заказе: созданные пассы достраивают план того же
 * аккаунта. Отказ — своими кнопками прямого заказа (кнопки квеста ВБ вели бы
 * в чужой флоу, где нет ни кода, ни заказа).
 */
async function finishDirectKey(
  ctx: DirectCtx,
  flow: DirectFlowState,
  nick: string,
  outcome: { created: { gamePassId: number; priceInRobux: number; name?: string }[]; error?: string },
  editTarget?: EditTarget,
): Promise<void> {
  if (outcome.created.length === 0) {
    const verdict = keyCreateVerdict(outcome.error);
    // «Шаги ниже» в тексте вердикта — шаги и есть ниже (12.12.2026).
    const fix = verdict.placeHelp ?? verdict.fixScope;
    const help = fix ? scopeHelp(fix, "вы") : null;
    const helpText = help
      ? `\n\n${help.lead}\n${help.steps.map((step, i) => `${i + 1}. ${step}`).join("\n")}\n\nДобавили право — пришлите ключ ещё раз (сделали новый — пришлите новый).`
      : "";
    await directShow(ctx, `❌ <b>${verdict.title}</b>\n\n${verdict.text}${helpText}`, {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([
        [Markup.button.callback(verdict.retry ? "🔁 Попробовать ещё раз" : "🔑 Прислать другой ключ", CB.directKey)],
        [Markup.button.url("📖 Создам сам (инструкция)", "https://robloxbank.ru/guide?source=direct")],
        [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
      ]),
    }, editTarget);
    return;
  }
  const created: OwnedPass[] = outcome.created.map((pass) => ({
    gamepassId: String(pass.gamePassId),
    name: pass.name || `Пасс ${pass.priceInRobux}`,
    price: pass.priceInRobux,
    isForSale: true,
  }));
  const sameAccount = (flow.robloxUsername ?? "").toLowerCase() === nick.toLowerCase();
  flow.robloxUsername = nick;
  await directShow(ctx, `✅ <b>Сделали за вас</b>\n\n${keyCreateSuccessText(outcome.created.map((p) => p.priceInRobux), nick)}`, { parse_mode: "HTML" }, editTarget);
  await showDirectPlan(ctx, flow, mergeOwned(sameAccount ? flow.owned ?? [] : [], created));
}

/** Открыть ветку ключа прямого заказа: эталонный набор под сумму, как у квеста ВБ. */
async function startDirectKey(ctx: DirectCtx, flow: DirectFlowState): Promise<void> {
  const targets = directKeyTargets(flow.totalAmount ?? 0);
  // Ключ придёт обычным текстом — снимаем ожидание ника, иначе длинная
  // строка уедет в разбор ника («это не похоже на ник»).
  pendingDirectFlow.set(ctx.from.id, { ...flow, step: "gamepass" });
  pendingDirectKey.set(ctx.from.id, { nick: flow.robloxUsername!, targets: targets.map((t) => t.price) });
  await showQuest(ctx, questKeyScreen({
    targets,
    wbCode: "",
    nick: flow.robloxUsername,
    backTo: CB.directBack,
  }));
}

/**
 * Минимум Telegraf-контекста, который нужен ветке ручной ссылки: ответить,
 * отредактировать «⏳ Проверяем…» и узнать, кто и где пишет.
 */
type DirectLinkCtx = {
  from: { id: number };
  chat: { id: number };
  reply: (text: string, extra?: Record<string, unknown>) => Promise<{ message_id: number }>;
  telegram: {
    editMessageText: (chatId: number, messageId: number, inlineId: undefined, text: string, extra?: Record<string, unknown>) => Promise<unknown>;
    deleteMessage: (chatId: number, messageId: number) => Promise<unknown>;
  };
};

/**
 * Прямой заказ: покупатель прислал ссылку (или ID) геймпасса вместо ника.
 *
 * Та же дыра, что и в WB-коридоре: поиск по нику опирается на публичные списки
 * Roblox и молчит при скрытом плейсе или свежем пассе, а шаг «ник» отвечал на
 * ссылку формат-ошибкой. Ссылку разбираем сами: ник получателя берём у
 * владельца геймпасса — он надёжнее набранного вручную.
 */
async function handleDirectGamepassLink(ctx: DirectLinkCtx, passId: string): Promise<void> {
  const flow = pendingDirectFlow.get(ctx.from.id);
  if (!flow || !flow.passPrice) return;

  const checkingMsg = await ctx.reply("⏳ Проверяем геймпасс по ссылке…");
  const showResult = async (text: string, extra: Record<string, unknown>): Promise<void> => {
    try {
      await ctx.telegram.editMessageText(ctx.chat.id, checkingMsg.message_id, undefined, text, extra);
    } catch {
      try { await ctx.telegram.deleteMessage(ctx.chat.id, checkingMsg.message_id); } catch {}
      await ctx.reply(text, extra);
    }
  };
  const backKb = Markup.inlineKeyboard([
    [Markup.button.url("📖 Инструкция", "https://robloxbank.ru/guide?source=direct")],
    [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
  ]);

  const gp = await getGamepassDetails(passId).catch(() => null);
  flow.step = "nick_input";

  if (!gp || gp.validationSkipped) {
    await showResult(
      "⚠️ Не удалось проверить геймпасс — Roblox сейчас не отвечает.\n\n" +
      "Подождите минуту и пришлите ссылку (или свой ник) ещё раз:",
      { parse_mode: "HTML", ...backKb }
    );
    return;
  }
  if (!gp.isActive) {
    await showResult(
      `⚠️ Геймпасс <b>${escapeHtml(gp.name)}</b> не выставлен на продажу.\n\n` +
      `Включите <b>Item for sale</b> и пришлите ссылку ещё раз:`,
      { parse_mode: "HTML", ...backKb }
    );
    return;
  }
  const owner = gp.creatorName ?? flow.robloxUsername;
  if (!owner) {
    await showResult(
      "⚠️ Геймпасс найден, но не удалось определить его владельца.\n\n" +
      "Пришли, пожалуйста, свой <b>ник Roblox</b> — на него придут робуксы:",
      { parse_mode: "HTML", ...backKb }
    );
    return;
  }

  if (gp.creatorName) {
    await db.user.updateMany({ where: { tgId: String(ctx.from.id) }, data: { robloxUsername: gp.creatorName } });
  }

  // Правило коридора ВБ: для заказа нужен только Pass ID. Пасс достраивает
  // план ЭТОГО аккаунта (найденные по нику пассы того же владельца остаются),
  // получатель — владелец пасса.
  const edit = { chatId: ctx.chat.id, messageId: checkingMsg.message_id };
  const linked: OwnedPass = { gamepassId: passId, name: gp.name, price: gp.price, isForSale: true };
  const sameAccount = (flow.robloxUsername ?? "").toLowerCase() === owner.toLowerCase();
  const owned = mergeOwned(sameAccount ? flow.owned ?? [] : [], [linked]);
  flow.robloxUsername = owner;
  flow.owned = owned;
  const plan = directPlan(flow.totalAmount ?? 0, owned);
  const parts = readyParts(plan);
  if (parts) {
    await applyDirectParts(ctx, flow, parts, edit);
    return;
  }
  // Пасс не под этот объём и заказ им не достроить — честный пересчёт под него
  // («Едем на N R$»), как при выборе пасса из списка.
  if (plan.kind !== "build" && !passFitsAmount(gp.price, flow.totalAmount ?? 0)) {
    flow.parts = undefined;
    flow.gamepassId = passId;
    flow.gamepassUrl = `https://www.roblox.com/game-pass/${passId}`;
    flow.gamepassName = gp.name;
    flow.gamepassRobux = gp.price;
    flow.step = "summary";
    await showSummary(ctx, flow, gp.price, gp.name, edit);
    return;
  }
  await showDirectPlan(ctx, flow, owned, edit);
}

/**
 * Open the direct-order flow (predefined Robux packs). Shared by the
 * `💎 Купить напрямую` callback and the `/direct` command.
 */
const corridorOverride = createCorridorOverride();

/**
 * Рельса «сначала закончим оплаченное» — один экран перед платной воронкой.
 *
 * Возвращает `true`, если экран показан и дальше идти НЕ надо. Отдельной
 * функцией, потому что дверей в воронку две: `startDirectFlow` (кнопка «Купить
 * напрямую») и callback `dp:` — тап по паку в СТАРОМ сообщении, который до
 * 15.09.2026 обходил рельсу целиком.
 */
async function corridorHoldShown(ctx: any, opts?: { force?: boolean }): Promise<boolean> {
  if (opts?.force || corridorOverride.taken(ctx.from.id)) return false;
  const tgId = String(ctx.from.id);
  const dirUser = await db.user.findUnique({ where: { tgId }, select: { id: true, robloxUsername: true } });
  if (!dirUser?.id) return false;
  const held = await findUnfinishedCorridorOrder(db as unknown as CorridorGuardClient, dirUser.id);
  if (!held) return false;
  pendingLink.set(ctx.from.id, { wbCode: held.wbCode, denomination: held.amount });
  await ctx.reply(corridorHoldText(held), {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...Markup.inlineKeyboard([
      // «Найти у сохранённого ника» умеет только тот случай, когда ник лежит
      // у ПОЛЬЗОВАТЕЛЯ: вероятный ник заказа этой кнопке не подойдёт.
      [Markup.button.callback(
        dirUser.robloxUsername ? `🔎 Найти геймпассы у ${dirUser.robloxUsername}` : "🔎 Продолжить заказ",
        dirUser.robloxUsername ? CB.findGpSaved : CB.findGpStart,
      )],
      [Markup.button.url("📖 Открыть инструкцию", guideUrlFor(held.wbCode, held.nick ?? undefined))],
      [Markup.button.callback("💎 Всё равно купить напрямую", CB.startDirectAnyway)],
    ]),
  });
  return true;
}

async function startDirectFlow(ctx: any, opts?: { force?: boolean }): Promise<void> {
  const tgId = String(ctx.from.id);
  // «Всё равно куплю» запоминаем: иначе тап по паку вернёт человека на рельсу,
  // и выйти из неё будет нельзя вовсе.
  if (opts?.force) corridorOverride.allow(ctx.from.id);
  // Сначала — оплаченное. Заказ коридора, ждущий геймпасс, стоит на пути к
  // прямой покупке ОДНИМ экраном: продолжить его или всё-таки купить ещё.
  if (await corridorHoldShown(ctx, opts)) return;

  const dirUser = await db.user.findUnique({
    where: { tgId },
    select: { id: true, balance: true, bonusExpiresAt: true, rubleDiscount: true, promoExpiresAt: true, robloxUsername: true },
  });
  const now = new Date();
  const rawBonus = dirUser?.balance ?? 0;
  const bonusExpired = dirUser?.bonusExpiresAt ? dirUser.bonusExpiresAt <= now : false;
  const bonus = rawBonus > 0 && !bonusExpired ? rawBonus : 0;
  const rubleDiscount = dirUser?.rubleDiscount ?? 0;
  const robloxNick = dirUser?.robloxUsername;

  let lastOrderAmount: number | undefined;
  if (dirUser?.id) {
    const lastOrder = await db.wbOrder.findFirst({
      where: { userId: dirUser.id, status: "COMPLETED", isDirectOrder: true },
      orderBy: { createdAt: "desc" },
      select: { amount: true },
    });
    if (lastOrder) lastOrderAmount = lastOrder.amount;
  }

  const notes: string[] = [];
  if (bonus > 0) notes.push(`🎁 Бонус <b>${bonus} R$</b> — добавится автоматически.`);
  if (rubleDiscount > 0) notes.push(`💰 Скидка <b>${rubleDiscount} ₽</b> на этот заказ.`);
  const nickNote = robloxNick ? `\n🎮 Ник: <b>${escapeHtml(robloxNick)}</b>` : "";
  const notesBlock = notes.length > 0 ? "\n" + notes.join("\n") : "";
  pendingDirectFlow.set(ctx.from.id, { step: "amount" });
  await ctx.reply(
    `${stepBar(1, bonus > 0 ? 5 : 4, "Выберите пак")}\n\n💎 <b>Прямой заказ Robux</b>${nickNote}${notesBlock}\n\nВыберите количество:`,
    { parse_mode: "HTML", ...buildPackKb(bonus, rubleDiscount, lastOrderAmount) }
  );
}

export function registerStatus(bot: Telegraf): void {
  // /menu — buyer mini-profile hub (the bot's "home base" for repeat customers).
  bot.command("menu", async (ctx) => {
    const { text, keyboard, nickButton } = await buildBuyerMenu(String(ctx.from.id), ctx.from.first_name || undefined);
    await ctx.reply(text, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...keyboard,
    });
    if (nickButton) {
      await ctx.reply("⚙️ Настройки:", { parse_mode: "HTML", ...nickButton });
    }
  });

  bot.command("status", async (ctx) => {
    const { text, keyboard } = await buildStatusMessage(String(ctx.from.id));
    await ctx.reply(text, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...keyboard,
    });
  });

  // /direct — jump straight into the direct-order pack menu.
  bot.command("direct", async (ctx) => {
    try {
      await startDirectFlow(ctx);
    } catch (err) {
      console.error("[TG] /direct failed:", err);
    }
  });

  // /help — personal instruction link (tied to the user's active code/order) +
  // how to reach a human. No raw command names in the text — buttons only.
  bot.command("help", async (ctx) => {
    // Инструкция уместна только пока заказ ещё «в работе» (не выкуплен). Как только
    // WB-заказ выполнен, /help не тащит клиента обратно в WB-инструкцию — уводит в
    // прямые заказы (владелец: никакого WB после выполненного заказа).
    let guideUrl: string | null = null;
    try {
      const helpUser = await db.user.findUnique({ where: { tgId: String(ctx.from.id) } });
      if (helpUser) {
        const helpOrder = await findRelevantOrder(helpUser.id);
        const stillActive = helpOrder && CHANGEABLE_ORDER_STATUSES.includes(helpOrder.status);
        if (stillActive && helpOrder.wbCode && !String(helpOrder.wbCode).startsWith("DIR-") && !helpOrder.isDirectOrder) {
          guideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${helpOrder.wbCode}`;
        } else if (stillActive && helpOrder.isDirectOrder) {
          guideUrl = "https://robloxbank.ru/guide?source=direct";
        }
      }
    } catch (err) {
      console.error("[TG] /help order lookup failed:", err);
    }
    const helpRows: ReturnType<typeof Markup.button.callback>[][] = [];
    if (guideUrl) helpRows.push([Markup.button.url("📖 ОТКРЫТЬ МОЮ ИНСТРУКЦИЮ", guideUrl)] as any);
    helpRows.push([Markup.button.callback("📊 Мой заказ", CB.refreshStatus), Markup.button.callback("💎 Купить напрямую", CB.startDirect)]);
    helpRows.push([faqBtn()]);
    const helpText = guideUrl
      ? `🆘 <b>Помощь</b>\n\n` +
        `📖 Ваша инструкция — как создать геймпасс и получить робуксы. Заказ оформляется прямо там, по нику Roblox.\n\n` +
        `🔔 Статус заказа и уведомления — здесь, в боте.\n` +
        `💎 А ещё можно купить Robux напрямую — без карты WB, быстрее и выгоднее.`
      : `🆘 <b>Помощь</b>\n\n` +
        `🔔 Статус заказов и уведомления — здесь, в боте.\n` +
        `💎 Готов к новому заказу? Покупайте Robux <b>напрямую</b> — без карты WB, быстрее и выгоднее.\n\n` +
        `❓ Частые вопросы — кнопка ниже.`;
    await ctx.reply(helpText, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...Markup.inlineKeyboard(helpRows),
    });
  });
}

/**
 * Set the bot's public profile programmatically at startup, so it lives in git
 * and survives redeploys (no manual BotFather steps):
 *   - short description — shown on the bot's profile page / when shared
 *   - description       — shown in an empty chat before «Запустить»
 *   - command menu      — /status, /direct, /help for everyone
 * Call only from the polling instance. Non-fatal: failures are logged.
 */
export async function setupBotProfile(bot: Telegraf): Promise<void> {
  const shortDescription =
    "Robux кодом — сразу на баланс 🎟 Инструкция для карты WB, статус заказа и покупка напрямую 💎";
  const description =
    "Привет! 👋 Это RobloxBank — здесь вы получите робуксы за код с карты Wildberries.\n\n" +
    "Дальше всё происходит в этом боте:\n" +
    "📖 покажу инструкцию — как создать геймпасс\n" +
    "💸 выкуплю его (сейчас у Roblox задержки — до нескольких суток)\n" +
    "🔔 пришлю сюда уведомление, как только всё готово\n" +
    "💎 или закажите Robux напрямую — без карты WB, выгоднее\n\n" +
    "Жмите «Запустить» 🚀";
  const commands = [
    { command: "menu", description: "👤 Моё меню — профиль и заказы" },
    { command: "status", description: "📊 Статус моего заказа" },
    { command: "codes", description: "🎟 Код Robux — сразу на баланс" },
    { command: "invite", description: "🤝 Скидка за друзей — до 5%" },
    { command: "direct", description: "💎 Купить Robux напрямую" },
    { command: "help", description: "📖 Инструкция и помощь" },
  ];
  const results = await Promise.allSettled([
    bot.telegram.setMyShortDescription(shortDescription),
    bot.telegram.setMyDescription(description),
    // Покупательские команды — только в личке (14.11.2026): общий список без
    // scope Telegram показывал и в беседах админов, где они ничего не делают.
    bot.telegram.deleteMyCommands().then(() =>
      bot.telegram.setMyCommands(commands, { scope: { type: "all_private_chats" } })),
  ]);
  results.forEach((r, i) => {
    if (r.status === "rejected") {
      const what = ["setMyShortDescription", "setMyDescription", "setMyCommands"][i];
      console.error(`[TG] ${what} failed:`, r.reason);
    }
  });
  console.log("[TG] Bot profile (description + commands) applied ✅");
}

/** Клиент БД для таймера робуксов. */
const robuxEtaDb = db as unknown as RobuxEtaDb;

/** «Где робуксы?» при живом невыкупленном заказе — карточка этапа. */
async function replyActiveOrderStage(ctx: any, tgId: string): Promise<boolean> {
  const user = await db.user.findUnique({ where: { tgId }, select: { id: true } });
  if (!user) return false;
  const active = await findActiveOrders(user.id);
  if (active.length === 0) return false;
  const { text, keyboard } = await buildStatusMessage(tgId);
  await ctx.reply(`${activeOrderLeadText("html")}\n\n${text}`, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...keyboard,
  });
  void recordSupportMetric(db as any, {
    type: SUPPORT_METRIC_EVENT.SELF_SERVED, orderId: active[0].id, via: "tg-bot",
    payload: { kind: "stage", status: active[0].status },
  });
  return true;
}

/** Заказ для самопроверки «Робуксов нет»: сумма, аккаунт, код. */
/**
 * «Робуксы поступили» / «вижу в Pending» / «не вижу» — один ответ на кнопку бота
 * и на диплинк с сайта (`?start=rbx_got` / `rbx_low`, кольцо Pending в ЛК,
 * 13.12.2026). Отзыв просим, только когда клиент видит робуксы (`reviewPitchDue`).
 */
async function replyRobuxSurvey(ctx: Pick<Context, "reply">, tgId: string, kind: "got" | "pend" | "low"): Promise<void> {
  const [user, sc] = await Promise.all([
    db.user.findUnique({ where: { tgId }, select: { reviewBonusGrantedAt: true } }).catch(() => null),
    selfCheckContextTg(tgId),
  ]);
  if (kind === "got") {
    // 🎁 Одна карточка: спасибо + отзыв с бонусом + купить напрямую (15.11.2026).
    const reviewPending = reviewPitchDue(user, sc.wbCode);
    await ctx.reply(robuxGotCardText({ reviewPending, bonus: REVIEW_BONUS_AMOUNT, fmt: "html" }), {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([
        ...(reviewPending ? [[Markup.button.callback("📸 Прислать отзыв", CB.reviewHint)]] : []),
        [Markup.button.callback("💎 Купить напрямую", CB.startDirect)],
      ]),
    });
    return;
  }
  if (kind === "pend") {
    const askReview = reviewPitchDue(user, sc.wbCode);
    await ctx.reply(robuxPendingSeenText("html", { reviewBonus: askReview ? REVIEW_BONUS_AMOUNT : null }), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...Markup.inlineKeyboard([
        ...(askReview ? [[Markup.button.callback("📸 Прислать отзыв", CB.reviewHint)]] : []),
        [Markup.button.callback(ROBUX_CONFIRM.label, ROBUX_CONFIRM.command)],
      ]),
    });
    return;
  }
  await openIntake(intakeDb, { tgId }, {
    platform: "TG",
    contextKey: ROBUX_LOW_PENDING_CONTEXT,
    wbCode: sc.wbCode ?? undefined,
    denomination: sc.amount ?? undefined,
  });
  await ctx.reply(robuxScreenshotRequestText("html", sc), { parse_mode: "HTML" });
}

async function selfCheckContextTg(tgId: string): Promise<SelfCheckContext & { wbCode?: string | null }> {
  try {
    const user = await db.user.findUnique({ where: { tgId }, select: { id: true } });
    if (!user) return {};
    const orders = await loadRobuxEtaOrders(robuxEtaDb, user.id);
    const target = orders ? selfCheckTarget(orders) : null;
    return target ? { amount: target.amount, robloxUsername: target.robloxUsername, wbCode: target.wbCode } : {};
  } catch {
    return {};
  }
}

/**
 * Ответ на «где мои робуксы?» (23.10.2026). `false` — таймер не к месту
 * (нет выкупа за 30 дней или есть заказ в работе), вопрос идёт дальше штатно.
 */
async function replyRobuxEta(ctx: any, tgId: string, opts: { forceFull?: boolean } = {}): Promise<boolean> {
  const user = await db.user.findUnique({ where: { tgId }, select: { id: true } }).catch(() => null);
  if (!user) return false;
  const orders = await loadRobuxEtaOrders(robuxEtaDb, user.id).catch(() => null);
  if (!orders) return false;
  const reply = buildRobuxEtaReply(orders, "html");
  if (!reply) return false;
  const repeat = isRepeatEtaQuestion(`tg:${tgId}`) && !opts.forceFull;
  const short = repeat ? buildRobuxEtaShort(orders, "html") : null;
  // Самопроверка доступна сразу (26.10.2026): срока больше нет, проблема
  // видна только по числу в Pending Robux.
  const rows = [
    [Markup.button.callback(ROBUX_CONFIRM.label, ROBUX_CONFIRM.command)],
    [Markup.button.url("🔍 Открыть Transactions", ROBLOX_TRANSACTIONS_URL)],
    [Markup.button.callback(NO_ROBUX_BUTTON, "rbx_chk")],
  ];
  await ctx.reply(short ?? reply.text, {
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...Markup.inlineKeyboard(rows),
  });
  void recordSupportMetric(db as any, {
    type: SUPPORT_METRIC_EVENT.SELF_SERVED, wbCode: orders[0]?.wbCode, via: "tg-bot",
    payload: { kind: "eta" },
  });
  return true;
}

interface StatusMessage {
  text: string;
  keyboard: ReturnType<typeof Markup.inlineKeyboard>;
  nickButton?: ReturnType<typeof Markup.inlineKeyboard>;
}

// «Живой заказ», списки статусов и подпись в списке выбора — общие с ВК и сайтом:
// bots/shared/active-order.ts (с 12.12.2026; до этого здесь была своя копия без
// правила «брошенная оплата старше 2 ч — не живая»).
async function findRelevantOrder(userId: string): Promise<any | null> {
  return findRelevantOrderIn(db, userId);
}

/** Сколько заказов показываем списком. Больше — уже не выбор, а простыня;
 * остальные всё равно доступны по коду. */
const ORDER_PICKER_LIMIT = 5;

/** Все живые заказы покупателя, свежие сверху.
 *
 * Одна покупка на WB может содержать несколько наших карточек — по карточке на
 * получателя, — и тогда у человека одновременно два независимых заказа с
 * разными никами. Пока бот умел показывать только один, второй был невидим. */
async function findActiveOrders(userId: string): Promise<any[]> {
  return findLiveOrders(db, userId);
}

/**
 * Заказ, с которым покупатель работает прямо сейчас.
 *
 * До этого каждая ветка ника и геймпасса брала «самый свежий изменяемый заказ».
 * У покупателя двух карточек это значило, что геймпасс второго заказа мог
 * улететь в первый. Порядок теперь такой: закреплённый в сессии код →
 * единственный кандидат → просьба выбрать.
 */
async function resolveWorkingOrder(
  tgIdNum: number,
  userId: string,
): Promise<{ order: any } | { choose: any[] } | null> {
  const orders = await db.wbOrder.findMany({
    where: { userId, status: { in: CHANGEABLE_ORDER_STATUSES } },
    orderBy: { createdAt: "desc" },
  });
  if (orders.length === 0) return null;
  const pinned = pendingRobloxNick.get(tgIdNum)?.wbCode ?? pendingLink.get(tgIdNum)?.wbCode;
  const pinnedOrder = pinned ? orders.find((o: any) => o.wbCode === pinned) : undefined;
  if (pinnedOrder) return { order: pinnedOrder };
  if (orders.length === 1) return { order: orders[0] };
  return { choose: orders };
}

/** Экран «какой из заказов?». Один и тот же для /start, «Мой заказ» и ветки ника. */
function buildOrderPicker(orders: any[]): StatusMessage {
  const shown = orders.slice(0, ORDER_PICKER_LIMIT);
  const rest = orders.length - shown.length;
  const lines = shown.map((o, i) => `${i + 1}. <b>${orderPickerLabel(o)}</b>`).join("\n");
  return {
    text:
      `📦 Активных заказов: <b>${orders.length}</b> — они независимы: у каждого свой код, ` +
      `свой ник Roblox и свой геймпасс.\n\n${lines}\n\n` +
      (rest > 0 ? `…и ещё ${rest}. ` : "") +
      `Выберите, с каким работаем 👇`,
    keyboard: Markup.inlineKeyboard([
      ...shown.map((o) => [Markup.button.callback(orderPickerLabel(o), CB.orderPick(o.wbCode))]),
      [Markup.button.callback("👤 В моё меню", CB.buyerMenu)],
    ]),
  };
}

// Ф7 (2026-07-12): нейтральная нота вместо прежнего алармистского баннера
// «Roblox ввёл ограничения… 1–3 дня». Зеркало — bots/vk/handlers.ts.
const BUYOUT_ETA_NOTE = `\n\n<i>⏱ Сейчас у Roblox задержки, поэтому выкуп может занять до нескольких суток — часто получается быстрее. Заказ в очереди и никуда не пропадёт: уведомим сразу, как выкупим.</i>`;

/**
 * Gives a PENDING order a sense of forward motion even while it just sits in the
 * manager queue. Derives a plausible "stage" from elapsed time so the status line
 * visibly advances over time ("как будто кипит работа") without ever claiming a
 * manager has actually started — that's the real IN_PROGRESS, set by hand. Stages
 * stay within "queued / checking / preparing" semantics so we never over-promise.
 */
function pendingStage(createdAt: Date | string): { label: string; note: string } {
  const mins = (Date.now() - new Date(createdAt).getTime()) / 60_000;
  if (mins < 3)   return { label: "🆕 Заказ создан",             note: "Только что приняли — ставим в очередь на выкуп." };
  if (mins < 12)  return { label: "🔍 Проверяем геймпасс",      note: "Сверяем геймпасс и цену перед выкупом." };
  if (mins < 30)  return { label: "📋 Поставлен в очередь",     note: "Заказ в очереди — скоро возьмём в работу." };
  if (mins < 90)  return { label: "💼 Готовим к выкупу",        note: "Менеджер вот-вот возьмёт ваш геймпасс в работу." };
  if (mins < 360) return { label: "⏳ В очереди на выкуп",      note: "Сейчас у Roblox задержки, поэтому очередь движется медленнее обычного. Заказ на месте — уведомим сразу, как выкупим 🙏" };
  return            { label: "⏳ В очереди на выкуп",        note: "Заказ в очереди и никуда не пропадёт — из-за задержек Roblox выкуп сейчас может занять до нескольких суток. Уведомим сразу, как выкупим 🙏" };
}

// ── 🧭 Умный FAQ (15.11.2026): вопросы и кнопки по этапу заказа ──────────
// Логика этапов и тексты — `bots/shared/smart-faq.ts` (общая с ВК).
const CB_FAQ_ALL = "faq_all";

async function faqOrderFor(tgId: string): Promise<{ order: any | null; stage: FaqStage }> {
  const user = await db.user.findUnique({ where: { tgId }, select: { id: true } }).catch(() => null);
  const order = user ? await findRelevantOrder(user.id).catch(() => null) : null;
  return { order, stage: faqStage(order) };
}

function faqGuideUrl(order: any): string {
  if (order?.isDirectOrder) return "https://robloxbank.ru/guide?source=direct";
  if (order?.wbCode && !String(order.wbCode).startsWith("DIR-")) return `https://robloxbank.ru/guide?source=wb&skip=1&code=${order.wbCode}`;
  return "https://robloxbank.ru/guide?source=wb";
}

/** «Что дальше» под любым ответом FAQ — по этапу заказа, а не «все вопросы». */
function faqNextRows(order: any, stage: FaqStage): any[][] {
  if (stage === "gp") {
    return [
      [Markup.button.url("📖 Моя инструкция", faqGuideUrl(order))],
      [gpLinkBtn()],
      [Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)],
    ];
  }
  if (stage === "queue") {
    return [
      [Markup.button.callback("📊 Мой заказ", CB.refreshStatus)],
      ...(order?.isDirectOrder ? [] : [[Markup.button.callback("⚠️ Ошибся с ником? Изменить заказ", CB.changeNick)]]),
    ];
  }
  if (stage === "done") {
    return [
      [Markup.button.url("🔍 Открыть Transactions", ROBLOX_TRANSACTIONS_URL)],
      [Markup.button.callback(ROBUX_CONFIRM.label, ROBUX_CONFIRM.command)],
      [Markup.button.callback(NO_ROBUX_BUTTON, "rbx_chk")],
    ];
  }
  return [
    [Markup.button.url("📖 Инструкция", faqGuideUrl(order))],
    [Markup.button.callback("💎 Купить напрямую", CB.startDirect)],
  ];
}

/** Меню FAQ: шапка с заказом и вопросы его этапа сверху; `all` — весь список. */
async function buildFaqMenu(tgId: string, all: boolean): Promise<{ text: string; keyboard: ReturnType<typeof Markup.inlineKeyboard> }> {
  const { order, stage } = await faqOrderFor(tgId);
  const full = all || stage === "none";
  const items = full ? FAQ_ITEMS : STAGE_KEYS[stage].map((k) => FAQ_ITEMS.find((i) => i.key === k)).filter((i): i is (typeof FAQ_ITEMS)[number] => Boolean(i));
  const rows: any[][] = items.map((item) => [Markup.button.callback(item.key === "price" ? `${item.label}${priceLabelSuffix(order, stage)}` : item.label, CB.faqItem(item.key))]);
  rows.push([Markup.button.url(PENDING_PAGE_BUTTON, PENDING_PAGE_URL)]);
  if (!full) rows.push([Markup.button.callback("➕ Другие вопросы", CB_FAQ_ALL)]);
  else rows.push([supportBtn("💬 Не нашёл ответ — написать менеджеру")]);
  rows.push([Markup.button.callback("👤 В моё меню", CB.buyerMenu)]);
  const ctxLines = faqContextLines(order, stage, "html");
  const text = [
    "❓ <b>Частые вопросы</b>",
    ...(ctxLines.length ? ["", ...ctxLines] : []),
    "",
    full ? "Выберите тему — отвечу сразу 👇" : "Сверху — вопросы про ваш этап 👇",
  ].join("\n");
  return { text, keyboard: Markup.inlineKeyboard(rows) };
}

/** Builds /status text + keyboard. Shows support button when PENDING > 60 min. */
/** Заказы, к которым аккаунт подключён с другого (`OrderContact`). Код — только если подключён по коду. */
async function buildWatchedStatus(userId: string, refreshRow: any[], menuRow: any[]): Promise<StatusMessage | null> {
  const fresh = new Date(Date.now() - 30 * 24 * 3600_000);
  const rows = await db.orderContact.findMany({
    where: { userId, removedAt: null, order: { OR: [{ status: { not: "COMPLETED" } }, { completedAt: { gte: fresh } }] } },
    orderBy: { createdAt: "desc" },
    take: 3,
    select: { via: true, order: { select: { wbCode: true, amount: true, status: true, robloxUsername: true, probableNick: true } } },
  }).catch(() => []);
  if (!rows.length) return null;
  const lines = rows.map(({ via, order: o }: any) => {
    const ref = CODE_VIAS.includes(via) ? `<b>${o.wbCode}</b> · ` : "";
    const nick = o.robloxUsername ?? o.probableNick;
    return `📦 ${ref}${o.amount} R$${nick ? ` → <code>${escapeHtml(nick)}</code>` : ""}\nСтатус: ${statusWord(o.status)}`;
  });
  return {
    text:
      `${rows.length > 1 ? "Заказы, к которым подключён этот аккаунт" : "Заказ, к которому подключён этот аккаунт"}:\n\n` +
      lines.join("\n\n") +
      `\n\nНапишем сюда, как только робуксы будут у вас. Ничего делать не нужно 💛`,
    keyboard: Markup.inlineKeyboard([refreshRow, menuRow]),
  };
}

async function buildStatusMessage(tgId: string, focusCode?: string): Promise<StatusMessage> {
  const refreshRow = [Markup.button.callback("🔄 Обновить", CB.refreshStatus)];
  // Back to the buyer's home hub — always offered so the user never dead-ends.
  const menuRow = [Markup.button.callback("👤 В моё меню", CB.buyerMenu)];
  // "Передумал" — let the user re-pick their Roblox nick / gamepass on an
  // order that hasn't been bought yet (offered only on the live WB statuses).
  const changeNickRow = [Markup.button.callback("⚠️ Ошибся с ником? Изменить заказ", CB.changeNick)];

  const user = await db.user.findUnique({ where: { tgId } });
  if (!user) {
    return {
      text: "Есть WB-карта? Напишите код прямо сюда.\n\n📖 Инструкция — как создать геймпасс и получить робуксы:\n👉 https://robloxbank.ru/guide?source=wb",
      keyboard: Markup.inlineKeyboard([
        [Markup.button.url("📖 ИНСТРУКЦИЯ", "https://robloxbank.ru/guide?source=wb")],
        [Markup.button.callback("💎 Купить напрямую", CB.startDirect)],
        refreshRow,
      ]),
    };
  }

  // Несколько живых заказов у одного человека — норма (две карточки WB на два
  // аккаунта Roblox). Без явного выбора карточка показывала только самый свежий,
  // и второй заказ для покупателя просто не существовал.
  const activeOrders = await findActiveOrders(user.id);
  const focused = focusCode ? activeOrders.find((o: any) => o.wbCode === focusCode) : undefined;
  // Протухший focusCode (заказ уже выкуплен) не должен молча подсунуть соседний.
  if (activeOrders.length > 1 && !focused) return buildOrderPicker(activeOrders);
  const siblingCount = activeOrders.length > 1 ? activeOrders.length : 0;
  const otherOrdersRow = siblingCount
    ? [[Markup.button.callback(`📦 Другие заказы (${siblingCount - 1})`, CB.ordersList)]]
    : [];

  // 🔗 Своих живых заказов нет, но аккаунт подключён к чужому (17.11.2026):
  // показываем его — только смотреть, без кнопок смены ника.
  if (!activeOrders.length) {
    const watched = await buildWatchedStatus(user.id, refreshRow, menuRow);
    if (watched) return watched;
  }

  const order = focused ?? (activeOrders.length === 1 ? activeOrders[0] : await findRelevantOrder(user.id));

  // 🎟 Живых WB-заказов нет, а покупка кода Robux свежее последнего выкупа (или
  // выкупов не было вовсе) — показываем её: свои и подключённые (Э2, 18.11.2026).
  if (!activeOrders.length) {
    const since = order?.completedAt ?? order?.createdAt ?? null;
    const codes = await codeOrdersStatusText(db, user.id, since ? new Date(since) : null).catch(() => null);
    if (codes) {
      return {
        text: codes,
        keyboard: Markup.inlineKeyboard([
          [Markup.button.url("🎟 Открыть код в кабинете", "https://robloxbank.ru/dashboard")],
          refreshRow, menuRow,
        ]),
      };
    }
  }

  if (!order) {
    return {
      text: "Есть код с WB-карты? Напишите его прямо сюда.\n\n📖 Инструкция: https://robloxbank.ru/guide?source=wb",
      keyboard: Markup.inlineKeyboard([
        [Markup.button.url("📖 ИНСТРУКЦИЯ", "https://robloxbank.ru/guide?source=wb")],
        [Markup.button.callback("💎 Купить напрямую", CB.startDirect)],
        refreshRow,
        [faqBtn()],
      ]),
    };
  }

  const label: Record<string, string> = {
    AWAITING_PAYMENT:  "⏳ Ожидаем реквизиты",
    PAYMENT_PENDING:   "💳 Ожидаем оплату",
    AWAITING_GAMEPASS: "⌛ Ожидаем геймпасс",
    PENDING:     "⏳ В обработке",
    IN_PROGRESS: "🔧 В работе",
    COMPLETED:   "✅ Выполнен",
    REJECTED:    "❌ Отклонён",
  };

  const pendingAgeMs = Date.now() - new Date(order.createdAt).getTime();
  const pendingOver60  = order.status === "PENDING" && pendingAgeMs > 60  * 60 * 1000;
  const pendingOver120 = order.status === "PENDING" && pendingAgeMs > 120 * 60 * 1000;

  // Time-based pseudo-stage so PENDING visibly "moves" even with no real change.
  const stage = order.status === "PENDING" ? pendingStage(order.createdAt) : null;

  // Progressive note per status
  let note = "";
  if (order.status === "AWAITING_PAYMENT") {
    const waitMins = Math.floor((Date.now() - new Date(order.createdAt).getTime()) / 60_000);
    note = waitMins >= 15
      ? "\n\n⏰ <i>Реквизиты ещё не пришли. Если прошло больше 15 минут — напишите нам.</i>"
      : "\n\n💡 <i>Менеджер скоро пришлёт реквизиты для оплаты.</i>";
  } else if (order.status === "PAYMENT_PENDING") {
    note = "\n\n💳 <i>Пришлите скриншот оплаты сюда (фотографией, не файлом).</i>";
  } else if (order.status === "AWAITING_GAMEPASS") {
    // 💰 Цена пасса прямо в карточке (15.11.2026; в ВК была и раньше).
    note = `\n💰 Цена геймпасса: <b>${gpPassPrice(order.amount)} R$</b>` + "\n\n⚠️ <i>Пройди инструкцию, создайте геймпасс — затем напишите свой ник в Roblox 🔎</i>" +
      "\n💡 <i>Ник, ссылку на геймпасс или ключ можно прислать прямо сюда — одним сообщением.</i>";
  } else if (order.status === "PENDING") {
    note = `\n\n💬 <i>${stage!.note}</i>`;
    if (pendingOver120) {
      note += "\n💡 <i>Ответы на частые вопросы — в кнопке ниже 👇</i>";
    }
  } else if (order.status === "IN_PROGRESS") {
    note = "\n\n🔧 <i>Менеджер уже занимается вашим геймпассом — скоро пришлём уведомление.</i>";
  } else if (order.status === "REJECTED") {
    if (order.isDirectOrder) {
      note = order.rejectionReason
        ? `\n\n💬 Причина: <i>${order.rejectionReason}</i>\n\nЕсли хотите — оформите новый заказ.`
        : `\n\nЕсли хотите — оформите новый заказ ниже.`;
    } else {
      note = order.rejectionReason
        ? `\n\n💬 Причина: <i>${order.rejectionReason}</i>\n\nНажмите кнопку ниже, чтобы исправить ссылку.`
        : `\n\nНажмите кнопку ниже, чтобы исправить ссылку на геймпасс.`;
    }
  } else if (order.status === "COMPLETED") {
    note =
      `\n\n💎 Робуксы уже у вас в Roblox — в статусе Pending. <b>С нашей стороны всё сделано</b>, дальше решает Roblox: когда перевести их на баланс, он определяет сам.\n` +
      `💡 <i>Проверить: <a href="https://www.roblox.com/transactions">roblox.com/transactions</a> → строка Pending Robux (Ожидание робуксов), там должна быть сумма заказа. Только в браузере — в приложении Roblox этой страницы нет.</i>\n\n` +
      `🚀 <i>Хотите заказать ещё? Постоянным клиентам — прямое обслуживание без Wildberries по лучшему курсу!</i>`;
  }

  // После выкупа WB-заказ «закрыт»: код и ссылка на геймпасс больше не нужны —
  // карточка уводит клиента в прямые заказы (решение владельца: никакого WB
  // после выполненного заказа). Ссылка на геймпасс остаётся только на живых заказах.
  const isCompletedCard = order.status === "COMPLETED";
  const gamepassLine = order.gamepassUrl && !isCompletedCard
    ? `🔗 <a href="${order.gamepassUrl}">Геймпасс</a>\n`
    : ``;

  // Spell out that this nick is the recipient — so the user reads it as "robux
  // land HERE", not just some technical field.
  // <code> — копируется одним нажатием (15.11.2026).
  const nickLine = order.robloxUsername
    ? `🎮 Робуксы придут на ник: <code>${escapeHtml(order.robloxUsername)}</code>\n`
    : ``;

  // PENDING shows the time-based pseudo-stage; everything else uses its label.
  const statusLabel = stage ? stage.label : (label[order.status] ?? order.status);

  // Прямые заказы идентифицируются ником+суммой (строки ниже) — без номера (C2).
  // Выполненный WB-заказ код не показывает: он отработан, дальше — только прямые.
  const codeLine = isCompletedCard
    ? `✅ <b>Заказ выполнен</b>${order.completedAt ? ` · выкуплен ${new Date(order.completedAt).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" })}` : ""}\n`
    : order.wbCode && !String(order.wbCode).startsWith("DIR-")
    ? `🔑 Код ВБ: <code>${order.wbCode}</code>\n`
    : `📦 Прямой заказ\n`;

  const showEtaNote = order.status === "PENDING" || order.status === "IN_PROGRESS";

  const text =
    codeLine +
    `📅 ${new Date(order.createdAt).toLocaleDateString("ru-RU")}\n` +
    `💎 Номинал: <b>${order.amount} R$</b>\n` +
    nickLine +
    gamepassLine +
    `📊 Статус: <b>${statusLabel}</b>` +
    note +
    (showEtaNote ? BUYOUT_ETA_NOTE : "");

  // Keyboard varies by status
  let keyboard: ReturnType<typeof Markup.inlineKeyboard>;
  if (order.status === "AWAITING_PAYMENT" || order.status === "PAYMENT_PENDING") {
    const waitMins = Math.floor((Date.now() - new Date(order.createdAt).getTime()) / 60_000);
    const helpRow = waitMins >= 15
      ? [supportBtn("⏰ Написать менеджеру", "direct_wait")]
      : [faqOrSupportBtn(order, "💬 Нужна помощь?", "direct_wait")];
    const cancelRow = order.status === "AWAITING_PAYMENT" && order.isDirectOrder
      ? [[Markup.button.callback("❌ Отменить заказ", CB.userCancelDirect(order.id))]]
      : [];
    keyboard = Markup.inlineKeyboard([refreshRow, helpRow, ...cancelRow, menuRow]);
  } else if (order.status === "REJECTED") {
    if (order.isDirectOrder) {
      keyboard = Markup.inlineKeyboard([
        [Markup.button.callback("💎 Заказать напрямую", CB.startDirect)],
        refreshRow,
        [faqOrSupportBtn(order, "💬 Нужна помощь?", "rejected")],
        menuRow,
      ]);
    } else {
      keyboard = Markup.inlineKeyboard([
        [Markup.button.callback("🔄 Исправить ссылку", `user_resubmit:${order.wbCode}:${order.amount}`)],
        refreshRow,
        [faqOrSupportBtn(order, undefined, "rejected")],
        menuRow,
      ]);
    }
  } else if (order.status === "AWAITING_GAMEPASS") {
    const guideUrl = order.isDirectOrder
      ? `https://robloxbank.ru/guide?source=direct`
      : `https://robloxbank.ru/guide?source=wb&skip=1&code=${order.wbCode}`;
    keyboard = Markup.inlineKeyboard([
      [Markup.button.url("📖 ИНСТРУКЦИЯ — как создать геймпасс", guideUrl)],
      [Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)],
      // Пасс уже создан, а поиск по нику его не видит (скрытый плейс) — вход по ссылке.
      [gpLinkBtn()],
      refreshRow,
      menuRow,
    ]);
  } else if (order.status === "COMPLETED") {
    // Отзыв — единственная оставшаяся WB-механика, и только пока бонус не начислен.
    // Начислили → карточка полностью прямая (никакого WB).
    const reviewPending = !order.isDirectOrder && !user.reviewBonusGrantedAt;
    keyboard = Markup.inlineKeyboard([
      // Проверка Robux прямо из карточки: Transactions и самопроверка «Робуксов нет».
      [Markup.button.url("🔍 Проверить Robux — Transactions", ROBLOX_TRANSACTIONS_URL)],
      [Markup.button.callback(NO_ROBUX_BUTTON, "rbx_chk")],
      [Markup.button.callback("💎 Заказать напрямую", CB.startDirect)],
      ...(reviewPending ? [[Markup.button.callback("📸 Отзыв → бонус к покупке", CB.reviewHint)]] : []),
      refreshRow,
      [faqBtn()],
      menuRow,
    ]);
  } else if (pendingOver60) {
    keyboard = Markup.inlineKeyboard(order.isDirectOrder
      ? [refreshRow, [faqOrSupportBtn(order, undefined, "pending_long")], menuRow]
      : [refreshRow, changeNickRow, [faqOrSupportBtn(order, undefined, "pending_long")], menuRow]);
  } else {
    const canChangeNick = !order.isDirectOrder && (order.status === "PENDING" || order.status === "IN_PROGRESS");
    keyboard = Markup.inlineKeyboard(canChangeNick
      ? [refreshRow, changeNickRow, [faqBtn()], menuRow]
      : [refreshRow, [faqBtn()], menuRow]);
  }

  // Переключатель между заказами живёт над «В моё меню» и добавляется здесь
  // одним местом: ветвей клавиатуры шесть, и в каждой он бы разъехался.
  if (otherOrdersRow.length) {
    const rows = keyboard.reply_markup.inline_keyboard;
    rows.splice(Math.max(0, rows.length - 1), 0, ...otherOrdersRow);
  }
  // 📖 Про геймпасс и Pending — над «В моё меню», на любой карточке (15.11.2026).
  {
    const rows = keyboard.reply_markup.inline_keyboard;
    rows.splice(Math.max(0, rows.length - 1), 0, [Markup.button.url(PENDING_PAGE_BUTTON, PENDING_PAGE_URL)]);
  }

  return { text, keyboard };
}


/**
 * Buyer "mini profile" / home hub — the place a customer lands once the WB flow
 * is done, so the bot becomes the habit for the next (direct) purchase.
 * Loyalty-aware: shows tier, bonus balance, order count and the latest order at
 * a glance, plus the everyday actions (my order / buy directly / guide / help).
 * Fail-open: any DB hiccup still returns a usable menu.
 */
async function buildBuyerMenu(tgId: string, name?: string): Promise<StatusMessage> {
  let user: any = null;
  let activeOrders: any[] = [];
  let lastCompleted: any = null;
  let status = { isReturning: false, orderCount: 0 };
  try {
    user = await db.user.findUnique({ where: { tgId } });
    status = await getCustomerStatus(tgId, "TG");
    if (user) {
      activeOrders = (await findActiveOrders(user.id)).slice(0, 5);
      lastCompleted = await db.wbOrder.findFirst({
        where: { userId: user.id, status: "COMPLETED" },
        orderBy: { completedAt: "desc" },
      });
    }
  } catch (err) {
    console.error("[TG] buildBuyerMenu lookup failed:", err);
  }

  const balance = user?.balance ?? 0;
  const bonusExpiresAt = user?.bonusExpiresAt ? new Date(user.bonusExpiresAt) : null;
  const bonusExpired = bonusExpiresAt ? bonusExpiresAt <= new Date() : false;
  const robloxNick = user?.robloxUsername as string | undefined;

  /* Текст собирает общий модуль (`bots/shared/buyer-menu.ts`): до 18.10.2026
     TG и VK держали по своей копии этого экрана, и «расширить меню» означало
     расширять его дважды — а значит, рано или поздно по-разному. */
  const menu = buildBuyerMenuText({
    nick: robloxNick ?? null,
    firstName: name ?? null,
    orderCount: status.orderCount,
    isReturning: status.isReturning,
    bonus: balance > 0 && !bonusExpired ? balance : 0,
    bonusExpiresAt,
    rubleDiscount: user?.rubleDiscount ?? 0,
    active: activeOrders,
    lastCompleted,
  });

  const nickBtn = robloxNick ? `✏️ Ник: ${robloxNick}` : "🎮 Привязать ник Roblox";
  const rows: ReturnType<typeof Markup.button.callback>[][] = [];
  // Подробно показан ОДИН заказ (решение владельца О4) — остальные за кнопкой.
  if (menu.othersCount > 0) {
    rows.push([Markup.button.callback(`📦 Другие заказы (${menu.othersCount})`, CB.ordersList)]);
  }
  rows.push([Markup.button.callback(CODES_MENU_BTN.codes, CODES_CB.open), Markup.button.callback(CODES_MENU_BTN.invite, CODES_CB.invite)]);
  rows.push([Markup.button.callback(nickBtn, CB.editNick)]);

  return {
    text: menu.text,
    keyboard: menuReplyKb() as any,
    nickButton: Markup.inlineKeyboard(rows),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Text messages — collect gamepass URL
// ─────────────────────────────────────────────────────────────────────────────

export function registerText(bot: Telegraf): void {
  // Admin menu buttons are now handled by admin/index.ts (registerAdminHubs).
  // The old hears handlers have been removed.

  // --- Main Text Handler ---
  bot.on("text", async (ctx) => {
    if (ctx.message.text.startsWith("/")) return;

    const tgId = String(ctx.from.id);
    const isAdmin = ADMIN_IDS.includes(tgId);
    const text = ctx.message.text.trim();

    // ИИ-поддержка (13.11.2026, `./tg-ai.ts`): только там, где автомат ниже
    // сам ответить не может, — вместо напоминания/формат-ошибки/«нет заявок».
    const aiTakes = (step: string): Promise<boolean> => isAdmin
      ? Promise.resolve(false)
      : tryTgAi(text, {
          tgId: ctx.from.id,
          name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || "Покупатель",
          username: ctx.from.username ?? null,
          step,
          reply: (answer) => ctx.reply(answer, { link_preview_options: { is_disabled: true } }),
          escalate: async (problemText) => {
            await openIntake(intakeDb, { tgId }, { platform: "TG", contextKey: "ai", nudged: true });
            await deliverSupportIntakeTg(bot, ctx, problemText);
          },
        }).catch((err) => { console.error("[TG] ИИ-поддержка:", err); return false; });

    // 0. PERSISTENT REPLY KEYBOARD buttons — always handled, even mid-flow.
    //    clearUserSession ensures the user escapes ANY pending input state.
    const clearUserSession = () => {
      pendingLink.delete(ctx.from.id);
      pendingRobloxNick.delete(ctx.from.id);
      pendingApiKey.delete(ctx.from.id);
      pendingDirectFlow.delete(ctx.from.id);
      pendingDirectPaymentEmail.delete(ctx.from.id);
      pendingNickEdit.delete(ctx.from.id);
      pendingPaymentScreenshot.delete(ctx.from.id);
      pendingReview.delete(ctx.from.id);
      // Нажал кнопку меню, не описав проблему, — ожидание поддержки снимаем:
      // иначе следующее сообщение по своему делу уехало бы менеджеру.
      void cancelIntake(intakeDb, { tgId });
    };
    if (!isAdmin && text === MENU_BTN.direct) {
      clearUserSession();
      try { await startDirectFlow(ctx); } catch (err) { console.error("[TG] menu→direct failed:", err); }
      return;
    }
    if (!isAdmin && text === MENU_BTN.pending) {
      clearUserSession();
      // 🧭 Ушёл читать — в конце кнопки назад к своему этапу (15.11.2026).
      const { order: pOrder, stage } = await faqOrderFor(tgId);
      const next = stageNextLine(stage, "html");
      await ctx.reply(pendingInfoText("html") + (next ? `\n\n${next}` : ""), {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...Markup.inlineKeyboard([
          [Markup.button.url("📖 Открыть — 1 минута", PENDING_PAGE_URL)],
          ...faqNextRows(pOrder, stage),
          ...(stage === "gp" || stage === "done" ? [[Markup.button.callback("📊 Мой заказ", CB.refreshStatus)]] : []),
        ]),
      });
      return;
    }
    if (!isAdmin && text === MENU_BTN.order) {
      clearUserSession();
      const { text: statusText, keyboard } = await buildStatusMessage(tgId);
      await ctx.reply(statusText, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...keyboard });
      return;
    }
    if (!isAdmin && text === MENU_BTN.guide) {
      clearUserSession();
      let guideUrl: string | null = null;
      try {
        const gu = await db.user.findUnique({ where: { tgId }, select: { id: true } });
        if (gu) {
          const go = await findRelevantOrder(gu.id);
          const stillActive = go && CHANGEABLE_ORDER_STATUSES.includes(go.status);
          if (stillActive && go.wbCode && !String(go.wbCode).startsWith("DIR-") && !go.isDirectOrder) {
            guideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${go.wbCode}`;
          } else if (stillActive && go.isDirectOrder) {
            guideUrl = "https://robloxbank.ru/guide?source=direct";
          }
        }
      } catch {}
      if (guideUrl) {
        await ctx.reply(
          `📖 Ваша персональная инструкция 👇\n${guideUrl}`,
          { parse_mode: "HTML", link_preview_options: { is_disabled: true },
            ...Markup.inlineKeyboard([[Markup.button.url("📖 ОТКРЫТЬ ИНСТРУКЦИЮ", guideUrl)]]) }
        );
      } else {
        // Активного заказа нет — инструкция не нужна, уводим в прямой заказ.
        await ctx.reply(
          `✅ Все ваши заказы выполнены — инструкция сейчас не нужна.\n\n` +
          `💎 Готов к новому заказу? Оформите Robux <b>напрямую</b> — без карты WB, быстрее и выгоднее 👇`,
          { parse_mode: "HTML", link_preview_options: { is_disabled: true },
            ...Markup.inlineKeyboard([[Markup.button.callback("💎 Купить напрямую", CB.startDirect)]]) }
        );
      }
      return;
    }
    if (!isAdmin && text === MENU_BTN.faq) {
      clearUserSession();
      const menu = await buildFaqMenu(tgId, false);
      await ctx.reply(menu.text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...menu.keyboard });
      return;
    }

    // 0c. 💬 ОПИСАНИЕ ПРОБЛЕМЫ для поддержки — идёт ПЕРЕД ветками флоу.
    //     Иначе описание попадает в разбор ключа/ника и человек получает «это
    //     не похоже на ключ» в ответ на рассказ о своей проблеме. Сам ввод флоу
    //     (ссылка, код, ник, ключ) ожидание снимает и обрабатывается штатно.
    if (!isAdmin) {
      const intake = await readIntake(intakeDb, { tgId });
      if (intake) {
        if (isIntakeCancel(text)) {
          await cancelIntake(intakeDb, { tgId });
          await ctx.reply(intakeCancelText());
          return;
        }
        const expectsNick =
          pendingRobloxNick.has(ctx.from.id) ||
          pendingNickEdit.has(ctx.from.id) ||
          pendingLink.has(ctx.from.id);
        const isFlow = looksLikeFlowInput(text, {
          passId: extractPassId(text) !== null,
          expectsNick,
        });
        if (!isFlow && intakeNeedsScreenshot(intake.contextKey)) {
          // «В Pending меньше номинала» принимаем только скриншотом — иначе
          // это обращение одним нажатием (владелец, 24.10.2026).
          await ctx.reply(robuxScreenshotRepeatText());
          return;
        }
        if (!isFlow) {
          // Барьер: «где робуксы» — не проблема, а вопрос про Pending. Отвечаем
          // «с нашей стороны всё» + самопроверкой, админов не зовём (срока нет
          // с 26.10.2026). После самопроверки контекст robux_overdue — пропускаем.
          if (
            intake.contextKey !== "robux_overdue" &&
            isArrivalQuestion(text) &&
            await replyRobuxEta(ctx, tgId, { forceFull: true }).catch(() => false)
          ) {
            await cancelIntake(intakeDb, { tgId });
            return;
          }
          if (isUsableProblem(text)) {
            await deliverSupportIntakeTg(bot, ctx, text);
            return;
          }
          await ctx.reply(intakeRepeatText());
          return;
        }
        await cancelIntake(intakeDb, { tgId });
      }
    }

    // 0d. «ГДЕ МОИ РОБУКСЫ?» — личный таймер заморозки Roblox (23.10.2026).
    //     Раньше человек с выкупленным заказом получал здесь «нет активных
    //     заявок». Ввод прямого заказа (сумма, почта) не перехватываем.
    if (
      !isAdmin &&
      !pendingDirectFlow.has(ctx.from.id) &&
      !pendingDirectPaymentEmail.has(ctx.from.id) &&
      isArrivalQuestion(text)
    ) {
      if (await replyRobuxEta(ctx, tgId).catch((err) => { console.error("[TG] robux-eta failed:", err); return false; })) return;
      // Заказ ещё не выкуплен — ответ не таймер, а этап заказа (24.10.2026).
      if (await replyActiveOrderStage(ctx, tgId).catch(() => false)) return;
    }

    // 0r. Своя причина отказа по скриншоту отзыва («✏️ Своя причина»).
    const reviewReject = isAdmin ? pendingReviewRejectReason.get(ctx.from.id) : undefined;
    if (reviewReject) {
      const reason = normalizeCustomReviewReason(text);
      if (!reason) { await ctx.reply("Причина пустая — напишите её текстом или нажмите «❌ Отмена»."); return; }
      pendingReviewRejectReason.delete(ctx.from.id);
      const adminName = ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name ?? "админ";
      await notifyReviewRejected(bot, reviewReject.userId, reviewReject.orderId, reason);
      await ctx.reply(
        `❌ Отзыв отклонён — ${escapeReviewReason(adminName)}\nЗаказ <code>${(await orderCode(reviewReject.orderId)) ?? "?"}</code>\nПричина: ${escapeReviewReason(reason)}`,
        { parse_mode: "HTML" },
      );
      return;
    }

    // 1. ADMIN REJECTION REASON flow
    const rejectOrderId = pendingRejectionReason.get(ctx.from.id);
    if (isAdmin && rejectOrderId) {
      pendingRejectionReason.delete(ctx.from.id);
      await performAdminReject(bot, ctx, rejectOrderId, text);
      return;
    }

    // 1y. Ветка ключа: следующий текст — Open Cloud ключ покупателя.
    // Идёт ПЕРЕД ником и ссылкой: ключ — длинная строка, и в разборе ника он
    // получил бы «ник не похож на ник Roblox», а в разборе ссылки — «это не
    // геймпасс».
    // Ключ для ПРЯМОГО заказа: своя ветка, потому что возврат идёт не в квест
    // WB, а в итог прямого заказа (у него нет ни кода, ни заказа в базе).
    if (!isAdmin && pendingDirectKey.has(ctx.from.id)) {
      await handleDirectApiKeyInput(bot, ctx, text);
      return;
    }

    if (!isAdmin && pendingApiKey.has(ctx.from.id)) {
      const keyState = pendingApiKey.get(ctx.from.id)!;
      const sweep = await sweepStaleOrderState(ctx, keyState.wbCode, text);
      if (sweep === "replied") return;
      if (sweep === "valid") {
        // Ждали ключ, а прислали ссылку на пасс или ник — это ответ на тот же
        // вопрос «чем закрыть заказ», а не ошибка формата (20.10.2026: человек
        // передумал, нашёл пасс и получал «это не похоже на ключ», а его
        // сообщение со ссылкой бот ещё и удалял).
        const routed = await routeOffKeyInput(bot, ctx, keyState, text);
        if (routed) return;
        // Ключ попросили прямо в карточке проверки (13.12.2026): вопрос своими
        // словами — не «это не похоже на ключ», а обычный маршрут (поддержка).
        if (!keyState.soft || classifyBuyerInput(text).kind === "api_key") {
          await handleApiKeyInput(bot, ctx, text);
          return;
        }
      }
      // "cleared" — прислали валидный код ВБ (или вопрос после карточки):
      // падаем дальше, к штатному маршруту.
      pendingApiKey.delete(ctx.from.id);
    }

    // 1y'. Ключ ВНЕ шага ключа: человек пропустил кнопку «Сделайте за меня»,
    // бот перезапустился или поддержка сказала «пришли ключ боту». Раньше ключ
    // уходил в разбор ника/ссылки и получал формат-ошибку, а сам оставался
    // висеть в чате. Теперь заказ берётся из базы, и ключ принимается.
    if (!isAdmin && !pendingDirectFlow.has(ctx.from.id) && classifyBuyerInput(text).kind === "api_key") {
      await handleStrayApiKey(bot, ctx, text);
      return;
    }

    // 1z. USER ROBLOX-NICK input (item 7 — "find gamepass by nick")
    if (!isAdmin && pendingRobloxNick.has(ctx.from.id)) {
      // П2: стейт мог отстать от БД — перепроверяем статус заказа.
      const nickState = pendingRobloxNick.get(ctx.from.id)!;
      const sweep = await sweepStaleOrderState(ctx, nickState.wbCode, text);
      if (sweep === "replied") return;
      if (sweep === "valid") {
        await handleRobloxNickInput(bot, ctx, text);
        return;
      }
      // "cleared" — валидный WB-код: падаем дальше, обработается штатным маршрутом.
    }

    // 1a. ADMIN PAYMENT DETAILS flow
    const paymentDetailsOrderId = pendingPaymentDetails.get(ctx.from.id);
    if (isAdmin && paymentDetailsOrderId) {
      pendingPaymentDetails.delete(ctx.from.id);
      const dirOrder = await db.wbOrder.findUnique({ where: { id: paymentDetailsOrderId } });
      if (!dirOrder) {
        await ctx.reply("❌ Заказ не найден.", { parse_mode: "HTML" });
        return;
      }
      await moveOrder(moveDb(), {
        orderId: paymentDetailsOrderId, from: dirOrder.status, to: "PAYMENT_PENDING", cas: false,
        actor: tgAdminActor(ctx), reason: "реквизиты отправлены", data: { paymentDetails: text },
      });
      const payUser = await db.user.findUnique({ where: { id: dirOrder.userId } });
      if (payUser?.tgId) {
        try {
          await bot.telegram.sendMessage(
            payUser.tgId,
            `💳 <b>Реквизиты для оплаты заказа на ${dirOrder.amount} R$:</b>\n\n` +
            `<code>${text}</code>\n\n` +
            `Переведи деньги и пришлите скриншот подтверждения сюда (фотографией, не файлом) 👇`,
            {
              parse_mode: "HTML",
              reply_markup: {
                inline_keyboard: [[{ text: "📊 Проверить статус", callback_data: CB.refreshStatus }]],
              },
            }
          );
          pendingPaymentScreenshot.set(parseInt(payUser.tgId), dirOrder.id);
        } catch { }
      } else if (payUser?.vkId) {
        try {
          await vkSend(payUser.vkId,
            `💳 Реквизиты для оплаты заказа на ${dirOrder.amount} R$:\n\n` +
            `${text}\n\n` +
            `Переведи деньги и пришлите скриншот подтверждения сюда (фотографией, не файлом) 👇`
          );
        } catch { }
      }
      await ctx.reply(`✅ Реквизиты отправлены пользователю (заказ <code>${dirOrder.wbCode}</code>)`, { parse_mode: "HTML" });
      return;
    }

    // 1b. USER DIRECT ORDER — custom amount input OR nick input
    const paymentEmail = pendingDirectPaymentEmail.get(ctx.from.id);
    if (!isAdmin && paymentEmail) {
      if (!RECEIPT_EMAIL_RE.test(text) || text.length > 254) {
        await ctx.reply("⚠️ Не похоже на email. Проверьте адрес и пришлите ещё раз, например: name@example.com");
        return;
      }
      pendingDirectPaymentEmail.delete(ctx.from.id);
      tgReceiptEmails.set(ctx.from.id, text.trim());
      try {
        await completeTelegramBotPayment(ctx, paymentEmail.intentId, paymentEmail.method, text.trim());
      } catch (error) {
        console.error("[TG] bot payment create failed:", error);
        await replyTelegramPaymentFailure(ctx, paymentEmail.intentId, error, true);
      }
      return;
    }

    // 1b. USER DIRECT ORDER — custom amount input OR nick input
    const dirFlow = pendingDirectFlow.get(ctx.from.id);
    if (!isAdmin && dirFlow) {
      if (dirFlow.step === "amount") {
        const num = parseInt(text.replace(/[\s,]/g, ""), 10);
        if (isNaN(num) || num < CUSTOM_MIN || num > CUSTOM_MAX) {
          await ctx.reply(
            `⚠️ Введите число от ${CUSTOM_MIN} до ${CUSTOM_MAX.toLocaleString("ru-RU")}.\n\nНапример: <code>500</code>`,
            { parse_mode: "HTML" }
          );
          return;
        }
        await handleDirectPackChosen(bot, ctx, num);
        return;
      }
      if (dirFlow.step === "nick_input") {
        // Ссылка вместо ника — тот же запасной вход, что и в WB-коридоре:
        // поиск по нику не видит пасс в скрытом плейсе, а ссылка на него есть.
        // Только ссылочные формы — голое число здесь всё ещё ник.
        // На экране «чего не хватает» (аккаунт уже найден) принимаем и голый
        // Pass ID — как кнопка «🔢 Он у меня уже есть» в коридоре ВБ. До поиска
        // голое число остаётся ником: чисто цифровые ники в Roblox бывают.
        const dirPassId = parseGamepassUrl(text) ?? (dirFlow.owned ? parseGamepassRef(text) : null);
        if (dirPassId) {
          await handleDirectGamepassLink(ctx, dirPassId);
          return;
        }
        const nick = text.replace(/^@/, "").trim();
        if (!ROBLOX_NICK_RE.test(nick)) {
          await ctx.reply("⚠️ Ник Roblox: 3–20 символов (буквы, цифры, _). Или пришлите ссылку на геймпасс — тоже подойдёт:", {
            parse_mode: "HTML",
            ...Markup.inlineKeyboard([
              [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
            ]),
          });
          return;
        }
        await handleDirectNickResolved(bot, ctx, nick);
        return;
      }
    }

    // 1c. USER NICK EDIT from /menu
    if (!isAdmin && pendingNickEdit.has(ctx.from.id)) {
      pendingNickEdit.delete(ctx.from.id);
      const nick = text.replace(/^@/, "").trim();
      if (!ROBLOX_NICK_RE.test(nick)) {
        await ctx.reply("⚠️ Ник Roblox: 3–20 символов (буквы, цифры, _). Попробуйте ещё раз.");
        pendingNickEdit.set(ctx.from.id, true);
        return;
      }
      const { resolveRobloxUserId } = await import("../shared/roblox");
      const rId = await resolveRobloxUserId(nick);
      if (!rId) {
        await ctx.reply(`❌ Пользователь <b>${escapeHtml(nick)}</b> не найден на Roblox. Проверьте написание.`, { parse_mode: "HTML" });
        pendingNickEdit.set(ctx.from.id, true);
        return;
      }
      await db.user.update({ where: { tgId }, data: { robloxUsername: nick } });
      await ctx.reply(`✅ Ник сохранён: <b>${escapeHtml(nick)}</b>`, { parse_mode: "HTML" });
      return;
    }

    let state = pendingLink.get(ctx.from.id);

    // П2 (стейл-стейт): pendingLink мог отстать от БД (gpw_ok, attach из TWA,
    // выкуп) — перепроверяем статус заказа, прежде чем гнать текст в
    // геймпасс/ник-обработку с формат-ошибками.
    if (state && !isAdmin) {
      const sweep = await sweepStaleOrderState(ctx, state.wbCode, text);
      if (sweep === "replied") return;
      if (sweep === "cleared") state = undefined; // WB-код уйдёт штатным маршрутом ниже
    }

    // 2. ADMIN SEARCH
    // Run for admins whenever the text is NOT a recognisable gamepass URL/ID.
    // This covers the case where an admin has a pendingLink state (e.g. tested
    // an activation) but is now trying to search for an order — their search
    // query (order-ID suffix or WB code) won't parse as a gamepass, so we
    // route correctly. If admin intentionally sends a gamepass URL/numeric ID
    // while in an activation session, the gamepass handler runs instead.
    if (isAdmin) {
      const looksLikeGamepass = state && extractPassId(text) !== null;
      if (!looksLikeGamepass) {
        await handleAdminSearch(ctx, text);
        return;
      }
    }

    // 3. USER GAMEPASS LINK flow
    if (!state) {
      if (!isAdmin) {
        // 0. WB-code direct entry — BEFORE the subscription gate, so the lead
        // (provisional order + admin card) is captured even for unsubscribed
        // users. handleWbCodeTextEntry runs its own sub-gate AFTER capture —
        // mirrors the /start wb_… flow. Only when the code actually exists:
        // a 7-char Roblox nick must fall through to session recovery below.
        if (/^[A-Za-z0-9]{7}$/.test(text) && /[A-Za-z]/.test(text)) {
          const codeExists = await db.wbCode.findFirst({
            where: { code: { equals: text.toUpperCase(), mode: "insensitive" } },
            select: { id: true },
          });
          if (codeExists) {
            await handleWbCodeTextEntry(bot, ctx, tgId, text);
            return;
          }
        }

        // Gentle gate — unsubscribed user with no active code session
        if (process.env.TG_CHANNEL_ID) {
          const subbed = await checkSubscription(bot, ctx.from.id);
          if (!subbed) {
            await ctx.reply(
              `⭐ Подпишитесь на наш канал, чтобы продолжить 👇\n${SUB_GATE_WHY}`,
              {
                parse_mode: "HTML",
                link_preview_options: { is_disabled: true },
                ...Markup.inlineKeyboard([[
                  Markup.button.url("⭐ Подписаться", "https://t.me/Roblox_Bank_Tg")
                ]]),
              }
            );
            return;
          }
        }

        // DB-based session recovery — runs for ANY text, not just gamepass URLs.
        // This ensures users who type "привет" or "что делать" after bot restart
        // still get a meaningful response instead of "no active orders".
        const tgUser = await db.user.findUnique({
          where: { tgId },
          select: { id: true, balance: true, robloxUsername: true },
        });

        if (tgUser) {
          // 1. AWAITING_GAMEPASS — restore session
          const awaitingOrder = await db.wbOrder.findFirst({
            where: { userId: tgUser.id, status: "AWAITING_GAMEPASS" },
            orderBy: { createdAt: "desc" },
          });
          if (awaitingOrder) {
            state = { wbCode: awaitingOrder.wbCode, denomination: awaitingOrder.amount };
            pendingLink.set(ctx.from.id, state);

            // If the message itself is a Roblox nick — route it straight into
            // the nick search instead of swallowing it with a reminder.
            if (extractPassId(text) === null && ROBLOX_NICK_RE.test(text.replace(/^@/, ""))) {
              pendingRobloxNick.set(ctx.from.id, state);
              await handleRobloxNickInput(bot, ctx, text);
              return;
            }

            // If text is not a gamepass URL, remind user what to do next
            if (extractPassId(text) === null) {
              const passPrice = Math.ceil(state.denomination / 0.7);
              const recoverGuideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${state.wbCode}`;
              // One-tap: gamepass already picked on the website → offer confirm.
              if (await offerPreselectedGamepass(ctx, state.wbCode, passPrice, recoverGuideUrl)) return;
              // Пасс уже выбран на сайте — важнее любого ответа ИИ (выше); дальше вопрос посреди инструкции.
              if (await aiTakes(`код ${state.wbCode} активирован, заказ ждёт геймпасс за ${passPrice} R$ — человек проходит инструкцию (создать пасс, прислать ник или ссылку)`)) return;
              const recoverNick = tgUser.robloxUsername;
              const recoverNickLine = recoverNick ? `\n🎮 Ник: <b>${escapeHtml(recoverNick)}</b>` : "";
              const recoverSearchBtns = recoverNick
                ? [[Markup.button.callback(`✅ Найти геймпассы у ${recoverNick}`, CB.findGpSaved)],
                   [Markup.button.callback("🔎 Другой ник", CB.findGpStart)]]
                : [[Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)]];
              await ctx.reply(
                `Ваш код уже активирован! 📌 Цена геймпасса: <b>${passPrice} R$</b>${recoverNickLine}\n\n` +
                `📖 Откройте свою <b>персональную инструкцию</b> — заказ оформляется <b>там же</b>: создайте геймпасс и найдите его по нику Roblox 🔎\n` +
                `👉 ${recoverGuideUrl}\n\n` +
                `🔔 Здесь, в боте, придут <b>уведомления о заказе</b>.`,
                {
                  parse_mode: "HTML",
                  link_preview_options: { is_disabled: true },
                  ...Markup.inlineKeyboard([
                    [Markup.button.url("📖 ОТКРЫТЬ МОЮ ИНСТРУКЦИЮ", recoverGuideUrl)],
                    ...recoverSearchBtns,
                  ]),
                }
              );
              return;
            }
            // Text is a gamepass URL — fall through to processing below
          }

          // 2. WB code direct entry — check BEFORE rejected order so a new code is never blocked
          if (!state && /^[A-Za-z0-9]{7}$/.test(text) && /[A-Za-z]/.test(text)) {
            await handleWbCodeTextEntry(bot, ctx, tgId, text);
            return;
          }

          // 3. REJECTED WB order — guide user to resubmit.
          // Skip REJECTED direct orders — they're dead (cancelled by manager).
          if (!state) {
            const rejectedOrder = await db.wbOrder.findFirst({
              where: { userId: tgUser.id, status: "REJECTED", isDirectOrder: false },
              orderBy: { updatedAt: "desc" },
            });
            if (rejectedOrder) {
              const reasonLine = rejectedOrder.rejectionReason
                ? `\n💬 Причина: <i>${rejectedOrder.rejectionReason}</i>\n`
                : "";
              await ctx.reply(
                `❌ Заказ отклонён.` + reasonLine + `\nИсправьте геймпасс и нажмите кнопку:`,
                {
                  parse_mode: "HTML",
                  ...Markup.inlineKeyboard([
                    [Markup.button.callback("🔄 Исправить ссылку", `user_resubmit:${rejectedOrder.wbCode}:${rejectedOrder.amount}`)],
                    [faqBtn()],
                  ]),
                }
              );
              return;
            }
          }
        }

        // If user typed a WB code directly (7 alphanumeric chars with at least one letter)
        if (!state && /^[A-Za-z0-9]{7}$/.test(text) && /[A-Za-z]/.test(text)) {
          await handleWbCodeTextEntry(bot, ctx, tgId, text);
          return;
        }

        // Покупателю в чате WB только что сказали «пришлите код» — и часть людей
        // присылает именно тот код, код доставки Wildberries, сюда. Раньше это
        // был тупик «нет активных заявок»; между тем у нас лежит точный ключ
        // поиска по этому коду (F14).
        if (!state && /^\d{5,6}$/.test(text)) {
          if (await handleWbDeliveryCodeEntry(ctx, tgId, text)) return;
        }

        if (!state) {
          // User may have clicked "📸 Оставить отзыв" and typed instead of sending a photo
          if (pendingReview.has(ctx.from.id)) {
            await ctx.reply(
              "📸 Жду скриншот отзыва — отправьте его фотографией (не файлом, не документом).\n\n" +
              "Отзыв должен быть <b>с текстом и фото</b>, не только оценка.",
              { parse_mode: "HTML", ...Markup.inlineKeyboard([[faqBtn()]]) }
            );
            return;
          }
          // 28.11.2026 (A8UDQUX): заказ в очереди на выкуп (PENDING) не ловила ни
          // одна ветка выше — любой текст падал в «нет активных заявок», хотя
          // заказ закреплён в чате. Есть живой заказ — отвечаем его статусом.
          const liveUser = isAdmin ? null : await db.user.findUnique({ where: { tgId }, select: { id: true } }).catch(() => null);
          const liveOrder = liveUser
            ? await findActiveOrders(liveUser.id).then((orders) => pickRelevantLiveOrder(orders)).catch(() => null)
            : null;
          if (liveOrder) {
            if (text.trim().length >= 4 && await aiTakes(`заказ ${liveOrder.wbCode} есть, статус ${liveOrder.status} — ответь по нему`)) return;
            const { text: statusText, keyboard } = await buildStatusMessage(tgId);
            await ctx.reply(statusText, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...keyboard });
            return;
          }
          if (await aiTakes("активного заказа нет: ждём код с карты WB или прямой заказ")) return;
          await ctx.reply(
            "У вас сейчас нет активных заявок.\n\n" +
            "🔑 Есть код с WB-карты? Напишите его прямо сюда.",
            {
              parse_mode: "HTML",
              link_preview_options: { is_disabled: true },
              ...menuReplyKb(),
            }
          );
          return;
        }
      } else {
        return;
      }
    }

    const passId = extractPassId(text);

    if (!passId) {
      // The bot's own prompts promise «пришли свой ник — найду геймпасс сам».
      // Honor that: nick-looking text routes into the nick search instead of
      // a format error. (state is guaranteed non-null at this point.)
      if (!isAdmin && ROBLOX_NICK_RE.test(text.replace(/^@/, ""))) {
        pendingRobloxNick.set(ctx.from.id, state);
        await handleRobloxNickInput(bot, ctx, text);
        return;
      }
      if (await aiTakes(`заказ ${state.wbCode} на ${state.denomination} R$: бот ждёт ник Roblox или ссылку/номер геймпасса за ${Math.ceil(state.denomination / 0.7)} R$`)) return;
      const fc = getFailCounts(ctx.from.id);
      fc.formatError++;
      void recordBuyerDeadEnd(stepDb, { wbCode: state.wbCode, via: "tg-bot", reason: "link_format", sentLength: text.length, sent: text });
      const fmtGuideUrl = state.wbCode.startsWith("DIR-")
        ? `https://robloxbank.ru/guide?source=direct`
        : `https://robloxbank.ru/guide?source=wb&skip=1&code=${state.wbCode}`;
      const formatHint =
        "⚠️ Не удалось распознать.\n\n" +
        "Подойдёт любое из двух:\n" +
        "• свой <b>ник в Roblox</b> (латиница, 3–20 символов) — найду геймпасс сам;\n" +
        "• <b>ссылка на геймпасс</b> или его номер — оформлю прямо по ней.\n\n" +
        "📖 Как создать геймпасс и найти ник — в инструкции:";
      const formatKb = [
        [Markup.button.url("📖 ИНСТРУКЦИЯ", fmtGuideUrl)],
        [Markup.button.callback("🔎 Найти по моему нику Roblox", CB.findGpStart)],
        [gpLinkBtn()],
      ];
      await ctx.reply(formatHint, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...Markup.inlineKeyboard(formatKb) });
      return;
    }

    await processGamepassSubmission(bot, ctx, state, passId, { viaManualLink: state.viaManualLink });
  });
}

/* ─────────────────────── Find-by-nick search (item 7) ────────────────────── */

/**
 * Запасной вход в заказ, когда поиск по нику ничего не нашёл.
 *
 * Поиск живёт на публичных списках Roblox (`accessFilter=Public` + перебор игр),
 * и они регулярно молчат при живом геймпассе: скрытый плейс (треть застрявших
 * заказов по разбору 22.08), только что созданный пасс, лаг API. Ссылку на свой
 * геймпасс покупатель при этом видит в браузере — она и становится входом.
 * Бот и так умеет принимать ссылку (processGamepassSubmission), но раньше
 * НИГДЕ об этом не говорил на тупиковых ветках — человек упирался в
 * «пройди инструкцию ещё раз» и уходил.
 */
function gpLinkBtn() {
  return Markup.button.callback("🔗 Прислать ссылку на геймпасс", CB.sendGpLink);
}

/** Allowed Roblox username regex. */

/**
 * Website Step-9 handoff. Two cases when the user picked a gamepass on the site:
 *
 *  1. The site already materialised the order (status PENDING/processing) — show
 *     "заказ оформлен, слежу за статусом", NOT another buy prompt.
 *  2. The order is still AWAITING_GAMEPASS/REJECTED (site promotion didn't fire,
 *     e.g. Roblox was down) — offer the one-tap "выкупаем?" as a clean fallback.
 *     The confirm routes into gp_pick → processGamepassSubmission (full Roblox
 *     validation still runs).
 *
 * Returns true when something was shown — callers then skip their "напиши ник"
 * prompt.
 */
/** Ник Roblox, введённый на странице кода (`WbCode.robloxNick`). */
function isGateNick(nick: unknown): nick is string {
  return typeof nick === "string" && /^[A-Za-z0-9_]{3,20}$/.test(nick);
}

/**
 * Экран подписки после кода (13.12.2026): честная причина и — если ник
 * известен со страницы кода — итог проверки аккаунта. Сначала «Проверяем…»,
 * потом то же сообщение дописывается результатом (edit-in-place).
 */
async function sendOrderSubGate(ctx: any, code: string, denomination: number, robloxNick: unknown): Promise<void> {
  const nick = isGateNick(robloxNick) ? robloxNick : null;
  const extra = {
    parse_mode: "HTML" as const,
    link_preview_options: { is_disabled: true },
    ...Markup.inlineKeyboard([
      [Markup.button.url("⭐ Подписаться", "https://t.me/Roblox_Bank_Tg")],
      [Markup.button.callback("✅ Я подписался — продолжить", CB.subRecheck)],
    ]),
  };
  const sent = await ctx.reply(subGateOrderText({ code, denomination, nick, check: nick ? "checking" : null, channel: "tg" }), extra);
  if (!nick) return;
  const lines = await gateCheckLines(nick, denomination);
  await ctx.telegram
    .editMessageText(ctx.chat.id, sent.message_id, undefined, subGateOrderText({ code, denomination, nick, check: lines, channel: "tg" }), extra)
    .catch((err: unknown) => console.warn("[TG] gate edit:", err instanceof Error ? err.message : err));
}

/**
 * Ник со страницы кода → сразу поиск по нему (11.12.2026, ревью пути клиента).
 *
 * Покупатель вписал ник рядом с кодом, пока открывал Telegram. Первое, что он
 * видит в боте после подписки, — разбор своего аккаунта (что выставлено, чего
 * не хватает) и одна кнопка, а не «введите ник». `false` — ника нет или пасс
 * уже выбран на сайте: дальше обычное приветствие.
 */
async function runGateNickSearch(bot: Telegraf, ctx: any, code: string, denomination: number): Promise<boolean> {
  try {
    const row = await db.wbCode.findFirst({
      where: { code: { equals: code, mode: "insensitive" } },
      select: { robloxNick: true, selectedGamepassId: true },
    });
    if (!row || row.selectedGamepassId || !isGateNick(row.robloxNick)) return false;
    const state: LinkState = { wbCode: code, denomination };
    pendingLink.set(ctx.from.id, state);
    pendingRobloxNick.set(ctx.from.id, state);
    pendingApiKey.delete(ctx.from.id);
    await handleRobloxNickInput(bot, ctx, row.robloxNick);
    return true;
  } catch (err: any) {
    console.warn("[TG] gate nick search:", err?.message ?? err);
    return false;
  }
}

async function offerPreselectedGamepass(
  ctx: any,
  code: string,
  passPrice: number,
  guideUrl: string,
): Promise<boolean> {
  try {
    if (!code) return false;
    const wbCode = await db.wbCode.findFirst({
      where: { code: { equals: code, mode: "insensitive" } },
      select: { selectedGamepassId: true },
    });
    const gpId = wbCode?.selectedGamepassId ? String(wbCode.selectedGamepassId) : "";
    if (!/^\d{3,15}$/.test(gpId)) return false;

    // Case 1 — order already placed from the site.
    const order = await db.wbOrder.findFirst({
      where: { wbCode: { equals: code, mode: "insensitive" } },
      select: { id: true, status: true },
    });
    if (order && order.status !== "AWAITING_GAMEPASS" && order.status !== "REJECTED") {
      await ctx.reply(
        `✅ <b>Заказ уже оформлен</b> — ваш геймпасс принят! 🙌\n\n` +
        `🔑 Код ВБ: <code>${code}</code>\n` +
        `📊 Слежу за статусом: приняли → выкупаем → готово ✨\n\n` +
        `Как только выкупим — сразу напишу сюда.`,
        {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...Markup.inlineKeyboard([
            [Markup.button.callback("📊 Мой заказ", CB.refreshStatus)],
            [Markup.button.callback("💎 Купить ещё напрямую", CB.startDirect)],
          ]),
        }
      );
      return true;
    }

    // Case 2 — fallback one-tap offer.
    await ctx.reply(
      `🎯 Вы уже выбрали геймпасс на сайте!\n\n` +
      `Выкупаем его за <b>${passPrice} R$</b>? Жмите «✅ Да» — проверю и оформлю заказ.`,
      {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...Markup.inlineKeyboard([
          [Markup.button.callback(`✅ Да, выкупаем (${passPrice} R$)`, CB.gpPick(gpId))],
          [Markup.button.callback("🔎 Выбрать другой геймпасс", CB.findGpStart)],
          [Markup.button.url("📖 Инструкция", guideUrl)],
        ]),
      }
    );
    return true;
  } catch (err: any) {
    console.error("[TG] offerPreselectedGamepass:", err?.message ?? err);
    return false;
  }
}

/**
 * Handle a user's Roblox-nick reply after they tapped "🔎 Найти по моему нику".
 *
 * Calls `searchGamepassesByNick` (the unified shared engine) and renders one
 * of five branches depending on the structured outcome:
 *
 *   1. `user_not_found`  → "no such user on Roblox" + retry
 *   2. `no_gamepasses`   → "place probably closed" + guide instruction
 *   3. `ok` 1 match      → photo card with thumbnail + confirm button
 *   4. `ok` N≥2 matches  → text-button list (same as Phase A)
 *   5. `ok` 0 match but gamepasses exist → list of actual prices + "fix" hint
 *
 * Tapping the confirm button fires CB.gpPick → callback handler funnels into
 * {@link processGamepassSubmission} (the canonical link → order pipeline).
 */
/** ✏️ Окно «Изменить заказ» (`change-nick-window.ts`). */
const changeNickWindow = createChangeNickWindow();

/**
 * П2 (стейл-стейт): стейты, привязанные к заказу (pendingLink/pendingRobloxNick),
 * могли отстать от БД — gpw_ok, attach из TWA или выкуп уже перевели заказ
 * дальше, а Map-стейт остался и съедал любой текст формат-ошибкой «Напиши ник…»
 * (кейс DCTAKAJ/Эсмира). Перед обработкой перепроверяем статус заказа:
 *  - "valid"   — заказ всё ещё ждёт геймпасс (AWAITING_GAMEPASS/REJECTED) или
 *                БД недоступна: обрабатываем штатно;
 *  - "cleared" — стейт снят, текст (валидный WB-код) должен уйти обычным маршрутом;
 *  - "replied" — стейт снят, юзеру честно отвечено по фактическому статусу.
 */
async function sweepStaleOrderState(ctx: any, wbCode: string, text: string): Promise<"valid" | "cleared" | "replied"> {
  let order: any = null;
  try {
    order = await db.wbOrder.findFirst({
      where: { wbCode },
      select: { status: true, wbCode: true },
    });
  } catch { return "valid"; }
  if (!order || order.status === "AWAITING_GAMEPASS" || order.status === "REJECTED") return "valid";
  // ✏️ Покупатель сам нажал «Изменить заказ» — заказ в очереди менять можно (JDDR6UB).
  if (changeNickWindow.allows(ctx.from.id, order.wbCode, order.status)) return "valid";

  pendingLink.delete(ctx.from.id);
  pendingRobloxNick.delete(ctx.from.id);
  pendingApiKey.delete(ctx.from.id);
  // План относился к заказу, который уже уехал дальше: держать его — значит
  // дать «Подтвердить» оформить набор по чужому, уже неактуальному разбору.
  questPlans.delete(ctx.from.id);
  pendingNickEdit.delete(ctx.from.id);
  linkFailCounts.delete(ctx.from.id);

  // Валидный существующий WB-код не глотаем — пусть активируется штатно.
  if (/^[A-Za-z0-9]{7}$/.test(text) && /[A-Za-z]/.test(text)) {
    const codeExists = await db.wbCode.findFirst({
      where: { code: { equals: text.toUpperCase(), mode: "insensitive" } },
      select: { id: true },
    }).catch(() => null);
    if (codeExists) return "cleared";
  }

  const statusKb = Markup.inlineKeyboard([[Markup.button.callback("📊 Мой заказ", CB.refreshStatus)]]);
  if (order.status === "PENDING" || order.status === "IN_PROGRESS") {
    await ctx.reply(
      `✅ По заказу <code>${order.wbCode}</code> всё уже принято — он в очереди на выкуп, ничего присылать не нужно.\n\n` +
      `Как выкупим — сразу напишу сюда 💛`,
      { parse_mode: "HTML", ...statusKb }
    );
  } else if (order.status === "COMPLETED") {
    await ctx.reply(
      `🎉 Заказ <code>${order.wbCode}</code> уже выполнен!\n\nХотите ещё робуксов? Оформите прямой заказ — без карты WB, быстрее и выгоднее.`,
      { parse_mode: "HTML", ...Markup.inlineKeyboard([
        [Markup.button.callback("💎 Купить напрямую", CB.startDirect)],
        [Markup.button.callback("📊 Мой заказ", CB.refreshStatus)],
      ]) }
    );
  } else if (order.status === "AWAITING_PAYMENT" || order.status === "PAYMENT_PENDING") {
    await ctx.reply(
      `💳 Заказ <code>${order.wbCode}</code> ждёт оплату — реквизиты выше в чате. После оплаты пришлите скрин сюда.`,
      { parse_mode: "HTML", ...statusKb }
    );
  } else {
    await ctx.reply(`ℹ️ Статус заказа <code>${order.wbCode}</code> изменился — проверьте кнопкой ниже.`, { parse_mode: "HTML", ...statusKb });
  }
  return "replied";
}

/** Клавиатура экрана квеста: `url` рисуется ссылкой, остальное — callback'ом. */
function questKb(screen: QuestScreen) {
  return Markup.inlineKeyboard(
    screen.rows.map((row) =>
      row.map((b) =>
        b.id === "url" && b.url
          ? Markup.button.url(b.label, b.url)
          : Markup.button.callback(b.label, b.id),
      ),
    ),
  );
}

/**
 * Показать экран квеста. `edit` — «переписать пузырь ‘Ищу…’»: результат обязан
 * появиться в том же видимом сообщении, иначе он уезжает ниже экрана и человек
 * жалуется, что «анимация исчезла, а ответа нет» (edit-in-place, см. ниже).
 */
async function showQuest(
  ctx: any,
  screen: QuestScreen,
  edit?: (text: string, extra: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  const extra = {
    parse_mode: "HTML" as const,
    // Аватар аккаунта / кадр «не та строка» — превью над текстом: сообщение
    // остаётся текстовым и редактируется на месте (13.12.2026).
    link_preview_options: screen.previewUrl
      ? { url: screen.previewUrl, show_above_text: true, prefer_small_media: true }
      : { is_disabled: true },
    ...questKb(screen),
  };
  if (edit) await edit(screen.text, extra);
  else await ctx.reply(screen.text, extra);
}

/** Пассы аккаунта в том виде, в каком их читает разбор плана. */
function ownedFromSearch(all: { gamepassId: number | string; name: string; robux: number; image?: string }[]): OwnedPass[] {
  return all.map((g) => ({
    gamepassId: String(g.gamepassId),
    name: g.name,
    price: g.robux,
    image: g.image ?? null,
    // Поиск отдаёт только продающиеся пассы (мост фильтрует `isForSale !== false`).
    isForSale: true,
  }));
}

/**
 * Разбор аккаунта → экран результата.
 *
 * Одна точка на все входы (ввод ника, перепроверка, возврат из ветки ключа):
 * разойдясь, они показывали бы разное про один и тот же аккаунт. План кладётся
 * в сессию целиком — «Подтвердить» оформляет ВЕСЬ набор, а не один пасс.
 */
async function showQuestPlan(
  ctx: any,
  opts: {
    wbCode: string;
    denomination: number;
    nick: string;
    owned: OwnedPass[];
    /** Видны ли игры аккаунта — чтобы пустой результат не звучал как «игры нет». */
    gamesVisibility?: GamesVisibility | null;
    /** Год и аватар аккаунта для карточки «Проверили аккаунт». */
    account?: AccountFacts | null;
    /**
     * Карточка после ввода ника (13.12.2026): ключ ждём сразу, без кнопки, а
     * сохранённым ключом создаём сами. Остальные входы показывают только итог.
     */
    fromNick?: { bot: Telegraf };
  },
  edit?: (text: string, extra: Record<string, unknown>) => Promise<void>,
): Promise<CheckPlan> {
  const plan = planFromOwned(opts.denomination, opts.owned);
  // Ключ уже привязан — первая кнопка результата создаёт пасс сразу (13.11.2026).
  const keyUserId = gamepassAutocreateEnabled() && targetsToCreate(plan).length > 0 ? await dbUserIdFor(ctx).catch(() => null) : null;
  const storedKey = keyUserId ? await hasStoredKeyFor(db as any, keyUserId, opts.nick).catch(() => false) : false;
  questPlans.set(ctx.from.id, {
    wbCode: opts.wbCode,
    denomination: opts.denomination,
    nick: opts.nick,
    plan,
    owned: opts.owned,
    gamesVisibility: opts.gamesVisibility ?? null,
  });
  // Ключ от этого аккаунта уже у нас — без экрана выбора: делаем сами и пишем
  // по готовности (владелец, 13.12.2026: «каждый шаг путает клиентов»).
  if (opts.fromNick && storedKey && gamepassAutocreateEnabled() && targetsToCreate(plan).length > 0) {
    await runStoredKeyCreate(opts.fromNick.bot, ctx, { edit });
    return plan;
  }
  await showQuest(
    ctx,
    questResultScreen({
      amount: opts.denomination,
      nick: opts.nick,
      plan,
      keyEnabled: gamepassAutocreateEnabled(),
      wbCode: opts.wbCode,
      gamesVisibility: opts.gamesVisibility,
      storedKey,
      owned: opts.owned,
      account: opts.account,
    }),
    edit,
  );
  if (opts.fromNick && gamepassAutocreateEnabled() && targetsToCreate(plan).length > 0) {
    // Ключ попросили в самой карточке — следующее сообщение с ключом в работу.
    pendingApiKey.set(ctx.from.id, { wbCode: opts.wbCode, denomination: opts.denomination, nick: opts.nick, soft: true });
  }
  return plan;
}

/**
 * ✨ Создать сохранённым ключом (13.12.2026: и по кнопке, и сам — сразу после
 * карточки «Проверили аккаунт», если ключ от этого аккаунта уже у нас).
 */
async function runStoredKeyCreate(
  bot: Telegraf,
  ctx: any,
  /** Сам, после ввода ника: работаем в том же пузыре «Ищу…», без новой строки. */
  opts: { edit?: (text: string, extra: Record<string, unknown>) => Promise<void> } = {},
): Promise<void> {
  const quest = questPlans.get(ctx.from.id);
  const targets = quest && targetsToCreate(quest.plan).length > 0
    ? createTargetsFor(quest.denomination)
    : [];
  const userId = quest && gamepassAutocreateEnabled() ? await dbUserIdFor(ctx) : null;
  if (!quest || targets.length === 0 || !userId) {
    await ctx.reply(
      "Проверка устарела — пришлите ник ещё раз, посмотрим аккаунт заново.",
      Markup.inlineKeyboard([[Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)]]),
    );
    return;
  }
  const prices = targets.map((t) => t.price);
  let edit: (text: string, extra: Record<string, unknown>) => Promise<void>;
  if (opts.edit) {
    edit = opts.edit;
    await edit(questStoredKeyWorkingText(prices, quest.nick), { parse_mode: "HTML" });
  } else {
    const working = await ctx.reply(questKeyWorkingText(prices), { parse_mode: "HTML" });
    const chatId = ctx.chat?.id ?? ctx.from.id;
    edit = async (text: string, extra: Record<string, unknown>) => {
      try {
        await bot.telegram.editMessageText(chatId, working.message_id, undefined, text, extra as Parameters<typeof bot.telegram.editMessageText>[4]);
      } catch {
        await ctx.reply(text, extra);
      }
    };
  }

  const outcome = await createPassesWithStoredKey(db as unknown as Parameters<typeof createPassesWithStoredKey>[0], {
    userId,
    nick: quest.nick,
    targets: prices,
    wbCode: quest.wbCode,
  });

  if (!outcome) {
    // Ключ успели удалить между показом кнопки и нажатием — обычная развилка.
    await edit("Сохранённого ключа больше нет — выберите способ ниже.", { parse_mode: "HTML" });
    await showQuestFork(ctx, quest);
    return;
  }
  if (outcome.error && outcome.created.length === 0) {
    // Ключ сохранён у нас — после правки прав его повторяет кнопка (11.12.2026).
    // Сохранённый ключ умер (клиент сделал новый) — так и говорим (12.12.2026).
    const verdict = keyStoredVerdict(outcome.error);
    // Следующий присланный ключ — в работу, без лишней кнопки.
    if (!pendingApiKey.has(ctx.from.id)) {
      pendingApiKey.set(ctx.from.id, { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick });
    }
    // Игры по нику не видны: сохранённый ключ годный, ждём ссылку на игру
    // следующим сообщением — тем же путём, что и присланный ключ.
    if (verdict.needsGameLink) {
      const stored = await loadRobloxApiKeyForUser(db as unknown as Parameters<typeof loadRobloxApiKeyForUser>[0], userId, quest.nick).catch(() => null);
      if (stored) {
        heldGameKeys.hold(ctx.from.id, stored.key);
        pendingApiKey.set(ctx.from.id, { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick });
      }
    }
    // О чём просим — для повтора на «не то» и для ИИ (`key-wait.ts`).
    keyAsks.remember(ctx.from.id, verdict);
    if (await quietKeyTg(ctx, { wbCode: quest.wbCode, nick: quest.nick, code: outcome.error ?? null, title: verdict.title, text: verdict.text }, edit)) return;
    await showQuest(ctx, questKeyFailScreen({ verdict, wbCode: quest.wbCode, nick: quest.nick, scopes: outcome.keyScopes }), edit);
    if (verdict.placeHelp) await sendPlaceHelpTg(ctx, verdict.placeHelp, { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick });
    return;
  }
  await finishKeyCreated(bot, ctx, quest, outcome.created, edit);
}

/**
 * Пасс создан по ключу (присланному или сохранённому): сообщаем и сразу
 * оформляем заказ (13.12.2026). Пасс сделали мы сами на аккаунте владельца
 * ключа — переспрашивать «это ваш?» нечего, человек получает «принят, в
 * очереди на выкуп».
 */
async function finishKeyCreated(
  bot: Telegraf,
  ctx: any,
  quest: { wbCode: string; denomination: number; nick: string; owned: OwnedPass[]; gamesVisibility?: GamesVisibility | null },
  created: Array<{ gamePassId: number | string; name?: string | null; priceInRobux: number }>,
  edit: (text: string, extra: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  pendingApiKey.delete(ctx.from.id);
  heldGameKeys.drop(ctx.from.id);
  await edit(
    `✅ <b>Геймпасс готов</b>\n\n${keyCreateSuccessText(created.map((c) => c.priceInRobux), quest.nick)}\n\nОформляем заказ — это несколько секунд.`,
    { parse_mode: "HTML" },
  );
  const owned: OwnedPass[] = [
    ...quest.owned,
    ...created.map((c) => ({
      gamepassId: String(c.gamePassId),
      name: c.name || `Пасс ${c.priceInRobux}`,
      price: c.priceInRobux,
      isForSale: true,
    })),
  ];
  const plan = planFromOwned(quest.denomination, owned);
  questPlans.set(ctx.from.id, { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick, plan, owned, gamesVisibility: quest.gamesVisibility ?? null });
  if (planIsReady(plan)) {
    await handleQuestConfirm(bot, ctx);
    return;
  }
  // Созданного не хватило на план (не должно случаться) — показываем итог как есть.
  await showQuestPlan(ctx, { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick, owned });
}

async function handleRobloxNickInput(bot: Telegraf, ctx: any, raw: string): Promise<void> {
  const tgIdNum = ctx.from.id;
  const state = pendingRobloxNick.get(tgIdNum);
  if (!state) return;

  // Мы сами предлагаем «не нашли — пришли ссылку», и часть покупателей
  // присылает ссылку, не дожидаясь кнопки. Раньше на это отвечало «⚠️ Ник не
  // похож на ник Roblox» — тупик ровно там, где у человека уже есть всё, что
  // нам нужно. Ссылка/ID уходит в тот же канонический разбор геймпасса.
  // Только ссылочные формы: поле подписано «ник», а чисто цифровой ник Roblox
  // проходит ROBLOX_NICK_RE — голое число обязано остаться ником.
  const pastedPassId = parseGamepassUrl(raw);
  if (pastedPassId) {
    pendingRobloxNick.delete(tgIdNum);
    pendingLink.set(tgIdNum, { ...state, viaManualLink: true });
    await processGamepassSubmission(bot, ctx, state, pastedPassId, { viaManualLink: true });
    return;
  }

  const nick = raw.trim().replace(/^@/, "");
  if (!ROBLOX_NICK_RE.test(nick)) {
    void recordBuyerDeadEnd(stepDb, { wbCode: state.wbCode, via: "tg-bot", reason: "nick_format", sentLength: nick.length, sent: nick });
    await ctx.reply(
      "⚠️ Ник не похож на ник Roblox.\n\n" +
      "Должно быть 3–20 символов: буквы, цифры или подчёркивание. " +
      "Например: <code>lokomotiv_2018</code>\n\n" +
      "Если под рукой есть <b>ссылка на сам геймпасс</b> — пришлите её, этого тоже достаточно.",
      { parse_mode: "HTML", ...Markup.inlineKeyboard([[gpLinkBtn()]]) }
    );
    return;
  }

  const expectedPrice = Math.ceil(state.denomination / 0.7);

  await ctx.sendChatAction("typing");
  const checkingMsg = await ctx.reply(`🔎 Ищу геймпассы у <b>${nick}</b>…`, { parse_mode: "HTML" });

  // Результат РЕДАКТИРУЕТСЯ в пузырь «Ищу…» (edit-in-place): delete+send
  // оставлял клиента на его сообщении, а результат приходил ниже видимой
  // области — жалоба «анимация исчезает, ответа не видно без пролистывания».
  // Прокрутить чат Bot API не может, поэтому результат должен появиться в том
  // же видимом сообщении. Фолбэк на delete+reply — если edit не прошёл.
  const showResult = async (text: string, extra: Record<string, unknown>): Promise<void> => {
    try {
      await bot.telegram.editMessageText(ctx.chat.id, checkingMsg.message_id, undefined, text, extra as any);
    } catch {
      try { await bot.telegram.deleteMessage(ctx.chat.id, checkingMsg.message_id); } catch {}
      await ctx.reply(text, extra);
    }
  };

  let outcome: GamepassSearchOutcome;
  try {
    outcome = await searchGamepassesByNick(nick, expectedPrice);
  } catch (err: any) {
    // Infra failure (bridge/Roblox down) is NOT «ника нет на Roblox» — saying
    // so sends users with a valid nick into a retyping spiral. Be honest.
    console.error("[TG/find-gp] searchGamepassesByNick failed:", err?.message ?? err);
    // pendingRobloxNick сохраняем: после инфра-сбоя клиент, скорее всего,
    // просто пришлёт ник ещё раз — текст должен уйти в поиск, а не в ошибку.
    const downGuideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${state.wbCode}`;
    await showResult(
      "⚠️ Поиск по нику временно недоступен — не получилось связаться с Roblox.\n\n" +
      "Попробуйте ещё раз через минуту или пришлите ссылку на геймпасс вручную.\n\n" +
      "📖 Вся инструкция по созданию и оформлению — по кнопке ниже.",
      {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...Markup.inlineKeyboard([
          [Markup.button.url("📖 ИНСТРУКЦИЯ", downGuideUrl)],
          [Markup.button.callback("🔎 Попробовать ещё раз", CB.findGpRetry)],
          [gpLinkBtn()],
        ]),
      }
    );
    return;
  }

  // User has moved past the input stage in every branch below.
  pendingRobloxNick.delete(tgIdNum);

  // Early nick capture: every branch except user_not_found means the nick is a
  // real Roblox account — note it on the order (заметка, не основное поле:
  // юзер мог опечататься), even if the gamepass never materialises (VFNCQMT).
  if (outcome.status !== "user_not_found") {
    void noteProbableNick({
      nick, source: "nick-search", wbCode: state.wbCode,
      passesFound: outcome.status === "ok" ? outcome.all.length : 0,
      gamesVisibility: outcome.games?.visibility,
    });
  }

  // ── Аккаунта нет на Roblox — почти всегда опечатка ───────────────────────
  if (outcome.status === "user_not_found") {
    await showQuest(ctx, questNoAccountScreen({ nick, wbCode: state.wbCode }), showResult);
    return;
  }

  // ── Дальше решает разбор плана, а не число найденных пассов ──────────────
  // Раньше здесь было пять текстовых веток («нет пассов», «ни один не за N»,
  // «ровно один», «несколько»), и каждая просила ОДИН пасс ровно за
  // `ceil(номинал/0.7)`. Сайт с 06.09.2026 отвечает иначе: смотрит, что уже
  // выставлено, складывает из этого заказ и просит создать только недостающее.
  // Ветка ника в боте теперь считает тем же модулем (`gamepass-plan`), поэтому
  // на один и тот же аккаунт бот и сайт отвечают одинаково.
  const owned = outcome.status === "no_gamepasses" ? [] : ownedFromSearch(outcome.all);
  await showQuestPlan(
    ctx,
    {
      wbCode: state.wbCode,
      denomination: state.denomination,
      nick,
      owned,
      gamesVisibility: outcome.games?.visibility,
      account: { ...outcome.account, gamesCount: outcome.games?.count ?? null },
      fromNick: { bot },
    },
    showResult,
  );
}

/** Id нашего пользователя по Telegram-аккаунту — нужен, чтобы взять ЕГО ключ. */
async function dbUserIdFor(ctx: any): Promise<string | null> {
  const user = await db.user
    .findUnique({ where: { tgId: String(ctx.from.id) }, select: { id: true } })
    .catch(() => null);
  return user?.id ?? null;
}

/**
 * Экран выбора способа. Если у покупателя уже привязан ключ на этот ник, первой
 * дверью становится «создать за меня» — ради этого ключи и хранятся.
 */
async function showQuestFork(ctx: any, quest: { wbCode: string; nick: string; plan: CheckPlan }): Promise<void> {
  const userId = gamepassAutocreateEnabled() ? await dbUserIdFor(ctx) : null;
  const storedKey = userId ? await hasStoredKeyFor(db as any, userId, quest.nick) : false;
  await showQuest(ctx, questForkScreen({
    targets: targetsToCreate(quest.plan),
    keyEnabled: gamepassAutocreateEnabled(),
    wbCode: quest.wbCode,
    nick: quest.nick,
    storedKey,
  }));
}

/**
 * «Подтвердить заказ» — оформление по сохранённому плану.
 *
 * План может состоять из нескольких частей (заказ на 2000 = 1500 + 500, или
 * размен по тому, что уже выставлено). Первая часть едет в `gamepassUrl`
 * заказа — на неё смотрит вся старая машинерия, — а весь набор ложится в
 * `WbOrderGamepass`, откуда его читают выкуп и обе админки.
 */
async function handleQuestConfirm(bot: Telegraf, ctx: any): Promise<void> {
  const quest = questPlans.get(ctx.from.id);
  if (!quest || quest.plan.kind === "empty") {
    await ctx.reply(
      "Проверка устарела — пришлите ник ещё раз, посмотрим аккаунт заново.",
      Markup.inlineKeyboard([[Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)]]),
    );
    return;
  }
  if (!planIsReady(quest.plan)) {
    await showQuestFork(ctx, quest);
    return;
  }
  const parts = quest.plan.parts;
  const state: LinkState = { wbCode: quest.wbCode, denomination: quest.denomination };
  pendingLink.set(ctx.from.id, state);
  await processGamepassSubmission(bot, ctx, state, parts[0].gamepassId, { parts });
}

/**
 * Ветка ключа: покупатель прислал Open Cloud ключ.
 *
 * Сообщение с ключом не трогаем (владелец 12.12.2026: ключ не секрет, он даёт
 * только создать игру и пасс). Сохраняем его зашифрованным, как и раньше.
 */
/**
 * Бот ждёт ключ, а пришла ссылка на пасс или ник. Отвечаем на то, что
 * прислано: ссылку — в приём геймпасса, ник — в поиск. `true` = обработано.
 */
async function routeOffKeyInput(
  bot: Telegraf,
  ctx: Parameters<typeof handleApiKeyInput>[1],
  keyState: { wbCode: string; denomination: number; nick: string },
  text: string,
): Promise<boolean> {
  const tgIdNum = ctx.from.id;
  const input = classifyBuyerInput(text);
  const state: LinkState = { wbCode: keyState.wbCode, denomination: keyState.denomination };
  if (input.kind === "gamepass") {
    pendingApiKey.delete(tgIdNum);
    heldGameKeys.drop(tgIdNum);
    pendingLink.set(tgIdNum, { ...state, viaManualLink: true });
    await processGamepassSubmission(bot, ctx, state, input.passId, { viaManualLink: true });
    return true;
  }
  // Ник — только пока ключ не ждёт ссылку на игру и строка не похожа на ключ.
  const nick = text.trim().replace(/^@/, "");
  if (!heldGameKeys.get(tgIdNum) && !looksLikeApiKey(nick) && ROBLOX_NICK_RE.test(nick)) {
    pendingApiKey.delete(tgIdNum);
    pendingRobloxNick.set(tgIdNum, state);
    await handleRobloxNickInput(bot, ctx, nick);
    return true;
  }
  return false;
}

/** Ключ есть, заказа нет: сохранить на клиента, ответить по ситуации (`key-no-order.ts`). */
async function handleKeyWithoutOrder(ctx: Parameters<typeof handleApiKeyInput>[1], raw: string): Promise<void> {
  const key = raw.trim();
  const nick = await keyOwnerName(key).catch(() => null);
  // Клиент из канала («?start=key») мог ещё ничего не покупать: строки в базе
  // нет, и ключ было не к кому сохранить (13.12.2026). Заводим, как при коде.
  if (nick) await ensureTgBuyer(ctx);
  const saved = nick
    ? await parkRobloxKey(db, { key, nick, error: NO_ORDER_PARK_REASON, tgId: ctx.from.id })
    : false;
  if (await managerActiveTg(ctx.from.id)) {
    await ctx.reply(quietKeyBuyerText("tg"));
    const who = `${ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name ?? ""} (ID: ${ctx.from.id})`;
    const card = keyNoOrderAdminText({ via: "tg-bot", buyer: who, nick, key, saved });
    void adminTargets("action", { loud: true }).then((targets) =>
      Promise.allSettled(targets.map((t) => tgSend(t.chatId, card, t.extra))));
    console.log(`[TG/stray-key] без заказа при менеджере: сохранён=${saved} (tgId=${ctx.from.id})`);
    return;
  }
  // Права — сразу, а не на заказе: не хватает строки — клиент узнает сейчас.
  // Ника нет — проверяем всё равно: битый ключ получит понятный ответ, а не круг.
  const check = await checkKeyWithoutOrder(key, nick, verifyGamePassKeyBridgeFirst);
  console.log(`[TG/stray-key] без заказа: сохранён=${saved}, права=${check.kind}${"code" in check ? `:${check.code}` : ""} (tgId=${ctx.from.id})`);
  await ctx.reply(keyNoOrderBuyerText({ nick, saved, check }), menuReplyKb());
}

/**
 * Альбом «как выпустить ключ» (`key-album.ts`): первый раз — файлы из образа,
 * дальше — по file_id. Не ушёл — шаги текстом всё равно придут следом.
 */
async function sendTgKeyAlbum(ctx: Context): Promise<void> {
  const cached = tgKeyAlbumFileIds();
  try {
    const sent = await ctx.replyWithMediaGroup(cached
      ? cached.map((media) => ({ type: "photo" as const, media }))
      : keyAlbumBuffers().map((source) => ({ type: "photo" as const, media: { source } })));
    if (!cached) {
      rememberTgKeyAlbum(sent.map((m) => ("photo" in m && m.photo.length ? m.photo[m.photo.length - 1].file_id : "")));
    }
  } catch (err) {
    if (cached) forgetTgKeyAlbum();
    console.warn("[TG/key-start] альбом не ушёл:", err instanceof Error ? err.message : err);
  }
}

/** Завести покупателя по Telegram, если его ещё нет (как ленивая регистрация по коду). */
async function ensureTgBuyer(ctx: { from: { id: number; first_name?: string; last_name?: string; username?: string } }): Promise<void> {
  const tgId = String(ctx.from.id);
  await db.user.upsert({
    where: { tgId },
    create: {
      tgId,
      name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || null,
      username: ctx.from.username ?? null,
    },
    update: {},
  }).catch((err: unknown) => console.warn("[TG/stray-key] покупателя не завели:", err instanceof Error ? err.message : err));
}

/**
 * Ключ пришёл вне шага ключа. Заказ и ник — из базы; план аккаунта
 * собирается тем же поиском, что и в шаге ника, и дальше работает
 * обычный приём ключа (`handleApiKeyInput`).
 */
async function handleStrayApiKey(bot: Telegraf, ctx: Parameters<typeof handleApiKeyInput>[1], raw: string): Promise<void> {
  const tgIdNum = ctx.from.id;

  if (!gamepassAutocreateEnabled()) {
    await ctx.reply(
      "Ключ получили, но этот способ сейчас выключен. Создайте геймпасс по инструкции — кнопка «📦 Мой заказ».",
      menuReplyKb(),
    );
    return;
  }

  const user = await strayKeyDb.user.findUnique({ where: { tgId: String(tgIdNum) }, select: { id: true, robloxUsername: true } });
  const orders = user
    ? await strayKeyDb.wbOrder.findMany({
        // Замороженный заказ тоже ждёт пасс: заморозка запрещает выкуп, а не
        // приём пасса (`held-order-notice.ts`, 8L3JCD5).
        where: { userId: user.id, status: { in: STRAY_KEY_STATUSES } },
        orderBy: { createdAt: "desc" },
      })
    : [];
  const pinned = pendingRobloxNick.get(tgIdNum)?.wbCode ?? pendingLink.get(tgIdNum)?.wbCode;
  const order = orders.find((o) => o.wbCode === pinned) ?? (orders.length === 1 ? orders[0] : null);
  if (!order) {
    if (orders.length > 1) {
      const picker = buildOrderPicker(orders);
      await ctx.reply(
        "🔑 Ключ получили. У вас несколько заказов — выберите, для какого он, и пришлите ключ ещё раз.",
      );
      await ctx.reply(picker.text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...picker.keyboard });
      return;
    }
    await handleKeyWithoutOrder(ctx, raw);
    return;
  }

  const state: LinkState = { wbCode: order.wbCode, denomination: order.amount };
  /* 12.12.2026 (владелец): ника нет — не гоняем «сначала ник, потом ключ ещё
     раз». Владелец зашит в самом ключе: пасс создаётся на его аккаунте. */
  const nick = (order.robloxUsername ?? order.probableNick ?? user?.robloxUsername ?? "").trim()
    || ((await keyOwnerName(raw).catch(() => null)) ?? "");
  if (!nick) {
    void recordBuyerDeadEnd(stepDb, { orderId: order.id, via: "tg-bot", reason: "key_no_nick" });
    pendingApiKey.delete(tgIdNum);
    pendingLink.set(tgIdNum, state);
    pendingRobloxNick.set(tgIdNum, state);
    await ctx.reply(
      "🔑 Ключ получили. Чтобы создать пасс на нужный аккаунт, сначала пришлите свой <b>ник в Roblox</b> — а потом ключ ещё раз.",
      { parse_mode: "HTML" },
    );
    return;
  }

  const working = await ctx.reply(`🔑 Ключ получили. Смотрю аккаунт <b>${nick}</b>…`, { parse_mode: "HTML" });
  let owned: OwnedPass[] = [];
  try {
    const outcome = await searchGamepassesByNick(nick, Math.ceil(order.amount / 0.7));
    if (outcome.status === "user_not_found") {
      pendingLink.set(tgIdNum, state);
      pendingRobloxNick.set(tgIdNum, state);
      await ctx.reply(`Аккаунта <b>${nick}</b> нет на Roblox. Пришлите свой ник ещё раз — потом ключ.`, { parse_mode: "HTML" });
      return;
    }
    owned = outcome.status === "no_gamepasses" ? [] : ownedFromSearch(outcome.all);
  } catch (err: unknown) {
    console.error("[TG/stray-key] поиск по нику упал:", errText(err));
    await ctx.reply("⚠️ Roblox сейчас не отвечает. Пришлите ключ ещё раз через минуту.");
    return;
  } finally {
    try { await bot.telegram.deleteMessage(ctx.chat.id, working.message_id); } catch {}
  }

  const plan = planFromOwned(order.amount, owned);
  questPlans.set(tgIdNum, { wbCode: order.wbCode, denomination: order.amount, nick, plan, owned });
  if (targetsToCreate(plan).length === 0) {
    // Создавать нечего — на аккаунте уже есть подходящие пассы: показываем план.
    await showQuestPlan(ctx, { wbCode: order.wbCode, denomination: order.amount, nick, owned });
    return;
  }
  pendingLink.delete(tgIdNum);
  pendingRobloxNick.delete(tgIdNum);
  pendingApiKey.set(tgIdNum, { wbCode: order.wbCode, denomination: order.amount, nick });
  await handleApiKeyInput(bot, ctx, raw);
}

/**
 * Ключ годный, а игры нет (или не видна) — почти всегда новый аккаунт без
 * плейса (20.10.2026). Экран отказа уже сказал это и дал кнопки; здесь кадры
 * Studio альбомом, шаги текстом и карточка админам. Ключ ждём снова.
 */
async function sendPlaceHelpTg(
  ctx: Parameters<typeof handleApiKeyInput>[1],
  verdict: string,
  info: { wbCode: string | null; denomination: number | null; nick: string | null },
): Promise<void> {
  const tgIdNum = ctx.from.id;
  const shown = {
    via: "tg-bot" as const,
    verdict,
    ...info,
    buyer: `${ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name ?? ""} (ID: ${tgIdNum})`,
  };
  void recordPlaceHelp(db as unknown as PlaceHelpClient, shown);
  if (chronicleInChat() && shouldNotifyPlaceHelp(`tg:${tgIdNum}`)) {
    const card = placeHelpAdminText(shown);
    void adminTargets("action", { loud: true }).then((targets) =>
      Promise.allSettled(targets.map((t) => tgSend(t.chatId, card, t.extra))));
  }
  // Шаги (право ключу, Studio запасным) — уже на экране отказа
  // (`questKeyFailScreen`, 11.12.2026): одно сообщение вместо трёх. Здесь —
  // запись, карточка админам и ожидание того же ключа.
  if (info.wbCode && !pendingApiKey.has(tgIdNum) && info.nick && info.denomination) {
    pendingApiKey.set(tgIdNum, { wbCode: info.wbCode, denomination: info.denomination, nick: info.nick });
  }
}

/** Минимум контекста Telegraf для шага ключа — без `any` (lint-сторож считает по файлу). */
interface KeyStepCtx {
  from: { id: number; first_name?: string; last_name?: string; username?: string };
  telegram: { getFileLink(fileId: string): Promise<URL | string> };
  message?: { photo?: Array<{ file_id: string }> };
  reply(text: string, extra?: Record<string, unknown>): Promise<unknown>;
}

/**
 * ИИ на шаге ключа (13.12.2026, `key-wait.ts`): вопрос своими словами или
 * скриншот. Модель видит, о чём бот просил последним отказом. `false` — ИИ
 * выключен или не взял сообщение: пусть работает старый путь.
 */
async function tryKeyStepAi(bot: Telegraf, ctx: KeyStepCtx, text: string, opts: { fileId?: string; step?: string } = {}): Promise<boolean> {
  const tgId = String(ctx.from.id);
  let image: Awaited<ReturnType<typeof fetchSupportImage>> | undefined;
  if (opts.fileId) {
    const link = await ctx.telegram.getFileLink(opts.fileId).catch(() => null);
    image = link ? await fetchSupportImage(String(link)).catch(() => undefined) : undefined;
    if (!image) return false;
  }
  return tryTgAi(text, {
    tgId: ctx.from.id,
    name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || "Покупатель",
    username: ctx.from.username ?? null,
    step: opts.step ?? keyStepForAi(keyAsks.get(ctx.from.id), { screenshot: Boolean(opts.fileId) }),
    reply: (answer) => ctx.reply(answer, { link_preview_options: { is_disabled: true } }),
    escalate: async (problemText) => {
      await openIntake(intakeDb, { tgId }, { platform: "TG", contextKey: "ai", nudged: true });
      await deliverSupportIntakeTg(bot, ctx, problemText, opts.fileId);
    },
  }, image).catch((err) => { console.error("[TG] ИИ на шаге ключа:", err); return false; });
}

/** Два промаха подряд на шаге ключа — менеджер с последними словами клиента (как в ВК). */
async function handOffKeyStuckTg(bot: Telegraf, ctx: KeyStepCtx, raw: string, order: { wbCode?: string; denomination?: number }): Promise<void> {
  const tgId = String(ctx.from.id);
  keyWaitMisses.reset(ctx.from.id);
  const direct = pendingDirectKey.has(ctx.from.id);
  pendingApiKey.delete(ctx.from.id);
  pendingDirectKey.delete(ctx.from.id);
  await ctx.reply("Похоже, с ключом не выходит — не мучайтесь, сейчас подключу живого человека 🤝");
  await openIntake(intakeDb, { tgId }, {
    platform: "TG", contextKey: direct ? "key-stuck-direct" : "key-stuck", nudged: true,
    wbCode: order.wbCode, denomination: order.denomination,
  });
  await deliverSupportIntakeTg(bot, ctx, raw);
}

/**
 * 📷 Фото без подписи на шаге, где бот ждёт текст (13.12.2026, RPYW7XB) —
 * зеркало ВК: картинку смотрит ИИ (знает шаг и последнюю просьбу бота), не
 * взял — менеджер со скриншотом. Раньше такое фото в TG уходило в ветку отзыва.
 */
async function handleTgStepScreenshot(bot: Telegraf, ctx: KeyStepCtx, step: TextStep): Promise<void> {
  const fileId = ctx.message?.photo?.at(-1)?.file_id;
  if (!fileId) return;
  const where = step === "key"
    ? keyStepForAi(keyAsks.get(ctx.from.id), { screenshot: true })
    : textStepForAi(step, { screenshot: true });
  console.log(`[TG] скриншот на шаге ${step}: tgId=${ctx.from.id}`);
  if (await tryKeyStepAi(bot, ctx, STEP_SCREENSHOT_TEXT, { fileId, step: where })) return;
  await openIntake(intakeDb, { tgId: String(ctx.from.id) }, { platform: "TG", contextKey: "step-screenshot", nudged: true });
  await deliverSupportIntakeTg(bot, ctx, `Скриншот на шаге: ${where}`, fileId);
}

/** Шаг, на котором бот ждёт текст (ключ, ссылку на пасс, ник), — по памяти TG. */
function textStepOfTg(userId: number): TextStep | null {
  if (pendingApiKey.has(userId) || pendingDirectKey.has(userId)) return "key";
  if (pendingRobloxNick.has(userId)) return "nick";
  if (pendingLink.has(userId)) return "pass_link";
  return null;
}

async function handleApiKeyInput(bot: Telegraf, ctx: any, raw: string): Promise<void> {
  const pending = pendingApiKey.get(ctx.from.id);
  if (!pending) return;
  const quest = questPlans.get(ctx.from.id);

  // Ключ уже у нас и ждёт ссылку на игру (по нику игры не видны): ссылка —
  // ответ на наш же вопрос, ключ заново не нужен.
  const heldKey = heldGameKeys.get(ctx.from.id);
  const game = heldKey ? parseExperienceRef(raw) : null;
  const key = game && heldKey ? heldKey : raw.trim();

  if (!game && !looksLikeApiKey(key)) {
    void recordBuyerDeadEnd(stepDb, { wbCode: pending.wbCode, via: "tg-bot", reason: "key_format", sentLength: key.length, sent: key });
    // Вопрос своими словами — к ИИ: он знает, о чём бот просил (13.12.2026,
    // `key-wait.ts`). Раньше любой текст получал «это не похоже на ключ».
    if (isConversationalText(raw) && await tryKeyStepAi(bot, ctx, raw)) return;
    // Второй промах подряд — менеджер, а не та же фраза по кругу (как в ВК).
    if (keyWaitMisses.note(ctx.from.id) >= KEY_WAIT_MAX_MISSES) {
      await handOffKeyStuckTg(bot, ctx, raw, { wbCode: pending.wbCode, denomination: pending.denomination });
      return;
    }
    // Повтор — о том, о чём просил последний отказ (RPYW7XB: после «не та
    // строка universe» бот отвечал «жду ссылку на игру»).
    const last = keyAsks.get(ctx.from.id);
    const ask = last?.ask ?? (heldKey ? "game_link" : "key");
    await ctx.reply(keyWaitRepromptText(ask), { parse_mode: "HTML", ...Markup.inlineKeyboard([
      ...(keyWaitOffersStoredRetry(ask, Boolean(last?.saved)) ? [[Markup.button.callback("🔄 Поправил — проверить", QUEST.keyStored)]] : []),
      [Markup.button.url("📸 Шаги с картинками", guideUrlFor(pending.wbCode, pending.nick, "key"))],
      [Markup.button.callback("↩️ Другой способ", QUEST.fork)],
    ]) });
    return;
  }
  keyWaitMisses.reset(ctx.from.id);

  // По ключу создаём ЭТАЛОННЫЙ набор под номинал, а не «чего не хватает»:
  // руками тут никто ничего не делает, и подбирать под то, что валяется на
  // аккаунте, значит получать неудобные для выкупа пассы (см. createTargetsFor).
  const targets = quest && targetsToCreate(quest.plan).length > 0
    ? createTargetsFor(quest.denomination)
    : [];
  if (targets.length === 0) {
    pendingApiKey.delete(ctx.from.id);
    await ctx.reply(
      "Создавать больше нечего — проверим аккаунт заново.",
      Markup.inlineKeyboard([[Markup.button.callback("🔄 Проверить ещё раз", CB.findGpRetry)]]),
    );
    return;
  }

  const prices = targets.map((t) => t.price);
  const working = await ctx.reply(questKeyWorkingText(prices), { parse_mode: "HTML" });
  const edit = async (text: string, extra: Record<string, unknown>) => {
    try {
      await bot.telegram.editMessageText(ctx.chat.id, working.message_id, undefined, text, extra as any);
    } catch {
      await ctx.reply(text, extra);
    }
  };

  const outcome = await createPassesByKey({ apiKey: key, nick: pending.nick, targets: prices, game, wbCode: pending.wbCode });

  if (outcome.created.length > 0) {
    keyAsks.forget(ctx.from.id);
    // След пишем ДО ответа покупателю: пасс уже создан на чужом аккаунте, и
    // админ должен видеть, что именно он выкупает, даже если дальше что-то
    // упадёт. Ошибка следа не превращает созданный пасс в отказ.
    await recordAutocreateTrace(db as any, {
      wbCode: pending.wbCode,
      nick: pending.nick,
      apiKey: key,
      created: outcome.created,
      partial: Boolean(outcome.error),
      scopes: outcome.keyScopes,
    }).catch((err) => console.warn("[TG/key] след не записан:", err?.message ?? err));
  }

  if (!outcome.error && outcome.created.length > 0 && quest) {
    await finishKeyCreated(bot, ctx, quest, outcome.created, edit);
    return;
  }

  // Годный ключ упёрся не в себя — сохраняем, воркер применит сам (`parked-key.ts`).
  const parked = outcome.created.length === 0
    ? await parkRobloxKey(db, { key, nick: pending.nick, error: outcome.error, tgId: ctx.from.id, wbCode: pending.wbCode, scopes: outcome.keyScopes })
    : false;
  // Отложенный ключ при сбое Roblox — «ключ принят», без «попробуйте ещё раз» (11.12.2026).
  let verdict = parked ? keyParkedVerdict(outcome.error) : keyCreateVerdict(outcome.error);
  // Ключ с другого аккаунта — один вопрос «робуксы на владельца ключа?» (11.12.2026).
  if (outcome.error === "key_other_account" && outcome.created.length === 0) {
    const owner = await keyOwnerName(key).catch(() => null);
    if (owner && owner.toLowerCase() !== pending.nick.toLowerCase()) {
      keyOwnerSwitch.hold(ctx.from.id, { key, owner });
      verdict = keyOtherAccountVerdict(owner, pending.nick);
    }
  }
  // Ключ годный, не хватает ссылки на игру — держим его до следующего сообщения.
  if (verdict.needsGameLink && outcome.created.length === 0) heldGameKeys.hold(ctx.from.id, key);
  else heldGameKeys.drop(ctx.from.id);
  // О чём просим — для повтора на «не то» и для ИИ (`key-wait.ts`).
  keyAsks.remember(ctx.from.id, verdict);
  // Менеджер ведёт клиента в PA — бот не спорит с ним о ключе (12.12.2026, `key-quiet.ts`).
  if (!verdict.switchTo && await quietKeyTg(ctx, { wbCode: pending.wbCode, nick: pending.nick, code: outcome.error ?? null, title: verdict.title, text: verdict.text }, edit)) return;
  await showQuest(ctx, questKeyFailScreen({ verdict, wbCode: pending.wbCode, nick: pending.nick, scopes: outcome.keyScopes }), edit);
  if (verdict.placeHelp) await sendPlaceHelpTg(ctx, verdict.placeHelp, { wbCode: pending.wbCode, denomination: pending.denomination, nick: pending.nick });
}

/** Оператор PA писал этому клиенту за последние 3 часа? Кеш 2 минуты. */
const managerCheck = new Map<number, { at: number; active: boolean }>();
async function managerActiveTg(tgId: number): Promise<boolean> {
  const hit = managerCheck.get(tgId);
  if (hit && Date.now() - hit.at < 120_000) return hit.active;
  let active = false;
  try {
    // Динамически: воркер PA тянет GramJS, а без него бот обязан работать.
    const { paChatTranscript } = await import("./pa-desk-worker");
    const turns = await Promise.race([
      paChatTranscript(String(tgId), 20).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 6_000)),
    ]);
    active = operatorWroteRecently(turns);
  } catch {
    active = false;
  }
  managerCheck.set(tgId, { at: Date.now(), active });
  if (managerCheck.size > 2000) managerCheck.delete(managerCheck.keys().next().value as number);
  return active;
}

/**
 * Ключ не сработал, а клиента ведёт оператор PA (писал за последние 3 часа):
 * клиенту — «ключ получили, менеджер на связи», менеджеру в беседу — причина и
 * готовый текст. `true` — ответили тихо, экран отказа не нужен.
 */
async function quietKeyTg(
  ctx: any,
  info: { wbCode: string | null; nick: string | null; code: string | null; title: string; text: string },
  edit: (text: string, extra: Record<string, unknown>) => Promise<unknown>,
): Promise<boolean> {
  if (!(await managerActiveTg(ctx.from.id))) return false;
  await edit(quietKeyBuyerText("tg"), {});
  const who = `${ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name ?? ""} (ID: ${ctx.from.id})`;
  const card = quietKeyAdminText({ via: "tg-bot", wbCode: info.wbCode, nick: info.nick, buyer: who, code: info.code, title: info.title, text: info.text });
  void adminTargets("action", { loud: true }).then((targets) =>
    Promise.allSettled(targets.map((t) => tgSend(t.chatId, card, t.extra))));
  console.log(`[TG/key] при менеджере: ${info.code ?? "?"} — клиенту «менеджер на связи», причина в беседу (tgId=${ctx.from.id})`);
  return true;
}

/**
 * «✅ Да, робуксы на <владельца ключа>» (11.12.2026). Ник заказа меняется на
 * аккаунт из ключа: перепроверяем его, как будто человек сам прислал этот ник,
 * и тем же ключом создаём пасс — второй раз ничего присылать не нужно.
 */
async function handleKeyOwnerSwitch(bot: Telegraf, ctx: any): Promise<void> {
  const id = ctx.from.id;
  const sw = keyOwnerSwitch.take(id);
  const pending = pendingApiKey.get(id);
  if (!sw || !pending) {
    await ctx.reply("Ключ уже не у нас — пришлите его ещё раз.", Markup.inlineKeyboard([[Markup.button.callback("↩️ Другой способ", QUEST.fork)]]));
    return;
  }
  let search: GamepassSearchOutcome;
  try {
    search = await searchGamepassesByNick(sw.owner, Math.ceil(pending.denomination / 0.7));
  } catch {
    keyOwnerSwitch.hold(id, sw);
    await ctx.reply("Roblox не ответил — нажмите кнопку ещё раз через минуту.");
    return;
  }
  if (search.status === "user_not_found") {
    await ctx.reply(`Аккаунт ${sw.owner} сейчас не открывается в Roblox — пришлите ключ ещё раз или выберите другой способ.`, Markup.inlineKeyboard([[Markup.button.callback("↩️ Другой способ", QUEST.fork)]]));
    return;
  }
  void noteProbableNick({
    nick: sw.owner, source: "nick-search", wbCode: pending.wbCode,
    passesFound: search.status === "ok" ? search.all.length : 0,
    gamesVisibility: search.games?.visibility,
  });
  const owned = search.status === "no_gamepasses" ? [] : ownedFromSearch(search.all);
  const plan = planFromOwned(pending.denomination, owned);
  questPlans.set(id, { wbCode: pending.wbCode, denomination: pending.denomination, nick: sw.owner, plan, owned, gamesVisibility: search.games?.visibility ?? null });
  pendingApiKey.set(id, { ...pending, nick: sw.owner });
  // На аккаунте владельца ключа пассы уже есть — создавать нечего, сразу итог.
  if (targetsToCreate(plan).length === 0) {
    pendingApiKey.delete(id);
    await showQuestPlan(ctx, { wbCode: pending.wbCode, denomination: pending.denomination, nick: sw.owner, owned, gamesVisibility: search.games?.visibility });
    return;
  }
  await handleApiKeyInput(bot, ctx, sw.key);
}

/**
 * Ключ Roblox в ПРЯМОМ заказе: создаём пасс нужной цены и возвращаем человека
 * к подтверждению заказа.
 *
 * Ветка отдельная от квеста WB намеренно: там ключ достраивает набор под
 * номинал уже существующего заказа, здесь заказа ещё нет — есть только цена
 * пасса, которую посчитал флоу. Ключ сохраняем на пользователя: ради этого он
 * и присылается один раз («сделал и забыл»).
 */
async function handleDirectApiKeyInput(bot: Telegraf, ctx: any, raw: string): Promise<void> {
  const pending = pendingDirectKey.get(ctx.from.id);
  const flow = pendingDirectFlow.get(ctx.from.id);
  if (!pending || !flow) return;

  // Ключ ждёт ссылку на игру — см. ту же развилку в `handleApiKeyInput`.
  const heldKey = heldGameKeys.get(ctx.from.id);
  const game = heldKey ? parseExperienceRef(raw) : null;
  const key = game && heldKey ? heldKey : raw.trim();

  const backKb = Markup.inlineKeyboard([
    [Markup.button.url("📸 Шаги с картинками", "https://robloxbank.ru/guide?source=direct&stage=key")],
    [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
  ]);

  if (!game && !looksLikeApiKey(key)) {
    if (isConversationalText(raw) && await tryKeyStepAi(bot, ctx, raw)) return;
    if (keyWaitMisses.note(ctx.from.id) >= KEY_WAIT_MAX_MISSES) {
      await handOffKeyStuckTg(bot, ctx, raw, {});
      return;
    }
    // Повтор — о том, о чём просил последний отказ (`key-wait.ts`).
    await ctx.reply(keyWaitRepromptText(keyAsks.get(ctx.from.id)?.ask ?? (heldKey ? "game_link" : "key")), { parse_mode: "HTML", ...backKb });
    return;
  }
  keyWaitMisses.reset(ctx.from.id);

  const working = await ctx.reply(questKeyWorkingText(pending.targets), { parse_mode: "HTML" });
  const edit = async (t: string, extra: Record<string, unknown>) => {
    try {
      await bot.telegram.editMessageText(ctx.chat.id, working.message_id, undefined, t, extra as any);
    } catch { await ctx.reply(t, extra); }
  };

  const outcome = await createPassesByKey({ apiKey: key, nick: pending.nick, targets: pending.targets, game });

  if (outcome.created.length > 0) {
    heldGameKeys.drop(ctx.from.id);
    keyAsks.forget(ctx.from.id);
    // Ключ храним зашифрованным на пользователе — следующий заказ создаст пасс
    // сам, без единого действия покупателя. Это и есть обещание «раз и навсегда».
    const dbUser = await db.user.findUnique({ where: { tgId: String(ctx.from.id) }, select: { id: true } });
    await rememberRobloxApiKey(db as any, {
      key,
      robloxUsername: pending.nick,
      userId: dbUser?.id ?? null,
      orderId: null,
      result: outcome.error ? "partial" : "ok",
      createdPasses: outcome.created.length,
      scopes: outcome.keyScopes,
    }).catch((err) => console.warn("[TG/direct-key] ключ не сохранён:", err?.message ?? err));

    pendingDirectKey.delete(ctx.from.id);
    // Созданные пассы достраивают план (набор 1500 + 500 под 2000 и т. п.).
    await finishDirectKey(ctx, flow, pending.nick, outcome, { chatId: ctx.chat.id, messageId: working.message_id });
    return;
  }

  const parked = await parkRobloxKey(db, { key, nick: pending.nick, error: outcome.error, tgId: ctx.from.id, scopes: outcome.keyScopes });
  const verdict = parked ? keyParkedVerdict(outcome.error, { autoRetry: false }) : keyCreateVerdict(outcome.error);
  if (verdict.needsGameLink) heldGameKeys.hold(ctx.from.id, key);
  else heldGameKeys.drop(ctx.from.id);
  // Кнопки «Поправил — проверить» в прямом заказе нет (нет кода) — повтор без неё.
  keyAsks.remember(ctx.from.id, { ...verdict, saved: false });
  await showQuest(ctx, questKeyFailScreen({ verdict, wbCode: "", nick: pending.nick }), edit);
  if (verdict.placeHelp) await sendPlaceHelpTg(ctx, verdict.placeHelp, { wbCode: null, denomination: null, nick: pending.nick });
}

/**
 * Run the full Roblox validation + atomic WbOrder transaction for a given
 * `passId` and `state` (wb-code/denomination). Extracted from the text-handler
 * (item 7) so it can also be invoked from the gp_pick callback after the
 * "search by Roblox nick" picker.
 *
 * Side effects: replies to ctx, mutates pendingLink/linkFailCounts, broadcasts
 * the rendered order card to ADMIN_IDS. Returns normally on every branch.
 */
async function processGamepassSubmission(
  bot: Telegraf,
  ctx: any,
  state: LinkState,
  passId: string,
  opts: { viaManualLink?: boolean; parts?: PlanPart[] } = {},
): Promise<void> {
    // Заказ может закрываться НЕСКОЛЬКИМИ пассами (номинал 2000 = 1500 + 500,
    // либо размен по тому, что у покупателя уже выставлено). Тогда цена
    // основного пасса сверяется с номиналом ЕГО части, а не всего заказа:
    // прайс-гард заказа к разбитому заказу неприменим по построению — ровно
    // так же считает и сайт (`/api/wb-code/select-gamepass`).
    const parts = opts.parts && opts.parts.length > 1 ? opts.parts : null;
    const expectedPrice = parts ? parts[0].price : Math.ceil(state.denomination / 0.7);

    // ── Roblox API validation ─────────────────────────────────────────────
    // Show a "checking" message — validation can take 10–30 s via bridge/retries.
    await ctx.sendChatAction("typing");
    // ✨ З7: прислал пасс — сразу 👀 на его сообщение; принят — сменим на 🔥.
    const clientMsgId: number | undefined = ctx.message?.message_id;
    void reactTo(bot.telegram as never, ctx.chat?.id, clientMsgId, TG_REACTION.look);
    const checkingMsg = await ctx.reply("⏳ Проверяем геймпасс…");

    // Edit-in-place (пункт F): первый ответ ветки редактируется в пузырь
    // «⏳ Проверяем…», чтобы результат был виден без пролистывания. Одноразовый:
    // повторные вызовы (ветка validationSkipped шлёт и предупреждение, и итог)
    // уходят обычным reply. Фолбэк — delete+reply, если edit не прошёл.
    let checkingMsgConsumed = false;
    const showResult = async (text: string, extra?: object): Promise<void> => {
      if (!checkingMsgConsumed) {
        checkingMsgConsumed = true;
        try {
          await bot.telegram.editMessageText(ctx.chat!.id, checkingMsg.message_id, undefined, text, extra as any);
          return;
        } catch {
          try { await bot.telegram.deleteMessage(ctx.chat!.id, checkingMsg.message_id); } catch {}
        }
      }
      await ctx.reply(text, extra);
    };

    let validatedCreator: string | null = null;
    let validatedPrice: number | null = null;
    const gamepassInfo = await getGamepassDetails(passId);

    if (!gamepassInfo) {
      // Roblox returned HTTP responses but no usable data → gamepass doesn't exist.
      // "Тупик" — user can't fix this without external help, show support immediately.
      await showResult(
        "❌ Геймпасс не найден на Roblox.\n\n" +
        "Убедитесь, что:\n" +
        "• Геймпасс <b>опубликован</b> (не в черновиках)\n" +
        "• Ссылка ведёт именно на Game Pass, а не на саму игру\n" +
        "• Вы скопировали ссылку прямо из браузера Roblox\n\n" +
        "Если геймпасс точно существует — мы поможем разобраться:",
        { parse_mode: "HTML", ...withSupportKb("💬 Написать нам", "pass_not_found", ctx) }
      );
      return;
    }

    // Пасс дешевле заказа, но годится частью (1000 из 2000) — разбираем аккаунт
    // владельца: набор из уже выставленных пассов считается там (11.12.2026;
    // до этого здесь был донорский потолок 1500 на один пасс).
    const linkNet = netFromPrice(Number(gamepassInfo.price));
    // Цена = сумме заказа — забытые 30 %: это подсказка про цену ниже, а не набор.
    const forgotFee = Math.abs(Number(gamepassInfo.price) - state.denomination) <= 2;
    if (!parts && !forgotFee && gamepassInfo.isActive && Math.abs(Number(gamepassInfo.price) - expectedPrice) > 2 && linkNet < state.denomination && isAllowedPartAmount(linkNet, state.denomination)) {
      const owner = (gamepassInfo.creatorName ?? "").trim();
      if (ROBLOX_NICK_RE.test(owner)) {
        await showResult(`🔎 Геймпасс за ${gamepassInfo.price} R$ закрывает ${linkNet} из ${state.denomination} R$. Смотрю, что ещё выставлено на аккаунте <b>${escapeHtml(owner)}</b>…`, { parse_mode: "HTML" });
        pendingRobloxNick.set(ctx.from.id, state);
        await handleRobloxNickInput(bot, ctx, owner);
      } else {
        await showResult(`🔎 Геймпасс за ${gamepassInfo.price} R$ закрывает ${linkNet} из ${state.denomination} R$. Пришлите свой ник Roblox — посмотрю, что ещё выставлено, и скажу, чего не хватает.`, {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            [Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)],
            [Markup.button.url("📖 ИНСТРУКЦИЯ", state.wbCode.startsWith("DIR-")
              ? "https://robloxbank.ru/guide?source=direct"
              : `https://robloxbank.ru/guide?source=wb&skip=1&code=${state.wbCode}`)],
          ]),
        });
      }
      return;
    }

    if (!gamepassInfo.validationSkipped) {
      // Normal validation — only runs when Roblox API was reachable

      // Early nick capture: Roblox already told us the creator — note it
      // (в заметку заказа) even if validation fails below (wrong price / not
      // for sale), so the manager sees the probable nick immediately.
      if (gamepassInfo.creatorName) {
        void noteProbableNick({ nick: gamepassInfo.creatorName, source: "gp-validation", wbCode: state.wbCode });
      }

      /* 17.11.2026: вместо `⚠️ НЕВЕРНЫЙ ГЕЙМПАСС` на первую ошибку — строка в
         ленту заказа, а в беседу «застрял на геймпассе» на третьей попытке
         (`gamepass-stuck-notice.ts`). Бот сам объясняет покупателю, что
         исправить, — первые ошибки обычное дело. */
      const notifyAdminValidationFail = (reason: GamepassFailReason, detail: string) => {
        const tgDisplay = ctx.from.username ? `@${escapeHtml(ctx.from.username)}` : escapeHtml(ctx.from.first_name || "Пользователь");
        void reportGamepassFail(db as unknown as BuyerStepClient, {
          via: "tg-bot",
          userKey: `tg:${ctx.from.id}:${state.wbCode}`,
          wbCode: state.wbCode,
          denomination: state.denomination,
          buyerHtml: `<a href="tg://user?id=${ctx.from.id}">${tgDisplay}</a>`,
          fail: { reason, detail, passId },
        });
      };

      if (!gamepassInfo.isActive) {
        const fc = getFailCounts(ctx.from.id);
        fc.notActive++;
        // Закрытая игра — не помеха выкупу (11.12.2026: 38 выкупов RBXRUBY и 73
        // ручных — с пассов в закрытых играх). Сюда попадаем, когда Roblox НЕ
        // подтвердил продажу: пасс удалён, снят с продажи или Roblox сбоит.
        if (gamepassInfo.isNotInCatalog || gamepassInfo.isGamePrivate) {
          notifyAdminValidationFail(gamepassInfo.isNotInCatalog ? "pass_not_in_catalog" : "pass_private", gamepassInfo.isNotInCatalog ? "нет в каталоге" : "Roblox не подтвердил продажу (игра закрыта)");
          await showResult(
            `❌ <b>Roblox не подтверждает, что геймпасс продаётся.</b>\n\n` +
            `Откройте страницу геймпасса и проверьте: включено <b>Item for sale</b>, цена <b>${expectedPrice} R$</b>, геймпасс не удалён. ` +
            `Если всё так — пришлите ссылку ещё раз через пару минут.\n\n` +
            `Закрытая игра — не помеха, открывать её не нужно.`,
            { parse_mode: "HTML", ...Markup.inlineKeyboard([
              [Markup.button.url("📖 ИНСТРУКЦИЯ", `https://robloxbank.ru/guide?source=wb&skip=1&code=${state.wbCode}`)],
            ]) }
          );
        } else {
          notifyAdminValidationFail("pass_not_for_sale", "не в продаже");
          const notActiveText =
            passChecklist({ forSale: false, price: gamepassInfo.price, expected: expectedPrice, owner: gamepassInfo.creatorName }) + `\n\n` +
            `⚠️ Геймпасс не выставлен на продажу.\n\n` +
            `Зайдите в Creator Dashboard → Creations → Passes, найдите геймпасс <b>${passId}</b>, ` +
            `нажмите «Edit» и поставьте галочку «On Sale». После этого пришлите ссылку снова.\n\n` +
            `📖 Как правильно создать и активировать — в инструкции:`;
          await showResult(notActiveText, {
            parse_mode: "HTML",
            ...Markup.inlineKeyboard([
              [Markup.button.url("📖 ИНСТРУКЦИЯ", `https://robloxbank.ru/guide?source=wb&skip=1&code=${state.wbCode}`)],
            ]),
          });
        }
        return;
      }

      if (Math.abs(gamepassInfo.price - expectedPrice) > 2) {
        const fc = getFailCounts(ctx.from.id);
        fc.priceMismatch++;

        // Check if the mismatch is caused by Managed pricing
        const prodInfo = await getGamepassProductInfo(passId).catch(() => null);
        const isManaged = prodInfo?.isManagedPricing ?? false;
        notifyAdminValidationFail("pass_price", isManaged
          ? `Managed pricing ${prodInfo!.priceInRobux} вместо ${expectedPrice}`
          : `цена ${gamepassInfo.price} вместо ${expectedPrice}`);

        // Текст и порядок причин — общий модуль (`priceMismatchMessage`):
        // Managed pricing называем только когда product-info его ПОДТВЕРДИЛ,
        // иначе первой причиной идёт «цена просто не та» (правка 18.10.2026).
        const priceMismatchText =
          passChecklist({ forSale: true, price: gamepassInfo.price, expected: expectedPrice, managed: prodInfo ? isManaged : null, owner: gamepassInfo.creatorName }) + `\n\n` +
          priceMismatchMessage({
            expected: expectedPrice,
            actual: gamepassInfo.price,
            managed: isManaged,
            basePrice: prodInfo?.userBasePriceInRobux ?? null,
            part: Boolean(parts),
          }) + `\n\n📖 Подробная инструкция:`;
        await showResult(priceMismatchText, {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            [Markup.button.url("📖 ИНСТРУКЦИЯ", `https://robloxbank.ru/guide?source=wb&skip=1&code=${state.wbCode}`)],
          ]),
        });
        return;
      }

      // Store creator/price for the merged confirmation message below
      validatedCreator = gamepassInfo.creatorName ?? null;
      clearGamepassFails(`tg:${ctx.from.id}:${state.wbCode}`);
      validatedPrice = gamepassInfo.price;
    } else {
      // Network-down fallback — Roblox API unreachable, proceed without validation
      console.warn(
        `[TG] Roblox API unreachable — accepting passId=${passId} without validation. ` +
        `Admin must verify price manually.`
      );
      await showResult(
        `⚠️ Не удалось автоматически проверить геймпасс — серверы Roblox временно недоступны.\n\n` +
        `Убедитесь, что цена геймпасса установлена ровно <b>${expectedPrice} R$</b>. ` +
        `Мы проверим вручную — просто ждите уведомления.`,
        {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            [Markup.button.callback("📊 Проверить статус", CB.refreshStatus)],
            [supportBtn("💬 Вопросы по заказу?", "roblox_down", ctx)],
          ]),
        }
      );
      // Alert admins so they know manual price check is required
      const alertText =
        `⚠️ <b>РУЧНАЯ ПРОВЕРКА</b>\n` +
        `Roblox API недоступен — геймпасс принят без автоматической проверки цены.\n` +
        `Pass ID: <code>${passId}</code> · Ожидаемая цена: ${expectedPrice} R$`;
      for (const t of await adminTargets("action", { loud: true })) {
        try { await bot.telegram.sendMessage(t.chatId, alertText, { parse_mode: "HTML", ...t.extra }); } catch {}
      }
    }
    // ── End Roblox validation ─────────────────────────────────────────────

    // Набор: выше проверен только головной пасс. Остальные части — тем же общим
    // правилом, что у гейта ВБ на сайте: в продаже, цена = номиналу части,
    // и все пассы одного владельца (робуксы уходят владельцу КАЖДОГО пасса).
    if (parts) {
      const setCheck = await acceptDirectSelection({
        totalAmount: state.denomination,
        gamepassId: passId,
        parts,
        nick: validatedCreator ?? "",
      });
      if (!setCheck.ok) {
        await showResult(`⚠️ ${escapeHtml(setCheck.message)}`, {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            [Markup.button.url("📖 ИНСТРУКЦИЯ", `https://robloxbank.ru/guide?source=wb&skip=1&code=${state.wbCode}`)],
            [Markup.button.callback("🔎 Проверить заново", CB.findGpRetry)],
          ]),
        });
        return;
      }
    }

    const cleanLink = `https://www.roblox.com/game-pass/${passId}`;

    const user = await db.user.findUnique({ where: { tgId: String(ctx.from.id) } });
    if (!user) {
      await showResult(
        "Что-то пошло не так — напишите нам, разберёмся вместе:",
        {
          parse_mode: "HTML",
          ...withSupportKb("💬 Написать нам", "session_err", ctx),
        }
      );
      return;
    }

    // ── Atomic claim + order creation ──────────────────────────────────────
    // Roblox validation passed above — now commit in a single transaction:
    //  1. Claim the code (userId:null covers both fresh and web-pre-activated codes)
    //  2. Create the order
    //  3. Clear bonus balance
    // If any step fails the whole transaction rolls back — the code stays unclaimed.
    let order: any;
    let duplicateSubmission = false;
    let replacedGamepassUrl: string | null = null;
    try {
      const txResult = await db.$transaction(async (tx: any) => {
        // Direct orders have a synthetic DIR- code — no WbCode record exists, skip claim step.
        if (!state.wbCode.startsWith("DIR-")) {
        const claimed = await tx.wbCode.updateMany({
          where: {
            code: { equals: state.wbCode, mode: "insensitive" },
            OR: [
              { status: "RESERVED" },
              { userId: null },
              { status: "CLAIMED", isUsed: false, userId: user.id }, // provisional state
            ]
          },
          data: { userId: user.id, isUsed: true, status: "CLAIMED", usedAt: new Date() },
        });
        console.log(
          `[TG] $transaction: wbCode.updateMany count=${claimed.count} for code=${state.wbCode}`
        );
        if (claimed.count === 0) {
          // Check whether the code already belongs to this user (retry after crash/resubmit)
          const existingCode = await tx.wbCode.findFirst({
            where: { code: { equals: state.wbCode, mode: "insensitive" } },
          });
          if (!existingCode || existingCode.userId !== user.id) {
            throw Object.assign(new Error("Code already claimed"), { isClaimed: true });
          }
          // Code already assigned to this user — mark as used now
          await tx.wbCode.update({
            where: { id: existingCode.id },
            data: { isUsed: true, usedAt: new Date() },
          });
        }
        } // end: if (!state.wbCode.startsWith("DIR-"))

        // Check if an order already exists for this WB code.
        // Since wbCode is @unique, we can only have one record per code.
        const existingOrder = await tx.wbOrder.findUnique({
          where: { wbCode: state.wbCode }
        });

        let newOrder;
        let replacedUrl: string | null = null;
        if (existingOrder) {
          // AWAITING_GAMEPASS / REJECTED → first gamepass; PENDING / IN_PROGRESS →
          // the user re-picked their nick ("передумал") before it was bought.
          // Both (re)bind the gamepass and (re)set the order to PENDING so the
          // manager re-checks. COMPLETED is the only terminal block here.
          if (existingOrder.status === "COMPLETED") {
            throw Object.assign(new Error("Order already exists"), { code: "P2002" });
          }
          const isProcessing = existingOrder.status === "PENDING" || existingOrder.status === "IN_PROGRESS";
          if (isProcessing && existingOrder.gamepassUrl === cleanLink) {
            // Same gamepass re-submitted while the order is already queued —
            // idempotent no-op: no re-PENDING, no duplicate admin card (bug
            // «двойные карточки»: site one-tap + bot submit of the same pass).
            return { order: existingOrder, duplicate: true, replacedUrl: null };
          }
          // A DIFFERENT pass on a queued order = замена — the card gets a
          // 🔁 marker so the manager knows it's not a new order.
          if (isProcessing) replacedUrl = existingOrder.gamepassUrl;
          // Promote / re-point to PENDING with the (new) gamepass link
          newOrder = await tx.wbOrder.update({
            where: { id: existingOrder.id },
            data: {
              gamepassUrl: cleanLink,
              status: "PENDING",
              pendingAt: new Date(),
              rejectionReason: null,
              adminId: null,
              ...(validatedCreator ? { robloxUsername: validatedCreator } : {}),
            },
          });
        } else {
          // No provisional order — legitimate path for text-entry activations
          newOrder = await tx.wbOrder.create({
            data: {
              amount: state.denomination,
              gamepassUrl: cleanLink,
              status: "PENDING",
              pendingAt: new Date(),
              platform: "TG",
              userId: user.id,
              wbCode: state.wbCode,
              orderSource: await resolveWbOrderSource(tx, state.wbCode),
              ...(validatedCreator ? { robloxUsername: validatedCreator } : {}),
            },
          });
        }

        // Bonus balance is preserved — it's only spent on direct bot orders, not WB-code orders.

        // Разбивка: набор перезаписывается целиком, чтобы повторное оформление
        // того же кода не оставило хвост от прошлой попытки. Инвариант «сумма
        // частей равна номиналу» держит `planFromOwned`; проверяем ещё раз тут,
        // потому что разошедшаяся сумма — это не та сумма робуксов, за которую
        // человек заплатил.
        if (parts) {
          const sum = parts.reduce((acc, part) => acc + part.amount, 0);
          if (sum !== state.denomination) {
            throw Object.assign(new Error(`Разбивка не сходится: ${sum} ≠ ${state.denomination}`), { badSplit: true });
          }
          await tx.wbOrderGamepass.deleteMany({ where: { orderId: newOrder.id } });
          await tx.wbOrderGamepass.createMany({
            data: parts.map((part, index) => ({
              orderId: newOrder.id,
              gamepassId: part.gamepassId,
              gamepassUrl: `https://www.roblox.com/game-pass/${part.gamepassId}`,
              amount: part.amount,
              position: index,
            })),
          });
        } else if (existingOrder) {
          // Пасс заменили на ОДИН (эта ветка — только когда пасс другой:
          // тот же уже вернулся выше как duplicate). Прежний набор частей
          // относился к прежнему пассу, и оставить его — значит показать
          // менеджеру разбивку, которой у этого заказа больше нет.
          await tx.wbOrderGamepass.deleteMany({ where: { orderId: newOrder.id } });
        }

        return { order: newOrder, duplicate: false, replacedUrl, prevStatus: existingOrder?.status ?? null };
      });
      order = txResult.order;
      duplicateSubmission = txResult.duplicate;
      replacedGamepassUrl = txResult.replacedUrl;
      // Журнал перехода (13.12.2026): «Ждёт пасс»/«Отклонён» → «К выкупу» по пассу клиента.
      if ("prevStatus" in txResult && txResult.prevStatus) {
        await recordOrderMove(moveDb(), {
          orderId: txResult.order.id, from: txResult.prevStatus, to: "PENDING", actor: "client:tg",
          reason: txResult.replacedUrl ? "клиент заменил геймпасс" : "клиент прислал геймпасс",
        });
      }
    } catch (err: any) {
      if (err.isClaimed) {
        pendingLink.delete(ctx.from.id);
        clearFailCounts(ctx.from.id);
        // "Тупик" — user cannot resolve this themselves
        await showResult(
          "⚠️ Этот код уже был активирован другим пользователем.\n\nЕсли уверен, что код ваш — напишите нам:",
          { parse_mode: "HTML", ...withSupportKb() }
        );
        return;
      }
      if (err.badSplit) {
        console.error("[TG] Разбивка не сошлась:", err.message);
        await showResult(
          "⚠️ Не сошлась разбивка заказа — проверим руками, чтобы вы получили ровно свою сумму.",
          { parse_mode: "HTML", ...withSupportKb("💬 Написать нам", "split_mismatch", ctx) },
        );
        return;
      }
      if (err.code === "P2002") {
        pendingLink.delete(ctx.from.id);
        clearFailCounts(ctx.from.id);
        // Синтетический P2002 бросается только для COMPLETED-заказа (см. tx выше);
        // настоящий P2002 (гонка create) — редкость. Уточняем статус, чтобы не
        // врать «обрабатывается» про давно выполненный заказ (кейс CXH5GAP).
        const dupOrder = await db.wbOrder.findUnique({
          where: { wbCode: state.wbCode }, select: { status: true },
        }).catch(() => null);
        if (dupOrder?.status === "COMPLETED") {
          await showResult(
            "✅ Заказ по этому коду уже выполнен — один код даёт один заказ.\n\n" +
            "Хотите ещё робуксов? Закажите напрямую в боте — без карты WB:",
            Markup.inlineKeyboard([
              [Markup.button.callback("💎 Купить напрямую", CB.startDirect)],
              [supportBtn("💬 Если что-то не так", "order_dupe")],
            ])
          );
        } else {
          await showResult(
            "⚠️ Заказ по этому коду уже создан и сейчас обрабатывается.",
            Markup.inlineKeyboard([
              [Markup.button.callback("📊 Проверить статус", CB.refreshStatus)],
              [supportBtn("💬 Если что-то не так", "order_dupe")],
            ])
          );
        }
        return;
      }
      console.error("[TG] Order create error:", err);
      // "Тупик" — DB/infrastructure error, user helpless
      await showResult(
        "❌ Ошибка при создании заказа. Попробуйте ещё раз через минуту.\n\nЕсли ошибка повторяется:",
        { parse_mode: "HTML", ...withSupportKb() }
      );
      return;
    }

    pendingLink.delete(ctx.from.id);
    clearFailCounts(ctx.from.id);

    if (duplicateSubmission) {
      // Same pass on an already-queued order — confirm to the user, but do NOT
      // re-send the admin card (root cause of «двойные карточки»). supportBtn
      // без ctx: юзер получил ✅ и НЕ застрял — show-time hurdle «Дублирующийся
      // заказ» был ложной тревогой (штатный сценарий one-tap сайта + дослать
      // тот же пасс в боте). Реальный SOS по тапу кнопки остаётся.
      await showResult(
        "✅ Этот геймпасс уже принят — заказ в обработке, выкупим, как только дойдёт очередь (сейчас у Roblox задержки — до нескольких суток).",
        Markup.inlineKeyboard([
          [Markup.button.callback("📊 Проверить статус", CB.refreshStatus)],
          [supportBtn("💬 Если что-то не так", "order_dupe")],
        ])
      );
      return;
    }

    if (validatedCreator) {
      try { await db.user.update({ where: { tgId: String(ctx.from.id) }, data: { robloxUsername: validatedCreator } }); } catch {}
    }

    // Аудит: что именно прислал покупатель и кому принадлежит этот пасс по
    // данным Roblox. Робуксы уходят создателю пасса, поэтому адрес назначения
    // выбирается присланным геймпассом, а не словами — это и есть та запись,
    // которой не хватило в споре 28.08 по `CEALJKV`.
    void auditGamepassSubmitted(db as unknown as OrderAuditClient, {
      gamepassId: String(passId),
      via: "link",
      wbCode: state.wbCode,
      creatorName: validatedCreator,
      price: validatedPrice,
    });

    const creatorLine = validatedCreator ? `👤 Создатель: ${escapeHtml(validatedCreator)}\n` : "";
    const priceLine = validatedPrice != null ? `💰 Цена: ${validatedPrice} R$\n` : "";
    void reactTo(bot.telegram as never, ctx.chat?.id, clientMsgId, "🔥");
    // Заказ заморожен: пасс принят, но «просто ждите выкуп» обещать нельзя.
    const heldNow = isOrderHeld(order) ? (order.heldReason ?? "заморожен") : null;
    if (heldNow) await showResult(escapeHtml(heldOrderBuyerText(heldNow, state.wbCode)), {
      parse_mode: "HTML",
      ...Markup.inlineKeyboard([[Markup.button.callback("📊 Проверить статус", CB.refreshStatus)]]),
    });
    else await showResult(
      `🎉 Ваш геймпасс принят!\n` +
      creatorLine +
      priceLine +
      `\n📋 <b>Что будет дальше:</b>\n` +
      `1. Выкупим ваш геймпасс\n` +
      `2. Пришлём уведомление сюда ✅\n` +
      `3. Робуксы попадут в Pending у Roblox — с этого момента с нашей стороны всё, на баланс их переводит сам Roblox\n\n` +
      `⚠️ Обязательно проверьте, что <b>Managed pricing</b> отключён (Sales → переключатель OFF). Если он включён — Roblox изменит цену и мы <b>не сможем</b> выкупить геймпасс, пока вы не исправите. Подробности — шаг 7 инструкции.\n\n` +
      `Ничего делать не нужно — просто ждите сообщение 👌` +
      BUYOUT_ETA_NOTE +
      `\n\nКод ВБ: <code>${state.wbCode}</code> · Статус и бонусы — в меню 👇`,
      {
        parse_mode: "HTML",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("📊 Проверить статус", CB.refreshStatus)],
          [Markup.button.callback("👤 Открыть моё меню", CB.buyerMenu)],
        ]),
      }
    );

    // Soft subscription prompt — order is already saved, never blocks
    if (process.env.TG_CHANNEL_ID) {
      try {
        const subbed = await checkSubscription(bot, ctx.from.id);
        if (!subbed) {
          await ctx.reply(
            `⭐ Кстати — подпишитесь на наш канал, чтобы не пропустить акции и бонусы 👇`,
            {
              parse_mode: "HTML",
              link_preview_options: { is_disabled: true },
              ...Markup.inlineKeyboard([[
                Markup.button.url("🔔 Подписаться", "https://t.me/Roblox_Bank_Tg")
              ]]),
            }
          );
        }
      } catch { /* non-fatal */ }
    }

    // Notify all Telegram admins (non-fatal — errors don't affect user)
    try {
      const fullOrder = await db.wbOrder.findUnique({
        where: { id: order.id },
        include: { user: true }
      });
      if (fullOrder) {
        const { text: cardText, buildReplyMarkup } = await renderOrderCard(fullOrder, validatedCreator ?? undefined, gamepassInfo.isAgeRestricted, replacedGamepassUrl ?? undefined, opts.viaManualLink);
        for (const t of await adminTargets((fullOrder as { isDirectOrder?: boolean }).isDirectOrder ? "direct" : "buyout", { loud: true })) {
          try {
            await bot.telegram.sendMessage(t.chatId, cardText, {
              ...t.extra,
              parse_mode: "HTML",
              reply_markup: groupSafeMarkup(buildReplyMarkup(t.chatId), t) as never,
              link_preview_options: { is_disabled: true },
            });
          } catch { }
        }
      }
    } catch (err) {
      console.error("[TG] Admin notify error:", err);
    }
}

/**
 * Universal renderer for the admin order card.
 * Returns text and reply_markup ready for ctx.reply or edit.
 */
async function renderOrderCard(order: any, creatorName?: string, isAgeRestricted?: boolean, replacedGamepassUrl?: string, viaManualLink?: boolean) {
  const passPrice = Math.ceil(order.amount / 0.7);
  const statusLabels: any = {
    AWAITING_GAMEPASS: "⌛ Ожидаем геймпасс",
    PENDING: "⏳ В обработке",
    IN_PROGRESS: "🔧 В работе",
    COMPLETED: "✅ Выполнен",
    REJECTED: "❌ Отклонён",
  };

  // User profile link — prefer @username (clickable) over display name.
  // See HANDOFF item 4: @SunriseSword/@username should win over ":D misak¡ti".
  let userLabel = "Неизвестен";
  if (order.user) {
    userLabel = formatUserHandleHtml(order.user);
    if (order.user.tgId) {
      userLabel += ` (ID: ${order.user.tgId})`;
    }
  }

  const reasonLine = order.status === "REJECTED" && order.rejectionReason
    ? `\n💬 Причина: <i>${order.rejectionReason}</i>`
    : "";

  const platformEmojis: Record<string, string> = { TG: "📱", VK: "📘", WEB: "🌐" };
  const platformEmoji = platformEmojis[order.platform] || "📦";

  // Одной волной: код, набор частей и признак «пасс создан по ключу». Каждый
  // заход в базу стоит ~200 мс с прод-хоста, а зависимостей между этими тремя
  // нет — последовательные await превратили бы карточку в полсекунды ожидания.
  const [wbCode, splitRows, autoCreated] = await Promise.all([
    db.wbCode.findUnique({ where: { code: order.wbCode } }),
    db.wbOrderGamepass.findMany({
      where: { orderId: order.id },
      orderBy: { position: "asc" },
      select: { gamepassId: true, amount: true },
    }).catch(() => []),
    // Признак берём из СОБЫТИЙ заказа, а не со слов клиента: маркер 🔑 говорит,
    // что цену и «в продаже» выставили мы, и отвечаем за них тоже мы.
    db.orderEvent.count({
      where: { orderId: order.id, type: ORDER_AUDIT_TYPE.GAMEPASS_AUTOCREATED },
    }).catch(() => 0),
  ]);
  const bonus = wbCode && order.amount > wbCode.denomination ? order.amount - wbCode.denomination : 0;
  const bonusLine = bonus > 0 ? `🎁 Использован бонус: <b>${bonus} R$</b>\n` : "";
  const reviewLine = wbCode?.reviewBonusClaimed ? `🌟 Отзыв: <b>Оставлен (+100 R$)</b>\n` : `🌟 Отзыв: <b>Нет</b>\n`;

  // Метка лояльности — общий счёт (`countPreviousOrders`): текущий заказ не
  // считает сам себя, а брошенная касса и незакрытая корзина не считаются
  // заказами вовсе. До 07.09.2026 здесь стоял свой фильтр, и неоплаченный
  // заказ с сайта делал первого покупателя «повторным» (случай `JS6NQB9`).
  const prev = await countPreviousOrders(db as any, { userId: order.userId, excludeOrderId: order.id });
  const loyaltyLine =
    prev >= 5 ? `👑 <b>VIP КЛИЕНТ (${prev} заказов)</b>\n` :
      prev >= 1 ? `🔄 <b>ПОВТОРНЫЙ КЛИЕНТ</b>\n` :
        "";

  const directTag = order.isDirectOrder ? `🔷 <b>ПРЯМОЙ ЗАКАЗ</b>\n` : ``;

  const gpCreatorLine    = creatorName      ? `🎮 Создатель ГП: <b>${escapeHtml(creatorName)}</b>\n`  : "";
  const ageRestrictLine  = isAgeRestricted  ? `🔞 <b>Игра 18+ — выкуп вручную</b>\n`      : "";

  // Marker: the customer picked this gamepass in the website nick-search.
  // selectedGamepassId is only ever written by /api/wb-code/select-gamepass, so
  // its presence (matching the finalized pass) means "came from site one-tap".
  const pickedOnSite =
    !!wbCode?.selectedGamepassId &&
    (order.gamepassUrl ?? "").includes(String(wbCode.selectedGamepassId));
  const webOneTapLine = pickedOnSite ? `🌐 <b>ONE-TAP С САЙТА</b>\n` : "";

  // Поиск по нику пасс не увидел, покупатель прислал ссылку сам — почти всегда
  // это скрытый плейс. Заказ штатный, но менеджеру стоит глянуть глазами.
  const manualLinkLine = viaManualLink
    ? `🔗 <b>ССЫЛКА ВРУЧНУЮ</b> — поиск по нику не нашёл геймпасс\n`
    : "";

  // The user swapped the pass on an already-queued order — not a new order.
  const replacedLine = replacedGamepassUrl
    ? (() => {
        const m = replacedGamepassUrl.match(/game-pass(?:es)?\/(\d+)/);
        return `🔁 <b>ЗАМЕНА ГЕЙМПАССА</b>${m ? ` (было: <code>${m[1]}</code>)` : ""}\n`;
      })()
    : "";

  const viaKeyLine = autoCreated > 0
    ? `🔑 <b>ПАСС СОЗДАН ПО API-КЛЮЧУ</b> — цену и «в продаже» выставили мы\n`
    : "";
  // Разбивка: у каждой части свой номинал, и покупать их надо с РАЗНЫХ доноров —
  // повтор одного пасса с того же аккаунта Roblox вернёт AlreadyOwned.
  const splitLines: string[] = splitRows.length > 1
    ? [
        `🧩 <b>РАЗБИВКА: ${splitRows.length} ${splitRows.length < 5 ? "части" : "частей"}</b> — каждую покупать с ОТДЕЛЬНОГО донора`,
        ...splitRows.map((part: { gamepassId: string; amount: number }, index: number) =>
          `   ${index + 1}. <code>${part.gamepassId}</code> · ${part.amount} R$ · пасс ${Math.ceil(part.amount / 0.7)} R$`),
      ]
    : [];

  // Единый язык уведомлений админам (`bots/shared/notify-format.ts`): та же
  // шапка и тот же ключ заказа, что у карточки из `sendAdminOrderCard` и у
  // сообщений DBS. Ключ заказа стоит первой строкой, поэтому сообщения об
  // одном заказе узнаются глазом даже без ветки.
  const waitingBuyout = order.status === "PENDING" || order.status === "IN_PROGRESS";
  const text = formatAdminNotice({
    marker: isAgeRestricted ? "urgent"
      : order.status === "COMPLETED" ? "done"
      : order.status === "REJECTED" ? "cancelled"
      : waitingBuyout ? "action"
      : "waiting",
    zone: order.orderSource === "WB_DBS" ? "DBS" : order.isDirectOrder ? "ПРЯМОЙ" : "WB",
    title: replacedGamepassUrl ? "заменён геймпасс"
      : waitingBuyout ? "заказ ждёт выкупа"
      : `заказ · ${String(statusLabels[order.status] || order.status).toLowerCase()}`,
    lines: [
      orderRef({ code: order.wbCode, denomination: order.amount }, [
        splitRows.length > 1 ? `${splitRows.length} пасса на ${passPrice} R$ суммарно` : `геймпасс ${passPrice} R$`,
      ]),
      order.heldAt ? `❄️ <b>ЗАМОРОЖЕН</b> — ${escapeHtml(order.heldReason ?? "причина не указана")} · выкуп только после разморозки` : null,
      replacedLine.trim() || null,
      viaKeyLine.trim() || null,
      webOneTapLine.trim() || null,
      manualLinkLine.trim() || null,
      directTag.trim() || null,
      loyaltyLine.trim() || null,
      ageRestrictLine.trim() || null,
      // 17.11.2026 (владелец: «повторяющаяся из раза в раз инфа»): источник и
      // юзер — одной строкой, время оформления ушло (возраст его заменяет),
      // статус — только если заголовок его не говорит.
      [`${platformEmoji} ${wbOrderSourceLabel(order.platform, order.orderSource)}`, userLabel,
        order.createdAt ? `⏳ ${formatOrderAge(order.createdAt)}` : null].filter(Boolean).join(" · "),
      gpCreatorLine.trim() || null,
      bonusLine.trim() || null,
      order.isDirectOrder ? null : (reviewLine.trim() || null),
      waitingBuyout && !reasonLine ? null : `📊 Статус: <b>${statusLabels[order.status] || order.status}</b>${reasonLine}`,
      ...splitLines,
      order.gamepassUrl ? `🔗 <a href="${order.gamepassUrl}">Открыть Gamepass</a>` : null,
    ],
    next: isAgeRestricted ? "игра 18+ — выкупать только вручную"
      : waitingBuyout
        ? (splitRows.length > 1
            ? "выкупить части с разных доноров (карточка заказа ведёт по одной) и нажать «ВЫКУПЛЕНО»"
            : "купить геймпасс в доноре и нажать «ВЫКУПЛЕНО»")
      : null,
  });

  // Action buttons for PENDING and IN_PROGRESS orders, plus a one-tap deep-link
  // into the TWA Orders screen prefocused on this order (?q=<код> — TWA ищет
  // и по коду ВБ). Mirrors sendAdminOrderCard so every admin card —
  // new-order notify, search result, status refresh — leads back into the app.
  // U1: ссылка запуска TWA подписывается персонально под получателя карточки,
  // поэтому markup строится функцией, а не константой.
  const buildReplyMarkup = (viewerId: string | number) =>
    (order.status === "PENDING" || order.status === "IN_PROGRESS") ? {
      inline_keyboard: [
        [
          { text: "✅ ВЫКУПЛЕНО", callback_data: CB.adminOk(order.id) },
          { text: "❌ ОШИБКА", callback_data: `admin_reject_init:${order.id}` }
        ],
        [
          { text: "📋 Скрипт выкупа", callback_data: CB.purchaseScript(order.id) },
          { text: "📊 Дашборд", web_app: { url: twaLaunchUrl(viewerId, { q: order.wbCode }) } },
        ]
      ]
    } : undefined;

  return { text, buildReplyMarkup };
}

// ─────────────────────────────────────────────────────────────────────────────
// Б1: код гейта открывает заказ на любой площадке
// ─────────────────────────────────────────────────────────────────────────────

/** Как подписать предъявителя в сообщении владельцу и в алерте админам. */
function tgClaimantLabel(ctx: any, tgId: string): string {
  if (ctx.from?.username) return `@${ctx.from.username}`;
  const name = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ");
  return name || `tg:${tgId}`;
}

/** Спросить владельца кода там, где он есть: у себя в TG или в VK. */
async function askCodeOwner(
  owner: CodeOwner,
  code: string,
  claimantUserId: string,
  claimantLabel: string,
): Promise<void> {
  const text = xlinkOwnerAskText(code, escapeHtml(claimantLabel), "TG");
  const payload = buildXlinkPayload(code, claimantUserId);
  if (owner.tgId) {
    await tgSend(owner.tgId, text, {
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: [[{ text: "✅ Да, это я", callback_data: payload }]] },
    });
    return;
  }
  if (owner.vkId) {
    await vkSend(owner.vkId, stripHtml(text), {
      keyboard: JSON.stringify({
        inline: true,
        buttons: [[{ action: { type: "text", label: "✅ Да, это я", payload: JSON.stringify({ command: payload }) }, color: "positive" }]],
      }),
    });
  }
}

/**
 * Код предъявлен в Telegram, а числится за другим профилем.
 *
 * `"proceed"` — дальше обычным путём: код свободен, код уже этого человека либо
 * площадки только что связаны. `"handled"` — человеку ответили и ждать больше
 * нечего (спросили владельца или это настоящий второй аккаунт).
 */
/**
 * Код, на котором человек упёрся в «активирован другим» (20.11.2026). Кнопка
 * «Оспорить»/«Это мой заказ» несёт только этап, а не код, — и обращение
 * цеплялось к ПОСЛЕДНЕМУ заказу самого человека: админам приходил его старый
 * выкупленный заказ с «с нашей стороны всё» вместо спорного кода.
 */
const claimedCodeHint = new Map<number, { wbCode: string; denomination?: number; at: number }>();
const CLAIMED_HINT_TTL_MS = 6 * 60 * 60 * 1000;

function rememberClaimedCode(ctx: any, code: string, denomination: number | null): void {
  const now = Date.now();
  for (const [k, v] of claimedCodeHint) if (now - v.at > CLAIMED_HINT_TTL_MS) claimedCodeHint.delete(k);
  if (ctx?.from?.id) claimedCodeHint.set(ctx.from.id, { wbCode: code, denomination: denomination ?? undefined, at: now });
}

function claimedCodeFor(ctx: any): { wbCode: string; denomination?: number } | null {
  const hit = ctx?.from?.id ? claimedCodeHint.get(ctx.from.id) : undefined;
  return hit && Date.now() - hit.at <= CLAIMED_HINT_TTL_MS ? hit : null;
}

async function settleForeignCodeClaim(
  ctx: any,
  tgId: string,
  code: string,
  denomination: number | null,
): Promise<"proceed" | "handled"> {
  const claimant = await db.user.findUnique({
    where: { tgId },
    select: { id: true, name: true },
  });
  const verdict = await resolveCodeClaim(db as any, {
    code,
    claimantUserId: claimant?.id ?? null,
    provider: "TG",
  });
  if (verdict.kind === "free" || verdict.kind === "mine") return "proceed";
  rememberClaimedCode(ctx, code, denomination);

  const claimantLabel = tgClaimantLabel(ctx, tgId);
  const notifyAdmins = (kind: "linked" | "asked" | "conflict", reason?: ConflictReason) =>
    // Красный по одному коду — не чаще раза в час: тупик человек жмёт повторно.
    // 15.11.2026: «перешёл на вторую площадку» и «просят открыть» админам не шлём —
    // делать нечего, решает владелец кода. Остался только второй аккаунт.
    (kind !== "conflict" || !allowConflictAlert(code)) ? Promise.resolve([]) : adminTargets(kind === "conflict" ? "action" : "feed", { loud: kind === "conflict" }).then((targets) => Promise.allSettled(targets.map((t) => tgSend(t.chatId, xlinkAdminNotice({
      kind, code, denomination, ownerLabel: escapeHtml(verdict.ownerLabel),
      claimantLabel: escapeHtml(claimantLabel), platform: "TG", reason,
    }), t.extra)))).catch(() => undefined);

  if (verdict.kind === "conflict") {
    // 🔗 Второй аккаунт на той же площадке (17.11.2026): склеить профили нельзя,
    // но подключить этот аккаунт к заказу — можно, если человек подтвердит.
    // Красный алерт админам больше не нужен: владелец сам получит уведомление
    // с кнопкой «Убрать».
    if (await offerInBot(ctx, code).catch((error) => {
      console.warn("[TG] контакты заказа:", error?.message ?? error);
      return false;
    })) return "handled";
    await ctx.reply(xlinkConflictText(), {
      parse_mode: "HTML",
      ...withSupportKb("💬 Оспорить — написать нам", "code_claimed", ctx),
    });
    void notifyAdmins("conflict", verdict.reason);
    return "handled";
  }

  if (verdict.kind === "ask_owner") {
    // Владельцу нужно на что нажимать, поэтому предъявитель должен
    // существовать в базе до вопроса — иначе подтверждать будет некого.
    const claimantUser = claimant ?? await db.user.create({
      data: {
        tgId,
        name: [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ") || null,
        username: ctx.from?.username ?? null,
      },
    });
    await askCodeOwner(verdict.owner, code, claimantUser.id, claimantLabel).catch((error) =>
      console.warn("[TG] xlink: владельцу не ушло:", error?.message ?? error));
    await ctx.reply(xlinkWaitingText(), { parse_mode: "HTML", ...withSupportKb("💬 Это мой заказ", "code_claimed", ctx) });
    void notifyAdmins("asked");
    return "handled";
  }

  // link_now: спросить некого — владельцу физически нельзя написать.
  try {
    await linkClaimantToCodeOwner(db as any, {
      ownerUserId: verdict.owner.id,
      provider: "TG",
      subject: tgId,
      name: [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ") || null,
      method: "gate-code-bearer",
    });
  } catch (error) {
    console.error("[TG] xlink: слияние не прошло:", (error as Error)?.message ?? error);
    await ctx.reply(xlinkConflictText(), {
      parse_mode: "HTML",
      ...withSupportKb("💬 Оспорить — написать нам", "code_claimed", ctx),
    });
    void notifyAdmins("conflict", "claimant_has_own_orders");
    return "handled";
  }
  if (ctx.from?.username) {
    await db.user.updateMany({ where: { tgId }, data: { username: ctx.from.username } }).catch(() => {});
  }
  await ctx.reply(xlinkLinkedText(code, verdict.owner.vkId ? "VK" : null), { parse_mode: "HTML" });
  void notifyAdmins("linked");
  return "proceed";
}

/** Admin search logic by ID or WB Code */
async function handleAdminSearch(ctx: any, query: string) {
  const q = query.trim().toUpperCase();
  const lowerQ = query.trim().toLowerCase();

  if (lowerQ.length < 4) {
    return ctx.reply("🔎 Введите не менее 4 символов для поиска.");
  }

  // Try search by order ID (full or short suffix)
  let order = await db.wbOrder.findFirst({
    where: {
      OR: [
        { id: lowerQ },
        { id: { endsWith: lowerQ } }
      ]
    },
    include: { user: true },
    orderBy: { createdAt: "desc" }
  });

  // Try search by WB code
  if (!order) {
    const wbCode = await db.wbCode.findUnique({ where: { code: q } });
    if (wbCode) {
      order = await db.wbOrder.findFirst({
        where: { wbCode: wbCode.code },
        include: { user: true },
        orderBy: { createdAt: "desc" }
      });
      if (!order) {
        return ctx.reply(`🔑 Код <b>${wbCode.code}</b> (${wbCode.denomination} R$) найден, но пока не привязан к заказу.`, { parse_mode: "HTML" });
      }
    }
  }

  const digits = query.replace(/\D/g, "");

  /* Код доставки WB. Поиск по нему уже был написан — но лежал в покупательской
     ветке (`handleWbDeliveryCodeEntry`), а у админа любой текст уходит сюда, и
     единственный ключ, который у оператора реально на руках после разбора в
     чате WB, не находил ничего (разбор 48BMVPF, 11.09.2026). Оракула здесь нет:
     ветка admin-only. */
  if (!order && /^\d{5,6}$/.test(digits)) {
    const match = await findDbsOrderByDeliveryCode(db as any, digits).catch(() => null);
    if (match?.activationCode) {
      order = await db.wbOrder.findFirst({
        where: { wbCode: match.activationCode },
        include: { user: true },
        orderBy: { createdAt: "desc" },
      });
      if (!order) {
        return ctx.reply(
          `📦 Код доставки <code>${digits}</code> → заказ WB <b>${match.wbOrderId}</b>, гейт <b>${match.activationCode}</b>.\n` +
          `Заказа на выкуп ещё нет: покупатель код не активировал.`,
          { parse_mode: "HTML" },
        );
      }
    }
  }

  /* Номер заказа Wildberries. У `WbOrder` его нет — связь только через код
     гейта (`WbMarketplaceOrder.wbOrderId → wbCode → WbOrder.wbCode`). Тот же
     разворот, что в TWA (`gateCodesForWbOrderNumber`); бот не видит `src/`,
     поэтому запрос повторён здесь. */
  if (!order && digits.length >= 5) {
    const rows = await db.wbMarketplaceOrder.findMany({
      where: { wbOrderId: { contains: digits } },
      select: { wbOrderId: true, wbCode: { select: { code: true } } },
      orderBy: { firstSeenAt: "desc" },
      take: 5,
    }).catch(() => []);
    const codes = rows.map((row: any) => row.wbCode?.code).filter(Boolean);
    if (codes.length) {
      order = await db.wbOrder.findFirst({
        where: { wbCode: { in: codes } },
        include: { user: true },
        orderBy: { createdAt: "desc" },
      });
      if (!order) {
        return ctx.reply(
          `📦 Заказ WB <b>${rows[0].wbOrderId}</b> → гейт <b>${codes[0]}</b>.\n` +
          `Заказа на выкуп ещё нет: покупатель код не активировал.`,
          { parse_mode: "HTML" },
        );
      }
    }
  }

  /* Покупатель. «Написать человеку лично» — самая частая причина, по которой
     оператор вообще сюда идёт, а искать людей бот не умел вовсе. */
  if (!order) {
    const clean = query.trim().replace(/^@/, "");
    const buyerWhere: any[] = [
      { user: { username: { equals: clean, mode: "insensitive" } } },
      { user: { name: { contains: clean, mode: "insensitive" } } },
      { robloxUsername: { equals: clean, mode: "insensitive" } },
    ];
    if (digits.length >= 5) {
      buyerWhere.push({ user: { tgId: digits } }, { user: { vkId: digits } });
    }
    order = await db.wbOrder.findFirst({
      where: { OR: buyerWhere },
      include: { user: true },
      orderBy: { createdAt: "desc" },
    }).catch(() => null);
  }

  if (order) {
    const { text, buildReplyMarkup } = await renderOrderCard(order);
    return ctx.reply(text, {
      parse_mode: "HTML",
      reply_markup: buildReplyMarkup(ctx.from?.id ?? ""),
      link_preview_options: { is_disabled: true },
    });
  }

  return ctx.reply(
    "🔎 Ничего не найдено.\n\nИщу по: ID заказа (последние 6-8 символов), коду гейта, " +
    "коду доставки WB (5-6 цифр), номеру заказа WB, нику Roblox, @username, имени, TG/VK id.",
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// WB code direct text entry — user typed the code manually (e.g. after getting
// stuck due to a prior error or losing the deep link)
// ─────────────────────────────────────────────────────────────────────────────

/** Покупатель прислал в бота код доставки Wildberries вместо нашего кода.
 *
 * Внутри трёхчасового окна (решение владельца О5) заказ привязывается сам и
 * человек сразу видит свой статус. За пределами окна бот **не привязывает**:
 * зовёт оператора и отвечает ровно тем же текстом, что и при промахе, — иначе
 * по разнице ответов можно перебирать пятизначный код.
 *
 * Возвращает `true`, если сообщение обработано. */
type DeliveryCodeCtx = {
  reply: (text: string, extra?: Record<string, unknown>) => Promise<unknown>;
  from?: { username?: string; first_name?: string; last_name?: string };
};

async function handleWbDeliveryCodeEntry(ctx: DeliveryCodeCtx, tgId: string, code: string): Promise<boolean> {
  if (!allowDeliveryCodeAttempt(`tg:${tgId}`)) return false;
  const match = await findDbsOrderByDeliveryCode(db, code);

  // Один и тот же ответ при промахе и при «нашли, но окно закрыто».
  const askSupport = async () => {
    await ctx.reply(
      "Похоже, это код доставки Wildberries, а не код для активации.\n\n" +
      // 15.11.2026: без обещания «передал менеджеру» — с первого раза админов
      // не зовём (повтор зовёт, notifyDbsUnknownDeliveryCode). Текст один на все исходы.
      "🔑 Нам нужен семизначный код — он пришёл вам в чат заказа на WB. Пришлите его сюда, и заказ откроется сразу.\n\n" +
      "Не находите код — напишите менеджеру, он поможет.",
      { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.url("💬 Написать менеджеру", SUPPORT_URL)]]) },
    );
  };

  // Ответ ОДИН на все исходы — в этом весь смысл: по разнице ответов
  // пятизначный код можно было бы перебирать. Раньше промах возвращал `false`
  // и падал в общее «нет активных заявок» — и оракул, и тупик разом.
  if (!match) {
    await askSupport();
    notifyDbsUnknownDeliveryCode(
      ctx.from?.username ? `@${ctx.from.username}` : `tg:${tgId}`,
      code,
    );
    return true;
  }
  if (match.alreadyOwned) {
    await askSupport();
    return true;
  }

  if (!match.withinAutoWindow) {
    await askSupport();
    notifyDbsBuyerFoundLate(
      await dbsRef(db, match.marketplaceOrderId, match.wbOrderId),
      ctx.from?.username ? `@${ctx.from.username}` : `tg:${tgId}`,
      Math.round((Date.now() - match.receivedAt.getTime()) / 3_600_000),
    );
    return true;
  }

  if (!match.activationCode) {
    await askSupport();
    return true;
  }

  // Внутри окна: заводим пользователя, если его ещё нет, и привязываем.
  let user = await db.user.findUnique({ where: { tgId } });
  if (!user) {
    user = await db.user.create({
      data: {
        tgId,
        name: [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ") || null,
        username: ctx.from?.username ?? null,
      },
    });
  }
  const linked = await linkWbOrderToBuyer(db, match.activationCode, user.id, `tg:${tgId}`);
  if (!linked.ok) {
    await askSupport();
    return true;
  }
  // Заказа на выкуп может ещё не быть — тогда это обычная активация гейта.
  await ctx.reply(
    `✅ Нашёл ваш заказ по коду доставки!\n\n` +
    `🔑 Ваш код активации: <code>${escapeHtml(match.activationCode)}</code>\n\n` +
    `Отправьте его мне сообщением — и я открою вашу персональную инструкцию.`,
    {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...Markup.inlineKeyboard([
        [Markup.button.url("📖 ОТКРЫТЬ ИНСТРУКЦИЮ", wbGateUrl(match.activationCode, "https://robloxbank.ru"))],
        [Markup.button.callback("📊 Мой заказ", CB.refreshStatus)],
      ]),
    },
  );
  return true;
}

async function handleWbCodeTextEntry(bot: Telegraf, ctx: any, tgId: string, text: string): Promise<void> {
  const codeInput = text.toUpperCase();

  const wbCode = await db.wbCode.findFirst({
    where: { code: { equals: codeInput, mode: "insensitive" } },
  });

  if (!wbCode) {
    await ctx.reply(
      `❌ Код <b>${codeInput}</b> не найден.\n\n` +
      `Проверьте правильность ввода или обратись в поддержку:`,
      { parse_mode: "HTML", ...withSupportKb() }
    );
    return;
  }

  // Same guard as registerStart — only block when the code was truly completed
  // (isUsed=true + userId set). CLAIMED+isUsed=false is a provisional state
  // (bot claimed it but gamepass not sent yet), which should still be allowed through.
  if (wbCode.isUsed && wbCode.userId) {
    const already = await db.user.findUnique({ where: { tgId }, select: { id: true } });
    if (!already || already.id !== wbCode.userId) {
      // Б1: вторая площадка того же человека — не тупик.
      if (await settleForeignCodeClaim(ctx, tgId, wbCode.code, wbCode.denomination) === "handled") return;
    }
    await ctx.reply("⚠️ Этот код уже был активирован ранее.", { parse_mode: "HTML", ...withSupportKb("💬 Это не мой заказ?", "code_mine", ctx) });
    return;
  }

  // Valid code — find or create user and set session
  let user = await db.user.findUnique({ where: { tgId } });
  if (!user) {
    user = await db.user.create({
      data: {
        tgId,
        name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || null,
        username: ctx.from.username ?? null,
      },
    });
  } else if (ctx.from.username && user.username !== ctx.from.username) {
    user = await db.user.update({ where: { id: user.id }, data: { username: ctx.from.username } });
  }

  // Код числится за другим профилем — Б1 решает, тупик это или вторая площадка.
  if (wbCode.status === "CLAIMED" && wbCode.userId && wbCode.userId !== user.id) {
    if (await settleForeignCodeClaim(ctx, tgId, wbCode.code, wbCode.denomination) === "handled") return;
    user = await db.user.findUnique({ where: { tgId } });
    if (!user) return;
  }

  // Bonus balance is NOT applied to WB-code orders — strictly for direct bot orders only.
  const totalAmount = wbCode.denomination;
  const passPrice = Math.ceil(totalAmount / 0.7);

  pendingLink.set(ctx.from.id, { wbCode: wbCode.code, denomination: totalAmount });
  clearFailCounts(ctx.from.id);

  // ── Provisional order: claim code + notify admins BEFORE subscription gate ──
  // Mirrors registerStart — user identity is captured even if they bail at the sub step.
  let provisionalCreated = false;
  let provisionalOrderId: string | null = null;
  try {
    await db.$transaction(async (tx: any) => {
      const existingOrder = await tx.wbOrder.findUnique({ where: { wbCode: wbCode.code } });
      if (existingOrder) return;
      await tx.wbCode.update({
        where: { code: wbCode.code },
        data: { userId: user.id, status: "CLAIMED", isUsed: false },
      });
      const created = await tx.wbOrder.create({
        data: {
          amount: totalAmount,
          gamepassUrl: null,
          status: "AWAITING_GAMEPASS",
          platform: "TG",
          userId: user.id,
          wbCode: wbCode.code,
          orderSource: await resolveWbOrderSource(tx, wbCode.code),
        },
      });
      provisionalOrderId = created.id;
      provisionalCreated = true;
    });
  } catch (err) {
    console.error("[TG] Text-entry provisional order creation failed:", err);
  }

  // «Код активирован» — хроника, в беседы с 30.11.2026 не пишется (chronicleInChat).
  if (provisionalCreated && chronicleInChat()) {
    try {
      const tgDisplay = ctx.from.username ? `@${ctx.from.username}` : escapeHtml(ctx.from.first_name || "Пользователь");
      const notifySource = await resolveWbOrderSource(db, wbCode.code);
      const notifyText = formatAdminNotice({
        marker: "waiting",
        zone: notifySource === "WB_DBS" ? "DBS" : "WB",
        title: "код активирован — ждём геймпасс",
        lines: [
          orderRef({ code: codeInput, denomination: totalAmount }, [`геймпасс ${passPrice} R$`]),
          wbDbsBadgeLine(notifySource).trim() || null,
          `📱 TG · <a href="tg://user?id=${ctx.from.id}">${tgDisplay}</a>`,
        ],
        next: "покупатель присылает ссылку на геймпасс — бот напомнит трижды",
      });

      const chatIds = [
        ...ADMIN_IDS,
        ...((process.env.TG_CHAT_ID ?? "").split(",").map((s) => s.trim()).filter((s) => s && !ADMIN_IDS.includes(s))),
      ];
      // Карточка активации — КОРЕНЬ ветки обычного WB-заказа: карточка выкупа
      // придёт ответом на неё, а не вторым отдельным делом об одном коде.
      const sent = await Promise.allSettled(
        chatIds.map((id) => tgSend(id, notifyText))
      );
      if (provisionalOrderId) {
        await recordOrderCardRoot(db, provisionalOrderId, Object.fromEntries(
          chatIds.map((id, index) => {
            const result = sent[index];
            return [id, result.status === "fulfilled" ? tgMessageId(result.value) : null];
          }),
        ));
      }
    } catch (err) {
      console.error("[TG] Text-entry admin notify error:", err);
    }
  }

  // ── Subscription gate (order already created above) ───────────────────────
  const subscribed = await checkSubscription(bot, ctx.from.id);
  if (!subscribed) {
    await sendOrderSubGate(ctx, codeInput, wbCode.denomination, wbCode.selectedGamepassId ? null : wbCode.robloxNick);
    return;
  }

  const textGuideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${codeInput}`;
  await pinOrderCodeTg(ctx, codeInput, wbCode.denomination);
  await ctx.reply(
    `✅ Код <b>${codeInput}</b> активирован!\n` +
    `💎 Номинал: <b>${wbCode.denomination} R$</b>\n\n` +
    `🔎 <b>Начнём с ника Roblox.</b> Посмотрю, что у вас уже выставлено: часто заказ собирается из готового и создавать ничего не нужно. Если нужно — покажу, что именно, и дам выбрать способ (сделать самому, прислать номер готового или <b>сделать за вас</b>).\n\n` +
    `📖 Та же проверка и инструкция со скринами — на сайте: ${textGuideUrl}\n\n` +
    `🔔 А здесь, в боте, придут <b>уведомления о заказе</b> — приняли → выкупаем → готово.`,
    {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...Markup.inlineKeyboard([
        [Markup.button.callback("🔎 Проверить мой аккаунт", CB.findGpStart)],
        [Markup.button.url("📖 Открыть инструкцию", textGuideUrl)],
      ]),
    }
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Photo messages — collect review screenshots
// ─────────────────────────────────────────────────────────────────────────────

export function registerPhoto(bot: Telegraf): void {
  bot.on("photo", async (ctx) => {
    const tgId = String(ctx.from.id);

    // 0z. ADMIN is mid «ввод реквизитов» but sent a photo instead of text.
    // Without this guard the photo falls through to the review branch and the
    // admin gets a confusing «у тебя нет выполненных заказов». Steer them to
    // the dedicated QR button (static СБП QR) or text entry.
    if (pendingPaymentDetails.has(ctx.from.id)) {
      await ctx.reply(
        "📷 Чтобы отправить покупателю QR — нажмите кнопку «Отправить QR (СБП)» на карточке заказа.\n" +
        "А реквизиты текстом просто напишите сообщением.",
        { parse_mode: "HTML" }
      );
      return;
    }

    const user = await db.user.findUnique({ where: { tgId } });
    if (!user) return;

    // 0a. Payment screenshot for direct orders — in-memory path (takes priority)
    const paymentOrderId = pendingPaymentScreenshot.get(ctx.from.id);
    if (paymentOrderId) {
      pendingPaymentScreenshot.delete(ctx.from.id);
      const fileId = ctx.message.photo.at(-1)!.file_id;
      const payOrder = await db.wbOrder.findUnique({ where: { id: paymentOrderId }, select: { amount: true } });
      await ctx.reply("✅ Скриншот получен! Менеджер проверит — обычно до 15 минут.");
      await sendAdminPaymentCard({
        orderId: paymentOrderId,
        userId: user.id as string,
        photoFileId: fileId,
        userDisplay: userDisplay(ctx.from),
        amount: payOrder?.amount,
      });
      return;
    }

    // 0b. DB recovery: bot restarted while user was in PAYMENT_PENDING state
    {
      const pendingPayOrder = await db.wbOrder.findFirst({
        where: {
          userId: user.id,
          status: "PAYMENT_PENDING",
          OR: [
            { paymentAttempts: { some: { provider: "MANUAL_TRANSFER", status: "INITIATED" } } },
            { paymentAttempts: { none: {} } },
          ],
        },
        orderBy: { createdAt: "desc" },
      });
      if (pendingPayOrder) {
        const fileId = ctx.message.photo.at(-1)!.file_id;
        await ctx.reply("✅ Скриншот получен! Менеджер проверит — обычно до 15 минут.");
        await sendAdminPaymentCard({
          orderId: pendingPayOrder.id,
          userId: user.id as string,
          photoFileId: fileId,
          userDisplay: userDisplay(ctx.from),
          amount: pendingPayOrder.amount,
        });
        return;
      }
    }

    // 0c. Скриншот как ОПИСАНИЕ проблемы (решение владельца О3): половина
    //     обращений — «не вижу геймпасс», и это картинка. Ждёт ли флоу фото
    //     явно (отзыв/оплата) — выше и ниже; здесь только открытое ожидание
    //     поддержки, и оно уступает явному ожиданию отзыва.
    //     Явное ожидание = человек сам нажал «📸 Прислать отзыв» (`explicitReviewAt`):
    //     `pendingReview` ставится и автоматически после выкупа, и из-за него
    //     скрин после «в Pending меньше суммы» уходил в отзывы (26.10.2026).
    const reviewExplicit = Date.now() - (explicitReviewAt.get(ctx.from.id) ?? 0) <= EXPLICIT_REVIEW_TTL_MS;
    {
      const intakePhoto = await readIntake(intakeDb, { tgId });
      if (intakePhoto && (!reviewExplicit || intakeNeedsScreenshot(intakePhoto.contextKey))) {
        const fileId = ctx.message.photo.at(-1)!.file_id;
        await deliverSupportIntakeTg(bot, ctx, ctx.message.caption ?? "", fileId);
        return;
      }
    }

    // 0c½. 📷 Фото без подписи на шаге ввода (ключ, ссылка, ник) — «смотрите, что
    //     у меня», а не отзыв (13.12.2026, RPYW7XB): смотрит ИИ, не вышло — менеджер.
    const textStep = textStepOfTg(ctx.from.id);
    if (textStep && !reviewExplicit && !ADMIN_IDS.includes(tgId) && (ctx.message.caption ?? "").trim().length < 3) {
      await handleTgStepScreenshot(bot, ctx as unknown as KeyStepCtx, textStep);
      return;
    }

    // 0d. 📷 Скриншот с вопросом в подписи → ИИ (27.11.2026): модель видит картинку,
    //     Pending распознаётся. Фото без подписи и подписи про отзыв/оплату — прежним путём.
    {
      const caption = (ctx.message.caption ?? "").trim();
      // 29.11.2026 (W34975Z): любая подпись (кроме отзыва/оплаты) — к ИИ, не только вопрос.
      if (!reviewExplicit && !ADMIN_IDS.includes(tgId) && caption.length >= 3 && !SCREENSHOT_OWN_FLOW_RE.test(caption)) {
        const link = await ctx.telegram.getFileLink(ctx.message.photo.at(-1)!.file_id).catch(() => null);
        const image = link ? await fetchSupportImage(String(link)) : undefined;
        const took = await tryTgAi(caption, {
          tgId: ctx.from.id,
          name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || "Покупатель",
          username: ctx.from.username ?? null,
          // На шаге ключа ИИ знает, о чём бот просил (`key-wait.ts`).
          step: textStep === "key"
            ? `${keyStepForAi(keyAsks.get(ctx.from.id))}; прислал скриншот с вопросом`
            : "прислал скриншот с вопросом",
          reply: (answer) => ctx.reply(answer, { link_preview_options: { is_disabled: true } }),
          escalate: async (problemText) => {
            await openIntake(intakeDb, { tgId }, { platform: "TG", contextKey: "ai", nudged: true });
            await deliverSupportIntakeTg(bot, ctx, problemText, ctx.message.photo.at(-1)!.file_id);
          },
        }, image).catch((err) => { console.error("[TG] ИИ по скриншоту:", err); return false; });
        if (took) return;
      }
    }

    // 1. Check in-memory state first (fastest path)
    let orderId = pendingReview.get(ctx.from.id);

    // 2. DB fallback: eligible COMPLETED order — ищем и по кодам юзера
    //    (кросс-платформенный заказ может висеть на другом User-ряду)
    if (!orderId) {
      const elig = await resolveReviewEligibility(user);

      if (elig.kind !== "eligible") {
        if (elig.kind === "already_granted") {
          await ctx.reply(reviewIneligibleMessage(elig, { html: true }), {
            parse_mode: "HTML",
            ...Markup.inlineKeyboard([[Markup.button.callback("💎 Купить напрямую", CB.startDirect)]]),
          });
        } else if (elig.kind === "active_order") {
          await ctx.reply(reviewIneligibleMessage(elig, { html: true }), { parse_mode: "HTML" });
        } else {
          await ctx.reply(
            "У вас пока нет выполненных заказов, за которые можно получить бонус.\n\n" +
            "Когда заказ будет выполнен, оставьте отзыв на Wildberries <b>с текстом и фото</b> и пришлите скриншот сюда. После проверки получите <b>+100 R$ к следующей прямой покупке</b> в боте или на robloxbank.ru — отдельно бонус не выдаётся.",
            withSupportKb()
          );
        }
        return;
      }
      orderId = elig.orderId;
    }

    // Telegram file_id of the largest photo size
    const fileId = ctx.message.photo.at(-1)!.file_id;

    // Отзыв ли это? Сразу — только если человек сам нажал «📸 Прислать отзыв».
    // Иначе спрашиваем: скрин Pending/Transactions уходил админам как отзыв и
    // приносил +100 R$ (YS3NU3X, 26.10.2026).
    if (!reviewExplicit) {
      pendingPhotoKind.set(ctx.from.id, { fileId, orderId, at: Date.now() });
      await ctx.reply(photoKindQuestionText("html"), {
        parse_mode: "HTML",
        ...Markup.inlineKeyboard([
          [Markup.button.callback(PHOTO_KIND_BUTTONS.review, PHOTO_KIND_CMD.review)],
          [Markup.button.callback(PHOTO_KIND_BUTTONS.pending, PHOTO_KIND_CMD.pending)],
        ]),
      });
      return;
    }
    await submitReviewPhotoTg(bot, ctx, user, orderId, fileId);
  });

  bot.on("document", async (ctx) => {
    await ctx.reply(
      "📸 Пожалуйста, отправьте скриншот в виде фотографии (сжатым изображением), а не файлом (документом)."
    );
  });
}

/** Фото-отзыв → карточка админам (вынесено 26.10.2026 для ответа «🎁 Отзыв на WB»). */
async function submitReviewPhotoTg(bot: Telegraf, ctx: any, user: any, orderId: string, fileId: string): Promise<void> {
    pendingReview.delete(ctx.from.id);
    explicitReviewAt.delete(ctx.from.id);

    // ✨ З7: 🙏 на скрин отзыва — сразу, до проверки.
    void reactTo(bot.telegram as never, ctx.chat?.id, ctx.message?.message_id, TG_REACTION.thanks);
    // 🎁 Сверка с WB (29.11.2026, W34975Z): отзыв принимаем по данным WB, а не по кнопке.
    await ctx.reply("🔎 Проверяю ваш отзыв на Wildberries…");
    const claim = await processReviewClaim({ orderId, userId: user.id as string }, { db, applyBonusDeltaTx });
    if (claim.buyerText) await ctx.reply(claim.buyerText);
    if (claim.bonusHtml) {
      await ctx.reply(claim.bonusHtml, { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("💰 Купить напрямую", CB.startDirect)]]) });
    }

    try {
      await sendAdminReviewCard({
        orderId,
        userId:      user.id as string,
        photoSource: fileId,
        userDisplay: userDisplay(ctx.from),
        wbLine:      claim.adminLine,
        granted:     claim.granted,
      });
    } catch (err) {
      console.error("[TG] sendAdminReviewCard failed:", err);
      // Fallback: send plain alert + photo directly to each admin
      for (const t of await adminTargets("reviews", { loud: true })) {
        try {
          await bot.telegram.sendMessage(t.chatId,
            `⚠️ <b>Ошибка доставки карточки отзыва — требуется ручная проверка</b>\n\n` +
            `👤 Юзер: ${userDisplay(ctx.from)}\n` +
            `📦 Заказ: <code>${orderId}</code>`,
            { parse_mode: "HTML", ...t.extra }
          );
          await bot.telegram.sendPhoto(t.chatId, fileId, t.extra);
        } catch {}
      }
    }
}

export function registerAdmin(bot: Telegraf): void {
  bot.command("admin", async (ctx) => {
    const tgId = String(ctx.from.id);
    if (!ADMIN_IDS.includes(tgId)) {
      return ctx.reply(`⛔ Доступ запрещен. Ваш ID: <code>${tgId}</code>`, { parse_mode: "HTML" });
    }

    await ctx.reply(
      "🛠️ <b>Панель управления</b>\n\n" +
      "🚀 Жмите «Launch Dashboard» внизу — там заказы, поиск, статистика, коды, выкуп и всё остальное.\n" +
      "Этот чат теперь работает как канал оповещений: новые заказы, оплаты, отзывы и алерты приходят сюда.",
      { parse_mode: "HTML", ...(await getAdminKeyboard(ctx.from?.id)) }
    );
  });

  bot.command("setcookie", async (ctx) => {
    const tgId = String(ctx.from.id);
    if (!ADMIN_IDS.includes(tgId)) return;

    const submitted = ctx.message.text.replace(/^\/setcookie\s*/, "").trim();
    if (!submitted) {
      await ctx.reply(
        "📋 <b>Установка cookie</b>\n\n" +
        "<code>/setcookie _|WARNING:-DO-NOT-SHARE...|_xxx</code>\n\n" +
        "Вставьте полный .ROBLOSECURITY cookie после команды.",
        { parse_mode: "HTML" },
      );
      return;
    }

    try { await ctx.deleteMessage(); } catch {}

    const fromHeader = submitted.match(/(?:^|;\s*|cookie:\s*)\.ROBLOSECURITY=([^;]+)/i)?.[1];
    const rawCookie = (fromHeader ?? submitted).replace(/^"|"$/g, "").trim();
    const browser = await getBrowserSession(rawCookie);
    if (!browser.ok || !browser.session) {
      await ctx.reply(`❌ ${browserFailureMessage(browser.reason, browser.code)}`);
      return;
    }

    await db.globalSettings.upsert({
      where: { id: "global" },
      update: { robloxCookie: rawCookie, robloxCookieUpdatedAt: new Date(), robloxAccountName: browser.session.accountName },
      create: { id: "global", usdToRub: 90, robloxCookie: rawCookie, robloxCookieUpdatedAt: new Date(), robloxAccountName: browser.session.accountName },
    });

    resetPurchaseCsrf();

    await ctx.reply(
      `✅ <b>Cookie установлен!</b>\n` +
      `👤 Аккаунт: <b>${escapeHtml(browser.session.accountName)}</b> (ID: ${browser.session.accountId})\n` +
      `💰 Баланс: <b>${browser.session.balance.toLocaleString()} R$</b>`,
      { parse_mode: "HTML" },
    );
  });

  bot.command("balance", async (ctx) => {
    const tgId = String(ctx.from.id);
    if (!ADMIN_IDS.includes(tgId)) return;

    const settings = await db.globalSettings.findUnique({ where: { id: "global" } });
    const cookie = settings?.robloxCookie;
    if (!cookie) {
      await ctx.reply("❌ Cookie не задан. Установите через /setcookie");
      return;
    }

    const browser = await getBrowserSession(cookie);
    if (!browser.ok || !browser.session) {
      await ctx.reply(`❌ ${browserFailureMessage(browser.reason, browser.code)}`);
      return;
    }

    const cookieAge = settings.robloxCookieUpdatedAt
      ? ` · Обновлён ${new Date(settings.robloxCookieUpdatedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })} МСК`
      : "";

    await ctx.reply(
      `💰 <b>Баланс Roblox</b>\n` +
      `👤 ${escapeHtml(browser.session.accountName)}${cookieAge}\n` +
      `💎 <b>${browser.session.balance.toLocaleString()} R$</b>`,
      { parse_mode: "HTML" },
    );
  });

  // ── 👁 GP-watch по вероятному нику (+3) ───────────────────────────────────
  bot.command("gpwatch", async (ctx) => {
    if (!ADMIN_IDS.includes(String(ctx.from.id))) return;
    const arg = ctx.message.text.replace(/^\/gpwatch\s*/, "").trim().toLowerCase();

    if (arg === "on" || arg === "off") {
      await db.globalSettings.upsert({
        where: { id: "global" },
        update: { gpWatchEnabled: arg === "on" },
        create: { id: "global", usdToRub: 90, gpWatchEnabled: arg === "on" },
      });
      await ctx.reply(`👁 GP-watch: <b>${arg === "on" ? "🟢 ВКЛЮЧЁН" : "🔴 ВЫКЛЮЧЕН"}</b>`, { parse_mode: "HTML" });
      return;
    }

    const modeMatch = arg.match(/^mode\s+(admin|customer|both)$/);
    if (modeMatch) {
      await db.globalSettings.upsert({
        where: { id: "global" },
        update: { gpWatchNotify: modeMatch[1] },
        create: { id: "global", usdToRub: 90, gpWatchNotify: modeMatch[1] },
      });
      const modeHuman = { admin: "только алерт менеджеру", customer: "только пинг клиенту", both: "клиенту пинг + алерт менеджеру" }[modeMatch[1]]!;
      await ctx.reply(`👁 GP-watch режим: <b>${modeMatch[1]}</b> — ${modeHuman}.`, { parse_mode: "HTML" });
      return;
    }

    const s = await db.globalSettings.findUnique({ where: { id: "global" }, select: { gpWatchEnabled: true, gpWatchNotify: true } });
    const [watching, lastChecked, notified] = await Promise.all([
      db.wbOrder.count({
        where: { status: "AWAITING_GAMEPASS", isTest: false, robloxUsername: null, probableNick: { not: null } },
      }),
      db.wbOrder.findFirst({
        where: { gpWatchLastCheckAt: { not: null } },
        orderBy: { gpWatchLastCheckAt: "desc" },
        select: { gpWatchLastCheckAt: true },
      }),
      db.wbOrder.count({
        where: { status: "AWAITING_GAMEPASS", isTest: false, gpWatchNotifiedPassId: { not: null } },
      }),
    ]);
    const lastTick = lastChecked?.gpWatchLastCheckAt
      ? new Date(lastChecked.gpWatchLastCheckAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" })
      : "ещё не было";
    await ctx.reply(
      `👁 <b>GP-watch по вероятному нику</b>\n\n` +
      `Статус: <b>${s?.gpWatchEnabled ? "🟢 ВКЛЮЧЁН" : "🔴 ВЫКЛЮЧЕН"}</b> · режим <b>${s?.gpWatchNotify ?? "both"}</b>\n` +
      `Под наблюдением: <b>${watching}</b> заказов «Ждут ссылку» с вероятным ником\n` +
      `Найден ГП, клиент оповещён, ждём ✅: <b>${notified}</b>\n` +
      `Последняя проверка: <b>${lastTick}</b> МСК\n\n` +
      `<code>/gpwatch on</code> · <code>/gpwatch off</code> · <code>/gpwatch mode admin|customer|both</code>\n` +
      `<i>Следит за геймпассом по «карандашному» нику; как найдёт — алертит менеджеру и/или просит клиента подтвердить (по режиму).</i>`,
      { parse_mode: "HTML" },
    );
  });
}

// Old admin view functions (showAdminStats, showAdminQueue, showAdminHistory,
// showAdminCodes) have been moved to admin/hub-*.ts modules.

/** Helper to perform rejection logic for both text and button callbacks */
/**
 * Закрыть карточку админа: заменить её текст принятым решением и убрать кнопки.
 *
 * Карточка со скриншотом уходит **фото ИЛИ текстом**: Telegram регулярно не
 * может забрать фото по ссылке VK CDN, и тогда `broadcastPhotoCard` отправляет
 * тот же текст с теми же кнопками (`bots/shared/admin.ts`). А
 * `editMessageCaption` работает только с медиа — на текстовом фолбэке он падал,
 * ошибку глотал `catch {}`, и карточка внешне не менялась: бонус начислен, а на
 * экране всё те же кнопки. Второе нажатие отвечало «уже начислено» и выглядело
 * как поломка (заказ FJEXSA5, 30.08.2026 — деньги ушли, экран промолчал).
 *
 * Кнопки снимаем всегда: решение принято, повторное нажатие ничего не меняет и
 * только пугает. Если правка не прошла (старое сообщение, гонка двух админов) —
 * снимаем хотя бы клавиатуру, чтобы карточка не выглядела активной.
 */
async function closeAdminCard(ctx: any, html: string): Promise<void> {
  const asPhoto = Array.isArray(ctx.callbackQuery?.message?.photo)
    && ctx.callbackQuery.message.photo.length > 0;
  const noKeyboard = { inline_keyboard: [] as unknown[] };
  try {
    if (asPhoto) {
      await ctx.editMessageCaption(html, { parse_mode: "HTML", reply_markup: noKeyboard });
    } else {
      await ctx.editMessageText(html, {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: noKeyboard,
      });
    }
  } catch (err) {
    console.warn("[admin-card] решение не удалось записать в карточку:",
      err instanceof Error ? err.message : err);
    await ctx.editMessageReplyMarkup(noKeyboard).catch(() => {});
  }
}

async function performAdminReject(bot: Telegraf, ctx: any, orderId: string, reason: string) {
  const tgId = String(ctx.from.id);
  const displayReason = reason.trim() || "не указана";

  try {
    // Atomic guard: only reject orders still in an actionable state. Mirrors
    // admin_ok — prevents rejecting a COMPLETED order from a stale card or a
    // second admin's race.
    const updated = await moveOrder(moveDb(), {
      orderId, from: null, fromAny: BUYOUT_QUEUE_STATUSES, to: "REJECTED",
      actor: tgAdminActor(ctx), reason: reason.trim() || null,
      data: { rejectionReason: reason.trim() || null, adminId: tgId },
    });

    if (updated.count === 0) {
      const current = await db.wbOrder.findUnique({
        where: { id: orderId },
        select: { status: true, wbCode: true },
      });
      await ctx.reply(
        current
          ? `⚠️ Заказ <code>${current.wbCode}</code> уже в статусе <b>${current.status}</b> — отклонение не выполнено.`
          : "❌ Заказ не найден.",
        { parse_mode: "HTML" }
      );
      return;
    }

    const order = await db.wbOrder.findUnique({
      where: { id: orderId },
      include: { user: true },
    });
    if (!order) {
      await ctx.reply("❌ Заказ не найден.");
      return;
    }

    await ctx.reply(`❌ <b>Заказ <code>${order.wbCode}</code> отклонён.</b>\nПричина: <i>${displayReason}</i>`, { parse_mode: "HTML" });

    if (order.user) {
      await notifyUserRejected(bot, order.user, order.id, displayReason, order.amount, order.wbCode);
    }
  } catch (err) {
    console.error("[TG] Reject error:", err);
    await ctx.reply("❌ Ошибка при отклонении заказа. Возможно, он был удален.");
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Callback queries — admin interactive actions
// ─────────────────────────────────────────────────────────────────────────────

export function registerCallbacks(bot: Telegraf): void {
  bot.on("callback_query", async (ctx) => {
    const cbq = ctx.callbackQuery;
    if (!("data" in cbq)) return ctx.answerCbQuery().catch(() => {});

    let data = cbq.data;
    const tgId = String(ctx.from.id);
    const adminId = tgId;
    const adminTag = ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name ?? "Админ";

    // Dismiss Telegram's loading spinner immediately — before any DB/API work.
    // Handlers that need a visible toast re-answer below (harmless duplicate).
    await ctx.answerCbQuery().catch(() => {});

    // ── Б1: владелец кода подтверждает свою вторую площадку ──────────────────
    if (data.startsWith("xlink:")) {
      const parsed = parseXlinkPayload(data);
      if (!parsed) return;
      const presser = await db.user.findUnique({ where: { tgId }, select: { id: true } });
      if (!presser) {
        await ctx.answerCbQuery("Не нашёл ваш профиль", { show_alert: true }).catch(() => {});
        return;
      }
      const result = await confirmXlink(db as any, {
        code: parsed.code,
        claimantUserId: parsed.claimantUserId,
        pressedByUserId: presser.id,
      });
      if (!result.ok) {
        await ctx.answerCbQuery(
          result.reason === "not_owner" ? "Этот код уже не за вами" : "Не получилось — напишите нам",
          { show_alert: true },
        ).catch(() => {});
        return;
      }
      await ctx.answerCbQuery("✅ Готово").catch(() => {});
      await ctx.reply(xlinkOwnerConfirmedText(parsed.code, result.claimant.tgId ? "TG" : "VK"), { parse_mode: "HTML" });
      // Предъявитель ждёт ответа на своей площадке — там и говорим.
      if (result.claimant.tgId) {
        await tgSend(result.claimant.tgId, xlinkLinkedText(parsed.code, "VK"), { parse_mode: "HTML" }).catch(() => {});
      } else if (result.claimant.vkId) {
        await vkSend(result.claimant.vkId, stripHtml(xlinkLinkedText(parsed.code, "TG"))).catch(() => {});
      }
      return;
    }

    // ── 👁 GP-watch (+3): customer answers "this gamepass is/ isn't mine" ─────
    if (data.startsWith("gpw_ok:")) {
      const orderId = data.slice("gpw_ok:".length);
      await ctx.answerCbQuery("⏳ Проверяю…").catch(() => {});
      // П2: заказ уходит в очередь — стейты «жди ссылку/ник» больше не нужны,
      // иначе следующий текст юзера падал в формат-ошибку «Напиши ник…».
      pendingLink.delete(ctx.from.id);
      pendingRobloxNick.delete(ctx.from.id);
      pendingNickEdit.delete(ctx.from.id);
      pendingDirectFlow.delete(ctx.from.id);
      linkFailCounts.delete(ctx.from.id);
      const res = await confirmGpWatch(orderId, tgActor(ctx.from.id));
      const reply =
        res.status === "ok"
          ? `✅ Отлично! Геймпасс <b>${escapeHtml(res.passName)}</b> (${res.robux} R$) принят на ник <b>${escapeHtml(res.nick)}</b>.\n\nЗаказ в очереди на выкуп — как только выкупим, сразу напишу сюда 💛`
          : res.status === "already"
          ? "✅ Этот заказ уже в работе — ничего делать не нужно."
          : res.status === "gone"
          ? "⚠️ Геймпасс сейчас не находится по этому нику. Проверьте, что он выставлен на продажу за нужную цену, и пришлите ссылку сюда."
          : res.status === "forbidden"
          ? "⚠️ Этот заказ привязан к другому аккаунту — действие отклонено."
          : "⚠️ Не получилось обработать. Пришлите ссылку на геймпасс сюда, помогу.";
      try { await ctx.editMessageReplyMarkup(undefined); } catch {}
      await ctx.reply(reply, { parse_mode: "HTML" });
      return;
    }
    if (data.startsWith("gpw_no:")) {
      const orderId = data.slice("gpw_no:".length);
      // П2: чистим стейлы и сразу взводим ввод ника — «пришли его сюда»
      // должно реально уводить текст в ник-поиск, а не в формат-ошибку.
      pendingLink.delete(ctx.from.id);
      pendingRobloxNick.delete(ctx.from.id);
      pendingNickEdit.delete(ctx.from.id);
      pendingDirectFlow.delete(ctx.from.id);
      linkFailCounts.delete(ctx.from.id);
      const declined = await declineGpWatch(orderId, tgActor(ctx.from.id));
      if (declined) {
        pendingRobloxNick.set(ctx.from.id, { wbCode: declined.wbCode, denomination: declined.amount });
      }
      await ctx.answerCbQuery("Понял, не ваш ник").catch(() => {});
      try { await ctx.editMessageReplyMarkup(undefined); } catch {}
      await ctx.reply(
        "Понял 👍 Если знаете свой точный ник Roblox — пришлите его сюда, и я найду ваш геймпасс.",
        { parse_mode: "HTML" },
      );
      return;
    }

    // ── 🔎 find_gp: user wants to search by Roblox nick (item 7) ──────────
    // ── ✏️ change_nick: re-pick nick/gamepass on an order that isn't bought yet ─
    if (data === CB.changeNick) {
      const tgIdNum = ctx.from.id;
      const user = await db.user.findUnique({
        where: { tgId: String(tgIdNum) },
        select: { id: true },
      });
      if (!user) {
        await ctx.answerCbQuery("Сессия истекла — напишите /start").catch(() => {});
        return;
      }
      const order = await db.wbOrder.findFirst({
        where: { userId: user.id, status: { in: CHANGEABLE_ORDER_STATUSES }, isDirectOrder: false },
        orderBy: { createdAt: "desc" },
      });
      if (!order) {
        await ctx.answerCbQuery("Нет заказа, который можно изменить").catch(() => {});
        return;
      }
      if (!nickChangeAllowedFor(order.status)) {
        await ctx.answerCbQuery().catch(() => {});
        await ctx.reply(nickChangeTooLateText(order.status), withSupportKb(undefined, "change_nick_late"));
        return;
      }
      const state: LinkState = { wbCode: order.wbCode, denomination: order.amount };
      changeNickWindow.open(tgIdNum, order.wbCode);
      pendingRobloxNick.set(tgIdNum, state);
      const passPrice = Math.ceil(order.amount / 0.7);
      await ctx.answerCbQuery().catch(() => {});
      await ctx.reply(
        `⚠️ <b>Внимание: меняем ник и геймпасс в заказе!</b>\n\n` +
        `Текущий геймпасс будет заменён на новый.\n` +
        `Пришли <b>новый ник Roblox</b> — найду геймпассы за <b>${passPrice} R$</b> и переоформлю заказ.\n\n` +
        `<i>Используйте это только если ошибся с ником при оформлении.</i>`,
        { parse_mode: "HTML" }
      );
      return;
    }

    // «✅ Я подписался — продолжить» — кнопка-фолбэк гейта (PLAN +5.D): если
    // chat_member не дошёл (событие потеряно) или юзер подписался раньше, чем
    // открыл чат. Re-check подписки + то же продолжение, что в chat_member.
    if (data === CB.subRecheck) {
      const subbed = await checkSubscription(bot, ctx.from.id);
      if (!subbed) {
        await ctx.answerCbQuery("Подписка ещё не видна — подпишитесь и нажмите снова", { show_alert: true }).catch(() => {});
        return;
      }
      await ctx.answerCbQuery("✅ Подписка подтверждена").catch(() => {});
      const tgIdNum = ctx.from.id;
      const subUser = await db.user.findUnique({ where: { tgId: String(tgIdNum) } });
      const pendingOrder = subUser
        ? await db.wbOrder.findFirst({
            where: { userId: subUser.id, status: "AWAITING_GAMEPASS" },
            orderBy: { createdAt: "desc" },
          })
        : null;
      const gateState = pendingLink.get(tgIdNum);
      const gateCode = gateState?.wbCode ?? pendingOrder?.wbCode;
      const gateDenom = gateState?.denomination ?? pendingOrder?.amount;
      if (!gateCode || !gateDenom) {
        await ctx.reply("✅ Подписка подтверждена! Отправьте свой код с карточки Wildberries — бот выдаст инструкцию.");
        return;
      }
      // Ник со страницы кода — сразу разбор аккаунта (11.12.2026).
      if (await runGateNickSearch(bot, ctx, gateCode, gateDenom)) return;
      const gatePassPrice = Math.ceil(gateDenom / 0.7);
      const gateNick = pendingOrder?.probableNick ?? pendingOrder?.robloxUsername ?? subUser?.robloxUsername ?? null;
      await ctx.reply(
        `✅ Код <code>${gateCode}</code> активирован 🎉\n\n` +
        `📖 Вот ваша <b>персональная инструкция</b> — заказ оформляется <b>прямо там</b>: создадите геймпасс (цена ровно <b>${gatePassPrice} R$</b>) и найдёте его по <b>своему нику Roblox</b> 🔎 — на этот аккаунт и придут робуксы.\n\n` +
        `🔔 А здесь, в боте, придут <b>уведомления о заказе</b> — приняли → выкупаем → готово.`,
        {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...Markup.inlineKeyboard([
            [Markup.button.url("📖 ОТКРЫТЬ МОЮ ИНСТРУКЦИЮ", `https://robloxbank.ru/guide?source=wb&skip=1&code=${gateCode}`)],
            ...(gateNick
              ? [[Markup.button.callback(`✅ Найти геймпассы у ${gateNick}`, CB.findGpRetry)],
                 [Markup.button.callback("🔎 Другой ник", CB.findGpStart)]]
              : [[Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)]]),
          ]),
        }
      );
      return;
    }

    // «Уже сделал/исправил — проверить» (findGpRetry): перепроверяем ник,
    // который клиент УЖЕ вводил (probableNick из раннего захвата →
    // robloxUsername заказа → сохранённый ник юзера). Раньше кнопка была
    // синонимом findGpStart и заставляла вводить ник заново (жалоба владельца
    // 2026-07-04). Если ника нигде нет — фолбэк на обычный ввод ниже.
    // ── Квест «что нашли → как сделаем» ────────────────────────────────
    // Тот же маршрут, что на сайте: результат проверки → выбор способа →
    // ветка. Состояние (план и найденные пассы) лежит в `questPlans`.
    if (data === QUEST.confirm) {
      await ctx.answerCbQuery("Оформляем…").catch(() => {});
      pendingApiKey.delete(ctx.from.id);
      await handleQuestConfirm(bot, ctx);
      return;
    }

    if (data === QUEST.fork) {
      const quest = questPlans.get(ctx.from.id);
      await ctx.answerCbQuery().catch(() => {});
      pendingApiKey.delete(ctx.from.id);
      if (!quest) {
        await ctx.reply(
          "Сначала посмотрим ваш аккаунт — пришлите ник Roblox.",
          Markup.inlineKeyboard([[Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)]]),
        );
        return;
      }
      await showQuestFork(ctx, quest);
      return;
    }

    // ── ✨ Создать сейчас сохранённым ключом ────────────────────────────
    // Ключ привязан в кабинете — покупателю не нужно ни идти в Roblox, ни
    // присылать что-либо: одно нажатие, и пассы созданы.
    if (data === QUEST.keyStored) {
      await ctx.answerCbQuery("Создаём…").catch(() => {});
      await runStoredKeyCreate(bot, ctx);
      return;
    }

    // Ключ с другого аккаунта: робуксы — на владельца ключа (11.12.2026).
    if (data === QUEST.keyOwner) {
      await ctx.answerCbQuery().catch(() => {});
      await handleKeyOwnerSwitch(bot, ctx);
      return;
    }

    if (data === QUEST.key || data === QUEST.keyRetry) {
      const quest = questPlans.get(ctx.from.id);
      await ctx.answerCbQuery().catch(() => {});
      if (!gamepassAutocreateEnabled()) {
        // Кнопки без метода быть не должно, но клавиатура живёт в чате дольше
        // флага: старое сообщение не имеет права обещать то, чего уже нет.
        await ctx.reply(
          "Этот способ сейчас недоступен — создайте геймпасс по инструкции, там всё по шагам.",
          Markup.inlineKeyboard([[Markup.button.callback("↩️ Другой способ", QUEST.fork)]]),
        );
        return;
      }
      if (!quest || targetsToCreate(quest.plan).length === 0) {
        await ctx.reply(
          "Сначала посмотрим ваш аккаунт — пришлите ник Roblox.",
          Markup.inlineKeyboard([[Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)]]),
        );
        return;
      }
      // Следующее текстовое сообщение — ключ. Ник и ссылку в этот момент не
      // ждём: `pendingRobloxNick`/`pendingLink` сняты, иначе длинная строка
      // ключа ушла бы в разбор ника («ник не похож на ник Roblox»).
      pendingRobloxNick.delete(ctx.from.id);
      pendingApiKey.set(ctx.from.id, { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick });
      await showQuest(ctx, questKeyScreen({
        targets: createTargetsFor(quest.denomination),
        wbCode: quest.wbCode,
        nick: quest.nick,
        gamesVisibility: quest.gamesVisibility,
      }));
      return;
    }

    if (data === CB.findGpStart || data === CB.findGpRetry) {
      const tgIdNum = ctx.from.id;
      const user = await db.user.findUnique({
        where: { tgId: String(tgIdNum) },
        select: { id: true, balance: true, robloxUsername: true },
      });
      if (!user) {
        await ctx.answerCbQuery("Сессия истекла — напишите /start").catch(() => {});
        return;
      }
      const working = await resolveWorkingOrder(tgIdNum, user.id);
      if (!working) {
        await ctx.answerCbQuery("Активного заказа нет").catch(() => {});
        await ctx.reply(
          "У вас сейчас нет активного заказа. Введите код WB чтобы начать.",
          { parse_mode: "HTML" }
        );
        return;
      }
      if ("choose" in working) {
        await ctx.answerCbQuery("Сначала выберите заказ").catch(() => {});
        const picker = buildOrderPicker(working.choose);
        await ctx.reply(picker.text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...picker.keyboard });
        return;
      }
      const order = working.order;
      const state: LinkState = { wbCode: order.wbCode, denomination: order.amount };

      if (data === CB.findGpRetry) {
        const recheckNick = order.probableNick ?? order.robloxUsername ?? user.robloxUsername;
        if (recheckNick) {
          pendingLink.set(tgIdNum, state);
          pendingRobloxNick.set(tgIdNum, state);
          await ctx.answerCbQuery("Проверяю…").catch(() => {});
          await handleRobloxNickInput(bot, ctx, recheckNick);
          return;
        }
      }

      pendingRobloxNick.set(tgIdNum, state);
      pendingApiKey.delete(tgIdNum);
      await ctx.answerCbQuery().catch(() => {});
      // Обещание изменилось вместе с флоу: раньше бот искал пассы РОВНО за
      // `ceil(номинал/0.7)`, теперь смотрит аккаунт целиком и складывает заказ
      // из того, что уже выставлено (то же самое делает инструкция на сайте).
      await ctx.reply(
        `🔎 Введите свой <b>ник в Roblox</b> (то, как вы заходите в игру).\n\n` +
        `Посмотрю, что у вас уже выставлено, и соберу заказ на <b>${order.amount} R$</b> из этого — создавать что-то новое нужно не всегда.\n` +
        `<i>Если под рукой есть ссылка на геймпасс — пришлите её, этого тоже достаточно.</i>`,
        { parse_mode: "HTML" }
      );
      return;
    }

    // ── 🔗 send_gp_link: поиск по нику не нашёл — принимаем ссылку ───────
    // Ставим pendingLink (не pendingRobloxNick): следующий текст пойдёт в
    // разбор геймпасса. Ник при этом всё равно принимается — обе ветки живут
    // в одном текст-хендлере, так что «передумал, вот ник» не ломается.
    if (data === CB.sendGpLink) {
      const tgIdNum = ctx.from.id;
      const user = await db.user.findUnique({
        where: { tgId: String(tgIdNum) },
        select: { id: true },
      });
      if (!user) {
        await ctx.answerCbQuery("Сессия истекла — напишите /start").catch(() => {});
        return;
      }
      const working = await resolveWorkingOrder(tgIdNum, user.id);
      if (!working) {
        await ctx.answerCbQuery("Активного заказа нет").catch(() => {});
        await ctx.reply("У вас сейчас нет активного заказа. Введите код WB чтобы начать.", { parse_mode: "HTML" });
        return;
      }
      if ("choose" in working) {
        await ctx.answerCbQuery("Сначала выберите заказ").catch(() => {});
        const picker = buildOrderPicker(working.choose);
        await ctx.reply(picker.text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...picker.keyboard });
        return;
      }
      const linkState: LinkState = { wbCode: working.order.wbCode, denomination: working.order.amount, viaManualLink: true };
      pendingRobloxNick.delete(tgIdNum);
      pendingApiKey.delete(tgIdNum);
      pendingLink.set(tgIdNum, linkState);
      // На разбитом заказе цена НЕДОСТАЮЩЕГО пасса — не цена всего заказа.
      // Спрашивать «ровно 2858 R$» у человека, которому нужен пасс на 715, —
      // прямой путь к пассу не той цены и к отказу прайс-гарда.
      const linkQuest = questPlans.get(tgIdNum);
      const linkTargets = linkQuest && linkQuest.wbCode === working.order.wbCode
        ? targetsToCreate(linkQuest.plan)
        : [];
      const linkPassPrice = linkTargets.length > 0
        ? linkTargets[0].price
        : Math.ceil(working.order.amount / 0.7);
      await ctx.answerCbQuery().catch(() => {});
      // 13.11.2026: номер (Pass ID) вместо адреса — с телефона так проще; скрин таблицы Passes.
      await ctx.replyWithPhoto(PASS_ID_IMAGE, { caption: PASS_ID_IMAGE_CAPTION })
        .catch((err) => console.warn("[TG] скрин Pass ID не ушёл:", err?.message ?? err));
      await ctx.reply(
        passIdHelpText("html", linkPassPrice, working.order.robloxUsername),
        {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...Markup.inlineKeyboard([
            [Markup.button.url("📖 ИНСТРУКЦИЯ", `https://robloxbank.ru/guide?source=wb&skip=1&code=${working.order.wbCode}`)],
            [Markup.button.callback("🔎 Лучше поиск по нику", CB.findGpStart)],
          ]),
        }
      );
      return;
    }

    // ── 🔎 find_gp_saved: auto-search by saved Roblox nick ──────────────
    if (data === CB.findGpSaved) {
      const tgIdNum = ctx.from.id;
      const user = await db.user.findUnique({
        where: { tgId: String(tgIdNum) },
        select: { id: true, robloxUsername: true },
      });
      if (!user?.robloxUsername) {
        await ctx.answerCbQuery("Ник не найден — введите вручную").catch(() => {});
        return;
      }
      const working = await resolveWorkingOrder(tgIdNum, user.id);
      if (!working) {
        await ctx.answerCbQuery("Активного заказа нет").catch(() => {});
        return;
      }
      if ("choose" in working) {
        await ctx.answerCbQuery("Сначала выберите заказ").catch(() => {});
        const picker = buildOrderPicker(working.choose);
        await ctx.reply(picker.text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...picker.keyboard });
        return;
      }
      const state: LinkState = { wbCode: working.order.wbCode, denomination: working.order.amount };
      pendingLink.set(tgIdNum, state);
      pendingRobloxNick.set(tgIdNum, state);
      await ctx.answerCbQuery("Ищу…").catch(() => {});
      await handleRobloxNickInput(bot, ctx, user.robloxUsername);
      return;
    }

    // ── 🎮 gp_pick: user picked a gamepass from the nick-search list ──────
    if (data.startsWith("gp_pick:")) {
      const passId = data.slice("gp_pick:".length);
      if (!/^\d{3,15}$/.test(passId)) {
        await ctx.answerCbQuery("Некорректный ID").catch(() => {});
        return;
      }
      const tgIdNum = ctx.from.id;
      const user = await db.user.findUnique({
        where: { tgId: String(tgIdNum) },
        select: { id: true, balance: true },
      });
      if (!user) {
        await ctx.answerCbQuery("Сессия истекла — напишите /start").catch(() => {});
        return;
      }
      // Re-derive state from the active order — pendingRobloxNick may have expired
      // if the user took >n minutes to pick. Includes PENDING/IN_PROGRESS so a
      // "change nick" re-pick on an already-placed order also resolves here.
      const working = await resolveWorkingOrder(tgIdNum, user.id);
      if (!working) {
        await ctx.answerCbQuery("Активного заказа нет").catch(() => {});
        return;
      }
      if ("choose" in working) {
        // Сессия отвалилась, а заказов несколько — угадывать нельзя: выкуп
        // ушёл бы не в тот заказ. Просим выбрать явно.
        await ctx.answerCbQuery("Сначала выберите заказ").catch(() => {});
        const picker = buildOrderPicker(working.choose);
        await ctx.reply(picker.text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...picker.keyboard });
        return;
      }
      const state: LinkState = { wbCode: working.order.wbCode, denomination: working.order.amount };
      pendingLink.set(tgIdNum, state);
      pendingRobloxNick.delete(tgIdNum);
      await ctx.answerCbQuery("Проверяю…").catch(() => {});
      // Reuse the canonical gamepass-submission pipeline so all the existing
      // validation/transaction/admin-notify logic runs untouched.
      await processGamepassSubmission(bot, ctx, state, passId);
      return;
    }

    // ── ❓ FAQ — self-service answers (hides support for first 24h) ──────
    if (data === CB.faq || data === CB_FAQ_ALL) {
      await ctx.answerCbQuery("Частые вопросы 👇").catch(() => {});
      const menu = await buildFaqMenu(tgId, data === CB_FAQ_ALL);
      await ctx.reply(menu.text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...menu.keyboard });
      return;
    }

    if (data.startsWith("fq:")) {
      const key = data.slice(3);
      const item = FAQ_ITEMS.find(i => i.key === key);
      if (!item) { await ctx.answerCbQuery("❌").catch(() => {}); return; }
      await ctx.answerCbQuery(item.label).catch(() => {});

      // when_rbx: есть свежий выкуп — вместо общего ответа карточка по заказу.
      if (key === "when_rbx" && await replyRobuxEta(ctx, tgId, { forceFull: true }).catch(() => false)) return;
      // 🧭 Ответ под заказ и кнопки следующего шага по этапу (15.11.2026).
      const { order: faqOrder, stage } = await faqOrderFor(tgId);
      const answer = personalFaqAnswer(key, faqOrder, stage, "html", "tg") ?? item.answer;

      const rows: any[][] = (item.buttons ?? []).map(row => row.map(b => Markup.button.callback(b.label, b.cb)));
      rows.push(...faqNextRows(faqOrder, stage));
      if (key === "when_rbx" || key === "how_gp") rows.push([Markup.button.url(PENDING_PAGE_BUTTON, PENDING_PAGE_URL)]);
      rows.push([Markup.button.callback("⬅️ Все вопросы", CB.faq)]);
      rows.push([supportBtn("💬 Не помогло — написать менеджеру")]);
      await ctx.reply(
        `<b>${item.label}</b>\n\n${answer}`,
        {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...Markup.inlineKeyboard(rows),
        }
      );
      return;
    }

    // ── «Робуксов нет» — самопроверка до поддержки (23.10.2026) ───────────
    // 24.10.2026: спрашиваем ЧИСЛО в Pending Robux (строка есть у всех, с
    // нулём), а «меньше номинала» принимаем только со скриншотом.
    if (data === "rbx_chk" || data === "rbx_where") {
      await ctx.answerCbQuery().catch(() => {});
      const sc = await selfCheckContextTg(tgId);
      const btn = selfCheckButtons(sc);
      const rows = [
        [Markup.button.callback(btn.enough, "rbx_pend")],
        [Markup.button.callback(btn.low, "rbx_low")],
        ...(data === "rbx_chk" ? [[Markup.button.callback(btn.notFound, "rbx_where")]] : []),
      ];
      await ctx.reply(data === "rbx_chk" ? robuxSelfCheckText("html", sc) : robuxPendingWhereText("html", sc), {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...Markup.inlineKeyboard(rows),
      });
      return;
    }
    // «Что на скриншоте?» (26.10.2026): отзыв → карточка админам, Pending → подсказка.
    if (data === PHOTO_KIND_CMD.review || data === PHOTO_KIND_CMD.pending) {
      const held = pendingPhotoKind.get(ctx.from.id);
      pendingPhotoKind.delete(ctx.from.id);
      await ctx.answerCbQuery().catch(() => {});
      if (data === PHOTO_KIND_CMD.pending) {
        await ctx.reply(pendingPhotoReplyText("html"), {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            [Markup.button.callback(ROBUX_CONFIRM.label, ROBUX_CONFIRM.command)],
            [Markup.button.callback(NO_ROBUX_BUTTON, "rbx_chk")],
          ]),
        });
        return;
      }
      if (!held || Date.now() - held.at > PHOTO_KIND_TTL_MS) {
        await ctx.reply("📸 Пришлите скриншот отзыва ещё раз — фотографией, не файлом.");
        explicitReviewAt.set(ctx.from.id, Date.now());
        return;
      }
      const photoUser = await db.user.findUnique({ where: { tgId } });
      if (!photoUser) return;
      await submitReviewPhotoTg(bot as any, ctx, photoUser, held.orderId, held.fileId);
      return;
    }

    // Опрос «пришли ли робуксы?» (рассылка 26.10.2026): считаем ответ, дальше —
    // те же ветки, что у самопроверки.
    if (data === SURVEY_CMD.got || data === SURVEY_CMD.pending || data === SURVEY_CMD.none) {
      const sc = await selfCheckContextTg(tgId);
      void recordSupportMetric(db as any, {
        type: data === SURVEY_CMD.got ? SUPPORT_METRIC_EVENT.SURVEY_GOT
          : data === SURVEY_CMD.pending ? SUPPORT_METRIC_EVENT.SURVEY_PENDING
          : SUPPORT_METRIC_EVENT.SURVEY_NONE,
        wbCode: sc.wbCode, via: "tg-bot",
      });
      if (data === SURVEY_CMD.got) {
        await ctx.answerCbQuery("Спасибо! 🙌").catch(() => {});
        await replyRobuxSurvey(ctx, tgId, "got");
        return;
      }
      data = data === SURVEY_CMD.pending ? "rbx_pend" : "rbx_low";
    }
    if (data === "rbx_pend") {
      await ctx.answerCbQuery().catch(() => {});
      await replyRobuxSurvey(ctx, tgId, "pend");
      return;
    }
    if (data === "rbx_low") {
      await ctx.answerCbQuery("Пришлите скриншот 📸").catch(() => {});
      await replyRobuxSurvey(ctx, tgId, "low");
      return;
    }

    // ── 🆘 sup: — user tapped a support button ────────────────────────────
    if (data.startsWith("sup:")) {
      const ctxKey = data.slice(4);
      // «Код активирован другим» — речь о спорном коде, а не о прошлом заказе человека.
      const claimed = ctxKey === "code_claimed" ? claimedCodeFor(ctx) : null;
      const { wbCode, denomination } = claimed ?? await supportOrderHint(ctx);

      /* Алерта здесь больше НЕТ.
         Сначала человек описывает проблему, и уже с его словами уведомление
         идёт в админку (`deliverSupportIntakeTg`). Это же отсекает мисклики:
         нажал и не написал — тревогу никто не поднимает (владелец, 18.10.2026). */
      await openIntake(intakeDb, { tgId }, {
        platform: "TG", contextKey: ctxKey, wbCode, denomination,
      });
      await ctx.answerCbQuery("Опиши проблему 👇").catch(() => {});
      await ctx.reply(intakePromptText("TG"), { parse_mode: "HTML" });
      return;
    }

    // ── 📋 ps: purchase script for manual buy in Antik console ───────────
    if (data.startsWith("ps:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const orderId = data.slice(3);
      try {
        const order = await db.wbOrder.findUnique({ where: { id: orderId } });
        if (!order) { await ctx.answerCbQuery("⚠️ Заказ не найден").catch(() => {}); return; }
        // 🤖 Скрипт — тот же ручной выкуп: у RBXRUBY — стоп, иначе бронь на 10 мин.
        const scriptBusy = await lockManualBuyBot(db, orderId, `TG ${adminId}`);
        if (scriptBusy) { await ctx.answerCbQuery("🤖 Выкупает RBXRUBY").catch(() => {}); await ctx.reply(scriptBusy); return; }

        const gpMatch = order.gamepassUrl?.match(/game-pass(?:es)?\/(\d+)/);
        if (!gpMatch) { await ctx.answerCbQuery("⚠️ Нет ссылки на геймпасс").catch(() => {}); return; }
        const gpId = gpMatch[1];

        const settings = await db.globalSettings.findUnique({ where: { id: "global" } });
        const cookie = settings?.robloxCookie;
        if (!cookie) {
          await ctx.reply("❌ Cookie не задан. Установите через /setcookie");
          await ctx.answerCbQuery("❌ Нет cookie").catch(() => {});
          return;
        }

        await ctx.answerCbQuery("⏳ Загружаю данные…").catch(() => {});
        // Cookie донора: product-info без него отдаёт публичную цену, а сверять надо ту,
        // которую Roblox выставит покупателю.
        const info = await getGamepassProductInfo(gpId, cookie);
        if (!info) {
          await ctx.reply(`❌ Не удалось получить product-info для геймпасса <code>${gpId}</code>`, { parse_mode: "HTML" });
          return;
        }

        const lines: string[] = [];
        lines.push(`📋 <b>Скрипт выкупа</b> · Заказ <code>${order.wbCode}</code>`);
        lines.push(`🎮 ${escapeHtml(info.name)} · ${info.priceInRobux} R$ · ${escapeHtml(info.creatorName)}`);

        if (!info.isForSale) {
          lines.push(`\n❌ <b>Геймпасс НЕ на продаже!</b> Выкуп невозможен.`);
          await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
          return;
        }

        if (info.hasUnsafeBuyerPrice) {
          lines.push(`\n⛔ <b>MANAGED PRICING ВКЛЮЧЁН!</b>`);
          lines.push(`Цена Roblox: <b>${info.priceInRobux} R$</b> · Цена продавца: <b>${info.userBasePriceInRobux} R$</b>`);
          lines.push(`Выкуп запрещён. Запустите заказ из TWA: там будет поиск полной замены по нику.`);
          await moveOrder(moveDb(), { orderId, from: order.status, to: "ERROR", cas: false, actor: tgAdminActor(ctx), reason: "региональная цена пасса", data: { buyoutErrorCode: "REGIONAL_PRICE" } });
          await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
          return;
        }
        // ЦЕНА-СТОП (PLAN-gp-price-guard Ш2): раньше сюда зашивалась live-цена, и
        // скрипт выкупал пасс, подорожавший после приёма ботом. Сверяем с номиналом
        // по эталону автовыкупа и зашиваем buyer-price, подтверждённую поверх
        // правильной base-price (для Roblox Plus она законно ниже номинала).
        const expected = Math.ceil(order.amount / 0.7);
        if (Math.abs(info.userBasePriceInRobux - expected) > 2) {
          lines.push(`\n⛔ <b>ЦЕНА-СТОП</b>`);
          lines.push(`Цена пасса <b>${info.userBasePriceInRobux} R$</b> ≠ ожидаемой <b>${expected} R$</b> (номинал ${order.amount}). Скрипт не выдан.`);
          await ctx.reply(lines.join("\n"), { parse_mode: "HTML" });
          return;
        }

        if (!info.buyerUserId) {
          await ctx.reply("❌ Не удалось подтвердить аккаунт донора в серверном браузере. Скрипт не выдан.");
          return;
        }
        const script = buildGamepassPurchaseScript({
          gamepassId: gpId,
          productId: info.productId,
          expectedPrice: info.priceInRobux,
          sellerId: info.creatorId,
          buyerUserId: info.buyerUserId,
        });

        lines.push(`\n1. Откройте <a href="${gamepassPageUrl(gpId)}">страницу пасса</a> в браузере донора (<b>${escapeHtml(info.buyerName ?? String(info.buyerUserId))}</b>).`);
        lines.push(`2. F12 → Console → вставьте скрипт → Enter.`);
        lines.push(`3. Откроется официальное окно Roblox — сверь аккаунт и цену, нажмите <b>Buy</b>.`);
        lines.push(`\nЕсли страница пасса отдаёт 404 (cross-game sales выключены) — откройте любую другую страницу game-pass, скрипт всё равно сработает.`);
        lines.push(`<code>${escapeHtml(script)}</code>`);

        await ctx.reply(lines.join("\n"), { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
      } catch (err) {
        console.error("[ps] error:", err);
        await ctx.reply("❌ Ошибка генерации скрипта");
      }
      return;
    }

    // ── 🛒 pb: auto-purchase gamepass via stored cookie ────────────────
    if (data.startsWith("pb:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const orderId = data.slice(3);
      try {
        const order = await db.wbOrder.findUnique({ where: { id: orderId } });
        if (!order) { await ctx.answerCbQuery("⚠️ Заказ не найден").catch(() => {}); return; }
        if (!["PENDING", "IN_PROGRESS", "ERROR"].includes(order.status)) {
          await ctx.answerCbQuery("⚠️ Заказ уже обработан").catch(() => {});
          return;
        }

        // ❄️ Тот же гард, что в TWA и в автовыкупе. Стоит до product-info, а не
        // после: замороженный заказ не должен даже ходить в Roblox.
        const hold = await assertOrderBuyable(db, orderId);
        if (hold.held) {
          await ctx.answerCbQuery("❄️ Заказ заморожен").catch(() => {});
          await ctx.reply(hold.message);
          return;
        }
        // 🤖 Заказ у RBXRUBY — донором не покупаем; иначе бронь от RBXRUBY на 10 мин.
        const rbxBusy = await lockManualBuyBot(db, orderId, `TG ${adminId}`);
        if (rbxBusy) {
          await ctx.answerCbQuery("🤖 Выкупает RBXRUBY").catch(() => {});
          await ctx.reply(rbxBusy);
          return;
        }

        const gpMatch = order.gamepassUrl?.match(/game-pass(?:es)?\/(\d+)/);
        if (!gpMatch) { await ctx.answerCbQuery("⚠️ Нет ссылки на геймпасс").catch(() => {}); return; }
        const gpId = gpMatch[1];

        const settings = await db.globalSettings.findUnique({ where: { id: "global" } });
        const cookie = settings?.robloxCookie;
        if (!cookie) {
          await ctx.reply("❌ Cookie не задан. Установите через /setcookie");
          await ctx.answerCbQuery("❌ Нет cookie").catch(() => {});
          return;
        }

        await ctx.answerCbQuery("⏳ Выкупаю…").catch(() => {});

        const info = await getGamepassProductInfo(gpId, cookie);
        if (!info) {
          await ctx.reply(`❌ Не удалось получить product-info для <code>${gpId}</code>`, { parse_mode: "HTML" });
          return;
        }

        if (!info.isForSale) {
          await ctx.reply(`❌ Геймпасс <b>${escapeHtml(info.name)}</b> не на продаже!`, { parse_mode: "HTML" });
          return;
        }

        const expected = Math.ceil(order.amount / 0.7);
        if (Math.abs(info.userBasePriceInRobux - expected) > 2) {
          await ctx.reply(
            `⛔ Базовая цена геймпасса <b>${info.userBasePriceInRobux} R$</b>, ` +
            `а для заказа нужна <b>${expected} R$</b>. Выкуп заблокирован.`,
            { parse_mode: "HTML" },
          );
          return;
        }

        if (info.hasUnsafeBuyerPrice) {
          await moveOrder(moveDb(), {
            orderId, from: order.status, to: "ERROR", cas: false,
            actor: tgAdminActor(ctx), reason: "региональная цена пасса", data: { buyoutErrorCode: "REGIONAL_PRICE" },
          });
          await ctx.reply(
            `⚠️ <b>Рег. цена ${info.priceInRobux}/${info.userBasePriceInRobux} R$</b>\n` +
            `Заказ <code>${order.wbCode}</code> перенесён в ошибку. Запустите его из TWA — там система найдёт полную замену по нику.`,
            { parse_mode: "HTML" },
          );
          return;
        }
        const priceWarning = "";

        // Ф1: покупка с контрольной проверкой владения при провале —
        // таймаут/5xx у Roblox нередко значит «куплено».
        const result = await purchaseGamepassVerified(
          info.productId,
          info.priceInRobux,
          info.creatorId,
          cookie,
          gpId,
        );

        if (result.success) {
          const currentRate = settings?.purchaseRate ?? null;
          const purchaserUsername = settings?.robloxAccountName ?? null;
          const money = buildOrderProfitSnapshot(order, settings ?? {}, result.price ?? info.priceInRobux);
          const updated = await moveOrder(moveDb(), {
            orderId, from: order.status, fromAny: [...BUYOUT_QUEUE_STATUSES, ...PROBLEM_ORDER_STATUSES], to: "COMPLETED",
            actor: tgAdminActor(ctx), reason: "автовыкуп",
            data: { buyoutErrorCode: null, adminId, purchaseRate: currentRate, purchaserUsername, completedAt: new Date(), ...(money ?? {}) },
          });

          if (updated.count > 0) {
            const user = order.userId
              ? await db.user.findUnique({ where: { id: order.userId } })
              : null;
            if (user) await notifyUserCompleted(bot, user, orderId, order.amount, order.isDirectOrder ?? false);
            await notifyAdminsRetailBuyout({
              wbCode: order.wbCode,
              gamepassId: gpId,
              chargedPrice: result.price ?? info.priceInRobux,
              donorName: purchaserUsername,
              balance: result.balance,
            });
          }

          const editedText =
            `✅ <b>Автовыкуп</b> · ${adminTag}\n` +
            `Заказ <code>${order.wbCode}</code> · ${info.priceInRobux} R$` +
            priceWarning;
          try { await ctx.editMessageText(editedText, { parse_mode: "HTML" }); } catch {};
        } else {
          const infrastructureFailure = isBrowserInfrastructureFailure(result.reason ?? result.msg);
          if (!infrastructureFailure) {
            await moveOrder(moveDb(), {
              orderId, from: order.status, fromAny: BUYOUT_QUEUE_STATUSES, to: "ERROR",
              actor: tgAdminActor(ctx), reason: "автовыкуп не прошёл",
              data: {
                buyoutErrorCode: /already.?own/i.test(result.reason ?? result.msg)
                  ? "GAMEPASS_REUSED"
                  : null,
              },
            });
          }
          const balance = await getRobuxBalance(cookie);
          const balanceLine = balance !== null ? `\n💰 Баланс: ${balance.toLocaleString()} R$` : "";
          await ctx.reply(
            `❌ <b>Ошибка автовыкупа</b>\n` +
            `Заказ <code>${order.wbCode}</code>\n` +
            `Геймпасс: ${escapeHtml(info.name)} · ${info.priceInRobux} R$${priceWarning}\n` +
            `Причина: <code>${escapeHtml(infrastructureFailure ? browserFailureMessage(result.reason ?? result.msg) : result.msg)}</code>${balanceLine}\n\n` +
            `<i>Используйте 📋 Скрипт как запасной вариант.</i>`,
            { parse_mode: "HTML" },
          );
        }
      } catch (err) {
        console.error("[pb] error:", err);
        await ctx.reply("❌ Ошибка автовыкупа. Используйте скрипт.");
      }
      return;
    }

    // ── ✅ admin_ok: order completed ──────────────────────────────────────
    if (data.startsWith("admin_ok:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const orderId = data.split(":")[1];
      try {
        // ❄️ «Выкуплено» по замороженному/спорному заказу — сначала разморозка.
        const okHold = await assertOrderBuyable(db, orderId);
        if (okHold.held) {
          await ctx.answerCbQuery("❄️ Заказ заморожен").catch(() => {});
          await ctx.reply(okHold.message);
          return;
        }
        if (await rbxrubyOpenFor(db, orderId)) {
          await ctx.answerCbQuery("🤖 Выкупает RBXRUBY").catch(() => {});
          await ctx.reply(RBXRUBY_BUSY_TEXT);
          return;
        }
        // Snapshot purchase rate at fulfillment time
        const settings = await db.globalSettings.findUnique({ where: { id: "global" } });
        const currentRate = settings?.purchaseRate ?? null;
        const moneyOrder = await db.wbOrder.findUnique({ where: { id: orderId } });
        const money = moneyOrder
          ? buildOrderProfitSnapshot(moneyOrder, settings ?? {}, Math.ceil(moneyOrder.amount / 0.7))
          : null;

        // Atomic guard: only update if the order is still in an actionable state.
        // Prevents double-notification when two admins click simultaneously.
        const updatedCount = await moveOrder(moveDb(), {
          orderId, from: moneyOrder?.status ?? null, fromAny: [...BUYOUT_QUEUE_STATUSES, ...PROBLEM_ORDER_STATUSES], to: "COMPLETED",
          actor: tgAdminActor(ctx), reason: "выкуплено вручную",
          data: { buyoutErrorCode: null, adminId, purchaseRate: currentRate, completedAt: new Date(), ...(money ?? {}) },
        });

        if (updatedCount.count === 0) {
          await ctx.answerCbQuery("⚠️ Уже обработан другим админом").catch(() => {});
          try {
            await ctx.editMessageText("✅ Выполнено (другим админом)", { parse_mode: "HTML" });
          } catch {}
          return;
        }

        const order = await db.wbOrder.findUnique({ where: { id: orderId } });
        if (!order) {
          await ctx.answerCbQuery("⚠️ Заказ не найден").catch(() => {});
          return;
        }
        const user = order.userId
          ? await db.user.findUnique({ where: { id: order.userId } })
          : null;

        const editedText = `✅ <b>Выполнено админом ${adminTag}</b>\nЗаказ <code>${order.wbCode}</code> · ${order.amount} R$`;
        try { await ctx.editMessageText(editedText, { parse_mode: "HTML" }); } catch { }

        if (user) await notifyUserCompleted(bot, user, orderId, order.amount, order.isDirectOrder ?? false);
        // Живая карточка DBS показывает весь заказ целиком — «выкуплен» должен
        // появиться и в ней, а не только в отредактированной карточке выкупа.
        await refreshDbsCardByCode(db, order.wbCode).catch(() => {});
        await ctx.answerCbQuery("✅ Выполнено").catch(() => {});
      } catch (err) {
        console.error("[admin_ok] error:", err);
        await ctx.answerCbQuery("❌ Ошибка, попробуйте ещё раз").catch(() => {});
      }
      return;
    }

    // ── ❌ admin_reject_init: safety confirmation step ─────────────────────────
    if (data.startsWith("admin_reject_init:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const orderId = data.split(":")[1];
      const rejCode = await orderCode(orderId);
      await ctx.reply(
        `⚠️ Отклонить заказ <code>${rejCode ?? "?"}</code>?\n\nЭто действие уведомит пользователя.`,
        {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([[
            Markup.button.callback("✅ Да, отклонить", `confirm_reject:${orderId}`),
            Markup.button.callback("❌ Отмена", `cancel_reject:${orderId}`),
          ]])
        }
      );
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // ── ✅ confirm_reject: confirmed → show preset reason buttons ───────────
    if (data.startsWith("confirm_reject:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const orderId = data.split(":")[1];
      const rejCode2 = await orderCode(orderId);
      try { await ctx.editMessageText(
        `📋 Выберите причину отклонения заказа <code>${rejCode2 ?? "?"}</code>:`,
        {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            [Markup.button.callback("🔕 Не на продаже",    CB.orderRejectReason(orderId, "notsale"))],
            [Markup.button.callback("💰 Неверная цена",    CB.orderRejectReason(orderId, "price"))],
            [Markup.button.callback("🔗 Ссылка не та",     CB.orderRejectReason(orderId, "badlink"))],
            [Markup.button.callback("🔒 Закрытая игра",    CB.orderRejectReason(orderId, "privgame"))],
            [Markup.button.callback("✏️ Написать причину", CB.orderRejectCustom(orderId))],
            [Markup.button.callback("🚫 Без причины",      `admin_reject_none:${orderId}`)],
          ])
        }
      ); } catch { }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // ── 📋 ord_rr: preset order rejection reason ─────────────────────────────
    if (data.startsWith("ord_rr:") && !data.startsWith("ord_rr_txt:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const parts = data.split(":");
      const orderId = parts[1];
      const key     = parts[2];
      const reasonMap: Record<string, string> = {
        notsale:  "Геймпасс не выставлен на продажу",
        price:    "Неверная цена геймпасса",
        badlink:  "Неверная ссылка на геймпасс",
        privgame: "Игра закрытая (private) — нужно сделать публичной. Подробная инструкция ниже.",
      };
      const reason = reasonMap[key] ?? key;
      pendingRejectionReason.delete(ctx.from.id);
      try {
        await performAdminReject(bot, ctx, orderId, reason);
      } finally {
        await ctx.answerCbQuery("✅ Заказ отклонён").catch(() => {});
      }
      return;
    }

    // ── ✏️ ord_rr_txt: admin wants to type a custom reason ──────────────────
    if (data.startsWith("ord_rr_txt:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const orderId = data.split(":")[1];
      pendingRejectionReason.set(ctx.from.id, orderId);
      const rejCode3 = await orderCode(orderId);
      try { await ctx.editMessageText(
        `✏️ Напишите причину отклонения заказа <code>${rejCode3 ?? "?"}</code>:`,
        { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("❌ Отмена", `cancel_reject:${orderId}`)]]) }
      ); } catch { }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // ── ❌ cancel_reject: admin cancelled rejection ──────────────────────────
    if (data.startsWith("cancel_reject:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      // Also exit free-text reason mode — otherwise the admin's next message
      // would be consumed as a rejection reason and reject the order.
      pendingRejectionReason.delete(ctx.from.id);
      try { await ctx.editMessageText("✅ Отклонение отменено."); } catch { }
      await ctx.answerCbQuery("Отменено").catch(() => {});
      return;
    }

    // ── 💎 DIRECT ORDER callbacks ─────────────────────────────────────────────

    // start_direct: user opens direct order flow — show predefined packs
    if (data === CB.startDirect || data === CB.startDirectAnyway) {
      await startDirectFlow(ctx, { force: data === CB.startDirectAnyway });
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // dp:custom: user wants to enter a custom amount
    if (data === CB.customDirect) {
      pendingDirectFlow.set(ctx.from.id, { step: "amount" });
      const customParams = await getDirectKbParams(String(ctx.from.id));
      const customPrompt = `${stepBar(1, customParams.bonus > 0 ? 5 : 4, "Своё количество")}\n\nВведите количество робуксов от ${CUSTOM_MIN} до ${CUSTOM_MAX.toLocaleString("ru-RU")}:`;
      const customKb = Markup.inlineKeyboard([
        [Markup.button.callback("◀️ К пакам", CB.startDirect), Markup.button.callback("❌ Отменить", CB.cancelDirect)],
      ]);
      try {
        await ctx.editMessageText(customPrompt, { parse_mode: "HTML", ...customKb });
      } catch {
        await ctx.reply(customPrompt, { parse_mode: "HTML", ...customKb });
      }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // dp:all / dp:back — раскрыть каталог паков / вернуться к компакту (+5.C).
    // Редактируем клавиатуру того же сообщения; фолбэк — новое сообщение.
    if (data === CB.directCatalog || data === CB.directCompact) {
      const kbParams = await getDirectKbParams(String(ctx.from.id));
      const kb = data === CB.directCatalog
        ? buildPackCatalogKb(kbParams.bonus, kbParams.rubleDiscount)
        : buildPackKb(kbParams.bonus, kbParams.rubleDiscount, kbParams.lastOrderAmount);
      try {
        await ctx.editMessageReplyMarkup(kb.reply_markup);
      } catch {
        await ctx.reply(
          `${stepBar(1, kbParams.bonus > 0 ? 5 : 4, "Выберите пак")}\n\nВыберите количество:`,
          { parse_mode: "HTML", ...kb }
        );
      }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // dp: user selects a predefined pack
    if (data.startsWith("dp:")) {
      const amt = parseInt(data.slice(3), 10);
      if (isNaN(amt) || !DIRECT_PACKS.includes(amt)) {
        await ctx.answerCbQuery("Неверный пак").catch(() => {});
        return;
      }
      // Клавиатура с паками живёт в чате вечно: тап по старому сообщению — это
      // вход в платную воронку мимо `startDirectFlow`. Рельса стоит и здесь.
      if (await corridorHoldShown(ctx)) {
        await ctx.answerCbQuery().catch(() => {});
        return;
      }
      await handleDirectPackChosen(bot, ctx, amt);
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // confirm_direct: user confirms amount+bonus → proceed to nick step
    if (data === CB.confirmDirect) {
      const flow = pendingDirectFlow.get(ctx.from.id);
      if (!flow || flow.step !== "bonus") {
        await ctx.answerCbQuery("Начните заново").catch(() => {});
        try {
          await ctx.editMessageText(
            "⏳ <b>Время подтверждения вышло.</b>\n\nНажмите кнопку — начнём заново.",
            { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("💎 Заказать напрямую", CB.startDirect)]]) }
          );
        } catch { }
        return;
      }
      // bonus stays as-is (already set by handleDirectPackChosen)
      await showNickStep(bot, ctx);
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // confirm_direct_nb: user confirms WITHOUT bonus → proceed to nick step
    if (data === CB.confirmDirectNb) {
      const flow = pendingDirectFlow.get(ctx.from.id);
      if (!flow || flow.step !== "bonus") {
        await ctx.answerCbQuery("Начните заново").catch(() => {});
        try {
          await ctx.editMessageText(
            "⏳ <b>Время подтверждения вышло.</b>\n\nНажмите кнопку — начнём заново.",
            { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("💎 Заказать напрямую", CB.startDirect)]]) }
          );
        } catch { }
        return;
      }
      // Strip bonus — recalculate
      flow.bonus = 0;
      flow.totalAmount = flow.amount!;
      flow.passPrice = Math.ceil(flow.totalAmount / 0.7);
      flow.rublePrice = directPrice(flow.amount!);
      if (flow.rubleDiscount && flow.rubleDiscount > 0) {
        flow.rublePrice = Math.max(0, flow.rublePrice - flow.rubleDiscount);
      }
      await showNickStep(bot, ctx);
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // cancel_direct: user cancelled from pack selection or bonus step
    if (data === CB.cancelDirect) {
      pendingDirectFlow.delete(ctx.from.id);
      try {
        await ctx.editMessageText(
          "Заказ отменён.",
          { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("💎 Заказать снова", CB.startDirect)]]) }
        );
      } catch { }
      await ctx.answerCbQuery("Отменено").catch(() => {});
      return;
    }

    // dir_cancel: user cancelled from nick/gamepass/summary steps
    if (data === CB.directCancel) {
      pendingDirectFlow.delete(ctx.from.id);
      try {
        await ctx.editMessageText(
          "Заказ отменён.",
          { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("💎 Заказать снова", CB.startDirect)]]) }
        );
      } catch { }
      await ctx.answerCbQuery("Отменено").catch(() => {});
      return;
    }

    // dir_back: navigate to the previous step in the direct flow
    if (data === CB.directBack) {
      const flow = pendingDirectFlow.get(ctx.from.id);
      if (!flow) {
        await ctx.answerCbQuery("Начните заново").catch(() => {});
        return;
      }
      const step = flow.step;
      if (step === "bonus") {
        await startDirectFlow(ctx);
      } else if (step === "nick" || step === "nick_input") {
        // Ф4: без экрана «Бонус» предыдущий шаг ника — выбор пака
        // (handleDirectPackChosen при bonus=0 снова прыгнул бы на ник — цикл).
        if (flow.hasBonusStep) await handleDirectPackChosen(bot, ctx, flow.amount!);
        else await startDirectFlow(ctx);
      } else if (step === "gamepass") {
        await showNickStep(bot, ctx);
      } else if (step === "summary") {
        if (flow.robloxUsername) {
          flow.step = "gamepass";
          await handleDirectNickResolved(bot, ctx, flow.robloxUsername);
        } else {
          await showNickStep(bot, ctx);
        }
      } else {
        await startDirectFlow(ctx);
      }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // dir_nick_ok: user confirms their saved nick
    if (data === CB.directNickOk) {
      const flow = pendingDirectFlow.get(ctx.from.id);
      if (!flow || !flow.robloxUsername || flow.step !== "nick") {
        await ctx.answerCbQuery("Начните заново").catch(() => {});
        return;
      }
      flow.step = "gamepass";
      await handleDirectNickResolved(bot, ctx, flow.robloxUsername);
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // dir_nick_new: user wants to enter a different nick
    if (data === CB.directNickNew) {
      const flow = pendingDirectFlow.get(ctx.from.id);
      if (!flow) { await ctx.answerCbQuery("Начните заново").catch(() => {}); return; }
      flow.step = "nick_input";
      const nickNewKb = Markup.inlineKeyboard([
        [Markup.button.callback("◀️ Назад", CB.directBack), Markup.button.callback("❌ Отменить", CB.directCancel)],
      ]);
      try {
        await ctx.editMessageText(
          `🎮 <b>Введите ник Roblox</b>\n\nНапишите его в чат:`,
          { parse_mode: "HTML", ...nickNewKb }
        );
      } catch {
        await ctx.reply(
          `🎮 <b>Введите ник Roblox</b>\n\nНапишите его в чат:`,
          { parse_mode: "HTML", ...nickNewKb }
        );
      }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // dgp: user picks a gamepass from the list
    if (data.startsWith("dgp:")) {
      const passId = data.slice(4);
      const flow = pendingDirectFlow.get(ctx.from.id);
      // Экран «чего не хватает» держит шаг `nick_input` (ждёт Pass ID текстом),
      // но и оттуда можно выбрать пасс под пересчёт.
      if (!flow || !flow.robloxUsername || (flow.step !== "gamepass" && flow.step !== "nick_input")) {
        await ctx.answerCbQuery("Начните заново").catch(() => {});
        return;
      }
      const gpDetails = await getGamepassDetails(passId);
      if (!gpDetails) {
        await ctx.answerCbQuery("Геймпасс не найден").catch(() => {});
        return;
      }
      flow.parts = undefined;
      flow.gamepassId = passId;
      flow.gamepassUrl = `https://www.roblox.com/game-pass/${passId}`;
      flow.gamepassName = gpDetails.name;
      flow.gamepassRobux = gpDetails.price;
      flow.step = "summary";
      await showSummary(ctx, flow, gpDetails.price, gpDetails.name);
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // Customer chooses one of the three automated payment paths.
    if (data.startsWith("dps:") || data.startsWith("dpb:") || data.startsWith("dpm:")) {
      const intentId = data.slice(4);
      const method: BotPaymentMethod = data.startsWith("dps:")
        ? "SITE"
        : data.startsWith("dpb:") ? "BOT_ACQUIRING" : "MANUAL_TRANSFER";
      try {
        await startTelegramBotPayment(ctx, intentId, method);
      } catch (error) {
        console.error("[TG] payment choice failed:", error);
        await replyTelegramPaymentFailure(ctx, intentId, error, false);
      }
      return;
    }

    /* dir_requote: «едем на цену моего пасса». Не отказ и не уговоры поменять
       цену — просто честный пересчёт заказа под то, что у человека уже есть. */
    if (data === CB.directRequote) {
      const flow = pendingDirectFlow.get(ctx.from.id);
      if (!flow?.requote || !flow.gamepassId) {
        await ctx.answerCbQuery("Начните заново").catch(() => {});
        return;
      }
      const q = flow.requote;
      flow.amount = q.amount;
      flow.totalAmount = q.totalAmount;
      flow.passPrice = q.passPrice;
      flow.rublePrice = q.rublePrice;
      flow.requote = undefined;
      flow.step = "summary";
      await ctx.answerCbQuery(`Пересчитал на ${q.totalAmount} R$`).catch(() => {});
      await showSummary(ctx, flow, flow.gamepassRobux ?? q.passPrice, flow.gamepassName ?? "геймпасс");
      return;
    }

    /* dir_key: «сделайте пасс за меня». Первый по порядку путь везде, где пасса
       нет или он не той цены (решение владельца 08.09.2026): один ключ — и
       геймпассы перестают быть заботой покупателя навсегда. */
    if (data === CB.directKey) {
      const flow = pendingDirectFlow.get(ctx.from.id);
      await ctx.answerCbQuery().catch(() => {});
      if (!flow?.robloxUsername || !flow.passPrice) {
        await ctx.reply("Начните заново — пришлите ник Roblox.", Markup.inlineKeyboard([
          [Markup.button.callback("◀️ Назад", CB.directBack)],
        ]));
        return;
      }
      if (!gamepassAutocreateEnabled()) {
        await ctx.reply(
          "Этот способ сейчас недоступен — создайте геймпасс по инструкции, там всё по шагам.",
          Markup.inlineKeyboard([
            [Markup.button.url("📖 Инструкция", "https://robloxbank.ru/guide?source=direct")],
            [Markup.button.callback("◀️ Назад", CB.directBack)],
          ]),
        );
        return;
      }
      await startDirectKey(ctx, flow);
      return;
    }

    /* dir_key_saved: ключ уже привязан (кабинет или прошлый заказ) — создаём
       недостающие пассы сами, без единого действия покупателя. Та же дверь,
       что «✨ Создать за меня» в квесте ВБ. */
    if (data === CB.directKeyStored) {
      const flow = pendingDirectFlow.get(ctx.from.id);
      await ctx.answerCbQuery().catch(() => {});
      if (!flow?.robloxUsername || !flow.totalAmount) {
        await ctx.reply("Начните заново — пришлите ник Roblox.", Markup.inlineKeyboard([
          [Markup.button.callback("◀️ Назад", CB.directBack)],
        ]));
        return;
      }
      const nick = flow.robloxUsername;
      const userId = gamepassAutocreateEnabled() ? await dbUserIdFor(ctx) : null;
      const stored = userId ? await loadRobloxApiKeyForUser(keyStore, userId, nick) : null;
      if (!stored) {
        // Ключ отвязали или он принадлежит другому нику — обычная ветка ключа.
        await startDirectKey(ctx, flow);
        return;
      }
      const targets = directKeyTargets(flow.totalAmount).map((t) => t.price);
      const working = await ctx.reply(questKeyWorkingText(targets), { parse_mode: "HTML" });
      const outcome = await createPassesByKey({ apiKey: stored.key, nick, targets });
      if (outcome.created.length > 0) {
        await rememberRobloxApiKey(keyStore, {
          key: stored.key,
          robloxUsername: nick,
          userId,
          orderId: null,
          result: outcome.error ? "partial" : "ok",
          createdPasses: outcome.created.length,
          scopes: outcome.keyScopes,
        }).catch(() => {});
      }
      await finishDirectKey(ctx, flow, nick, outcome, ctx.chat ? { chatId: ctx.chat.id, messageId: working.message_id } : undefined);
      return;
    }

    // dir_submit: user confirms the full intent → save to DB and choose payment
    if (data === CB.directSubmit) {
      const flow = pendingDirectFlow.get(ctx.from.id);
      if (!flow || flow.step !== "summary" || !flow.gamepassId || !flow.robloxUsername) {
        await ctx.answerCbQuery("Начните заново").catch(() => {});
        return;
      }
      // Последняя проверка — общее правило приёма (как гейт ВБ и касса сайта):
      // каждый пасс в продаже, цена части = её номиналу, набор одного владельца.
      const accepted = await acceptDirectSelection({
        totalAmount: flow.totalAmount!,
        gamepassId: flow.gamepassId,
        parts: flow.parts,
        nick: flow.robloxUsername,
      });
      if (!accepted.ok) {
        await ctx.answerCbQuery("Геймпасс изменился").catch(() => {});
        await ctx.reply(`⚠️ ${escapeHtml(accepted.message)}`, {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            [Markup.button.callback("🔄 Проверить заново", CB.directBack)],
            [Markup.button.callback("❌ Отменить", CB.directCancel)],
          ]),
        });
        return;
      }
      pendingDirectFlow.delete(ctx.from.id);
      const recipient = accepted.recipient ?? flow.robloxUsername;

      let dirUser = await db.user.findUnique({ where: { tgId } });
      if (!dirUser) {
        dirUser = await db.user.create({
          data: {
            tgId,
            name: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || null,
            username: ctx.from.username ?? null,
          },
        });
      }

      // Guard: one active intent or order at a time
      const existingIntent = await db.directIntent.findFirst({
        where: { userId: dirUser.id, status: "PENDING" },
      });
      if (existingIntent) {
        await ctx.answerCbQuery("У вас уже есть активная заявка").catch(() => {});
        try {
          await ctx.editMessageText(
            `⏳ У вас уже есть активная заявка на <b>${existingIntent.totalAmount} R$</b>.\n\n` +
            `Выберите, как оплатить: на готовой странице сайта, через Т‑Банк здесь или переводом по реквизитам.`,
            { parse_mode: "HTML", ...botPaymentChoiceKb(existingIntent.id) }
          );
        } catch { }
        return;
      }
      const existingOrder = await db.wbOrder.findFirst({
        where: { userId: dirUser.id, status: { in: ["AWAITING_PAYMENT", "PAYMENT_PENDING"] } },
      });
      if (existingOrder) {
        await ctx.answerCbQuery("У вас уже есть активный заказ").catch(() => {});
        try {
          await ctx.editMessageText(
            `⏳ У вас уже есть активный заказ на <b>${existingOrder.amount} R$</b>.\n\n` +
            `Заверши или дождитесь обработки текущей оплаты, а затем оформите новый.`,
            { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("📊 Статус заказа", CB.refreshStatus)]]) }
          );
        } catch { }
        return;
      }

      let intent: any;
      try {
        intent = await db.directIntent.create({
          data: {
            userId:        dirUser.id,
            amount:        flow.amount!,
            bonus:         flow.bonus ?? 0,
            totalAmount:   flow.totalAmount!,
            rubleDiscount: flow.rubleDiscount ?? 0,
            rublePrice:    flow.rublePrice!,
            robloxUsername: recipient,
            gamepassId:    flow.gamepassId!,
            gamepassUrl:   flow.gamepassUrl!,
            parts:         intentPartsJson(flow.parts),
            platform:      "TG",
          },
        });
      } catch (err) {
        console.error("[TG] DirectIntent create error:", err);
        await ctx.answerCbQuery("Ошибка — попробуйте снова").catch(() => {});
        await ctx.reply("❌ Не удалось оформить заявку. Попробуйте снова.", { parse_mode: "HTML" });
        return;
      }

      /* Цена пасса в карточке заявки — обязательна. Раньше здесь была голая
         строка без неё, а богатая карточка `sendAdminIntentCard` с проверкой
         цены не вызывалась ниоткуда: заявка с пассом не по номиналу выглядела
         как обычная (DIR-39544969, 08.09.2026). */
      const gpOk = Math.abs((flow.gamepassRobux ?? flow.passPrice!) - flow.passPrice!) <= 2;
      const passLine = flow.parts && flow.parts.length > 1
        ? `🧩 Набор: <b>${flow.parts.map((p) => p.amount).join(" + ")} R$</b> (${flow.parts.map((p) => `${p.price} R$`).join(", ")}) — каждая часть сверена`
        : `🎫 Пасс: <b>${flow.gamepassRobux ?? "?"} R$</b>` + (gpOk ? ` (норма)` : ` ⚠️ <b>ожидалось ${flow.passPrice} R$</b>`);
      await Promise.allSettled((await adminTargets("direct", { loud: true })).map((t) => tgSend(
        t.chatId,
        `🔷 <b>Новая заявка · клиент выбирает оплату</b>\n` +
        `Канал: TG · Ник: <b>${escapeHtml(recipient)}</b> · ${flow.totalAmount} R$ · ${fmtRub(flow.rublePrice!)}\n` +
        passLine +
        (accepted.ownerSwitchedFrom ? `\n⚠️ Назван ${escapeHtml(accepted.ownerSwitchedFrom)}, пасс принадлежит ${escapeHtml(recipient)} — робуксы владельцу пасса` : ""),
        t.extra,
      )));

      const receiptLine = dirUser.email
        ? `\n🧾 Чек: <b>${escapeHtml(dirUser.email)}</b>`
        : `\n🧾 Перед оплатой попрошу email для чека.`;
      const intentMsg =
        `✅ <b>Заказ подготовлен</b>\n\n` +
        `📦 ${flow.totalAmount} R$ → <b>${escapeHtml(recipient)}</b>\n` +
        `💰 К оплате: <b>${fmtRub(flow.rublePrice!)}</b>${receiptLine}\n\n` +
        `🌐 На сайте удобнее: всё уже будет заполнено. Но можно остаться здесь — оплатить через Т‑Банк или переводом по реквизитам.\n\n` +
        `Нажимая способ оплаты, вы принимаете оферту и политику конфиденциальности.`;
      try {
        await ctx.editMessageText(intentMsg, { parse_mode: "HTML", ...botPaymentChoiceKb(intent.id) });
      } catch {
        await ctx.reply(intentMsg, { parse_mode: "HTML", ...botPaymentChoiceKb(intent.id) });
      }
      await ctx.answerCbQuery("✅ Выберите способ оплаты").catch(() => {});
      return;
    }

    // uci: user cancels their own intent
    if (data.startsWith("uci:")) {
      const intentId = data.slice(4);
      // U6: раньше заявка отменялась по одному только ID из callback_data —
      // подделанной кнопкой отменялась чужая. Теперь владелец обязателен.
      const owned = await assertOwnsIntent<{
        status: string; robloxUsername: string; totalAmount: number; userId: string;
      }>(tgActor(ctx.from.id), intentId, { status: true, robloxUsername: true, totalAmount: true });
      if (!owned.ok) {
        await ctx.answerCbQuery(
          owned.reason === "forbidden" ? "Эта заявка не ваша" : "Заявка уже обработана",
        ).catch(() => {});
        return;
      }
      const intent = owned.entity;
      if (intent.status !== "PENDING") {
        await ctx.answerCbQuery("Заявка уже обработана").catch(() => {});
        return;
      }
      await db.directIntent.update({ where: { id: intentId }, data: { status: "CANCELLED" } });
      try {
        await ctx.editMessageText("❌ Заявка отменена.", {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([[Markup.button.callback("💎 Заказать снова", CB.startDirect)]]),
        });
      } catch { }
      await Promise.allSettled(
        (await adminTargets("direct", { loud: false })).map((t) => tgSend(t.chatId, `❌ Заявка ${escapeHtml(intent.robloxUsername)} · ${intent.totalAmount} R$ отменена покупателем.`, t.extra))
      );
      await ctx.answerCbQuery("Заявка отменена").catch(() => {});
      pendingDirectPaymentEmail.delete(ctx.from.id);
      return;
    }

    // edit_nick: user wants to change their saved Roblox nick from /menu
    if (data === CB.editNick) {
      pendingNickEdit.set(ctx.from.id, true);
      try {
        await ctx.editMessageText(
          `🎮 <b>Введите новый ник Roblox</b>\n\nНапишите его в чат:`,
          { parse_mode: "HTML" }
        );
      } catch {
        await ctx.reply(`🎮 <b>Введите новый ник Roblox</b>\n\nНапишите его в чат:`, { parse_mode: "HTML" });
      }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // ucd: user cancels their own direct order (AWAITING_PAYMENT only)
    if (data.startsWith("ucd:")) {
      const ucdOrderId = data.slice(4);
      const ucdOrder = await db.wbOrder.findUnique({
        where: { id: ucdOrderId },
        include: { user: { select: { id: true, tgId: true, vkId: true, balance: true, rubleDiscount: true } } },
      });
      if (!ucdOrder) { await ctx.answerCbQuery("Заказ не найден").catch(() => {}); return; }
      if (ucdOrder.status !== "AWAITING_PAYMENT") {
        await ctx.answerCbQuery("Заказ уже нельзя отменить").catch(() => {});
        return;
      }
      const ownsTg = ucdOrder.user?.tgId === String(ctx.from.id);
      if (!ownsTg) { await ctx.answerCbQuery("⛔ Это не ваш заказ").catch(() => {}); return; }

      const baseAmount = ucdOrder.amount;
      const code = ucdOrder.wbCode;

      // U4: раньше бонус к возврату считался как `amount − WbCode.denomination`,
      // а строки `WbCode` у DIR-заказов не существует — `bonusApplied` всегда
      // выходил 0, и ветка возврата была недостижима. Скидка не возвращалась
      // вовсе. Теперь источник — фактически применённые значения, записанные в
      // заказ при его создании; движение баланса идёт через `increment` с
      // записью в `BonusLedger`.
      await moveOrder(moveDb(), {
        orderId: ucdOrderId, from: ucdOrder.status, to: "REJECTED", cas: false,
        actor: "client:tg", reason: "Отменён покупателем", data: { rejectionReason: "Отменён покупателем" },
      });
      const refund = await revertOrderBenefits(ucdOrderId, {
        reason: "CANCELLED_BY_CUSTOMER",
        kind: "DIRECT",
      });

      const refundLine =
        refund.bonusRobux > 0 || refund.discountKopecks > 0
          ? `\n\n♻️ Вернул на счёт:` +
            (refund.bonusRobux > 0 ? `\n• бонус <b>${refund.bonusRobux} R$</b>` : "") +
            (refund.discountKopecks > 0 ? `\n• скидку <b>${refund.discountKopecks / 100} ₽</b>` : "")
          : "";
      try {
        await ctx.editMessageText(
          `❌ <b>Заказ на ${baseAmount} R$ отменён.</b>${refundLine}\n\nЕсли хотите — создайте новый заказ.`,
          { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("💎 Заказать напрямую", CB.startDirect)]]) }
        );
      } catch { }
      await ctx.answerCbQuery("Заказ отменён").catch(() => {});

      // Notify admins
      const tgDisplay = ctx.from.username ? `@${ctx.from.username}` : (ctx.from.first_name || "Пользователь");
      const adminText =
        `❌ <b>Заказ <code>${code}</code> отменён покупателем</b>\n` +
        `👤 ${escapeHtml(tgDisplay)}\n` +
        `💎 ${baseAmount} R$` +
        (refund.reverted
          ? `\n♻️ Возвращено: ${refund.bonusRobux} R$ бонуса, ${refund.discountKopecks / 100} ₽ скидки`
          : "");
      await Promise.allSettled((await adminTargets("direct", { loud: false })).map((t) => tgSend(t.chatId, adminText, t.extra)));
      return;
    }

    // spd: admin sends payment details to user
    if (data.startsWith("spd:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const spdOrderId = data.slice(4);
      const spdOrder = await db.wbOrder.findUnique({ where: { id: spdOrderId } });
      if (!spdOrder) { await ctx.answerCbQuery("Заказ не найден").catch(() => {}); return; }
      if (spdOrder.status !== "AWAITING_PAYMENT") {
        await ctx.answerCbQuery("Реквизиты уже отправлены").catch(() => {});
        return;
      }
      pendingPaymentDetails.set(ctx.from.id, spdOrderId);
      await ctx.reply(
        `💳 <b>Введите реквизиты для пользователя</b>\n` +
        `Заказ <code>${spdOrder.wbCode}</code> · ${spdOrder.amount} R$\n\n` +
        `Просто напишите — я отправлю напрямую покупателю:`,
        { parse_mode: "HTML" }
      );
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // sqr: admin sends the static СБП QR photo to the buyer (one tap).
    // Works for both TG (multipart from buffer) and VK (vkSendPhoto upload).
    // Allowed in AWAITING_PAYMENT *and* PAYMENT_PENDING so the QR can be re-sent.
    if (data.startsWith("sqr:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const sqrOrderId = data.slice(4);
      const sqrOrder = await db.wbOrder.findUnique({ where: { id: sqrOrderId } });
      if (!sqrOrder) { await ctx.answerCbQuery("Заказ не найден").catch(() => {}); return; }
      if (!["AWAITING_PAYMENT", "PAYMENT_PENDING"].includes(sqrOrder.status)) {
        await ctx.answerCbQuery("Заказ уже обрабатывается или завершён").catch(() => {});
        return;
      }

      const qr = await getSbpQrBuffer();
      if (!qr) {
        await ctx.answerCbQuery("QR не настроен").catch(() => {});
        await ctx.reply(
          "⚠️ QR не настроен в БД (GlobalSettings.sbpQrBase64). " +
          "Загрузите изображение или отправьте реквизиты текстом.",
          { parse_mode: "HTML" }
        );
        return;
      }

      const rublePrice  = directPrice(sqrOrder.amount);
      await moveOrder(moveDb(), {
        orderId: sqrOrderId, from: sqrOrder.status, to: "PAYMENT_PENDING", cas: false,
        actor: tgAdminActor(ctx), reason: "отправлен QR СБП", data: { paymentDetails: "СБП QR" },
      });

      const sqrUser = await db.user.findUnique({ where: { id: sqrOrder.userId } });
      let delivered = false;

      if (sqrUser?.tgId) {
        try {
          await bot.telegram.sendPhoto(
            sqrUser.tgId,
            { source: qr },
            {
              caption:
                `💳 <b>Оплата заказа на ${sqrOrder.amount} R$</b>\n\n` +
                `Сумма к оплате: <b>${rublePrice} ₽</b>\n` +
                `Отсканируй QR в приложении банка (по СБП) и переведи <b>точную сумму</b>.\n\n` +
                `После перевода пришлите сюда <b>скриншот или чек об оплате</b> (фотографией, не файлом) 👇`,
              parse_mode: "HTML",
              reply_markup: {
                inline_keyboard: [[{ text: "📊 Проверить статус", callback_data: CB.refreshStatus }]],
              },
            }
          );
          pendingPaymentScreenshot.set(parseInt(sqrUser.tgId), sqrOrderId);
          delivered = true;
        } catch (err) {
          console.error("[TG] sqr sendPhoto failed:", err);
        }
      } else if (sqrUser?.vkId) {
        // VK screenshot routing is DB-driven (PAYMENT_PENDING + isDirectOrder).
        delivered = await vkSendPhoto(
          sqrUser.vkId,
          qr,
          `💳 Оплата заказа на ${sqrOrder.amount} R$\n\n` +
          `Сумма к оплате: ${rublePrice} ₽\n` +
          `Отсканируй QR в приложении банка (по СБП) и переведи точную сумму.\n\n` +
          `После перевода пришлите сюда скриншот или чек об оплате (фотографией, не файлом) 👇`
        );
      }

      if (delivered) {
        await ctx.reply(`✅ QR отправлен покупателю (заказ <code>${sqrOrder.wbCode}</code>).`, { parse_mode: "HTML" });
        await ctx.answerCbQuery("✅ QR отправлен").catch(() => {});
      } else {
        await ctx.reply(
          `⚠️ Не удалось доставить QR покупателю (заказ <code>${sqrOrder.wbCode}</code>). ` +
          `Проверьте, что у пользователя есть активный диалог с ботом.`,
          { parse_mode: "HTML" }
        );
        await ctx.answerCbQuery("Не доставлено").catch(() => {});
      }
      return;
    }

    // cdo: admin cancels direct order
    if (data.startsWith("cdo:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const cdoOrderId = data.slice(4);
      const cdoOrder = await db.wbOrder.findUnique({ where: { id: cdoOrderId } });
      if (!cdoOrder) { await ctx.answerCbQuery("Заказ не найден").catch(() => {}); return; }
      if (!["AWAITING_PAYMENT", "PAYMENT_PENDING"].includes(cdoOrder.status)) {
        await ctx.answerCbQuery("Заказ уже обрабатывается или завершён").catch(() => {});
        return;
      }
      await moveOrder(moveDb(), {
        orderId: cdoOrderId, from: cdoOrder.status, to: "REJECTED", cas: false,
        actor: tgAdminActor(ctx), reason: "Отменён менеджером", data: { rejectionReason: "Отменён менеджером" },
      });
      const cdoUser = await db.user.findUnique({ where: { id: cdoOrder.userId } });
      if (cdoUser?.tgId) {
        try {
          await bot.telegram.sendMessage(
            cdoUser.tgId,
            `❌ <b>Заказ на ${cdoOrder.amount} R$ отменён.</b>\n\nЕсли хотите — создайте новый заказ.`,
            // No ctx here: this keyboard goes to the USER, but ctx belongs to the
            // admin callback — passing it fired a false «admin застрял» hurdle alert.
            { parse_mode: "HTML", ...Markup.inlineKeyboard([
              [Markup.button.callback("💎 Новый заказ", CB.startDirect)],
              [faqBtn()],
            ]) }
          );
        } catch { }
      } else if (cdoUser?.vkId) {
        try {
          await vkSend(cdoUser.vkId,
            `❌ Заказ на ${cdoOrder.amount} R$ отменён.\n\nЕсли хотите — создайте новый заказ напрямую (нажмите кнопку "💎 Купить напрямую").\n\nЕсли считаете, что это ошибка — https://t.me/RobloxBank_PA`
          );
        } catch { }
      }
      try { await ctx.editMessageText(
        (ctx.callbackQuery.message && "text" in ctx.callbackQuery.message ? ctx.callbackQuery.message.text : "") +
        `\n\n❌ Отменён — ${adminTag}`,
        { parse_mode: "HTML" }
      ); } catch { }
      await ctx.answerCbQuery("Заказ отменён").catch(() => {});
      return;
    }

    // sqi: admin sends QR for an intent (creates WbOrder from intent)
    if (data.startsWith("sqi:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const intentId = data.slice(4);
      const intent = await db.directIntent.findUnique({ where: { id: intentId }, include: { user: true } });
      if (!intent) { await ctx.answerCbQuery("Заявка не найдена").catch(() => {}); return; }
      if (intent.status !== "PENDING") { await ctx.answerCbQuery("Заявка уже обработана").catch(() => {}); return; }
      if (Date.now() - new Date(intent.createdAt).getTime() > 24 * 60 * 60 * 1000) {
        await db.directIntent.update({ where: { id: intentId }, data: { status: "EXPIRED" } });
        await ctx.answerCbQuery("Заявка просрочена (>24ч).catch(() => {})");
        return;
      }

      const qr = await getSbpQrBuffer();
      if (!qr) { await ctx.answerCbQuery("QR не настроен").catch(() => {}); return; }

      const dirCode = generateDirectCode();
      let newOrder: any;
      try {
        newOrder = await db.$transaction(async (tx: any) => {
          const consumed = await tx.directIntent.updateMany({
            where: { id: intentId, status: "PENDING" },
            data: { status: "CONSUMED" },
          });
          if (consumed.count !== 1) throw new Error("intent already consumed");
          const ord = await tx.wbOrder.create({
            data: {
              amount:        intent.totalAmount,
              gamepassUrl:   intent.gamepassUrl,
              robloxUsername: intent.robloxUsername,
              status:        "PAYMENT_PENDING",
              platform:      intent.platform,
              userId:        intent.userId,
              wbCode:        dirCode,
              isDirectOrder: true,
              orderSource:   "DIRECT",
              saleAmountKopecks: intent.rublePrice * 100,
              paymentDetails: "СБП QR",
              // U3/U4: фактически применённые бонус и скидка — источник правды
              // для возврата при отмене. Раньше их было неоткуда взять.
              bonusAppliedRobux: intent.bonus ?? 0,
              discountAppliedKopecks: (intent.rubleDiscount ?? 0) * 100,
              gamepassId: extractGamepassId(intent.gamepassUrl),
            },
          });
          // Набор заявки — в `WbOrderGamepass`, как у коридора ВБ.
          const partRows = intentPartsRows(intent.parts, intent.totalAmount, ord.id);
          if (partRows) await tx.wbOrderGamepass.createMany({ data: partRows });
          // U4: списание бонуса — через единую точку (`increment` + запись в
          // `BonusLedger`), а не `balance = 0` без следа в журнале.
          if (intent.bonus > 0) {
            const bonusApplied = await applyBonusDeltaTx(tx, {
              userId: intent.userId,
              deltaRobux: -intent.bonus,
              reason: BONUS_REASONS.DIRECT_ORDER_REDEMPTION,
              referenceId: ord.id,
              idempotencyKey: directOrderBonusKey(ord.id),
              metadata: { intentId, wbCode: dirCode },
            });
            if (!bonusApplied) throw new Error("bonus balance changed");
            await tx.user.update({
              where: { id: intent.userId },
              data: { reviewBonusGrantedAt: null, bonusExpiresAt: null, reviewReminderLevel: 0 },
            });
          }
          if (intent.rubleDiscount > 0) {
            const discountApplied = await tx.user.updateMany({
              where: { id: intent.userId, rubleDiscount: { gte: intent.rubleDiscount } },
              data: { rubleDiscount: { decrement: intent.rubleDiscount } },
            });
            if (discountApplied.count !== 1) throw new Error("discount changed");
          }
          return ord;
        });
      } catch (err) {
        console.error("[TG] sqi: intent consume error:", err);
        await ctx.answerCbQuery("Ошибка создания заказа").catch(() => {});
        return;
      }

      const sqiRublePrice = intent.rublePrice;
      if (intent.user.tgId) {
        try {
          await bot.telegram.sendPhoto(
            intent.user.tgId,
            { source: qr },
            {
              caption:
                `💳 <b>Оплата заказа на ${intent.totalAmount} R$</b>\n\n` +
                `Сумма к оплате: <b>${sqiRublePrice} ₽</b>\n` +
                `Отсканируй QR в приложении банка (по СБП) и переведи <b>точную сумму</b>.\n\n` +
                `После перевода пришлите сюда <b>скриншот или чек об оплате</b> (фотографией, не файлом) 👇`,
              parse_mode: "HTML",
              reply_markup: { inline_keyboard: [[{ text: "📊 Проверить статус", callback_data: CB.refreshStatus }]] },
            }
          );
          pendingPaymentScreenshot.set(parseInt(intent.user.tgId), newOrder.id);
        } catch (err) { console.error("[TG] sqi sendPhoto failed:", err); }
      } else if (intent.user.vkId) {
        const delivered = await vkSendPhoto(
          intent.user.vkId, qr,
          `💳 Оплата заказа на ${intent.totalAmount} R$\n\nСумма к оплате: ${sqiRublePrice} ₽\nОтсканируй QR в приложении банка (по СБП) и переведи точную сумму.\n\nПосле перевода пришлите скриншот (фотографией, не файлом) 👇`
        );
        if (!delivered) console.error("[TG] sqi vkSendPhoto failed");
      }
      try { await ctx.editMessageText(`✅ QR отправлен — ${adminTag}\nЗаявка ${escapeHtml(intent.robloxUsername)} · ${intent.totalAmount} R$ → Заказ <code>${dirCode}</code>`, { parse_mode: "HTML" }); } catch { }
      await ctx.answerCbQuery("✅ QR отправлен").catch(() => {});
      return;
    }

    // spi: admin sends payment details for an intent (creates WbOrder, then asks admin for text)
    if (data.startsWith("spi:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const intentId = data.slice(4);
      const intent = await db.directIntent.findUnique({ where: { id: intentId }, include: { user: true } });
      if (!intent) { await ctx.answerCbQuery("Заявка не найдена").catch(() => {}); return; }
      if (intent.status !== "PENDING") { await ctx.answerCbQuery("Заявка уже обработана").catch(() => {}); return; }
      if (Date.now() - new Date(intent.createdAt).getTime() > 24 * 60 * 60 * 1000) {
        await db.directIntent.update({ where: { id: intentId }, data: { status: "EXPIRED" } });
        await ctx.answerCbQuery("Заявка просрочена (>24ч).catch(() => {})");
        return;
      }

      const dirCode = generateDirectCode();
      let newOrder: any;
      try {
        newOrder = await db.$transaction(async (tx: any) => {
          const consumed = await tx.directIntent.updateMany({
            where: { id: intentId, status: "PENDING" },
            data: { status: "CONSUMED" },
          });
          if (consumed.count !== 1) throw new Error("intent already consumed");
          const ord = await tx.wbOrder.create({
            data: {
              amount:        intent.totalAmount,
              gamepassUrl:   intent.gamepassUrl,
              robloxUsername: intent.robloxUsername,
              status:        "AWAITING_PAYMENT",
              platform:      intent.platform,
              userId:        intent.userId,
              wbCode:        dirCode,
              isDirectOrder: true,
              orderSource:   "DIRECT",
              saleAmountKopecks: intent.rublePrice * 100,
              // U3/U4: см. ветку sqi — фактически применённые бонус и скидка.
              bonusAppliedRobux: intent.bonus ?? 0,
              discountAppliedKopecks: (intent.rubleDiscount ?? 0) * 100,
              gamepassId: extractGamepassId(intent.gamepassUrl),
            },
          });
          // Набор заявки — в `WbOrderGamepass`, как у коридора ВБ.
          const partRows = intentPartsRows(intent.parts, intent.totalAmount, ord.id);
          if (partRows) await tx.wbOrderGamepass.createMany({ data: partRows });
          if (intent.bonus > 0) {
            const bonusApplied = await applyBonusDeltaTx(tx, {
              userId: intent.userId,
              deltaRobux: -intent.bonus,
              reason: BONUS_REASONS.DIRECT_ORDER_REDEMPTION,
              referenceId: ord.id,
              idempotencyKey: directOrderBonusKey(ord.id),
              metadata: { intentId, wbCode: dirCode },
            });
            if (!bonusApplied) throw new Error("bonus balance changed");
            await tx.user.update({
              where: { id: intent.userId },
              data: { reviewBonusGrantedAt: null, bonusExpiresAt: null, reviewReminderLevel: 0 },
            });
          }
          if (intent.rubleDiscount > 0) {
            const discountApplied = await tx.user.updateMany({
              where: { id: intent.userId, rubleDiscount: { gte: intent.rubleDiscount } },
              data: { rubleDiscount: { decrement: intent.rubleDiscount } },
            });
            if (discountApplied.count !== 1) throw new Error("discount changed");
          }
          return ord;
        });
      } catch (err) {
        console.error("[TG] spi: intent consume error:", err);
        await ctx.answerCbQuery("Ошибка создания заказа").catch(() => {});
        return;
      }

      pendingPaymentDetails.set(ctx.from.id, newOrder.id);
      await ctx.reply(
        `💳 <b>Введите реквизиты для пользователя</b>\nЗаказ <code>${dirCode}</code> · ${intent.totalAmount} R$\n\nПросто напишите — я отправлю напрямую покупателю:`,
        { parse_mode: "HTML" }
      );
      try { await ctx.editMessageText(`💳 Реквизиты — ${adminTag}\nЗаявка ${escapeHtml(intent.robloxUsername)} · ${intent.totalAmount} R$ → Заказ <code>${dirCode}</code>`, { parse_mode: "HTML" }); } catch { }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // cai: admin cancels/rejects an intent
    if (data.startsWith("cai:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const intentId = data.slice(4);
      const intent = await db.directIntent.findUnique({ where: { id: intentId }, include: { user: true } });
      if (!intent) { await ctx.answerCbQuery("Заявка не найдена").catch(() => {}); return; }
      if (intent.status !== "PENDING") { await ctx.answerCbQuery("Заявка уже обработана").catch(() => {}); return; }
      await db.directIntent.update({ where: { id: intentId }, data: { status: "CANCELLED" } });
      if (intent.user.tgId) {
        try {
          await bot.telegram.sendMessage(intent.user.tgId,
            `❌ <b>Заявка отклонена</b>\n\nМенеджер отклонил вашу заявку. Попробуйте оформить новую.`,
            { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("💎 Заказать снова", CB.startDirect)]]) }
          );
        } catch { }
      } else if (intent.user.vkId) {
        try { await vkSend(intent.user.vkId, `❌ Заявка отклонена. Попробуйте оформить новую.`); } catch { }
      }
      try { await ctx.editMessageText(`❌ Заявка ${escapeHtml(intent.robloxUsername)} · ${intent.totalAmount} R$ отклонена — ${adminTag}`, { parse_mode: "HTML" }); } catch { }
      await ctx.answerCbQuery("Заявка отклонена").catch(() => {});
      return;
    }

    // pay_ok: admin confirms payment screenshot
    if (data.startsWith("pay_ok:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const [, payOkOrderId, payOkUserId] = data.split(":");
      const payOkOrder = await db.wbOrder.findUnique({ where: { id: payOkOrderId } });
      if (!payOkOrder) { await ctx.answerCbQuery("Заказ не найден").catch(() => {}); return; }
      if (payOkOrder.status !== "PAYMENT_PENDING") {
        await ctx.answerCbQuery("Оплата уже обработана").catch(() => {});
        return;
      }
      const payOkAttempt = await db.paymentAttempt.findFirst({
        where: { orderId: payOkOrderId },
        orderBy: { createdAt: "desc" },
      });
      if (payOkAttempt && payOkAttempt.provider !== "MANUAL_TRANSFER") {
        await ctx.answerCbQuery("Эквайринг подтверждает оплату автоматически").catch(() => {});
        return;
      }
      // New flow: gamepassUrl already filled from intent → skip AWAITING_GAMEPASS
      if (payOkOrder.gamepassUrl) {
        const confirmedAt = new Date();
        if (payOkAttempt) {
          await db.$transaction(async (tx: any) => {
            const attemptChanged = await tx.paymentAttempt.updateMany({
              where: { id: payOkAttempt.id, provider: "MANUAL_TRANSFER", status: "INITIATED" },
              data: { status: "CONFIRMED", finalizedAt: confirmedAt },
            });
            if (attemptChanged.count !== 1) throw new Error("manual payment already processed");
            // Статус и его журнал — в той же транзакции, что и подтверждение оплаты.
            const move = planOrderMove({
              orderId: payOkOrderId, from: payOkOrder.status, to: "PENDING", actor: tgAdminActor(ctx),
              reason: "оплата подтверждена", data: { pendingAt: confirmedAt, paidAt: confirmedAt },
            });
            await tx.wbOrder.update({ where: { id: payOkOrderId }, data: move.data });
            if (move.event) await tx.orderEvent.create(move.event);
            const event = await tx.orderEvent.create({
              data: {
                orderId: payOkOrderId,
                type: "MANUAL_PAYMENT_CONFIRMED",
                idempotencyKey: `manual-payment-confirmed:${payOkAttempt.id}`,
                payload: { paymentAttemptId: payOkAttempt.id, adminId },
              },
            });
            await tx.outboxMessage.create({
              data: {
                eventId: event.id,
                topic: "payment.confirmed",
                payload: { orderId: payOkOrderId, paymentAttemptId: payOkAttempt.id, provider: "MANUAL_TRANSFER" },
              },
            });
          });
        } else {
          await moveOrder(moveDb(), {
            orderId: payOkOrderId, from: payOkOrder.status, to: "PENDING", cas: false,
            actor: tgAdminActor(ctx), reason: "оплата подтверждена", data: { pendingAt: confirmedAt, paidAt: confirmedAt },
          });
        }
        // The durable outbox is the only customer notification path for the
        // canonical manual flow. Sending here as well creates duplicate messages.
      } else {
        // Legacy flow: no gamepassUrl → need user to create gamepass
        await moveOrder(moveDb(), {
          orderId: payOkOrderId, from: payOkOrder.status, to: "AWAITING_GAMEPASS", cas: false,
          actor: tgAdminActor(ctx), reason: "оплата подтверждена, ждём пасс", data: { paidAt: new Date() },
        });
        const payOkUser = await db.user.findUnique({ where: { id: payOkUserId } });
        if (payOkUser?.tgId) {
          const passPrice = Math.ceil(payOkOrder.amount / 0.7);
          pendingLink.set(parseInt(payOkUser.tgId), { wbCode: payOkOrder.wbCode, denomination: payOkOrder.amount });
          try {
            await bot.telegram.sendMessage(
              payOkUser.tgId,
              `✅ <b>Оплата подтверждена!</b>\n\n` +
              `Теперь создайте геймпасс по инструкции:\n` +
              `📌 Цена геймпасса: <b>${passPrice} R$</b>\n\n` +
              `Когда создадите — пришлите свой ник в Roblox, найду геймпасс сам 🔎\n` +
              `<i>Также можно прислать ссылку или Asset ID.</i>`,
              {
                parse_mode: "HTML",
                link_preview_options: { is_disabled: true },
                ...Markup.inlineKeyboard([
                  [Markup.button.callback("🔎 Найти по моему нику Roblox", CB.findGpStart)],
                  [Markup.button.url("📖 Инструкция", "https://robloxbank.ru/guide?source=direct")],
                  [faqBtn()],
                ]),
              }
            );
          } catch { }
        } else if (payOkUser?.vkId) {
          const passPrice = Math.ceil(payOkOrder.amount / 0.7);
          try {
            await vkSend(payOkUser.vkId,
              `✅ Оплата подтверждена!\n\n` +
              `Теперь создайте геймпасс по инструкции:\n` +
              `📌 Цена геймпасса: ${passPrice} R$\n\n` +
              `Когда создадите — пришлите свой ник в Roblox, найду геймпасс сам 🔎\nТакже можно прислать ссылку или Asset ID.\n\n` +
              `Инструкция: https://robloxbank.ru/guide?source=direct`
            );
          } catch { }
        }
      }
      const payOkCaption = `✅ Оплата принята — ${adminTag}\nЗаказ <code>${payOkOrder.wbCode}</code> · ${payOkOrder.amount} R$`;
      await closeAdminCard(ctx, payOkCaption);
      await ctx.answerCbQuery("✅ Оплата подтверждена").catch(() => {});
      return;
    }

    // pay_no: admin rejects payment screenshot
    if (data.startsWith("pay_no:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const [, payNoOrderId, payNoUserId] = data.split(":");
      const payNoOrder = await db.wbOrder.findUnique({ where: { id: payNoOrderId }, select: { paymentDetails: true } });
      const payNoUser = await db.user.findUnique({ where: { id: payNoUserId } });
      if (payNoUser?.tgId) {
        pendingPaymentScreenshot.set(parseInt(payNoUser.tgId), payNoOrderId);
        const detailsLine = payNoOrder?.paymentDetails && !payNoOrder.paymentDetails.startsWith("MANUAL_TRANSFER:")
          ? `\n\n💳 Реквизиты:\n<code>${payNoOrder.paymentDetails}</code>\n`
          : "";
        try {
          await bot.telegram.sendMessage(
            payNoUser.tgId,
            `❌ <b>Не смогли подтвердить оплату.</b>` +
            detailsLine +
            `\nПришлите скриншот ещё раз (фотографией, не файлом) 👇`,
            // No ctx: message goes to the user, ctx is the admin's callback.
            { parse_mode: "HTML", ...Markup.inlineKeyboard([[faqBtn()]]) }
          );
        } catch { }
      } else if (payNoUser?.vkId) {
        const detailsLine = payNoOrder?.paymentDetails && !payNoOrder.paymentDetails.startsWith("MANUAL_TRANSFER:")
          ? `\n\n💳 Реквизиты:\n${payNoOrder.paymentDetails}\n`
          : "";
        try {
          await vkSend(payNoUser.vkId,
            `❌ Не смогли подтвердить оплату.` +
            detailsLine +
            `\nПришлите скриншот ещё раз (фотографией, не файлом) 👇\n\nНужна помощь? https://t.me/RobloxBank_PA`
          );
        } catch { }
      }
      await closeAdminCard(ctx, `❌ Оплата отклонена — ${adminTag}`);
      await ctx.answerCbQuery("Отклонено").catch(() => {});
      return;
    }

    // ── ❌ admin_reject_none: reject without reason ─────────────────────────
    if (data.startsWith("admin_reject_none:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const orderId = data.split(":")[1];
      pendingRejectionReason.delete(ctx.from.id);
      await performAdminReject(bot, ctx, orderId, "");
      await ctx.answerCbQuery("Отклонено без причины").catch(() => {});
      return;
    }

    // ── 🔄 user_resubmit: user wants to fix link ─────────────────────────────
    if (data.startsWith("user_resubmit:")) {
      const parts = data.split(":");
      const code = parts[1];

      // DIR- codes are synthetic — they can't have a gamepass link resubmitted
      if (code?.startsWith("DIR-")) {
        await ctx.answerCbQuery("Прямой заказ нельзя переоформить так").catch(() => {});
        await ctx.reply(
          "Для нового прямого заказа используйте кнопку ниже.",
          { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("💎 Заказать напрямую", CB.startDirect)]]) }
        );
        return;
      }

      const existingOrder = await db.wbOrder.findFirst({
        where: { wbCode: code },
        orderBy: { createdAt: "desc" },
      });
      if (!existingOrder) {
        await ctx.reply("Заказ не найден — возможно, он уже завершён.", { parse_mode: "HTML", ...withSupportKb("💬 Разобраться с заказом") });
        await ctx.answerCbQuery("Заказ не найден").catch(() => {});
        return;
      }

      // Verify the order belongs to the calling user
      const callerUser = await db.user.findUnique({ where: { tgId: String(ctx.from.id) } });
      if (!callerUser || existingOrder.userId !== callerUser.id) {
        await ctx.reply("⛔ Этот заказ не принадлежит вашему аккаунту.\n\nЕсли уверен, что это ваш заказ:", { parse_mode: "HTML", ...withSupportKb() });
        await ctx.answerCbQuery("⛔ Нет доступа").catch(() => {});
        return;
      }

      // Don't allow resubmit on already-processing or completed orders
      if (existingOrder.status === "IN_PROGRESS" || existingOrder.status === "COMPLETED" || existingOrder.status === "PENDING") {
        await ctx.reply("✅ Ваш заказ уже принят в работу — исправлять ссылку не нужно.\n\nОжидай уведомления.", {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([[Markup.button.callback("📊 Проверить статус", CB.refreshStatus)]]),
        });
        await ctx.answerCbQuery("Заказ уже в работе — исправлять ссылку не нужно.").catch(() => {});
        return;
      }

      const denomination = existingOrder.amount;

      pendingLink.set(ctx.from.id, { wbCode: code, denomination });
      const passPrice = Math.ceil(denomination / 0.7);

      await ctx.reply(
        `🔄 <b>Исправление ссылки</b>\n\n` +
        `💎 Номинал: <b>${denomination} R$</b>\n` +
        `📌 Цена геймпасса: <b>${passPrice} R$</b>\n\n` +
        `Пришлите свой ник в Roblox — найду геймпасс сам 🔎\n` +
        `<i>Или отправьте ссылку / Asset ID.</i>`,
        {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            [Markup.button.callback("🔎 Найти по моему нику Roblox", CB.findGpStart)],
            [supportBtn("💬 Нужна помощь?")],
          ]),
        }
      );
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // ── 🎁 review_ok: approve review bonus ───────────────────────────────
    if (data.startsWith("review_ok:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const [, orderId, userId] = data.split(":");

      // Resolve which specific WB code to mark — prevents marking ALL codes for this user.
      const reviewOrder = await db.wbOrder.findUnique({ where: { id: orderId } });
      if (!reviewOrder) {
        await ctx.answerCbQuery("Заказ не найден").catch(() => {});
        return;
      }

      // Одна точка начисления для кнопки и автоматики (`review-claim.ts`, 29.11.2026).
      const grant = await grantReviewBonusTx(db, { orderId, userId }, applyBonusDeltaTx);
      const paid = grant.paid;

      if (!paid) {
        // Карточку всё равно закрываем: бонус за этот отзыв уже отдан, и
        // живые кнопки на ней означают только «нажми ещё раз, чтобы снова
        // ничего не произошло».
        await closeAdminCard(ctx, `🎁 Бонус за отзыв уже был начислен ранее\nЗаказ <code>${(await orderCode(orderId)) ?? "?"}</code>`);
        await ctx.answerCbQuery("✅ Бонус уже начислен ранее").catch(() => {});
        return;
      }

      const user = await db.user.findUnique({ where: { id: userId } });
      const expiryStr = (grant.expiry ?? new Date()).toLocaleDateString("ru-RU", {
        day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Moscow",
      });
      const bonusMsg =
        `🎁 <b>+100 R$ зачислено на счёт!</b>\n\n` +
        `Спасибо за отзыв! Действуют до ${expiryStr}.\n\n` +
        `Используйте на прямой заказ — бонус добавится автоматически.`;

      if (user?.tgId) {
        try {
          // ✨ З7: ❤️ — эффект на «отзыв принят, бонус на балансе».
          const tgId = user.tgId;
          await withoutEffectOnError(
            { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("💰 Купить напрямую", CB.startDirect)]]), ...effectExtra("heart") },
            (x) => bot.telegram.sendMessage(tgId, bonusMsg, x as never),
          );
        } catch { }
      } else if (user?.vkId) {
        await vkSend(user.vkId, stripHtml(bonusMsg));
      }

      const caption = `🎁 Бонус начислен — ${adminTag}\nЗаказ <code>${(await orderCode(orderId)) ?? "?"}</code>`;
      await closeAdminCard(ctx, caption);
      await ctx.answerCbQuery("+100 R$ начислено").catch(() => {});
      return;
    }

    // ── ❌ review_no: safety confirmation step ────────────────────────────
    if (data.startsWith("review_no:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const [, orderId, userId] = data.split(":");
      await ctx.reply(
        `⚠️ Отклонить скриншот отзыва для заказа <code>${(await orderCode(orderId)) ?? "?"}</code>?\n\nПользователь будет уведомлён и сможет отправить скриншот повторно.`,
        {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([[
            Markup.button.callback("✅ Да, отклонить", CB.confirmReviewReject(orderId, userId)),
            Markup.button.callback("❌ Отмена", CB.cancelReviewReject(orderId, userId)),
          ]])
        }
      );
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // ── ✅ crn: confirmed → show preset reasons ──────────────────────────
    if (data.startsWith("crn:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const [, orderId, userId] = data.split(":");
      try { await ctx.editMessageText(
        `📋 Выберите причину отклонения:`,
        {
          parse_mode: "HTML",
          ...Markup.inlineKeyboard([
            ...REVIEW_REJECT_REASONS.map((r) => [Markup.button.callback(r.button, CB.reviewRejectReason(orderId, userId, r.key))]),
            [Markup.button.callback("✏️ Своя причина", CB.reviewRejectCustom(orderId, userId))],
            [Markup.button.callback("❌ Отмена", CB.cancelReviewReject(orderId, userId))],
          ])
        }
      ); } catch { }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // ── ❌ xrn: admin cancelled review rejection ─────────────────────────
    if (data.startsWith("xrn:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      // Иначе следующее сообщение админа ушло бы покупателю причиной отказа.
      pendingReviewRejectReason.delete(ctx.from.id);
      try { await ctx.editMessageText("✅ Отклонение отзыва отменено."); } catch { }
      await ctx.answerCbQuery("Отменено").catch(() => {});
      return;
    }

    // ── 📋 rr: preset review rejection reason selected ───────────────────
    if (data.startsWith("rr:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const parts = data.split(":");
      const orderId = parts[1];
      const userId  = parts[2];
      const key     = parts[3];

      const reason = reviewRejectReasonText(key) ?? key;
      pendingReviewRejectReason.delete(ctx.from.id);

      // Update admin card
      const caption = `❌ Отзыв отклонён — ${adminTag}\nЗаказ <code>${(await orderCode(orderId)) ?? "?"}</code>\nПричина: ${escapeReviewReason(reason)}`;
      try { await ctx.editMessageText(caption, { parse_mode: "HTML" }); } catch { }

      // Notify user and restore review state
      await notifyReviewRejected(bot, userId, orderId, reason);

      await ctx.answerCbQuery("✅ Отзыв отклонён").catch(() => {});
      return;
    }

    // ── ✏️ rrt: своя причина отказа по отзыву — ждём текст админа ─────────
    if (data.startsWith("rrt:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("⛔ Доступ запрещён").catch(() => {});
      const [, orderId, userId] = data.split(":");
      // Два режима ввода сразу не живут: причина заказа съела бы этот текст.
      pendingRejectionReason.delete(ctx.from.id);
      pendingReviewRejectReason.set(ctx.from.id, { orderId, userId });
      try { await ctx.editMessageText(
        `✏️ Напишите причину отказа по отзыву для заказа <code>${(await orderCode(orderId)) ?? "?"}</code> — одним сообщением.\n\n` +
        `Покупатель увидит: «📸 Скриншот не подошёл: <i>ваш текст</i>» и сможет прислать новый.`,
        { parse_mode: "HTML", ...Markup.inlineKeyboard([[Markup.button.callback("❌ Отмена", CB.cancelReviewReject(orderId, userId))]]) },
      ); } catch { }
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // ── 🔍 admin_view: open full order card ────────────────────────────────
    if (data.startsWith("admin_view:")) {
      if (!ADMIN_IDS.includes(adminId)) return ctx.answerCbQuery("Доступ запрещен").catch(() => {});
      const orderId = data.split(":")[1];
      const order = await db.wbOrder.findUnique({
        where: { id: orderId },
        include: { user: true }
      });
      if (!order) return ctx.answerCbQuery("Заказ не найден").catch(() => {});

      const { text, buildReplyMarkup } = await renderOrderCard(order);
      await ctx.reply(text, {
        parse_mode: "HTML",
        reply_markup: buildReplyMarkup(adminId),
        link_preview_options: { is_disabled: true },
      });
      return ctx.answerCbQuery().catch(() => {});
    }

    // ── 📸 review_hint: prompt user to send review screenshot ────────────
    if (data === CB.reviewHint) {
      // Restore pendingReview so the text handler can remind them if they type instead of sending a photo
      const tgUser = await db.user.findUnique({
        where: { tgId: adminId },
        select: { id: true, balance: true, reviewBonusGrantedAt: true },
      });
      if (tgUser) {
        const elig = await resolveReviewEligibility(tgUser);
        if (elig.kind === "eligible") {
          pendingReview.set(ctx.from.id, elig.orderId);
          explicitReviewAt.set(ctx.from.id, Date.now());
        } else if (elig.kind === "already_granted" || elig.kind === "active_order") {
          // Ветвление вместо обещания бонуса, который не начислится
          await ctx.reply(
            reviewIneligibleMessage(elig, { html: true }),
            elig.kind === "already_granted"
              ? {
                  parse_mode: "HTML",
                  ...Markup.inlineKeyboard([[Markup.button.callback("💎 Купить напрямую", CB.startDirect)]]),
                }
              : { parse_mode: "HTML" }
          );
          await ctx.answerCbQuery().catch(() => {});
          return;
        }
      }
      await ctx.reply(
        "📸 Оставьте отзыв на Wildberries <b>с текстом и фото</b>, сделайте скриншот и отправьте сюда фотографией (не файлом).\n\n" +
        "После проверки <b>+100 R$</b> появятся на бонусном балансе на 30 дней. Это не отдельная выдача и не бонус к покупке на WB: сумма автоматически добавится к <b>следующей прямой покупке</b> в боте или на robloxbank.ru.",
        { parse_mode: "HTML" }
      );
      await ctx.answerCbQuery().catch(() => {});
      return;
    }

    // ── 📦 ord:<code> — покупатель выбрал, с каким из своих заказов работает ──
    // Выбор закрепляется в сессии, и дальше ник и геймпасс уходят именно в него:
    // до этого каждая ветка брала «самый свежий заказ», и геймпасс второго
    // заказа мог уйти в первый.
    if (data.startsWith("ord:")) {
      const pickedCode = data.slice("ord:".length);
      const pickUser = await db.user.findUnique({ where: { tgId: adminId }, select: { id: true } });
      const pickedOrder = pickUser
        ? await db.wbOrder.findFirst({
            where: { userId: pickUser.id, wbCode: pickedCode, status: { in: ACTIVE_STATUSES } },
          })
        : null;
      if (!pickedOrder) {
        await ctx.answerCbQuery("Заказ уже не активен — обновите список").catch(() => {});
        return;
      }
      pendingLink.set(ctx.from.id, { wbCode: pickedOrder.wbCode, denomination: pickedOrder.amount });
      pendingRobloxNick.delete(ctx.from.id);
      await ctx.answerCbQuery(`Заказ ${pickedCode}`).catch(() => {});
      const { text, keyboard } = await buildStatusMessage(adminId, pickedCode);
      await ctx.reply(text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...keyboard });
      return;
    }

    // ── 📦 orders_list — вернуться к списку своих заказов ────────────────
    if (data === CB.ordersList) {
      const listUser = await db.user.findUnique({ where: { tgId: adminId }, select: { id: true } });
      const orders = listUser ? await findActiveOrders(listUser.id) : [];
      await ctx.answerCbQuery().catch(() => {});
      if (orders.length === 0) {
        await ctx.reply("Активных заказов нет. Есть код с карточки WB? Напишите его сюда.");
        return;
      }
      if (orders.length === 1) {
        const { text, keyboard } = await buildStatusMessage(adminId, orders[0].wbCode);
        await ctx.reply(text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...keyboard });
        return;
      }
      pendingLink.delete(ctx.from.id);
      const picker = buildOrderPicker(orders);
      await ctx.reply(picker.text, { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...picker.keyboard });
      return;
    }

    // ── 🔄 refresh_status: user refresh ──────────────────────────────────
    if (data === CB.refreshStatus) {
      // Обновление не должно перебрасывать на другой заказ: если покупатель
      // выбрал один из нескольких, обновляем именно его.
      const { text, keyboard } = await buildStatusMessage(adminId, pendingLink.get(ctx.from.id)?.wbCode);
      try {
        await ctx.editMessageText(text, {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...keyboard,
        });
      } catch { }
      return ctx.answerCbQuery("Обновлено").catch(() => {});
    }

    // ── 👤 menu: buyer mini-profile hub ──────────────────────────────────
    if (data === CB.buyerMenu) {
      const { text, keyboard, nickButton } = await buildBuyerMenu(adminId, ctx.from.first_name || undefined);
      await ctx.reply(text, {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...keyboard,
      });
      if (nickButton) {
        await ctx.reply("⚙️ Настройки:", { parse_mode: "HTML", ...nickButton });
      }
      return ctx.answerCbQuery().catch(() => {});
    }

    await ctx.answerCbQuery().catch(() => {});
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Private helpers: user notifications after admin action
// ─────────────────────────────────────────────────────────────────────────────

export async function notifyUserCompleted(
  bot: Telegraf,
  user: { tgId?: string | null; vkId?: string | null; id: string },
  orderId: string,
  amount: number,
  isDirectOrder: boolean
): Promise<void> {
  // Ф5: два сообщения (операционное + бонусное) — тексты и ветвление в
  // bots/shared/completed-messages.ts (зеркало — src/lib/twa-notify.ts).
  const [completedCount, order, dbUser] = await Promise.all([
    db.wbOrder.count({ where: { userId: user.id, status: "COMPLETED" } }),
    db.wbOrder.findUnique({ where: { id: orderId }, select: { wbCode: true, completedAt: true, robloxUsername: true } }),
    db.user.findUnique({ where: { id: user.id }, select: { balance: true, reviewBonusGrantedAt: true } }),
  ]);

  // Код этого заказа существует как WbCode и отзыв по нему ещё не оплачен
  // (отсекает AV-/DIR-/MN- псевдокоды — отзыв на WB там невозможен).
  const codeRow = order?.wbCode
    ? await db.wbCode.findFirst({ where: { code: order.wbCode }, select: { reviewBonusClaimed: true } })
    : null;

  // Скидка 60 ₽ на вторую прямую покупку. Правило целиком — в
  // bots/shared/direct-discount.ts; здесь только его вызов, чтобы бот и веб
  // не могли разойтись (раньше это были две одинаковые копии, и обе были не тем
  // правилом, которое имел в виду владелец).
  const discount = await grantDirectDiscountOnCompletion(db, {
    userId: user.id,
    orderId,
    amount,
    isDirectOrder,
  }).catch((err) => {
    console.error("[TG] Failed to grant the direct discount:", err);
    return { granted: false as const, reason: "not_direct" as const };
  });
  const discountGranted = discount.granted;

  const m = buildCompletedMessages({
    isDirectOrder,
    amount,
    completedCount,
    completedAt: order?.completedAt ? new Date(order.completedAt) : new Date(),
    bonusGrantedAt: dbUser?.reviewBonusGrantedAt ? new Date(dbUser.reviewBonusGrantedAt) : null,
    bonusBalance: dbUser?.balance ?? 0,
    codeUnclaimed: codeRow ? codeRow.reviewBonusClaimed === false : false,
    discountGranted,
    nick: order?.robloxUsername ?? null,
  });
  if (m.kind === "tier2") console.log(`[CRM] Direct pitch sent for order #${completedCount}`);

  /* Исход доставки — факт заказа, а не «побочный эффект». Раньше здесь стоял
     голый `catch { /* user may have blocked the bot *\/ }`: заблокировавший бота
     покупатель молча оставался без единственного сообщения о том, что заказ
     закрыт, и в заказе об этом не было ни строчки (49ANALQ, 08.09.2026). */
  let delivered = false;
  let bonusDelivered = false;
  let channel: "tg" | "vk" | "none" = "none";

  if (user.tgId) {
    channel = "tg";
    try {
      // 🎉 З3: картинка «Заказ выкуплен» + подпись + кнопки + конфетти; не вышло — текстом.
      const tgId = user.tgId;
      const extra = { parse_mode: "HTML", reply_markup: completedMsg1Keyboard(), ...effectExtra("party") } as Record<string, unknown>;
      await withoutEffectOnError(extra, (x) => bot.telegram.sendPhoto(tgId, { source: ORDER_DONE_JPG }, { caption: m.tgMsg1, ...x } as never))
        .catch(() => withoutEffectOnError(extra, (x) => bot.telegram.sendMessage(tgId, m.tgMsg1, { link_preview_options: { is_disabled: true }, ...x } as never)));
      delivered = true;
    } catch (err) {
      console.warn("[TG] сообщение о выкупе не доставлено:", (err as Error)?.message ?? err);
    }
    try {
      const keyboard = Markup.inlineKeyboard(m.buttons.map((b) => [Markup.button.callback(b.label, b.command)]));
      await bot.telegram.sendMessage(user.tgId, m.tgMsg2, { parse_mode: "HTML", ...keyboard });
      bonusDelivered = true;
      if (m.kind === "review_pitch") pendingReview.set(parseInt(user.tgId), orderId);
    } catch (err) {
      console.warn("[TG] бонусное сообщение не доставлено:", (err as Error)?.message ?? err);
    }
  } else if (user.vkId) {
    channel = "vk";
    const doneJpg = await readFile(ORDER_DONE_JPG).catch(() => null);
    const doneAttachment = doneJpg ? await vkUploadMessagePhoto(user.vkId, doneJpg) : null;
    delivered = Boolean(await vkSend(user.vkId, m.vkMsg1, {
      ...(doneAttachment ? { attachment: doneAttachment } : {}),
      keyboard: JSON.stringify({ inline: true, buttons: [[{
        action: { type: "text", label: COMPLETED_MSG1_BUTTON.label, payload: JSON.stringify({ command: COMPLETED_MSG1_BUTTON.command }) },
        color: "positive",
      }]] }),
    }));
    const vkKb = JSON.stringify({
      inline: true,
      buttons: m.buttons.map((b) => [{
        action: { type: "text", label: b.label, payload: JSON.stringify({ command: b.command }) },
        color: b.command === "start_direct" ? "positive" : "primary",
      }]),
    });
    bonusDelivered = Boolean(await vkSend(user.vkId, m.vkMsg2, { keyboard: vkKb }));
  }

  // 🔗 Копия «выкуплен» аккаунтам, подключённым к заказу (17.11.2026).
  await notifyOrderWatchers(db, { orderId }, { kind: "completed" }, {
    tg: async (chatId, html) => {
      try { await bot.telegram.sendMessage(chatId, html, { parse_mode: "HTML" }); return true; } catch { return false; }
    },
    vk: async (vkId, text) => Boolean(await vkSend(vkId, text)),
  });

  await recordCompletedNotice(db as never, {
    orderId,
    wbCode: order?.wbCode ?? "—",
    amount,
    userDisplay: user.tgId ? `tg:${user.tgId}` : user.vkId ? `vk:${user.vkId}` : "—",
    robloxUsername: order?.robloxUsername ?? null,
    completedAt: order?.completedAt ?? null,
    result: { delivered, bonusDelivered, channel },
  }).catch((err) => console.warn("[TG] след доставки не записан:", err?.message ?? err));
}

async function notifyUserRejected(
  bot: Telegraf,
  user: { tgId?: string | null; vkId?: string | null },
  orderId: string,
  reason: string,
  amount: number,
  wbCode: string
): Promise<void> {
  const reasonLine = reason && reason !== "не указана"
    ? `💬 Причина: <i>${reason}</i>\n\n`
    : "";

  const isPrivateGame = reason.toLowerCase().includes("закрыт");
  const fixInstructions = isPrivateGame
    ? `Как исправить:\n` +
      `1. Нажмите на плейс → <b>Configure → Settings</b> → Audience → выберите <b>Public</b>\n` +
      `   Не помогло? <b>Configure → Questionnaire → Restart</b> → ответьте «No» на 10 вопросов\n` +
      `2. Установите цену геймпасса: <b>${Math.ceil(amount / 0.7)} R$</b>\n` +
      `3. Нажмите кнопку ниже и пришлите новую ссылку:`
    : `Чаще всего причина в одном из двух:\n` +
      `• Цена геймпасса неверная — нужно ${Math.ceil(amount / 0.7)} R$\n` +
      `• Геймпасс не выставлен на продажу\n\n` +
      `Исправьте и нажмите кнопку ниже, чтобы отправить ссылку заново:`;

  // Прямой заказ клиент узнаёт по сумме — без внутреннего номера (C2).
  const codeLabel = wbCode && !wbCode.startsWith("DIR-")
    ? `Код ВБ: ${wbCode}`
    : `Заказ на ${amount} R$`;
  const msg =
    `❌ <b>${codeLabel} — отклонён</b>\n\n` +
    reasonLine +
    fixInstructions;

  if (user.tgId) {
    try {
      await bot.telegram.sendMessage(user.tgId, msg, {
        parse_mode: "HTML",
        ...Markup.inlineKeyboard([
          [Markup.button.callback("🔄 Исправить ссылку", `user_resubmit:${wbCode}:${amount}`)],
          [supportBtn("💬 Нужна помощь?", "rejected")],
        ])
      });
    } catch { }
  } else if (user.vkId) {
    await vkSend(user.vkId, stripHtml(msg) + "\n\nЧтобы исправить, просто пришлите новую ссылку на геймпасс в этот чат.\nЕсли нужна помощь — https://t.me/RobloxBank_PA");
  }
}

/**
 * Notify a user that their review screenshot was rejected, and restore
 * the AWAITING_REVIEW state so they can immediately send a new one.
 */
async function notifyReviewRejected(
  bot: Telegraf,
  userId: string,
  orderId: string,
  reason: string
): Promise<void> {
  const user = await db.user.findUnique({ where: { id: userId } });
  if (!user) return;

  const tgMsg =
    `📸 Скриншот не подошёл: <b>${escapeReviewReason(reason)}</b>.\n\n` +
    `Пришлите новый — бонус 100 R$ всё ещё ждёт вас (действует на любой номинал)! 🎁`;

  const vkMsg =
    `📸 Скриншот не подошёл: ${reason}.\n\n` +
    `Пришлите новый — бонус 100 R$ всё ещё ждёт вас (действует на любой номинал)! 🎁`;

  if (user.tgId) {
    try {
      await bot.telegram.sendMessage(user.tgId, tgMsg, {
        parse_mode: "HTML",
        ...Markup.inlineKeyboard([[supportBtn("💬 Нужна помощь?", "review_rej")]]),
      });
      // Restore review state so the next photo from this user is processed
      pendingReview.set(parseInt(user.tgId), orderId);
      explicitReviewAt.set(parseInt(user.tgId), Date.now());
    } catch { }
  } else if (user.vkId) {
    await vkSend(user.vkId, vkMsg + "\n\nЕсли нужна помощь — https://t.me/RobloxBank_PA");
    // Restore VK review state — lazy import to avoid circular deps
    try {
      const { setState } = await import("../vk/session");
      setState(parseInt(user.vkId), { type: "AWAITING_REVIEW", orderId });
    } catch { }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// chat_member — fires when a user joins TG_CHANNEL_ID
// Requires the bot to be admin in the channel and "chat_member" in allowedUpdates.
// ─────────────────────────────────────────────────────────────────────────────

export function registerChatMember(bot: Telegraf): void {
  const channelId = process.env.TG_CHANNEL_ID;
  if (!channelId) return;

  bot.on("chat_member", async (ctx) => {
    const update = ctx.chatMember;
    // Only events from our subscription channel
    if (String(update.chat.id) !== channelId) return;

    const newStatus = update.new_chat_member.status;
    const oldStatus = update.old_chat_member.status;
    // Only when transitioning TO member/admin (joining)
    const isNowMember = ["member", "administrator", "creator"].includes(newStatus);
    const wasAlreadyMember = ["member", "administrator", "creator"].includes(oldStatus);
    if (!isNowMember || wasAlreadyMember) return;

    const userId = update.new_chat_member.user.id;
    const tgId = String(userId);

    try {
      const user = await db.user.findUnique({ where: { tgId } });
      if (!user) return;

      const pendingOrder = await db.wbOrder.findFirst({
        where: { userId: user.id, status: "AWAITING_GAMEPASS" },
        orderBy: { createdAt: "desc" },
      });
      if (!pendingOrder) return;

      const state = pendingLink.get(userId);
      const denomination = state?.denomination ?? pendingOrder.amount;
      const code = state?.wbCode ?? pendingOrder.wbCode;
      const passPrice = Math.ceil(denomination / 0.7);

      await bot.telegram.sendMessage(
        userId,
        `✅ <b>Добро пожаловать в канал!</b>\n\n` +
        `Ваш код <code>${code}</code> активирован 🎉\n\n` +
        `📖 Вот ваша <b>персональная инструкция</b> — заказ оформляется <b>прямо там</b>: создадите геймпасс (цена ровно <b>${passPrice} R$</b>) и найдёте его по <b>своему нику Roblox</b> 🔎 — на этот аккаунт и придут робуксы.\n\n` +
        `🔔 А здесь, в боте, вы будете получать <b>уведомления о заказе</b> — приняли → выкупаем → готово.`,
        {
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
          ...Markup.inlineKeyboard([
            [Markup.button.url("📖 ОТКРЫТЬ МОЮ ИНСТРУКЦИЮ", `https://robloxbank.ru/guide?source=wb&skip=1&code=${code}`)],
            [Markup.button.callback("🔎 Ввести ник Roblox", CB.findGpStart)],
          ]),
        }
      );
    } catch (err) {
      console.error("[TG] chat_member handler error:", err);
    }
  });
}
