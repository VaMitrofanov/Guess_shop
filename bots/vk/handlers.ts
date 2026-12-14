/**
 * VK Bot message handlers.
 *
 * Flow:
 *  1. User clicks vk.me/clubXXXX?ref=CODE → message arrives with ctx.ref = CODE
 *  2. Validate WB code, lazy-register user, enter AWAITING_LINK state
 *  3. User sends Roblox gamepass URL → create WbOrder, notify TG admins
 *  4. After admin marks order COMPLETED (via TG bot), TG bot notifies user via VK API
 *  5. User sends review screenshot → forward to TG admins with approve/reject buttons
 */

import type { MessageContext } from "vk-io";
import { handleContactPayloadVk, offerInBotVk } from "./order-contacts-vk";
import { orderPinText, recordOrderPin } from "../shared/order-pin";
import { db, getCustomerStatus, getGreeting, getIdleGreeting } from "../shared/db";
import { sendAdminOrderCard, sendAdminReviewCard, sendAdminPaymentCard, notifySupportShown, ADMIN_IDS, DIRECT_PACKS, directPrice, customRate, BONUS_MIN_PACK, CUSTOM_MIN, CUSTOM_MAX, ROBLOX_NICK_RE } from "../shared/admin";
import { vkGetName, vkSend, vkSendPhoto, stripHtml, tgSend, tgMessageId, escapeHtml } from "../shared/notify";
import { getState, setState, clearState, getQuestPlan, setQuestPlan, clearQuestPlan, heldGameKeys, keyOwnerSwitch, keyAsks } from "./session";
import { STEP_SCREENSHOT_TEXT, keyStepForAi, keyWaitOffersStoredRetry, keyWaitRepromptText, textStepForAi, type TextStep } from "../shared/key-wait";
import {
  AI_HANDOFF_PAUSE_MS,
  MAX_KEY_MISSES,
  RESUME_KEYWORDS,
  isSupportPaused as isSupportPausedStore,
  looksLikeSupportRequest,
  MANAGER_WRITES_REASON,
  humanWroteAt as humanWroteAtStore,
  noteKeyMiss,
  pauseSupport as pauseSupportStore,
  resetKeyMisses,
  resumeSupport as resumeSupportStore,
  shouldHintSupportPause,
  type SupportPauseDb,
} from "./support-pause";
import { Keyboard } from "vk-io";
import { getGamepassDetails, getGamepassProductInfo, keyOwnerName, verifyGamePassKeyBridgeFirst } from "../shared/roblox";
import { vkUploadMessagePhotos } from "../shared/vk-photo";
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
  isKeyWord,
  keyStartScreen,
  planIsReady,
  plainText,
  questForkScreen,
  questKeyFailScreen,
  questKeyScreen,
  questKeyWorkingText,
  questStoredKeyWorkingText,
  questNoAccountScreen,
  questResultScreen,
  type QuestButton,
  type QuestScreen,
  type AccountFacts,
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
import { MANAGER_WINDOW_MS, quietKeyAdminText, quietKeyBuyerText } from "../shared/key-quiet";
import { planOrderMove, recordOrderMove, type OrderMoveDb } from "../shared/order-status";
import { adminTargets, adminTargetsForNotice, chronicleInChat, replyToRootFor } from "../shared/admin-route";
import { parseGamepassRef, parseGamepassUrl } from "../shared/gamepass-id";
import { enforceVkInlineKbLimits, vkButtonLabel } from "../shared/vk-kb";
import { tryVkCodesShop } from "./codes-shop";
import { CODES_CB, CODES_MENU_BTN } from "../shared/codes-shop";
import { noteProbableNick } from "../shared/nick";
import { scopeHelp } from "../shared/no-place";
import { placeHelpAdminText, recordPlaceHelp, shouldNotifyPlaceHelp, type PlaceHelpClient } from "../shared/no-place-notice";
import { clearGamepassFails, reportGamepassFail, type GamepassFailReason } from "../shared/gamepass-stuck-notice";
import { heldOrderBuyerText, isOrderHeld } from "../shared/held-order-notice";
import { parkRobloxKey } from "../shared/parked-key";
import { checkKeyWithoutOrder, keyNoOrderAdminText, keyNoOrderBuyerText, NO_ORDER_PARK_REASON } from "../shared/key-no-order";
import { KEY_ALBUM_FRAMES, keyAlbumBuffers } from "../shared/key-album";
import { createChangeNickWindow, nickChangeAllowedFor, nickChangeTooLateText } from "../shared/change-nick-window";
import { reviewClaimViaWeb } from "../shared/codes-bot-api";
import { classifyBuyerInput, errText, recordBuyerDeadEnd, STRAY_KEY_STATUSES, type BuyerStepClient, type StrayKeyDb } from "../shared/buyer-step";

/** Узкие представления `db` для шага геймпасса — без `any`. */
const stepDb = db as unknown as BuyerStepClient;
const strayKeyDb = db as unknown as StrayKeyDb;
import { REVOKED_CODE_REFUSAL, isRevokedCode } from "../shared/wb-code-revocation";
import { auditGamepassSubmitted, ORDER_AUDIT_TYPE, type OrderAuditClient } from "../shared/order-audit";
import { countPreviousOrders } from "../shared/order-loyalty";
import { corridorHoldText, createCorridorOverride, findUnfinishedCorridorOrder, type CorridorGuardClient } from "../shared/corridor-guard";
import { VK_HELP_REF } from "../shared/bot-links";
import { issueBindToken } from "../shared/bot-bind";
import { resolveWbOrderSource, wbDbsBadgeLine } from "../shared/wb-order-source";
import { resolveReviewEligibility, reviewIneligibleMessage, REVIEW_BONUS_AMOUNT, REVIEW_BONUS_EXPIRY_DAYS } from "../shared/review-eligibility";
import {
  buildRobuxEtaReply, buildRobuxEtaShort, isRepeatEtaQuestion, NO_ROBUX_BUTTON,
  loadRobuxEtaOrders, ROBLOX_TRANSACTIONS_URL, fmtDateRu, type RobuxEtaDb,
  robuxSelfCheckText, robuxPendingSeenText, isArrivalQuestion,
  selfCheckTarget, selfCheckButtons, robuxPendingWhereText, robuxScreenshotRequestText,
  robuxScreenshotRepeatText, intakeNeedsScreenshot, ROBUX_LOW_PENDING_CONTEXT,
  activeOrderLeadText, ACTIVE_ORDER_STATUSES, type SelfCheckContext, SURVEY_CMD, ROBUX_CONFIRM,
  isPendingScreenshotContext, ROBUX_LOW_PENDING_RETRY_CONTEXT,
  PHOTO_KIND_CMD, PHOTO_KIND_BUTTONS, PHOTO_KIND_TTL_MS, photoKindQuestionText, pendingPhotoReplyText,
} from "../shared/robux-eta";

import { checkPendingScreenshot, pendingOkReplyText, isWrongPage, wrongPageReplyText, type PendingCheck } from "../shared/pending-ocr";
import { PENDING_PAGE_BUTTON, PENDING_PAGE_URL } from "../shared/pending-info";
import { GP_HIDDEN_ITEM, STAGE_KEYS, faqContextLines, faqStage, personalFaqAnswer, priceLabelSuffix, type FaqStage } from "../shared/smart-faq";
import { robuxWaitText } from "../shared/robux-wait";
import { answerVkIntake, rememberVkOutbox, tryVkAi, vkStateAllowsAi } from "./vk-ai";
import { learnFromVkManager } from "./vk-ai-learn";
import { SUPPORT_CONTEXT_LABELS } from "../shared/support-context-labels";

/** Темы кнопки поддержки, где сначала отвечает ИИ (28.11.2026). Робуксы/Pending — свой путь со скрином. */
const AI_FIRST_INTAKE = new Set(["general", "no_place", "code_not_found", "pass_format", "pass_not_found", "pass_private", "pass_inactive", "pass_price", "pass_deleted", "rejected", "resubmit"]);
import { fetchSupportImage, SCREENSHOT_OWN_FLOW_RE } from "../shared/support-ai";
import { PASS_ID_IMAGE, PASS_ID_IMAGE_CAPTION, passIdHelpText } from "../shared/passid-help";
import { reviewPitchDue, robuxGotCardText } from "../shared/robux-got-card";

/** Фото, ждущее ответа «что на нём» (26.10.2026): vkUserId → URL + момент. */
const vkPendingPhotoKind = new Map<number, { url: string; at: number }>();
import { requoteForPass } from "../shared/direct-requote";
import { priceMismatchText } from "../shared/direct-gamepass-copy";
import { expectedGamepassPrice } from "../shared/gamepass-plan";
import { passChecklist, priceMismatchMessage } from "../shared/gamepass-acceptance";
import { buildBuyerMenuText } from "../shared/buyer-menu";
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
import { passFitsAmount } from "../shared/direct-requote";
import { loadRobloxApiKeyForUser, rememberRobloxApiKey, type RobloxApiKeyClient } from "../shared/roblox-api-key-store";
import { confirmGpWatch, declineGpWatch } from "../shared/gp-watch-confirm";
import { assertOwnsIntent, vkActor } from "../shared/ownership";
import { createBotPayment, isTerminalBotPaymentError, type BotPaymentMethod } from "../shared/bot-payment-api";
import {
  allowDeliveryCodeAttempt,
  findDbsOrderByDeliveryCode,
  isServiceOwned,
  linkWbOrderToBuyer,
} from "../shared/wb-buyer-link";
import { notifyDbsBuyerFoundLate, notifyDbsUnknownDeliveryCode } from "../shared/wb-delivery-admin-notify";
import { dbsRef, noteDbsBuyerSignedIn } from "../shared/wb-dbs-thread";
import { recordOrderCardRoot, orderThreadRoots, replyToRoot } from "../shared/order-thread";
import { formatAdminNotice, orderRef } from "../shared/notify-format";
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
import {
  BUYER_HINT_REQUEST_TEXT, extractBuyerHints, findOrderByBuyerHints, matchedByLabel,
} from "../shared/buyer-contact";
import { vkCommunityDialogUrl, vkDialogLink } from "../shared/vk-links";
import {
  ACTIVE_ORDER_STATUSES as VK_ACTIVE_STATUSES,
  CHANGEABLE_ORDER_STATUSES as VK_CHANGEABLE_ORDER_STATUSES,
  findLiveOrders,
  findRelevantOrder as findRelevantOrderIn,
  orderPickerLabel,
} from "../shared/active-order";

// VK API instance injected from bot.ts to avoid circular import.
let _vkApi: any = null;

// ── Live-support pause ──────────────────────────────────────────────────────
// В VK у бота и у менеджера ОДИН диалог, поэтому пауза — условие того, что
// человек вообще может разговаривать с клиентом. Хранение и правила окна — в
// `./support-pause` (сутки, переживает рестарт, продлевается репликой
// менеджера); здесь остаются только тонкие обёртки со «своим» клиентом БД.
const pauseSupport = (vkUserId: number, reason: string, ms?: number) =>
  pauseSupportStore(db as unknown as SupportPauseDb, vkUserId, reason, ms);
const isSupportPaused = (vkUserId: number) =>
  isSupportPausedStore(db as unknown as SupportPauseDb, vkUserId);
/** Менеджер ведёт клиента: писал за 3 ч (память или пауза в БД — переживает деплой). */
const vkManagerOnLine = async (vkUserId: number): Promise<boolean> => {
  const at = await humanWroteAtStore(db as unknown as SupportPauseDb, vkUserId);
  return Boolean(at && Date.now() - at <= MANAGER_WINDOW_MS);
};
const resumeSupport = (vkUserId: number) =>
  resumeSupportStore(db as unknown as SupportPauseDb, vkUserId);

/** «Мой ник Ler4eg569847», «ник не тот, правильный X» — просьба сменить ник (JDDR6UB). */
export function looksLikeNickRequest(text: string): boolean {
  return /ник/i.test(text) && /(?:^|[^A-Za-z0-9_])[A-Za-z][A-Za-z0-9_]{2,19}(?![A-Za-z0-9_])/.test(text);
}

/** After the manager hands control back, nudge the user to continue the bot flow. */
async function rePromptAfterSupport(vkUserId: number): Promise<void> {
  try {
    if (!_vkApi) return;
    let state = getState(vkUserId);
    if (state?.type !== "AWAITING_LINK") {
      // No ctx here — orphan recovery falls back to setState (no full activation flow).
      await tryRestoreState(vkUserId);
      state = getState(vkUserId);
    }
    let msg = "🤖 Бот снова на связи!";
    if (state?.type === "AWAITING_LINK") {
      const passPrice = Math.ceil(state.denomination / 0.7);
      msg = `🤖 Бот снова на связи! Цена геймпасса: ${passPrice} R$\n\nНапишите свой ник в Roblox — найду геймпасс 🔎`;
    }
    await _vkApi.messages.send({ peer_id: vkUserId, message: msg, random_id: Date.now() + Math.floor(Math.random() * 1000) });
  } catch (e) {
    console.error("[VK] rePromptAfterSupport failed:", e);
  }
}

/** Клиент БД для ожидания описания — те же два поля `User`, что у паузы. */
const intakeDb = db as unknown as SupportIntakeDb;
const intakeSubject = (vkUserId: number) => ({ vkId: String(vkUserId) });

/** Код и номинал заказа, о котором почти наверняка идёт разговор. */
async function supportOrderHint(vkUserId: number): Promise<{ wbCode?: string; denom?: number }> {
  const state = getState(vkUserId);
  let wbCode = state?.type === "AWAITING_LINK" ? state.wbCode : undefined;
  let denom = state?.type === "AWAITING_LINK" ? state.denomination : undefined;
  if (!wbCode) {
    try {
      const u = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
      if (u) {
        const o = await db.wbOrder.findFirst({
          where: { userId: u.id }, orderBy: { updatedAt: "desc" }, select: { wbCode: true, amount: true },
        });
        if (o) { wbCode = o.wbCode; denom = o.amount; }
      }
    } catch {}
  }
  return { wbCode, denom };
}

/**
 * «Человеку нужен менеджер» — один вход на все кнопки поддержки.
 *
 * До 18.10.2026 функция в этот момент слала алерт 🆘, ставила паузу и только
 * ПОТОМ просила описать проблему: в админке лежало «обращение в поддержку ·
 * Причина: Общий вопрос», а слова человека приходили в диалог, которого админ
 * не видит. Любой мисклик по кнопке поднимал тревогу.
 *
 * Теперь нажатие ставит ожидание описания (`support-intake`) и НЕ шлёт ничего.
 * Алерт уходит из `deliverSupportIntake`, когда человек напишет.
 *
 * `problemText` — путь «человек уже всё сказал» (естественный текст «помогите,
 * не пришли робуксы» или две неудачи с ключом): спрашивать второй раз невежливо,
 * поэтому алерт уходит сразу и с этими словами.
 */
async function triggerSupport(
  ctx: any,
  vkUserId: number,
  ctxKey: string,
  opts: { problemText?: string } = {},
): Promise<void> {
  const firstName = await vkGetName(vkUserId);
  const { wbCode, denom } = await supportOrderHint(vkUserId);

  const said = clipProblemText(opts.problemText ?? "");
  if (!said) {
    // Ожидание описания: бот просит рассказать, админам пока ничего.
    await openIntake(intakeDb, intakeSubject(vkUserId), {
      platform: "VK", contextKey: ctxKey, wbCode, denomination: denom,
    });
    await ctx.reply(intakePromptText("VK"));
    return;
  }

  await notifySupportShown({
    platform: "VK", userDisplay: vkDialogLink(vkUserId, escapeHtml(firstName)),
    // ❄️ vkId — по нему алерт узнаёт замороженного клиента (в TG эту роль
    // играет tgId; без него VK-обращение приходило бы без признака).
    vkId: String(vkUserId),
    contextKey: ctxKey, wbCode, denomination: denom, problemText: said,
  });
  // Бот замолкает, чтобы не мешать разговору. Передал ИИ — ненадолго: если
  // менеджер не пришёл, через 20 минут бот снова отвечает сам (JDDR6UB).
  await pauseSupport(vkUserId, ctxKey === "ai" ? "передал ИИ" : "клиент позвал человека", ctxKey === "ai" ? AI_HANDOFF_PAUSE_MS : undefined);
  await ctx.reply(intakeAckText("VK"));
}

/**
 * Описание проблемы получено — вот теперь алерт в админку.
 *
 * Пауза ставится ТОЛЬКО здесь, после описания: под паузой бот молчит, и если
 * поставить её на нажатии кнопки (как было), он же и проглотил бы описание.
 */
async function deliverSupportIntake(
  ctx: MessageContext,
  vkUserId: number,
  text: string,
  photoUrl?: string,
): Promise<void> {
  const intake = await takeIntake(intakeDb, intakeSubject(vkUserId));
  const firstName = await vkGetName(vkUserId);
  let hint: { wbCode?: string; denom?: number } =
    intake?.wbCode ? { wbCode: intake.wbCode, denom: intake.denomination } : await supportOrderHint(vkUserId);
  let said = clipProblemText(text) || (photoUrl ? "(прислал скриншот без текста)" : "(без описания)");
  // Заказа за аккаунтом нет — ищем по тому, что человек написал (01.11.2026).
  const matched = hint.wbCode ? null : await findOrderByBuyerHints(db, extractBuyerHints(text));
  if (matched) {
    hint = { wbCode: matched.wbCode, denom: matched.amount };
    said = `${said}\n\n🔎 Заказ найден ${matchedByLabel(matched.by)}`;
  }

  // 🤖 Сначала ИИ (28.11.2026): отвечает сам или передаёт человеку с черновиком.
  const ctxKey = intake?.contextKey ?? "general";
  if (AI_FIRST_INTAKE.has(ctxKey) && clipProblemText(text)) {
    const label = SUPPORT_CONTEXT_LABELS[ctxKey];
    const aiText = label && ctxKey !== "general" ? `[нажал кнопку поддержки: ${label}] ${text}` : text;
    const image = photoUrl ? await fetchSupportImage(photoUrl).catch(() => undefined) : undefined;
    const handled = await answerVkIntake(vkUserId, aiText, {
      reply: (message) => ctx.reply(message),
      escalate: (problemText) => triggerSupport(ctx, vkUserId, ctxKey, { problemText }),
      firstName: () => vkGetName(vkUserId),
    }, image).catch((err) => { console.error("[VK] ИИ по кнопке поддержки:", err); return false; });
    if (handled) return;
  }

  // Скрин Transactions после «в Pending меньше суммы» — сначала читаем сами
  // (локальный Tesseract, 27.10.2026, зеркало TG). Менеджер получает его всегда.
  let ocr: PendingCheck | null = null;
  if (photoUrl && isPendingScreenshotContext(intake?.contextKey)) {
    try {
      const order = hint.wbCode
        ? await db.wbOrder.findFirst({ where: { wbCode: hint.wbCode }, select: { amount: true, robloxUsername: true } })
        : null;
      ocr = await checkPendingScreenshot(photoUrl, order?.amount ?? hint.denom, order?.robloxUsername);
      said = `${said}\n\n${ocr.note}`;
      // Не та страница — один раз просим Transactions, менеджера пока не зовём.
      if (isWrongPage(ocr) && intake?.contextKey === ROBUX_LOW_PENDING_CONTEXT) {
        await openIntake(intakeDb, intakeSubject(vkUserId), {
          platform: "VK", contextKey: ROBUX_LOW_PENDING_RETRY_CONTEXT,
          wbCode: hint.wbCode ?? undefined, denomination: hint.denom ?? undefined,
        });
        await ctx.reply(wrongPageReplyText("plain"));
        return;
      }
    } catch (err) {
      console.warn("[VK] автопроверка скрина Pending:", (err as Error)?.message ?? err);
    }
  }

  await notifySupportShown({
    platform: "VK",
    userDisplay: vkDialogLink(vkUserId, escapeHtml(firstName)),
    vkId: String(vkUserId),
    contextKey: intake?.contextKey ?? "general",
    wbCode: hint.wbCode,
    denomination: hint.denom,
    problemText: said,
    problemPhotoUrl: photoUrl,
  });
  void recordSupportMetric(db as any, {
    type: SUPPORT_METRIC_EVENT.DELIVERED, wbCode: hint.wbCode, via: "vk-bot",
    payload: {
      contextKey: intake?.contextKey ?? "general",
      // Диалог, на который вешать «Нужен человек» (vk-dialog-labels.ts): заказ
      // мог оформить другой профиль, а писал этот.
      vkId: String(vkUserId),
      // Текст — для «Торопят» и стопа по просьбе вернуть деньги (buyer-contact.ts).
      text: clipProblemText(text)?.slice(0, 300) || null,
      robux: isRobuxSupportContext(intake?.contextKey) || isArrivalQuestion(text),
      photo: !!photoUrl,
      ...(ocr ? { ocr: ocr.verdict, ocrPending: ocr.read.pending } : {}),
    },
  });
  if (ocr?.verdict === "ok" && ocr.read.pending !== null) {
    // Робуксы на скрине на месте — бот не замолкает в «живую поддержку».
    await ctx.reply({
      message: pendingOkReplyText(ocr.read.pending),
      keyboard: Keyboard.builder()
        .textButton({ label: ROBUX_CONFIRM.label, payload: { command: ROBUX_CONFIRM.command }, color: "positive" })
        .inline(),
    });
    return;
  }
  await pauseSupport(vkUserId, "клиент описал проблему");
  // Заказ не нашли ни по аккаунту, ни по тексту — просим то, что человек
  // точно помнит. Ответит уже менеджеру (бот на паузе), но с кодом или ником.
  await ctx.reply(hint.wbCode ? intakeAckText("VK") : `${intakeAckText("VK")}\n\n${BUYER_HINT_REQUEST_TEXT}`);
}

/**
 * Edit-in-place для VK: результат долгой операции редактируется в пузырь
 * «🔎 Ищу…» (messages.edit), чтобы ответ был виден без пролистывания —
 * delete/новое сообщение оставляли клиента на его сообщении, а результат
 * приходил ниже видимой области. Фолбэк — обычный reply (edit не прошёл:
 * нет cmid, сообщение старше 24 ч и т.п.).
 */
function buildVkEditInPlace(ctx: MessageContext, vkUserId: number, sentMsg: any) {
  // Одноразовый: первый вызов редактирует плейсхолдер, последующие (ветки,
  // шлющие несколько сообщений) уходят обычным reply.
  let consumed = false;
  return async (payload: string | { message: string; keyboard?: unknown }): Promise<void> => {
    const p = typeof payload === "string" ? { message: payload } : payload;
    const cmid = sentMsg?.conversationMessageId ?? sentMsg?.id;
    if (!consumed) {
      consumed = true;
      try {
        if (!_vkApi || !cmid) throw new Error("no api/cmid");
        await _vkApi.messages.edit({
          peer_id: vkUserId,
          conversation_message_id: cmid,
          message: p.message,
          ...(p.keyboard ? { keyboard: p.keyboard } : {}),
        });
        return;
      } catch { /* fall through to reply */ }
    }
    await ctx.reply(p as any);
  };
}

/** Format roubles with thousands separator, e.g. 3500 → "3 500 ₽". */
function fmtRub(n: number): string {
  if (n >= 1000) return `${Math.floor(n / 1000)} ${String(n % 1000).padStart(3, "0")} ₽`;
  return `${n} ₽`;
}

const RECEIPT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function vkPaymentChoiceKb(intentId: string) {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "https://robloxbank.ru").replace(/\/$/, "");
  return Keyboard.builder()
    .textButton({ label: "🌐 На сайте", payload: { command: "direct_pay", method: "SITE", intentId }, color: "positive" }).row()
    .textButton({ label: "🏦 Эквайринг здесь", payload: { command: "direct_pay", method: "BOT_ACQUIRING", intentId }, color: "primary" }).row()
    .textButton({ label: "💳 По реквизитам", payload: { command: "direct_pay", method: "MANUAL_TRANSFER", intentId }, color: "secondary" }).row()
    .urlButton({ label: "Оферта", url: `${base}/legal/offer` })
    .urlButton({ label: "Политика", url: `${base}/legal/policy` }).row()
    .textButton({ label: "❌ Отменить", payload: { command: "direct_cancel_intent", intentId }, color: "negative" })
    .inline();
}

async function completeVkBotPayment(ctx: MessageContext, vkUserId: number, intentId: string, method: BotPaymentMethod, receiptEmail: string) {
  const result = await createBotPayment({
    intentId,
    method,
    receiptEmail: receiptEmail.toLowerCase(),
    platform: "VK",
    subject: String(vkUserId),
  });
  const amount = fmtRub(result.amountKopecks / 100);
  const kb = Keyboard.builder();
  if (method === "MANUAL_TRANSFER" && result.manual) {
    setState(vkUserId, { type: "AWAITING_DIRECT_PAYMENT", orderId: result.orderId });
    kb.urlButton({ label: "📊 Статус заказа", url: result.statusUrl });
    await ctx.reply({
      message:
        `💳 Перевод по реквизитам\n\n` +
        `Банк: ${result.manual.bank}\nПолучатель: ${result.manual.recipient}\n` +
        `Телефон: ${result.manual.phone}\nСумма: ${amount}\n\n` +
        `Переведи точную сумму и пришлите сюда скриншот чека фотографией. Менеджер подтвердит оплату вручную.`,
      keyboard: kb.inline(),
    });
  } else if (method === "SITE") {
    clearState(vkUserId);
    kb.urlButton({ label: "🌐 Открыть готовый заказ", url: result.statusUrl });
    await ctx.reply({
      message: `🌐 Оплатить на сайте будет удобнее\n\nВсё уже подгружено: заказ, геймпасс, сумма ${amount} и email для чека. Останется только нажать «Оплатить».`,
      keyboard: kb.inline(),
    });
  } else {
    clearState(vkUserId);
    kb.urlButton({ label: "🔐 Оплатить в Т‑Банке", url: result.paymentUrl! }).row();
    kb.urlButton({ label: "📊 Статус на сайте", url: result.statusUrl });
    await ctx.reply({
      message: `🏦 Оплата через Т‑Банк\n\nСумма: ${amount}. Статус подтверждается автоматически — скриншот не нужен.`,
      keyboard: kb.inline(),
    });
  }
}

/* Email, который человек уже прислал в этой сессии. Без него отказ после ввода
   email (сеть, «реквизиты недоступны») снова просил email — и человек видел
   ответ про пасс прямо под своим адресом, будто бот принял email за пасс. */
const vkReceiptEmails = new Map<number, string>();

/**
 * Ответ на отказ подготовить оплату. Отказ, который повтором не лечится (пасс,
 * срок, бонус), получает «Оформить заново», а не кнопки способов: те вели в
 * петлю «способ → email → тот же отказ» (05.11.2026).
 */
async function replyVkPaymentFailure(ctx: MessageContext, intentId: string, error: unknown, afterEmail: boolean) {
  const reason = error instanceof Error ? error.message : "Не удалось подготовить оплату";
  const emailOk = afterEmail ? "✅ Email принят.\n\n" : "";
  if (isTerminalBotPaymentError(error)) {
    await ctx.reply({
      message: `${emailOk}❌ ${reason}.`,
      keyboard: Keyboard.builder()
        .textButton({ label: "💎 Оформить заново", payload: { command: "start_direct" }, color: "positive" })
        .inline(),
    });
    return;
  }
  await ctx.reply({
    message: `${emailOk}❌ ${reason}. Выберите способ ещё раз — email вводить заново не нужно.`,
    keyboard: vkPaymentChoiceKb(intentId),
  });
}

async function startVkBotPayment(ctx: MessageContext, vkUserId: number, intentId: string, method: BotPaymentMethod) {
  const user = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { email: true } });
  const knownEmail = user?.email ?? vkReceiptEmails.get(vkUserId);
  if (knownEmail) {
    await completeVkBotPayment(ctx, vkUserId, intentId, method, knownEmail);
    return;
  }
  setState(vkUserId, { type: "AWAITING_DIRECT_RECEIPT", intentId, method });
  await ctx.reply("🧾 Email для электронного чека\n\nПришлите email одним сообщением. После этого подготовлю оплату автоматически.\n\nПродолжая, вы принимаете оферту и политику конфиденциальности.");
}

/** Visual step indicator (plain text for VK).
 *  Ф4: число шагов динамическое — 4 без экрана «Бонус», 5 с ним (О1). */
function stepBar(current: number, total: number, label: string): string {
  const bar = Array.from({ length: total }, (_, i) => i < current ? "●" : "○").join(" ");
  return `${bar}  Шаг ${current}/${total} · ${label}`;
}

/** Номер и total шага для фаз после выбора пака (сдвиг на −1 без экрана «Бонус»). */
function dirStep(fd: { hasBonusStep?: boolean }, phase: "nick" | "gamepass" | "summary"): [number, number] {
  const base = { nick: 3, gamepass: 4, summary: 5 }[phase];
  return fd.hasBonusStep ? [base, 5] : [base - 1, 4];
}

// ── Клавиатура паков прямого заказа (PLAN +5.C) ──────────────────────────
// Шаг 1 компактный: [🔄 прошлый пак] + топ-3 (500/1000/2000) + «📋 Все паки»
// + [✏️ Своё][❌ Отменить] = максимум 7 кнопок / 5 рядов (лимит VK: 10/6/5).
// Каталог: 8 паков (без 400 и 1200 — полный набор из 10 в inline не влезает)
// по 2 в ряд + [✏️][❌] = ровно 10 кнопок / 5 рядов.

const VK_PACKS = [100, 200, 300, 500, 800, 1000, 1500, 2000];
const VK_FEATURED_PACKS = [500, 1000, 2000];

function vkPackBtnLabel(amt: number, userBonus: number, rubleDiscount: number): string {
  const tag = userBonus > 0 && amt >= BONUS_MIN_PACK ? ` +${userBonus}🎁` : "";
  const basePrice = directPrice(amt);
  const price = rubleDiscount > 0 ? Math.max(0, basePrice - rubleDiscount) : basePrice;
  return `${amt}${tag} R$ — ${fmtRub(price)}`;
}

/** Компактный первый экран выбора пака. */
function buildVkPackKb(userBonus = 0, rubleDiscount = 0, lastOrderAmount?: number) {
  const kb = Keyboard.builder();
  if (lastOrderAmount && DIRECT_PACKS.includes(lastOrderAmount)) {
    kb.textButton({
      label: `🔄 ${vkPackBtnLabel(lastOrderAmount, userBonus, rubleDiscount)}`,
      payload: { command: "direct_pack", amount: lastOrderAmount },
      color: "positive",
    });
    kb.row();
  }
  for (const amt of VK_FEATURED_PACKS) {
    kb.textButton({
      label: vkPackBtnLabel(amt, userBonus, rubleDiscount),
      payload: { command: "direct_pack", amount: amt },
      color: "primary",
    });
  }
  kb.row();
  kb.textButton({ label: "📋 Все паки (100–2000)", payload: { command: "direct_catalog" }, color: "secondary" });
  kb.row();
  kb.textButton({ label: "✏️ Своё количество", payload: { command: "direct_custom" }, color: "secondary" });
  kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
  return enforceVkInlineKbLimits(kb.inline(), "VK/pack-kb");
}

/** Каталог: 8 паков по 2 в ряд + сервисный ряд — ровно 10 кнопок. */
function buildVkPackCatalogKb(userBonus = 0, rubleDiscount = 0) {
  const kb = Keyboard.builder();
  for (let i = 0; i < VK_PACKS.length; i++) {
    const amt = VK_PACKS[i];
    kb.textButton({
      label: vkPackBtnLabel(amt, userBonus, rubleDiscount),
      payload: { command: "direct_pack", amount: amt },
      color: userBonus > 0 && amt >= BONUS_MIN_PACK ? "positive" : "primary",
    });
    if ((i + 1) % 2 === 0) kb.row();
  }
  kb.textButton({ label: "✏️ Своё количество", payload: { command: "direct_custom" }, color: "secondary" });
  kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
  return enforceVkInlineKbLimits(kb.inline(), "VK/pack-catalog");
}
export function initVkHandlers(vkInstance: any): void {
  _vkApi = vkInstance.api;
}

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

// ── DB-based state recovery ───────────────────────────────────────────────────

/**
 * When VK fails to deliver a ref, look up the user's most recently activated
 * WB code that doesn't yet have a WbOrder. Three possible outcomes:
 *  - "none":      no recoverable state — caller shows the idle greeting
 *  - "restored":  existing AWAITING_GAMEPASS/REJECTED order found, in-memory
 *                 state set to AWAITING_LINK — caller shows the "active code" recap
 *  - "handled":   orphan WB code (linked by auth.ts but ref never reached the bot)
 *                 was promoted via handleRefActivation — it has already sent the
 *                 full welcome with the instruction link and created the provisional
 *                 WbOrder + admin notification, so the caller must return immediately
 *
 * `ctx` is optional: when omitted (e.g. rePromptAfterSupport, which has no message
 * context), orphan recovery degrades to the legacy setState behaviour.
 */
type RestoreOutcome = "none" | "restored" | "handled";

async function tryRestoreState(vkUserId: number, ctx?: MessageContext): Promise<RestoreOutcome> {
  try {
    const user = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
    if (!user) return "none";

    // Look for AWAITING_GAMEPASS or REJECTED WB orders — mirrors TG DB recovery.
    // REJECTED direct orders are dead (cancelled by manager) — never restore.
    // Limit to 30 days to avoid restoring stale orders from months ago where
    // the gamepass no longer exists.
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const recoverable = await db.wbOrder.findFirst({
      where:   {
        userId: user.id,
        status: { in: ["AWAITING_GAMEPASS", "REJECTED"] },
        isDirectOrder: false,
        updatedAt: { gte: thirtyDaysAgo },
      },
      orderBy: { updatedAt: "desc" },
    });
    if (recoverable) {
      setState(vkUserId, {
        type:         "AWAITING_LINK",
        wbCode:       recoverable.wbCode,
        denomination: recoverable.amount,
      });
      return "restored";
    }

    // Orphan-code fallback: the site (auth.ts) can link a code (CLAIMED + userId)
    // before the user reaches the bot, but the provisional WbOrder is only created
    // inside handleRefActivation. If VK never delivered the `ref`, that handler
    // never ran → the code is CLAIMED to this user with NO order, and the order
    // lookup above finds nothing. Run handleRefActivation now to catch the user up:
    // they get the full welcome with the gamepass-instruction link, and the manager
    // gets the provisional-order admin card they would have missed.
    const orphanCandidates = await db.wbCode.findMany({
      where: {
        userId:    user.id,
        status:    "CLAIMED",
        isUsed:    false,
        updatedAt: { gte: thirtyDaysAgo },
      },
      orderBy: { updatedAt: "desc" },
      take: 5,
    });
    for (const code of orphanCandidates) {
      const order = await db.wbOrder.findUnique({ where: { wbCode: code.code } });
      if (!order) {
        if (ctx) {
          await handleRefActivation(ctx, vkUserId, code.code);
          return "handled";
        }
        setState(vkUserId, {
          type:         "AWAITING_LINK",
          wbCode:       code.code,
          denomination: code.denomination,
        });
        return "restored";
      }
    }
    return "none";
  } catch (err) {
    // Non-fatal: DB timeout or connectivity issue — bot continues without auto-restore
    console.error("[VK] tryRestoreState failed:", err);
    return "none";
  }
}

// ── Util ──────────────────────────────────────────────────────────────────────

/** Best available URL from a VK photo attachment. */
function photoUrl(attachment: unknown): string | undefined {
  const ph = attachment as any;
  // vk-io v4: computed getter works when $filled=true
  if (typeof ph?.largeSizeUrl === "string") return ph.largeSizeUrl;
  // Walk sizes — check all possible locations in vk-io objects and raw VK API payloads.
  // ph.sizes        → vk-io getter (this.payload.sizes)
  // ph.payload.sizes → direct payload access when getter is unreliable
  // ph.photo.sizes  → raw attachment { type:"photo", photo:{ sizes:[...] } }
  const sizes: Array<{ width?: number; height?: number; url?: string }> =
    ph?.sizes ?? ph?.payload?.sizes ?? ph?.photo?.sizes ?? [];
  if (sizes.length > 0) {
    const withUrl = sizes.filter((s: any) => typeof s.url === "string");
    if (withUrl.length > 0) {
      return withUrl.sort((a: any, b: any) =>
        (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0)
      )[0].url;
    }
  }
  return typeof ph?.url === "string" ? ph.url : undefined;
}

/**
 * True if the message carries a photo via vk-io OR the raw payload. vk-io
 * occasionally fails to flag `hasAttachments("photo")` depending on the
 * client/SDK version (and for forwarded/replied screenshots), which would
 * otherwise misroute the photo to the idle/help branch. Checks every path.
 */
function messageHasPhoto(ctx: MessageContext): boolean {
  if (ctx.hasAttachments("photo")) return true;
  const raw: any[] = (ctx as any).message?.attachments ?? (ctx as any).attachments ?? [];
  if (raw.some((a) => a?.type === "photo")) return true;
  const fwd: any[] = (ctx as any).message?.fwd_messages ?? [];
  const reply: any = (ctx as any).message?.reply_message;
  const all = reply ? [reply, ...fwd] : fwd;
  return all.some((m) => (m?.attachments ?? []).some((a: any) => a?.type === "photo"));
}

/**
 * Attempts every known path to extract a VK photo URL:
 * 1. Direct vk-io attachment (parsed by library)
 * 2. Raw message.attachments array
 * 3. Forwarded messages (fwd_messages) — user may forward a screenshot
 * 4. VK API photos.getById — last-resort when payload has no sizes
 */
async function extractPhotoUrl(ctx: MessageContext): Promise<string | undefined> {
  // 1. vk-io parsed attachment
  if (ctx.hasAttachments("photo")) {
    const url = photoUrl(ctx.getAttachments("photo")[0]);
    if (url) return url;
  }

  // 2. Raw message.attachments
  const rawAttachments: any[] = (ctx as any).message?.attachments ?? (ctx as any).attachments ?? [];
  const rawPhoto = rawAttachments.find((a: any) => a.type === "photo")?.photo;
  if (rawPhoto) {
    const url = photoUrl(rawPhoto);
    if (url) return url;
  }

  // 3. Photos inside forwarded/replied messages
  const fwdMsgs: any[] = (ctx as any).message?.fwd_messages ?? [];
  const replyMsg: any = (ctx as any).message?.reply_message;
  const allFwd = replyMsg ? [replyMsg, ...fwdMsgs] : fwdMsgs;
  for (const fwd of allFwd) {
    const fwdPhoto = (fwd?.attachments ?? []).find((a: any) => a.type === "photo")?.photo;
    if (fwdPhoto) {
      const url = photoUrl(fwdPhoto);
      if (url) return url;
    }
  }

  // 4. VK API messages.getByConversationMessageId — re-fetch message with full
  // photo sizes. Community tokens can't use photos.getById (error 27), but CAN
  // use messages.getByConversationMessageId which returns complete attachments.
  if (_vkApi) {
    const peerId = (ctx as any).peerId ?? (ctx as any).message?.peer_id;
    const cmid   = (ctx as any).conversationMessageId ?? (ctx as any).message?.conversation_message_id;
    const groupId = process.env.VK_GROUP_ID;
    if (peerId && cmid && groupId) {
      try {
        const resp = await _vkApi.messages.getByConversationMessageId({
          peer_id: peerId,
          conversation_message_ids: cmid,
          group_id: Number(groupId),
        });
        const items: any[] = resp?.items ?? [];
        for (const msg of items) {
          for (const att of (msg?.attachments ?? [])) {
            if (att?.type === "photo") {
              const url = photoUrl(att.photo);
              if (url) return url;
            }
          }
          for (const fwd of (msg?.fwd_messages ?? [])) {
            for (const att of (fwd?.attachments ?? [])) {
              if (att?.type === "photo") {
                const url = photoUrl(att.photo);
                if (url) return url;
              }
            }
          }
        }
      } catch (err) {
        console.warn("[VK] messages.getByConversationMessageId fallback failed:", (err as any)?.message ?? err);
      }
    }
  }

  return undefined;
}

/**
 * True when a photo from this user is *terminal proof* we should accept even
 * during a live-support pause: a pending direct-order payment, or a completed
 * order whose review bonus hasn't been claimed yet. Used to stop the support
 * pause from silently swallowing review/payment screenshots ("фото зависло"),
 * while still ignoring random screenshots meant for the live manager.
 * Fail-safe: returns false on error so the pause behaviour is preserved.
 */
async function hasPendingProofPhoto(vkUserId: number): Promise<boolean> {
  try {
    const user = await db.user.findUnique({
      where: { vkId: String(vkUserId) }, select: { id: true, reviewBonusGrantedAt: true },
    });
    if (!user) return false;
    const pendingPay = await db.wbOrder.findFirst({
      where: { userId: user.id, status: "PAYMENT_PENDING", isDirectOrder: true }, select: { id: true },
    });
    if (pendingPay) return true;
    // П1: единая eligibility (ищет COMPLETED-заказ и по кодам юзера) — иначе
    // кросс-платформенный скрин отзыва глотался бы support-паузой.
    const elig = await resolveReviewEligibility(user);
    return elig.kind === "eligible";
  } catch (e) {
    console.error("[VK] hasPendingProofPhoto check failed:", e);
    return false;
  }
}

function vkUserDisplay(name: string, vkUserId: number): string {
  // Names go into HTML admin cards — escape so "<Имя>" can't break the message.
  return vkDialogLink(vkUserId, escapeHtml(name));
}

// generateDirectCode() now imported from shared/admin

/** Returns false only when the group ID is configured AND the API confirms non-membership. Fail-open. */
async function isVkSubscribed(_ctx: MessageContext, vkUserId: number): Promise<boolean> {
  const groupId = process.env.VK_GROUP_ID;
  if (!groupId) return true;
  if (!_vkApi) { console.error("[Gate] _vkApi not initialised — call initVkHandlers() in bot.ts"); return true; }
  try {
    const isMember = !!(await _vkApi.groups.isMember({ group_id: groupId, user_id: vkUserId }));
    console.log(isMember ? `[Gate] User ${vkUserId} passed sub check` : `[Gate] User ${vkUserId} failed sub check`);
    return isMember;
  } catch (err) {
    console.error(`[Gate] isMember error for user ${vkUserId}:`, err);
    return true; // fail-open: don't block users on API errors
  }
}


const VK_FAQ_ITEMS: { key: string; label: string; answer: string }[] = [
  { key: "when_buy",  label: "⏳ Когда выкупят?",           answer: "Сейчас у Roblox задержки, поэтому выкуп может занять до нескольких суток — часто получается быстрее. Заказ стоит в очереди и никуда не пропадёт.\nКак только выкупим — бот пришлёт уведомление прямо сюда. Ничего делать не нужно, просто ждите 👌" },
  { key: "when_rbx",  label: "💎 Когда придут робуксы?",    answer: "После выкупа робуксы сразу на вашем аккаунте — в статусе Pending. Так Roblox делает с каждой покупкой геймпасса.\n\nЕсли робуксы в Pending — с нашей стороны всё сделано. Дальше всё зависит от Roblox: когда перевести их на баланс, он решает сам, и ускорить это нельзя. " + robuxWaitText("vy") + "\n\nПроверить: roblox.com/transactions → строка Pending Robux (Ожидание робуксов), там должна быть сумма заказа.\n⚠️ Страница открывается только в браузере — в приложении Roblox её нет." },
  // Ф6.1 (2026-07-12): механика бонуса — одно место правды review-eligibility.ts.
  { key: "bonus",     label: "🎁 Бонус за отзыв",           answer: `За отзыв на Wildberries дарим +${REVIEW_BONUS_AMOUNT} R$ к следующей прямой покупке в RobloxBank.\n\nКак получить:\n1. Оставьте отзыв с текстом и фото (только оценка не подойдёт).\n2. Пришлите скриншот сюда фотографией (не файлом).\n3. После проверки бонус появится на балансе на ${REVIEW_BONUS_EXPIRY_DAYS} дней.\n\nВажно: отдельно ${REVIEW_BONUS_AMOUNT} R$ не выдаются и к покупке на WB не добавляются. Оформите следующий прямой заказ в боте или на robloxbank.ru — бонус автоматически увеличит его номинал.` },
  { key: "what_now",  label: "🤔 Что мне делать сейчас?",   answer: "Если заказ оформлен — просто ждите. Бот сам пришлёт уведомление, когда геймпасс будет выкуплен.\n\nЕсли ещё не создал геймпасс — откройте 📖 Инструкцию и пройди все шаги." },
  { key: "wrong_gp",  label: "✏️ Не тот геймпасс/ник",     answer: "Напишите «сменить ник» — можно перевыбрать ник и геймпасс в любой момент до выкупа." },
  // 🧭 15.11.2026: ответ строится под заказ (`personalFaqAnswer`).
  { key: GP_HIDDEN_ITEM.key, label: GP_HIDDEN_ITEM.label, answer: personalFaqAnswer(GP_HIDDEN_ITEM.key, null, "none", "plain", "vk") ?? "" },
  { key: "how_gp",    label: "📖 Как создать геймпасс?",    answer: "Полная пошаговая инструкция — по кнопке 📖 ИНСТРУКЦИЯ.\n\nВкратце: зайдите на create.roblox.com → выберите свою игру → Monetization → Passes → Create Pass → поставьте нужную цену → сохраните." },
  { key: "price",     label: "💰 Какую цену ставить?",      answer: "Цена геймпасса = номинал ÷ 0.7 (округлённо вверх).\n\nНапример: 500 R$ → 715 R$, 1000 R$ → 1429 R$.\n\nТочная цена написана в карточке заказа и в инструкции." },
  { key: "managed",   label: "⚠️ Managed pricing?",         answer: "Managed pricing (региональные цены) должен быть ОТКЛЮЧЁН.\n\nЕсли он включён — Roblox автоматически меняет цену геймпасса и мы не сможем его выкупить. Робуксы вы получите только когда всё будет сделано правильно.\n\nПроверьте: Passes → ваш пасс → ☰ → Sales → переключатель Managed pricing = OFF.\n\nПо умолчанию он отключён, но если случайно включил — отключите и нажмите Save Changes." },
];

function vkFaqKb() {
  return Keyboard.builder()
    .textButton({ label: "❓ Частые вопросы", payload: { command: "faq" }, color: "secondary" })
    .inline();
}


function orderAgeMsFromOrder(order: any): number {
  if (!order?.createdAt) return Infinity;
  return Date.now() - new Date(order.createdAt).getTime();
}

const SUPPORT_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Sends the subscription prompt and inline buttons.
 * `after` — контекст продолжения после «✅ Я вступил» (напр. "start_direct"):
 * без него check_sub не знает, откуда пришёл юзер, и отвечает «отправь код ВБ»
 * — тупик для прямого заказа (шов гейта, PLAN +5.D).
 */
/** Telegram-канал — туда зовём тех, кто пришёл с WB через ВК (11.12.2026). */
const TG_CHANNEL_URL = "https://t.me/Roblox_Bank_Tg";

/**
 * Ник со страницы кода → сразу поиск по нему (11.12.2026, ревью пути клиента;
 * зеркало `runGateNickSearch` TG). `false` — ника нет или пасс уже выбран.
 */
async function runVkGateNickSearch(ctx: MessageContext, vkUserId: number, code: string, denomination: number): Promise<boolean> {
  try {
    const row = await db.wbCode.findFirst({
      where: { code: { equals: code, mode: "insensitive" } },
      select: { robloxNick: true, selectedGamepassId: true },
    });
    const nick = row?.robloxNick;
    if (!row || row.selectedGamepassId || typeof nick !== "string" || !/^[A-Za-z0-9_]{3,20}$/.test(nick)) return false;
    await handleRobloxNickInput(ctx, vkUserId, nick, code, denomination);
    return true;
  } catch (err: any) {
    console.warn("[VK] gate nick search:", err?.message ?? err);
    return false;
  }
}

async function sendVkSubPrompt(ctx: MessageContext, refCode: string | null, denomination?: number, after?: string): Promise<void> {
  const groupId  = process.env.VK_GROUP_ID;
  const groupUrl = groupId ? `https://vk.com/club${groupId}` : "https://vk.com";
  const payload: Record<string, string> = { command: "check_sub" };
  if (refCode) payload.ref = refCode;
  if (after) payload.after = after;
  const keyboard = Keyboard.builder()
    .urlButton({ label: "🔔 Подписаться", url: groupUrl })
    .row()
    .textButton({ label: "✅ Я вступил", payload, color: "positive" })
    .inline();
  if (!refCode || !denomination) {
    await ctx.reply({
      message:
        `⭐ Чтобы продолжить, подпишитесь на наше сообщество 👇 ${SUB_GATE_WHY}\n\n` +
        `${groupUrl}\n\n` +
        `После подписки нажмите кнопку «✅ Я вступил» ниже.`,
      keyboard,
    });
    return;
  }
  // Ник со страницы кода — проверяем аккаунт ДО подписки (13.12.2026).
  const row = await db.wbCode.findFirst({
    where: { code: { equals: refCode, mode: "insensitive" } },
    select: { robloxNick: true, selectedGamepassId: true },
  }).catch(() => null);
  const nick = row && !row.selectedGamepassId && typeof row.robloxNick === "string" && /^[A-Za-z0-9_]{3,20}$/.test(row.robloxNick)
    ? row.robloxNick
    : null;
  const text = (check: "checking" | string[] | null) =>
    plainText(subGateOrderText({ code: refCode, denomination, nick, check, channel: "vk", groupUrl }));
  const sent: unknown = await ctx.reply({ message: text(nick ? "checking" : null), keyboard });
  if (!nick) return;
  const lines = await gateCheckLines(nick, denomination);
  const edit = buildVkEditInPlace(ctx, ctx.senderId, sent);
  await edit({ message: text(lines), keyboard });
}

// ── Бесшовный гейт (PLAN +5.D): stash текста, съеденного idle-гейтом ─────────
// Неподписанный шлёт код/ссылку → гейт. После «Я вступил» / вступления в группу
// текст переигрывается штатно, юзеру не приходится вводить его заново.
const gateStash = new Map<number, { text: string; at: number }>();
// «Купить напрямую» упёрся в гейт → после подписки продолжаем прямой заказ
// (нужно для group_join, где payload-кнопки нет).
const gateDirectPending = new Map<number, number>();
const GATE_STASH_TTL_MS = 30 * 60 * 1000;

function popGateStash(vkUserId: number): string | null {
  const s = gateStash.get(vkUserId);
  gateStash.delete(vkUserId);
  if (s && Date.now() - s.at < GATE_STASH_TTL_MS) return s.text;
  return null;
}

function popGateDirectPending(vkUserId: number): boolean {
  const at = gateDirectPending.get(vkUserId);
  gateDirectPending.delete(vkUserId);
  return !!at && Date.now() - at < GATE_STASH_TTL_MS;
}

/**
 * Продолжение флоу после подтверждённой подписки (кнопка «Я вступил» или
 * событие group_join). Возвращает true, если продолжение отправлено.
 * При AWAITING_LINK и известном нике даём кнопки «Найти у <ник>» — не
 * заставляем вводить ник заново (шов 3 гейта).
 */
async function sendPostSubscribeContinuation(ctx: MessageContext, vkUserId: number): Promise<boolean> {
  let st = getState(vkUserId);
  if (!st || st.type !== "AWAITING_LINK") {
    const restored = await tryRestoreState(vkUserId);
    if (restored !== "restored") return false;
    st = getState(vkUserId);
    if (!st || st.type !== "AWAITING_LINK") return false;
  }
  // Ник со страницы кода — сразу разбор аккаунта (11.12.2026).
  if (await runVkGateNickSearch(ctx, vkUserId, st.wbCode, st.denomination)) return true;
  const passPrice = Math.ceil(st.denomination / 0.7);
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { id: true, robloxUsername: true },
  }).catch(() => null);
  const order = user
    ? await db.wbOrder.findFirst({
        where: { userId: user.id, wbCode: st.wbCode },
        select: { probableNick: true, robloxUsername: true },
      }).catch(() => null)
    : null;
  const knownNick = order?.probableNick ?? order?.robloxUsername ?? user?.robloxUsername ?? null;
  if (knownNick) {
    await ctx.reply({
      message:
        `✅ Подписка подтверждена!\n\n` +
        `🎮 Ваш ник: ${knownNick}\n` +
        `📌 Цена геймпасса: ${passPrice} R$\n\n` +
        `Продолжим? Найду ваши геймпассы сам 🔎`,
      keyboard: Keyboard.builder()
        .textButton({ label: `✅ Найти у ${knownNick}`, payload: { command: "find_gp_recheck" }, color: "positive" })
        .row()
        .textButton({ label: "🔎 Другой ник", payload: { command: "find_gp_start" }, color: "secondary" })
        .inline(),
    });
  } else {
    await ctx.reply(
      `✅ Подписка подтверждена!\n\n` +
      `Пришлите свой ник в Roblox — найду геймпасс сам 🔎\n` +
      `📌 Цена геймпасса: ${passPrice} R$\n\n` +
      `Также можно прислать ссылку или Asset ID.`
    );
  }
  return true;
}

/**
 * VK событие group_join (шов 4 гейта, PLAN +5.D): юзер подписался сам, не
 * нажимая «Я вступил» — продолжаем флоу сразу. Пишем ТОЛЬКО тем, у кого есть
 * незакрытый контекст (гейт прямого заказа / съеденный текст / активный или
 * восстановимый заказ) — случайных вступивших не трогаем. Ошибки отправки
 * (VK 901 у юзеров без диалога) глотаем: подписка без диалога легальна.
 */
export async function handleVkGroupJoin(vkUserId: number): Promise<void> {
  if (!_vkApi || !vkUserId || vkUserId <= 0) return;
  const pseudoCtx: any = {
    reply: async (payload: string | { message: string; keyboard?: unknown }) => {
      const p = typeof payload === "string" ? { message: payload } : payload;
      return _vkApi.messages.send({
        peer_id: vkUserId,
        random_id: Math.floor(Math.random() * 1e9),
        message: p.message,
        ...(p.keyboard ? { keyboard: p.keyboard } : {}),
      });
    },
    vk: { api: _vkApi },
  };
  try {
    if (popGateDirectPending(vkUserId)) {
      await handleStartDirect(pseudoCtx, vkUserId);
      return;
    }
    const stashed = popGateStash(vkUserId);
    if (stashed) {
      await handleIdleMessage(pseudoCtx, vkUserId, stashed);
      return;
    }
    await sendPostSubscribeContinuation(pseudoCtx, vkUserId);
  } catch (err: any) {
    console.warn(`[VK/group_join] continuation failed for ${vkUserId}:`, err?.message ?? err);
  }
}

// ── Entry point: called for every message_new event ───────────────────────────

/** Не чаще одного уточняющего запроса в VK на диалог: `peer` → момент проверки. */
const outboxProbeAt = new Map<number, number>();
const OUTBOX_PROBE_THROTTLE_MS = 60 * 1000;

/**
 * Это писал живой менеджер или сам бот?
 *
 * Признак `admin_author_id` есть только у сообщений, отправленных человеком из
 * интерфейса сообщества. Беда в том, что в событии LongPoll он приходит не
 * всегда — и ветка «менеджер пишет» молча не срабатывала: в разборе диалога от
 * 11.09 бот вклинился через ДВЕ МИНУТЫ после реплики менеджера, потому что
 * паузу никто не поставил.
 *
 * Поэтому, когда признака в событии нет, спрашиваем сам VK (`messages.getById`
 * — там поле есть всегда, проверено на истории того же диалога). Запрос
 * throttling'ом ограничен одним на диалог в минуту: очередь собственных
 * сообщений бота (квест шлёт их пачкой) не превращается в очередь запросов.
 */
async function isHumanOutbox(ctx: MessageContext, peer: number): Promise<boolean> {
  const inEvent =
    (ctx as any).adminAuthorId ??
    (ctx as any)?.message?.admin_author_id ??
    (ctx as any)?.payload?.admin_author_id;
  if (inEvent) return true;

  const messageId = (ctx as any).id ?? (ctx as any)?.payload?.id;
  if (!_vkApi || !messageId) return false;

  const last = outboxProbeAt.get(peer) ?? 0;
  if (Date.now() - last < OUTBOX_PROBE_THROTTLE_MS) return false;
  outboxProbeAt.set(peer, Date.now());

  try {
    const res = await _vkApi.messages.getById({ message_ids: messageId });
    const item = res?.items?.[0];
    return Boolean(item?.admin_author_id);
  } catch (err) {
    console.warn("[VK] support-pause: не спросили VK про автора сообщения:", (err as any)?.message ?? err);
    return false;
  }
}

/**
 * Исходящие сообщения сообщества (событие message_reply; в handleMessage —
 * страховка на message_new с out-флагом).
 *
 * Каждое сообщение живого менеджера ставит и ПРОДЛЕВАЕТ паузу: разговор живёт
 * сутками, и молчать бот должен ровно столько, сколько идёт разговор.
 * Сообщения самого бота паузу не трогают — иначе она самоподдерживалась бы.
 */
export async function handleOutboxMessage(ctx: MessageContext): Promise<void> {
  const peer = typeof (ctx as any).peerId === "number" ? (ctx as any).peerId : undefined;
  if (peer === undefined || peer <= 0) return;
  rememberVkOutbox(peer, ctx.text ?? "");
  const t = (ctx.text ?? "").trim().toLowerCase();
  if (RESUME_KEYWORDS.includes(t)) {
    // Менеджер вернул бота командой «+бот» из чата сообщества.
    await resumeSupport(peer);
    void rePromptAfterSupport(peer);
    return;
  }
  if (await isHumanOutbox(ctx, peer)) {
    // Живой менеджер пишет клиенту → бот замолкает (ставим/продлеваем паузу).
    await pauseSupport(peer, MANAGER_WRITES_REASON);
    // 🧠 Ответ менеджера — пример для ИИ (28.11.2026).
    if (_vkApi) void learnFromVkManager(_vkApi, peer);
  }
}

export async function handleMessage(ctx: MessageContext): Promise<void> {
  if (ctx.isOutbox) {
    await handleOutboxMessage(ctx);
    return; // never process community's own messages as user input
  }

  const vkUserId = ctx.senderId;
  const text     = ctx.text?.trim() ?? "";

  // ── (A) VK ref parameter — user clicked vk.me/club?ref=CODE ──────────────
  // VK can deliver the ref in several different fields depending on client/SDK version.
  const msgPayload = (ctx as any).messagePayload;
  const ref = (
    (ctx as any).ref ||
    msgPayload?.ref ||
    (ctx as any).startPayload ||
    (msgPayload?.command === "start" ? msgPayload?.ref : null)
  ) as string | undefined;

  // 🎟 Коды и приглашения (15.11.2026, ./codes-shop.ts): ref `r_<код>`,
  // кнопки `codes*` и текст «коды» — до активации кода WB по ref.
  if (await tryVkCodesShop(ctx, vkUserId, ref ?? null)) return;

  // 🔑 Шаги ключа без заказа (13.12.2026, пост «Игру и геймпасс создаём за
  // вас»): ref `key` или слово «ключ». Присланный потом ключ бот сохранит.
  if ((ref && ref.trim().toLowerCase() === "key") || (!ref && isKeyWord(text))) {
    await showVkQuest(ctx, keyStartScreen(), "key-start");
    // Кадры — вторым сообщением: шаги приходят сразу, картинки догружаются.
    void sendVkKeyAlbum(ctx, vkUserId);
    return;
  }

  if (ref) {
    await handleRefActivation(ctx, vkUserId, ref.trim().toUpperCase());
    return;
  }

  // ── 🔗 Контакты заказа: «да / не мой / убрать» (17.11.2026) ──────────────
  if (typeof msgPayload?.command === "string" && msgPayload.command.startsWith("oc_")) {
    const name = msgPayload.command === "oc_add" ? await vkGetName(vkUserId).catch(() => "") : "";
    if (await handleContactPayloadVk(ctx, vkUserId, msgPayload, name)) return;
  }

  // ── Б1: владелец кода подтверждает свою вторую площадку ──────────────────
  if (typeof msgPayload?.command === "string" && msgPayload.command.startsWith("xlink:")) {
    const parsed = parseXlinkPayload(msgPayload.command);
    if (!parsed) return;
    const presser = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
    if (!presser) {
      await ctx.reply("Не нашёл ваш профиль — напишите нам: https://t.me/RobloxBank_PA");
      return;
    }
    const result = await confirmXlink(db as any, {
      code: parsed.code,
      claimantUserId: parsed.claimantUserId,
      pressedByUserId: presser.id,
    });
    if (!result.ok) {
      await ctx.reply(result.reason === "not_owner"
        ? "Этот код уже не за вами."
        : "Не получилось связать — напишите нам: https://t.me/RobloxBank_PA");
      return;
    }
    await ctx.reply(stripHtml(xlinkOwnerConfirmedText(parsed.code, result.claimant.tgId ? "TG" : "VK")));
    if (result.claimant.tgId) {
      await tgSend(result.claimant.tgId, xlinkLinkedText(parsed.code, "VK"), { parse_mode: "HTML" }).catch(() => {});
    } else if (result.claimant.vkId) {
      await vkSend(result.claimant.vkId, stripHtml(xlinkLinkedText(parsed.code, "TG"))).catch(() => {});
    }
    return;
  }

  // ── 🆘 Support button payload ────────────────────────────────────────────
  if (msgPayload?.command === "support") {
    await triggerSupport(ctx, vkUserId, String(msgPayload.context ?? "general"));
    return;
  }

  // Нажал ДРУГУЮ кнопку, не описав проблему, — ожидание снимаем молча: иначе
  // следующее сообщение по своему делу уехало бы менеджеру как «проблема».
  if (typeof msgPayload?.command === "string") {
    const stale = await readIntake(intakeDb, intakeSubject(vkUserId));
    if (stale) await cancelIntake(intakeDb, intakeSubject(vkUserId));
  }

  // ── «Робуксов нет» — самопроверка до поддержки (23.10.2026) ─────────────
  // 24.10.2026: спрашиваем ЧИСЛО в Pending Robux (строка есть у всех, с
  // нулём), а «меньше номинала» принимаем только со скриншотом.
  if (msgPayload?.command === "rbx_chk" || msgPayload?.command === "rbx_where") {
    const first = msgPayload.command === "rbx_chk";
    const sc = await selfCheckContextVk(vkUserId);
    const btn = selfCheckButtons(sc);
    const kb = Keyboard.builder()
      .textButton({ label: btn.enough, payload: { command: "rbx_pend" }, color: "positive" })
      .row()
      .textButton({ label: btn.low, payload: { command: "rbx_low" }, color: "secondary" });
    if (first) kb.row().textButton({ label: btn.notFound, payload: { command: "rbx_where" }, color: "secondary" });
    await ctx.reply({
      message: first ? robuxSelfCheckText("plain", sc) : robuxPendingWhereText("plain", sc),
      keyboard: kb.inline(),
    });
    return;
  }
  // «Что на скриншоте?» (26.10.2026, зеркало TG).
  if (msgPayload?.command === PHOTO_KIND_CMD.review || msgPayload?.command === PHOTO_KIND_CMD.pending) {
    const held = vkPendingPhotoKind.get(vkUserId);
    vkPendingPhotoKind.delete(vkUserId);
    if (msgPayload.command === PHOTO_KIND_CMD.pending) {
      await ctx.reply({
        message: pendingPhotoReplyText("plain"),
        keyboard: Keyboard.builder()
          .textButton({ label: ROBUX_CONFIRM.label, payload: { command: ROBUX_CONFIRM.command }, color: "positive" })
          .row()
          .textButton({ label: NO_ROBUX_BUTTON, payload: { command: "rbx_chk" }, color: "secondary" })
          .inline(),
      });
      return;
    }
    if (!held || Date.now() - held.at > PHOTO_KIND_TTL_MS) {
      const hu = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true, balance: true, reviewBonusGrantedAt: true } }).catch(() => null);
      const he = hu ? await resolveReviewEligibility(hu) : null;
      if (he?.kind === "eligible") setState(vkUserId, { type: "AWAITING_REVIEW", orderId: he.orderId });
      await ctx.reply("📸 Пришлите скриншот отзыва ещё раз — фотографией, не файлом.");
      return;
    }
    await handleReviewScreenshot(ctx, vkUserId, undefined, held.url);
    return;
  }

  // Опрос «пришли ли робуксы?» (рассылка 26.10.2026): считаем ответ, дальше —
  // те же ветки, что у самопроверки (зеркало TG).
  const surveyCmd = msgPayload?.command;
  if (surveyCmd === SURVEY_CMD.got || surveyCmd === SURVEY_CMD.pending || surveyCmd === SURVEY_CMD.none) {
    const sc = await selfCheckContextVk(vkUserId);
    void recordSupportMetric(db as any, {
      type: surveyCmd === SURVEY_CMD.got ? SUPPORT_METRIC_EVENT.SURVEY_GOT
        : surveyCmd === SURVEY_CMD.pending ? SUPPORT_METRIC_EVENT.SURVEY_PENDING
        : SUPPORT_METRIC_EVENT.SURVEY_NONE,
      wbCode: sc.wbCode, via: "vk-bot",
    });
    if (surveyCmd === SURVEY_CMD.got) {
      await replyVkRobuxSurvey(ctx, vkUserId, "got");
      return;
    }
    msgPayload.command = surveyCmd === SURVEY_CMD.pending ? "rbx_pend" : "rbx_low";
  }
  if (msgPayload?.command === "rbx_pend") {
    await replyVkRobuxSurvey(ctx, vkUserId, "pend");
    return;
  }
  if (msgPayload?.command === "rbx_low") {
    await replyVkRobuxSurvey(ctx, vkUserId, "low");
    return;
  }

  // ── 🧭 Умный FAQ (15.11.2026): вопросы и кнопки по этапу заказа ─────────
  // Этап знаем — разделы кнопками (не простыня); этапа нет или «Другие» —
  // общий список ниже. Тексты и этапы — `bots/shared/smart-faq.ts`.
  if (msgPayload?.command === "faq" || msgPayload?.command === "faq_item") {
    const faqUser = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } }).catch(() => null);
    const faqOrder = faqUser ? await findRelevantOrder(faqUser.id).catch(() => null) : null;
    const stage = faqStage(faqOrder);
    const ctxLine = faqContextLines(faqOrder, stage, "plain").join("\n");
    if (msgPayload.command === "faq_item") {
      const key = String(msgPayload.key ?? "");
      const item = VK_FAQ_ITEMS.find((i) => i.key === key);
      if (item) {
        let answer = personalFaqAnswer(key, faqOrder, stage, "plain", "vk") ?? item.answer;
        if (key === "when_rbx" && stage === "done" && faqOrder?.completedAt) {
          answer += `\n\n📌 Ваш заказ на ${faqOrder.amount} R$ выкуплен ${fmtDateRu(new Date(faqOrder.completedAt))} — робуксы в Pending у Roblox.`;
        }
        const kb = Keyboard.builder();
        vkFaqNextRows(kb, faqOrder, stage);
        if (key === "when_rbx" || key === "how_gp") kb.urlButton({ label: PENDING_PAGE_BUTTON, url: PENDING_PAGE_URL }).row();
        kb.textButton({ label: "⬅️ Все вопросы", payload: { command: "faq" }, color: "secondary" })
          .textButton({ label: "👤 В моё меню", payload: { command: "menu" }, color: "secondary" });
        await ctx.reply({ message: `${item.label}\n\n${answer}`, keyboard: kb.inline() });
        return;
      }
    } else if (stage !== "none") {
      const kb = Keyboard.builder();
      for (const k of STAGE_KEYS[stage].slice(0, 4)) {
        const item = VK_FAQ_ITEMS.find((i) => i.key === k);
        if (!item) continue;
        const label = k === "price" ? `${item.label}${priceLabelSuffix(faqOrder, stage)}` : item.label;
        kb.textButton({ label: label.slice(0, 40), payload: { command: "faq_item", key: k }, color: "primary" }).row();
      }
      kb.urlButton({ label: PENDING_PAGE_BUTTON, url: PENDING_PAGE_URL }).row()
        .textButton({ label: "➕ Другие вопросы", payload: { command: "faq_all" }, color: "secondary" })
        .textButton({ label: "👤 В моё меню", payload: { command: "menu" }, color: "secondary" });
      await ctx.reply({ message: `❓ Частые вопросы\n\n${ctxLine}\n\nСверху — вопросы про ваш этап 👇`, keyboard: kb.inline() });
      return;
    }
  }

  // ── ❓ FAQ — self-service answers ─────────────────────────────────────────
  if (msgPayload?.command === "faq" || msgPayload?.command === "faq_all") {
    // Ф6.2: when_rbx персонализируется датой разблокировки последнего заказа.
    let whenRbxExtra = "";
    try {
      const faqUser = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
      const lastDone = faqUser
        ? await db.wbOrder.findFirst({
            where: { userId: faqUser.id, status: "COMPLETED", completedAt: { not: null } },
            orderBy: { completedAt: "desc" },
            select: { amount: true, completedAt: true },
          })
        : null;
      if (lastDone) {
        whenRbxExtra = `\n📌 Ваш заказ на ${lastDone.amount} R$ выкуплен ${fmtDateRu(new Date(lastDone.completedAt!))} — робуксы в Pending у Roblox.`;
      }
    } catch { /* персонализация — не повод ронять FAQ */ }

    const lines = ["❓ Частые вопросы\n", `📖 Что такое геймпасс и Pending — коротко и со скриншотами: ${PENDING_PAGE_URL}\n`];
    for (const item of VK_FAQ_ITEMS) {
      lines.push(`${item.label}\n${item.answer}${item.key === "when_rbx" ? whenRbxExtra : ""}\n`);
    }
    lines.push("💬 Не нашёл ответ? Напишите прямо сюда — ответим здесь, или в Telegram: https://t.me/RobloxBank_PA");
    await ctx.reply({
      message: lines.join("\n"),
      keyboard: Keyboard.builder()
        .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "primary" })
        .row()
        .urlButton({ label: PENDING_PAGE_BUTTON, url: PENDING_PAGE_URL })
        .row()
        // Ф6.1: кнопки бонусного FAQ-пункта (в TG — на самом пункте).
        .textButton({ label: "📸 Прислать отзыв", payload: { command: "review_hint" }, color: "primary" })
        .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "positive" })
        .row()
        .textButton({ label: "👤 В моё меню", payload: { command: "menu" }, color: "secondary" })
        .inline(),
    });
    return;
  }

  // ── 📸 review_hint — клиент тапнул «Отзыв → бонус к покупке» на COMPLETED ──
  if (msgPayload?.command === "review_hint") {
    const rhUser = await db.user.findUnique({
      where: { vkId: String(vkUserId) },
      select: { id: true, balance: true, reviewBonusGrantedAt: true },
    }).catch(() => null);
    if (rhUser) {
      const elig = await resolveReviewEligibility(rhUser);
      if (elig.kind === "eligible") {
        setState(vkUserId, { type: "AWAITING_REVIEW", orderId: elig.orderId });
      } else if (elig.kind === "already_granted" || elig.kind === "active_order") {
        await ctx.reply({ message: reviewIneligibleMessage(elig, { html: false }) });
        return;
      }
    }
    await ctx.reply({
      message:
        "📸 Оставьте отзыв на Wildberries с текстом и фото, сделайте скриншот и пришлите его сюда фотографией (не файлом).\n\n" +
        "После проверки +100 R$ появятся на бонусном балансе на 30 дней. Это не отдельная выдача и не бонус к покупке на WB: сумма автоматически добавится к следующей прямой покупке в боте или на robloxbank.ru.",
      keyboard: Keyboard.builder()
        .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "secondary" })
        .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "positive" })
        .inline(),
    });
    return;
  }

  // ── 👤 Buyer mini-profile hub ─────────────────────────────────────────────
  if (msgPayload?.command === "menu") {
    await sendVkBuyerMenu(ctx, vkUserId);
    return;
  }

  // ── 👁 GP-watch (+3): клиент подтверждает/отклоняет найденный геймпасс ─────
  if (msgPayload?.command === "gpw_ok" && msgPayload?.orderId) {
    // П2 (кейс DCTAKAJ/Эсмира): заказ уходит в очередь — старый стейт
    // AWAITING_LINK больше не нужен, иначе следующий текст юзера падал в
    // «Не удалось распознать. Напиши свой ник…».
    clearState(vkUserId);
    const res = await confirmGpWatch(String(msgPayload.orderId), vkActor(vkUserId));
    await ctx.reply(
      res.status === "ok"
        ? `✅ Отлично! Геймпасс ${res.passName} (${res.robux} R$) принят на ник ${res.nick}.\n\nЗаказ в очереди на выкуп — как только выкупим, сразу напишу сюда 💛`
        : res.status === "already"
        ? "✅ Этот заказ уже в работе — ничего делать не нужно."
        : res.status === "gone"
        ? "⚠️ Геймпасс сейчас не находится по этому нику. Проверьте, что он выставлен на продажу за нужную цену, и пришлите ссылку сюда."
        : res.status === "forbidden"
        ? "⚠️ Этот заказ привязан к другому аккаунту — действие отклонено."
        : "⚠️ Не получилось обработать. Пришлите ссылку на геймпасс сюда, помогу.",
    );
    return;
  }
  if (msgPayload?.command === "gpw_no" && msgPayload?.orderId) {
    // П2: чистим стейл и сразу взводим ввод ника — «пришли его сюда»
    // должно реально уводить следующий текст в ник-поиск.
    clearState(vkUserId);
    const declined = await declineGpWatch(String(msgPayload.orderId), vkActor(vkUserId));
    if (declined) {
      setState(vkUserId, { type: "AWAITING_ROBLOX_NICK", wbCode: declined.wbCode, denomination: declined.amount });
    }
    await ctx.reply("Понял 👍 Если знаете свой точный ник Roblox — пришлите его сюда, и я найду ваш геймпасс.");
    return;
  }

  // Accept "✅ Я подписался" as text only when the user is in AWAITING_LINK state
  // (old VK desktop clients that don't send inline-keyboard payloads). Without
  // the context guard any user sending that phrase would trigger a spurious sub-check.
  const lower = text.toLowerCase();
  const isSubConfirmText =
    (lower.includes("вступил") || lower.includes("подписал")) && getState(vkUserId)?.type === "AWAITING_LINK";
  // "resubmit" button from /status REJECTED keyboard
  if (msgPayload?.command === "resubmit" && msgPayload?.code) {
    const resubCode = String(msgPayload.code).toUpperCase();
    const user = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
    if (user) {
      const order = await db.wbOrder.findFirst({ where: { wbCode: resubCode, userId: user.id } });
      if (order && (order.status === "REJECTED" || order.status === "AWAITING_GAMEPASS")) {
        setState(vkUserId, { type: "AWAITING_LINK", wbCode: resubCode, denomination: order.amount });
        const passPrice = Math.ceil(order.amount / 0.7);
        await ctx.reply({
          message:
            `🔄 Исправление ссылки\n\n💎 Номинал: ${order.amount} R$\n` +
            `📌 Цена геймпасса: ${passPrice} R$\n\n` +
            `Пришлите свой ник в Roblox — найду геймпасс сам 🔎\nИли отправьте ссылку / Asset ID.\n\n` +
            `Если нужна помощь — https://t.me/RobloxBank_PA`,
          keyboard: Keyboard.builder()
            .textButton({ label: "🔎 Найти по моему нику Roblox", payload: { command: "find_gp_start" }, color: "primary" })
            .row()
            .textButton({ label: "❓ Частые вопросы", payload: { command: "faq" }, color: "secondary" })
            .inline(),
        });
        return;
      }
    }
    await ctx.reply("Заказ не найден или уже не требует исправления.\n\nЕсть вопросы? https://t.me/RobloxBank_PA");
    return;
  }

  if (msgPayload?.command === "check_sub" || isSubConfirmText) {
    try {
      if (!(await isVkSubscribed(ctx, vkUserId))) {
        await ctx.reply("Похоже, подписка ещё не прошла 🙈 Подпишитесь на сообщество и нажмите кнопку снова.");
        return;
      }
      const refToActivate = msgPayload?.ref;
      if (refToActivate) {
        // Came from the code-activation gate — continue activation
        await handleRefActivation(ctx, vkUserId, refToActivate);
        return;
      }
      if (msgPayload?.after === "start_direct" || popGateDirectPending(vkUserId)) {
        // Пришли из гейта «Купить напрямую» — продолжаем прямой заказ, а не
        // «отправь код ВБ» (шов 2 гейта, PLAN +5.D).
        await handleStartDirect(ctx, vkUserId);
        return;
      }
      // Came from the gamepass-submission gate — AWAITING_LINK state is still
      // active (or restorable). Known nick → «Найти у <ник>» buttons (шов 3).
      if (await sendPostSubscribeContinuation(ctx, vkUserId)) return;
      // Idle-гейт съел текст (код/ссылку/ник)? Переигрываем его штатно (шов 1).
      const stashed = popGateStash(vkUserId);
      if (stashed) {
        await handleIdleMessage(ctx, vkUserId, stashed);
        return;
      }
      await ctx.reply("✅ Подписка подтверждена! Теперь отправьте свой код с карточки Wildberries — бот выдаст инструкцию.");
      return;
    } catch (err) {
      console.error("[VK] check_sub handler failed:", err);
      await ctx.reply("Не удалось проверить подписку — попробуйте ещё раз через минуту.\n\nЕсли проблема повторяется — напишите нам: https://t.me/RobloxBank_PA");
      return; // don't fall through to the idle pipeline — avoids a second reply
    }
  }

  // ── 💬 Описание проблемы для поддержки ───────────────────────────────────
  // Кнопка «Поддержка» ожидание уже поставила; алерт в админку уходит отсюда —
  // вместе со словами человека (замечание владельца 18.10.2026).
  const intake = await readIntake(intakeDb, intakeSubject(vkUserId));
  if (intake) {
    if (isIntakeCancel(lower)) {
      await cancelIntake(intakeDb, intakeSubject(vkUserId));
      await ctx.reply(intakeCancelText());
      return;
    }
    const intakeState = getState(vkUserId);
    const intakeAwaitsNick =
      intakeState?.type === "AWAITING_LINK" ||
      intakeState?.type === "AWAITING_ROBLOX_NICK" ||
      intakeState?.type === "AWAITING_DIRECT_NICK_INPUT" ||
      intakeState?.type === "AWAITING_NICK_EDIT";
    const intakePhoto = messageHasPhoto(ctx);
    // Ввод флоу выигрывает у описания: «помогите, вот ссылка» должно доехать до
    // квеста, а скриншот отзыва/оплаты — до своей ветки, а не в поддержку.
    // Скриншот, который бот сам попросил («в Pending меньше суммы»), — всегда
    // менеджеру, даже если человек может получить бонус за отзыв (EP8VZDU, 26.10).
    // Фото при открытом обращении — в поддержку вместе с подписью; в отзывы — только
    // если человек сам нажал «📸 Прислать отзыв» (зеркало TG, 29.11.2026: W34975Z
    // прислал «Прошло 2 недели» со скрином — бот спросил «что на скриншоте?»,
    // принял его как отзыв, а обращение потерялось).
    const intakeIsFlow =
      looksLikeFlowInput(text, { passId: extractPassId(text) !== null, expectsNick: intakeAwaitsNick }) ||
      (intakePhoto && !intakeNeedsScreenshot(intake.contextKey) && intakeState?.type === "AWAITING_REVIEW");
    if (!intakeIsFlow && intakeNeedsScreenshot(intake.contextKey) && !intakePhoto) {
      // «В Pending меньше номинала» — только со скриншотом (владелец, 24.10.2026).
      await ctx.reply(robuxScreenshotRepeatText());
      return;
    }
    if (!intakeIsFlow) {
      // Барьер: «где робуксы» — вопрос про Pending, а не проблема. Ответ
      // «с нашей стороны всё» + самопроверка вместо алерта; robux_overdue пропускаем.
      if (
        intake.contextKey !== "robux_overdue" &&
        !intakePhoto &&
        isArrivalQuestion(text) &&
        await replyVkRobuxEta(ctx, vkUserId, { forceFull: true }).catch(() => false)
      ) {
        await cancelIntake(intakeDb, intakeSubject(vkUserId));
        return;
      }
      if (isUsableProblem(text, intakePhoto)) {
        const photo = intakePhoto ? await extractPhotoUrl(ctx) : undefined;
        await deliverSupportIntake(ctx, vkUserId, text, photo);
        return;
      }
      // «?» или пустое — это ещё не описание: просим ещё раз, алерт не шлём.
      await ctx.reply(intakeRepeatText());
      return;
    }
    await cancelIntake(intakeDb, intakeSubject(vkUserId));
  }

  // ── «Где мои робуксы?» — личный таймер заморозки Roblox (23.10.2026) ──────
  // Идёт ДО распознавания «позовите человека»: «где робуксы, помогите» — это
  // вопрос про срок, на него есть точный ответ. Пока с человеком говорит
  // менеджер — молчим, ввод прямого заказа не перехватываем.
  {
    const etaState = getState(vkUserId)?.type ?? "";
    if (
      !etaState.startsWith("AWAITING_DIRECT") &&
      isArrivalQuestion(text) &&
      !(await isSupportPaused(vkUserId)) &&
      await replyVkRobuxEta(ctx, vkUserId).catch((err) => { console.error("[VK] robux-eta failed:", err); return false; })
    ) {
      return;
    }
    // Заказ ещё не выкуплен — ответ не таймер, а этап заказа (24.10.2026).
    if (
      !etaState.startsWith("AWAITING_DIRECT") &&
      isArrivalQuestion(text) &&
      !(await isSupportPaused(vkUserId)) &&
      await vkHasActiveOrder(vkUserId)
    ) {
      await ctx.reply(activeOrderLeadText("plain"));
      await handleIdleMessage(ctx, vkUserId, "статус");
      void vkActiveOrderId(vkUserId).then((orderId) => recordSupportMetric(db as any, {
        type: SUPPORT_METRIC_EVENT.SELF_SERVED, orderId, via: "vk-bot", payload: { kind: "stage" },
      }));
      return;
    }
  }

  // ── 🤖 ИИ-поддержка (13.11.2026): вопрос своими словами. Стоит ДО «позовите
  // человека»: «помогите, не могу создать пасс» чаще решается ответом, чем
  // менеджером. Режим off/dry/on — `/support_mode vk …` в беседе админов.
  if (
    !msgPayload?.command &&
    // 📷 С 27.11.2026 фото с вопросом в подписи тоже к ИИ (не про отзыв/оплату).
    // Фото с подписью (кроме отзыва/оплаты) — к ИИ: «Прошло 2 недели» + скрин — жалоба, не отзыв (W34975Z).
    (!messageHasPhoto(ctx) || (text.trim().length >= 3 && !SCREENSHOT_OWN_FLOW_RE.test(text))) &&
    extractPassId(text) === null &&
    vkStateAllowsAi(getState(vkUserId)?.type) &&
    (looksLikeNickRequest(text) || !(await isSupportPaused(vkUserId))) &&
    await tryVkAi(vkUserId, text, {
      reply: (message) => ctx.reply(message),
      escalate: (problemText) => triggerSupport(ctx, vkUserId, "ai", { problemText }),
      firstName: () => vkGetName(vkUserId),
      // На шаге ключа ИИ знает, о чём бот просил (13.12.2026, `key-wait.ts`).
      ...(getState(vkUserId)?.type === "AWAITING_API_KEY" ? { step: keyStepForAi(keyAsks.get(vkUserId)) } : {}),
    }, messageHasPhoto(ctx) ? await extractPhotoUrl(ctx).then((u) => (u ? fetchSupportImage(u) : undefined)).catch(() => undefined) : undefined)
      .catch((err) => { console.error("[VK] ИИ-поддержка:", err); return false; })
  ) {
    return;
  }

  // ── Natural-language support request — user can reach a manager by simply
  // writing ("оператор", "поддержка", "помощь"…), not only via the button.
  // Skip when the message carries a recognisable gamepass link/ID — «помоги,
  // вот ссылка …» must reach the flow, not freeze the bot for 30 minutes.
  // Also skip when it carries an *eligible proof photo* — «помогите, вот мой
  // отзыв 📷» must route to the review/payment flow, not trigger support. ──
  if (
    text.length > 0 &&
    extractPassId(text) === null &&
    looksLikeSupportRequest(lower) &&
    !(messageHasPhoto(ctx) && await hasPendingProofPhoto(vkUserId))
  ) {
    if (await isSupportPaused(vkUserId)) {
      // Разговор с менеджером уже идёт. Раньше бот отвечал на КАЖДОЕ такое
      // сообщение — человек писал менеджеру, а получал бота. Теперь напоминаем
      // про живого человека один раз за окно паузы и молчим.
      if (shouldHintSupportPause(vkUserId)) {
        await ctx.reply("С вами на связи живой человек (не бот) — менеджер ответит прямо здесь 👇 Опиши, пожалуйста, свой вопрос одним сообщением.");
      }
    } else {
      // Человек уже описал проблему своими словами — спрашивать второй раз
      // невежливо: алерт уходит сразу и с этим текстом.
      await triggerSupport(ctx, vkUserId, "general", { problemText: text });
    }
    return;
  }

  // ── Live-support pause: stay silent on free text while a manager is handling
  // this chat, so the user's replies to the manager aren't parsed as links.
  // Button payload commands (start_direct, status, edit_nick, etc.) still work —
  // they are intentional user actions from inline keyboards, not free text.
  // The user can hand control back to the bot themselves with «+бот».
  if (await isSupportPaused(vkUserId)) {
    if (RESUME_KEYWORDS.includes(lower)) {
      await resumeSupport(vkUserId);
      void rePromptAfterSupport(vkUserId);
      return;
    }
    const hasKnownPayload = msgPayload?.command && typeof msgPayload.command === "string";
    // A photo is almost always *terminal proof* (review screenshot or direct
    // payment). Silently dropping it here was the "фото зависло" bug — the user
    // got no acknowledgement at all. Let an *eligible* proof photo fall through
    // to the photo-routing below; non-eligible photos (e.g. a screenshot meant
    // for the live manager) still stay silent so the bot doesn't hijack the chat.
    //
    // Терминальные для флоу ТЕКСТЫ тоже не глотаем: ссылка/ID геймпасса, WB-код,
    // ник Roblox (когда флоу ждёт ник). Раньше они молча пропадали на 30 минут —
    // клиент видел «бот не ищет по нику», менеджер не видел ничего.
    const pausedState = getState(vkUserId);
    const awaitsNick =
      pausedState?.type === "AWAITING_LINK" ||
      pausedState?.type === "AWAITING_ROBLOX_NICK" ||
      pausedState?.type === "AWAITING_DIRECT_NICK_INPUT" ||
      pausedState?.type === "AWAITING_NICK_EDIT";
    // Ключ Roblox — тоже терминальный ввод: пауза менеджера не должна его
    // глотать (8L3JCD5, 27.11.2026).
    const looksLikeFlowInput =
      classifyBuyerInput(text).kind === "api_key" ||
      extractPassId(text) !== null ||
      (/^[A-Za-z0-9]{7}$/.test(text.trim()) && /[A-Za-z]/.test(text.trim())) ||
      (awaitsNick && ROBLOX_NICK_RE.test(text.trim().replace(/^@/, ""))) ||
      // «Мой ник Ler4eg569847» — просьба сменить ник, её решает ИИ (JDDR6UB).
      looksLikeNickRequest(text);
    if (!hasKnownPayload && !looksLikeFlowInput && !(messageHasPhoto(ctx) && await hasPendingProofPhoto(vkUserId))) {
      // Не молчим совсем: один раз за окно паузы говорим, что происходит.
      if (shouldHintSupportPause(vkUserId)) {
        await ctx.reply("⏸ Сейчас с вами на связи менеджер — бот не вмешивается.\nВернуть бота: напишите «+бот».");
      }
      return;
    }
    if (hasKnownPayload) {
      console.log(`[VK] support-pause bypass: payload command "${msgPayload.command}" from vkUserId=${vkUserId}`);
    } else if (looksLikeFlowInput) {
      console.log(`[VK] support-pause bypass: flow-input text from vkUserId=${vkUserId}`);
    } else {
      console.log(`[VK] support-pause bypass: eligible proof photo from vkUserId=${vkUserId}`);
    }
  }

  // ── (B) State machine dispatch ────────────────────────────────────────────
  const state = getState(vkUserId);

  // Edge case: VK sends "Начать" without a parsed ref — user opened chat manually
  // or tapped the Start button without a ?ref= param.
  if (!ref && (text === "Начать" || text.toLowerCase() === "start")) {
    // 1. If already in AWAITING_LINK, remind user about pending code
    if (state?.type === "AWAITING_LINK") {
      const passPrice = Math.ceil(state.denomination / 0.7);
      const custStatus = await getCustomerStatus(String(vkUserId), "VK");
      const firstName = await vkGetName(vkUserId);
      const isDirect = state.wbCode.startsWith("DIR-");
      const startGuideUrl = isDirect
        ? `https://robloxbank.ru/guide?source=direct`
        : `https://robloxbank.ru/guide?source=wb&skip=1&code=${state.wbCode}`;
      const awUserData = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { robloxUsername: true } });
      const awNick = awUserData?.robloxUsername;
      const awNickLine = awNick ? `\n🎮 Ник: ${awNick}` : "";
      const awKb = Keyboard.builder()
        .urlButton({ label: "📖 ОТКРЫТЬ МОЮ ИНСТРУКЦИЮ", url: startGuideUrl })
        .row();
      if (awNick) {
        awKb.textButton({ label: `✅ Найти у ${awNick}`, payload: { command: "find_gp_saved" }, color: "positive" })
            .row()
            .textButton({ label: "🔎 Другой ник", payload: { command: "find_gp_start" }, color: "primary" });
      } else {
        awKb.textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" });
      }
      await ctx.reply({
        message:
          `${getGreeting(custStatus, firstName)}\n` +
          `✅ Код активирован! 📌 Цена геймпасса: ${passPrice} R$${awNickLine}\n\n` +
          `📖 Откройте свою персональную инструкцию — заказ оформляется там же: создайте геймпасс и найдите его по нику Roblox 🔎\n` +
          `👉 ${startGuideUrl}\n\n` +
          `🔔 Здесь, в боте, придут уведомления о заказе.`,
        keyboard: awKb.inline(),
      });
      return;
    }

    // 2. Try to recover a pending WB code from DB. Orphan codes (CLAIMED by
    // site auth.ts but no order yet) are caught up via handleRefActivation —
    // it sends the full welcome with the instruction link and creates the
    // provisional order, so we return immediately on "handled".
    const outcome = await tryRestoreState(vkUserId, ctx);
    if (outcome === "handled") return;
    if (outcome === "restored") {
      const restoredState = getState(vkUserId) as { type: "AWAITING_LINK"; wbCode: string; denomination: number };
      const passPrice = Math.ceil(restoredState.denomination / 0.7);
      const custStatus = await getCustomerStatus(String(vkUserId), "VK");
      const firstName = await vkGetName(vkUserId);
      const isDirect = restoredState.wbCode.startsWith("DIR-");
      const restoredGuideUrl = isDirect
        ? `https://robloxbank.ru/guide?source=direct`
        : `https://robloxbank.ru/guide?source=wb&skip=1&code=${restoredState.wbCode}`;
      // One-tap: gamepass already picked on the website → offer confirm.
      if (await vkOfferPreselectedGamepass(ctx, restoredState.wbCode, passPrice, restoredGuideUrl)) return;
      const resUser = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { robloxUsername: true } });
      const resNick = resUser?.robloxUsername;
      const resNickLine = resNick ? `\n🎮 Ник: ${resNick}` : "";
      const resKb = Keyboard.builder()
        .urlButton({ label: "📖 ОТКРЫТЬ МОЮ ИНСТРУКЦИЮ", url: restoredGuideUrl })
        .row();
      if (resNick) {
        resKb.textButton({ label: `✅ Найти у ${resNick}`, payload: { command: "find_gp_saved" }, color: "positive" })
             .row()
             .textButton({ label: "🔎 Другой ник", payload: { command: "find_gp_start" }, color: "primary" });
      } else {
        resKb.textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" });
      }
      await ctx.reply({
        message:
          `${getGreeting(custStatus, firstName)}\n` +
          `✅ Код активирован · цена геймпасса ${passPrice} R$${resNickLine}\n\n` +
          `📖 Вот ваша персональная инструкция — заказ оформляется там же: создайте геймпасс и найдите его по нику Roblox 🔎\n\n` +
          `🔔 Здесь, в боте, вы получите уведомления о заказе — приняли → выкупаем → готово.`,
        keyboard: resKb.inline(),
      });
      return;
    }

    // 3. No pending code — greet based on loyalty status
    const custStatus = await getCustomerStatus(String(vkUserId), "VK");
    console.log(`[VK] Начать command: vkUserId=${vkUserId}, isReturning=${custStatus.isReturning}`);
    if (custStatus.isReturning) {
      const firstName = await vkGetName(vkUserId);
      await ctx.reply({
        message: getIdleGreeting(custStatus, firstName) + "\n\nНужна помощь? Напишите прямо сюда — ответим здесь 👇 Если удобнее в Telegram: https://t.me/RobloxBank_PA",
        keyboard: Keyboard.builder()
          .textButton({ label: "📊 Мой заказ",         payload: { command: "status" },       color: "primary"   })
          .row()
          .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" },  color: "positive"  })
          .row()
          .textButton({ label: "❓ Частые вопросы",   payload: { command: "faq" }, color: "secondary" })
          .inline(),
      });
      return;
    }

    const coldGroupId  = process.env.VK_GROUP_ID;
    const coldGroupUrl = coldGroupId ? `https://vk.com/club${coldGroupId}` : "https://vk.com";
    await ctx.reply({
      message:
        "👋 Привет! Я бот RobloxBank — помогу получить робуксы 💎\n\n" +
        `⭐ Подпишитесь на наше сообщество 👇 ${SUB_GATE_WHY}\n\n` +
        `${coldGroupUrl}\n\n` +
        "🔑 Есть код с WB-карты? Напишите его прямо сюда.\n" +
        "💎 Нет кода? Можно купить Robux напрямую — без карты WB, быстрее и выгоднее.",
      keyboard: Keyboard.builder()
        .urlButton({ label: "🔔 Подписаться", url: coldGroupUrl })
        .row()
        .textButton({ label: "✅ Я вступил", payload: { command: "check_sub" }, color: "positive" })
        .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "positive" })
        .row()
        .textButton({ label: "❓ Частые вопросы", payload: { command: "faq" }, color: "secondary" })
        .inline(),
    });
    return;
  }

  // ── Direct order payload commands ─────────────────────────────────────────
  if (msgPayload?.command === "start_direct") {
    await handleStartDirect(ctx, vkUserId);
    return;
  }
  // «Всё равно куплю» — обход экрана «сначала закончим оплаченный заказ».
  if (msgPayload?.command === "start_direct_any") {
    // Согласие помним: иначе тап по паку вернёт человека на рельсу, и выйти
    // из неё будет нельзя вовсе.
    corridorOverride.allow(vkUserId);
    await handleStartDirect(ctx, vkUserId, { force: true });
    return;
  }
  if (msgPayload?.command === "direct_pack") {
    const packAmt = typeof msgPayload.amount === "number" ? msgPayload.amount : NaN;
    if (!isNaN(packAmt) && DIRECT_PACKS.includes(packAmt)) {
      // Клавиатура с паками живёт в диалоге вечно: тап по старому сообщению —
      // это вход в платную воронку мимо `handleStartDirect`. Рельса стоит и тут.
      if (await corridorHoldShown(ctx, vkUserId)) return;
      await handleDirectPackSelect(ctx, vkUserId, packAmt);
    }
    return;
  }
  // «📋 Все паки» — полный каталог (PLAN +5.C)
  if (msgPayload?.command === "direct_catalog") {
    const cu = await db.user.findUnique({
      where: { vkId: String(vkUserId) },
      select: { balance: true, bonusExpiresAt: true, rubleDiscount: true },
    }).catch(() => null);
    const cRaw = cu?.balance ?? 0;
    const cExpired = cu?.bonusExpiresAt ? cu.bonusExpiresAt <= new Date() : false;
    const cBonus = cRaw > 0 && !cExpired ? cRaw : 0;
    await ctx.reply({
      message: "📋 Все паки — выберите количество:",
      keyboard: buildVkPackCatalogKb(cBonus, cu?.rubleDiscount ?? 0),
    });
    return;
  }
  if (msgPayload?.command === "direct_confirm") {
    await handleDirectConfirm(ctx, vkUserId, false);
    return;
  }
  if (msgPayload?.command === "direct_confirm_nb") {
    await handleDirectConfirm(ctx, vkUserId, true);
    return;
  }
  if (msgPayload?.command === "direct_custom") {
    setState(vkUserId, { type: "AWAITING_DIRECT_AMOUNT" });
    const customKb = Keyboard.builder();
    customKb.textButton({ label: "◀️ К пакам", payload: { command: "start_direct" }, color: "secondary" });
    customKb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    await ctx.reply({
      message: `✏️ Своё количество\n\nВведите количество робуксов от ${CUSTOM_MIN} до ${CUSTOM_MAX.toLocaleString("ru-RU")}:`,
      keyboard: customKb.inline(),
    });
    return;
  }
  if (msgPayload?.command === "direct_cancel") {
    clearState(vkUserId);
    const cancelKb = Keyboard.builder();
    cancelKb.textButton({ label: "💎 Заказать снова", payload: { command: "start_direct" }, color: "positive" });
    await ctx.reply({ message: "Заказ отменён.", keyboard: cancelKb.inline() });
    return;
  }
  if (msgPayload?.command === "direct_back") {
    const backState = getState(vkUserId);
    if (!backState) {
      await handleStartDirect(ctx, vkUserId);
      return;
    }
    const st = backState.type;
    if (st === "AWAITING_DIRECT_CONFIRM") {
      await handleStartDirect(ctx, vkUserId);
    } else if (st === "AWAITING_DIRECT_NICK" || st === "AWAITING_DIRECT_NICK_INPUT") {
      // Ф4: без экрана «Бонус» предыдущий шаг ника — выбор пака
      // (handleDirectPackSelect при bonus=0 снова прыгнул бы на ник — цикл).
      if (backState.hasBonusStep) await handleDirectPackSelect(ctx, vkUserId, backState.amount);
      else await handleStartDirect(ctx, vkUserId);
    } else if (st === "AWAITING_DIRECT_GAMEPASS") {
      const fd = { amount: backState.amount, totalAmount: backState.totalAmount, bonus: backState.bonus, rubleDiscount: backState.rubleDiscount, rublePrice: backState.rublePrice, hasBonusStep: backState.hasBonusStep };
      await showVkNickStep(ctx, vkUserId, fd);
    } else if (st === "AWAITING_DIRECT_SUMMARY") {
      const fd = { amount: backState.amount, totalAmount: backState.totalAmount, bonus: backState.bonus, rubleDiscount: backState.rubleDiscount, rublePrice: backState.rublePrice, hasBonusStep: backState.hasBonusStep };
      if (backState.robloxUsername) {
        setState(vkUserId, { type: "AWAITING_DIRECT_NICK", ...fd });
        await handleVkDirectNickResolved(ctx, vkUserId, backState.robloxUsername);
      } else {
        await showVkNickStep(ctx, vkUserId, fd);
      }
    } else {
      await handleStartDirect(ctx, vkUserId);
    }
    return;
  }
  if (msgPayload?.command === "direct_nick_ok") {
    const nickState = getState(vkUserId);
    if (!nickState || nickState.type !== "AWAITING_DIRECT_NICK") {
      await ctx.reply("⏳ Сессия истекла. Начните заново.");
      return;
    }
    const savedNick = msgPayload.nick as string;
    if (!savedNick) { await ctx.reply("Ошибка — начните заново."); return; }
    await handleVkDirectNickResolved(ctx, vkUserId, savedNick);
    return;
  }
  if (msgPayload?.command === "direct_nick_new") {
    const nickState = getState(vkUserId);
    if (!nickState || (nickState.type !== "AWAITING_DIRECT_NICK" && nickState.type !== "AWAITING_DIRECT_NICK_INPUT" && nickState.type !== "AWAITING_DIRECT_GAMEPASS" && nickState.type !== "AWAITING_DIRECT_SUMMARY")) {
      await ctx.reply("⏳ Сессия истекла. Начните заново.");
      return;
    }
    setState(vkUserId, { type: "AWAITING_DIRECT_NICK_INPUT", amount: nickState.amount, totalAmount: nickState.totalAmount, bonus: nickState.bonus, rubleDiscount: nickState.rubleDiscount, rublePrice: nickState.rublePrice, hasBonusStep: nickState.hasBonusStep });
    const kb = Keyboard.builder();
    kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
    kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    await ctx.reply({ message: "🎮 Введите ник Roblox\n\nНапишите его в чат:", keyboard: kb.inline() });
    return;
  }
  if (msgPayload?.command === "direct_gp_pick" && typeof msgPayload.passId === "string") {
    await handleVkDirectGpPick(ctx, vkUserId, msgPayload.passId);
    return;
  }
  /* Пересчёт заказа под цену уже созданного пасса — зеркало TG `dir_requote`. */
  if (msgPayload?.command === "direct_requote") {
    const st = getState(vkUserId);
    if (!st || st.type !== "AWAITING_DIRECT_SUMMARY") {
      await ctx.reply("⏳ Сессия истекла. Начните заново.");
      return;
    }
    const q = requoteForPass({
      passPrice: st.gamepassRobux ?? 0,
      bonus: st.bonus,
      rubleDiscount: st.rubleDiscount,
    });
    if (!q) {
      await ctx.reply("Под этот пасс заказ не собрать — сделайте пасс нужной цены.");
      return;
    }
    setState(vkUserId, { ...st, amount: q.amount, totalAmount: q.totalAmount, rublePrice: q.rublePrice });
    await showVkSummary(
      ctx,
      { totalAmount: q.totalAmount, bonus: st.bonus, rubleDiscount: st.rubleDiscount, rublePrice: q.rublePrice, hasBonusStep: st.hasBonusStep },
      st.robloxUsername, st.gamepassId, st.gamepassRobux ?? q.passPrice, st.gamepassName,
    );
    return;
  }

  /* «Сделайте пасс за меня» в прямом заказе. */
  if (msgPayload?.command === "direct_key") {
    await startVkDirectKey(ctx, vkUserId, typeof msgPayload.nick === "string" ? msgPayload.nick : undefined);
    return;
  }
  if (msgPayload?.command === "direct_key_saved") {
    await startVkDirectStoredKey(ctx, vkUserId, typeof msgPayload.nick === "string" ? msgPayload.nick : undefined);
    return;
  }

  if (msgPayload?.command === "direct_submit") {
    await handleVkDirectSubmit(ctx, vkUserId);
    return;
  }
  if (msgPayload?.command === "direct_pay" && msgPayload?.intentId && msgPayload?.method) {
    const intentId = String(msgPayload.intentId);
    const method = String(msgPayload.method) as BotPaymentMethod;
    if (!["SITE", "BOT_ACQUIRING", "MANUAL_TRANSFER"].includes(method)) {
      await ctx.reply("Некорректный способ оплаты.");
      return;
    }
    try {
      await startVkBotPayment(ctx, vkUserId, intentId, method);
    } catch (error) {
      console.error("[VK] payment choice failed:", error);
      await replyVkPaymentFailure(ctx, intentId, error, false);
    }
    return;
  }
  if (msgPayload?.command === "direct_cancel_intent" && msgPayload?.intentId) {
    const intentId = String(msgPayload.intentId);
    const owned = await assertOwnsIntent<{
      status: string; robloxUsername: string; totalAmount: number;
    }>(vkActor(vkUserId), intentId, { status: true, robloxUsername: true, totalAmount: true });
    if (!owned.ok) {
      await ctx.reply(owned.reason === "forbidden" ? "⛔ Эта заявка не ваша." : "Заявка уже обработана.");
      return;
    }
    const intent = owned.entity;
    if (intent.status !== "PENDING") { await ctx.reply("Заявка уже обработана."); return; }
    await db.directIntent.update({ where: { id: intentId }, data: { status: "CANCELLED" } });
    const kb = Keyboard.builder();
    kb.textButton({ label: "💎 Заказать снова", payload: { command: "start_direct" }, color: "positive" });
    await ctx.reply({ message: "❌ Заявка отменена.", keyboard: kb.inline() });
    await Promise.allSettled(
      (await adminTargets("direct", { loud: false })).map((t) => tgSend(t.chatId, `❌ Заявка ${escapeHtml(intent.robloxUsername)} · ${intent.totalAmount} R$ отменена покупателем (VK).`, t.extra))
    );
    return;
  }
  if (msgPayload?.command === "edit_nick") {
    setState(vkUserId, { type: "AWAITING_NICK_EDIT" });
    await ctx.reply("🎮 Введите новый ник Roblox:");
    return;
  }
  if (msgPayload?.command === "user_cancel_direct" && msgPayload?.orderId) {
    const ucdOrderId = String(msgPayload.orderId);
    const ucdOrder = await db.wbOrder.findUnique({
      where: { id: ucdOrderId },
      include: { user: { select: { id: true, vkId: true, balance: true } } },
    });
    if (!ucdOrder) { await ctx.reply("Заказ не найден."); return; }
    if (ucdOrder.status !== "AWAITING_PAYMENT") {
      await ctx.reply("Этот заказ уже нельзя отменить.");
      return;
    }
    if (ucdOrder.user?.vkId !== String(vkUserId)) {
      await ctx.reply("⛔ Это не ваш заказ.");
      return;
    }
    const updateData: any = {};
    const baseAmount = ucdOrder.amount;
    // Restore bonus if any was applied (amount > pack denomination)
    const dirCodeRec = await db.wbCode.findFirst({ where: { code: ucdOrder.wbCode } });
    const bonusApplied = dirCodeRec ? baseAmount - dirCodeRec.denomination : 0;
    if (bonusApplied > 0) updateData.balance = (ucdOrder.user.balance ?? 0) + bonusApplied;

    await db.$transaction(async (tx: any) => {
      // Статус и его журнал — в одной транзакции с возвратом бонуса (13.12.2026).
      const move = planOrderMove({
        orderId: ucdOrderId, from: ucdOrder.status, to: "REJECTED", actor: "client:vk",
        reason: "Отменён покупателем", data: { rejectionReason: "Отменён покупателем" },
      });
      await tx.wbOrder.update({ where: { id: ucdOrderId }, data: move.data });
      if (move.event) await tx.orderEvent.create(move.event);
      if (Object.keys(updateData).length > 0) {
        await tx.user.update({ where: { id: ucdOrder.user.id }, data: updateData });
      }
    });
    await ctx.reply({
      message: `❌ Заказ на ${baseAmount} R$ отменён.\n\nЕсли хотите — создайте новый заказ.`,
      keyboard: Keyboard.builder()
        .textButton({ label: "💎 Заказать напрямую", payload: { command: "start_direct" }, color: "positive" })
        .inline(),
    });
    // Notify admins via TG
    const fullName = await vkGetName(vkUserId);
    const adminText =
      `❌ <b>Заказ <code>${ucdOrder.wbCode}</code> отменён покупателем</b>\n` +
      `👤 ${vkDialogLink(vkUserId, escapeHtml(fullName))} (VK)\n` +
      `💎 ${baseAmount} R$`;
    await Promise.allSettled((await adminTargets("direct", { loud: false })).map((t) => tgSend(t.chatId, adminText, t.extra)));
    return;
  }

  // ── 🔎 Find gamepass by Roblox nick (item 7) ───────────────────────────────
  // ── Квест «что нашли → как сделаем» ─────────────────────────────────────
  if (msgPayload?.command === "quest_ok") {
    await handleQuestConfirm(ctx, vkUserId);
    return;
  }
  if (msgPayload?.command === "quest_fork") {
    await handleQuestFork(ctx, vkUserId);
    return;
  }
  // Ключ с другого аккаунта: робуксы — на владельца ключа (11.12.2026).
  if (msgPayload?.command === "quest_key_owner") {
    await handleVkKeyOwnerSwitch(ctx, vkUserId);
    return;
  }
  if (msgPayload?.command === "quest_key" || msgPayload?.command === "quest_key_retry") {
    await handleQuestKey(ctx, vkUserId);
    return;
  }
  if (msgPayload?.command === "quest_key_saved") {
    await handleQuestStoredKey(ctx, vkUserId);
    return;
  }
  if (msgPayload?.command === "find_gp_start") {
    await handleFindGpStart(ctx, vkUserId);
    return;
  }
  // ── 🔎 Auto-search by saved Roblox nick ───────────────────────────────────
  if (msgPayload?.command === "find_gp_saved") {
    await handleFindGpSaved(ctx, vkUserId);
    return;
  }
  // ── 🔗 Поиск по нику не нашёл — принимаем ссылку на геймпасс ─────────────
  if (msgPayload?.command === "send_gp_link") {
    await handleSendGpLink(ctx, vkUserId);
    return;
  }
  // ── 🔎 Re-check the nick the user already entered (probableNick) ──────────
  if (msgPayload?.command === "find_gp_recheck") {
    await handleFindGpRecheck(ctx, vkUserId);
    return;
  }
  // ── ✏️ Change nick / gamepass on an order that isn't bought yet ────────────
  if (msgPayload?.command === "change_nick") {
    await handleChangeNick(ctx, vkUserId);
    return;
  }
  if (msgPayload?.command === "gp_pick" && typeof msgPayload.passId === "string") {
    await handleGpPick(ctx, vkUserId, msgPayload.passId);
    return;
  }
  // ── 📦 Несколько живых заказов у одного покупателя: выбор и возврат к списку ──
  if (msgPayload?.command === "order_pick" && typeof msgPayload.code === "string") {
    await handleOrderPick(ctx, vkUserId, msgPayload.code);
    return;
  }
  if (msgPayload?.command === "orders_list") {
    const listUser = await db.user.findUnique({
      where: { vkId: String(vkUserId) },
      select: { id: true },
    });
    const orders = listUser ? await findActiveOrders(listUser.id) : [];
    if (orders.length === 0) {
      await ctx.reply("Активных заказов нет. Есть код с карточки WB? Напишите его сюда.");
      return;
    }
    if (orders.length === 1) {
      await handleOrderPick(ctx, vkUserId, orders[0].wbCode);
      return;
    }
    clearState(vkUserId);
    await replyOrderPicker(ctx, orders);
    return;
  }
  // П2 (стейл-стейт): стейты, привязанные к заказу, могли отстать от БД —
  // gpw_ok, attach из TWA или выкуп уже перевели заказ дальше, а Map-стейт
  // остался и съедал любой текст формат-ошибкой (кейс DCTAKAJ: «❤️❤️» →
  // «Напиши свой ник…» при заказе давно в очереди). Перепроверяем статус.
  // Ветка ключа идёт ПЕРЕД ником и ссылкой: ключ — длинная строка, и в разборе
  // ника он получил бы «ник не похож на ник Roblox».
  // 📷 Фото без подписи на шаге, где бот ждёт ТЕКСТ (ключ, ссылку, ник), —
  // не ввод, а «смотрите, что у меня» (13.12.2026, RPYW7XB: фото ошибки Roblox
  // получило «Жду ссылку на вашу игру»). Смотрит ИИ, не вышло — менеджер.
  {
    const step = textStepOf(state?.type);
    if (step && !text && messageHasPhoto(ctx)) {
      await handleVkStepScreenshot(ctx, vkUserId, step);
      return;
    }
  }

  // Ключ в прямом заказе — своя ветка: возврат идёт к подтверждению заказа.
  if (state?.type === "AWAITING_DIRECT_API_KEY") {
    await handleVkDirectApiKey(ctx, vkUserId, text);
    return;
  }

  if (state?.type === "AWAITING_API_KEY") {
    const sweep = await sweepStaleVkOrderState(ctx, vkUserId, state.wbCode, text);
    if (sweep === "replied") return;
    if (sweep === "cleared") {
      await handleIdleMessage(ctx, vkUserId, text);
      return;
    }
    // Ждали ключ, а пришла ссылка на пасс или ник — отвечаем на присланное
    // (20.10.2026, тот же фикс, что в TG).
    if (await routeVkOffKeyInput(ctx, vkUserId, state, text)) return;
    await handleVkApiKeyInput(ctx, vkUserId, text, {
      wbCode: state.wbCode,
      denomination: state.denomination,
      nick: state.nick,
    });
    return;
  }

  // Ключ ВНЕ шага ключа (пропустил кнопку, бот перезапустился, поддержка
  // сказала «пришли ключ боту») — заказ и ник берём из базы.
  if (!String(state?.type ?? "").startsWith("AWAITING_DIRECT") && classifyBuyerInput(text).kind === "api_key") {
    await handleVkStrayApiKey(ctx, vkUserId, text);
    return;
  }

  if (state?.type === "AWAITING_ROBLOX_NICK" || state?.type === "AWAITING_LINK") {
    const sweep = await sweepStaleVkOrderState(ctx, vkUserId, state.wbCode, text);
    if (sweep === "replied") return;
    if (sweep === "cleared") {
      // Валидный WB-код — стейт снят, уходим в штатный маршрут (PRIORITY-1 активация).
      await handleIdleMessage(ctx, vkUserId, text);
      return;
    }
    if (state.type === "AWAITING_ROBLOX_NICK") {
      await handleRobloxNickInput(ctx, vkUserId, text, state.wbCode, state.denomination);
      return;
    }
    await handleGamepassLink(ctx, vkUserId, text, state.wbCode, state.denomination, {
      viaManualLink: state.viaManualLink,
    });
    return;
  }

  // ── Direct order amount input ──────────────────────────────────────────────
  if (state?.type === "AWAITING_DIRECT_RECEIPT") {
    if (!RECEIPT_EMAIL_RE.test(text) || text.length > 254) {
      await ctx.reply("⚠️ Не похоже на email. Проверьте адрес и пришлите ещё раз, например: name@example.com");
      return;
    }
    const paymentState = state;
    clearState(vkUserId);
    vkReceiptEmails.set(vkUserId, text.trim());
    try {
      await completeVkBotPayment(ctx, vkUserId, paymentState.intentId, paymentState.method, text.trim());
    } catch (error) {
      console.error("[VK] bot payment create failed:", error);
      await replyVkPaymentFailure(ctx, paymentState.intentId, error, true);
    }
    return;
  }

  // ── Direct order amount input ──────────────────────────────────────────────
  if (state?.type === "AWAITING_DIRECT_AMOUNT") {
    await handleDirectAmountInput(ctx, vkUserId, text);
    return;
  }
  // AWAITING_DIRECT_CONFIRM: user should use buttons; if they type text, do nothing
  if (state?.type === "AWAITING_DIRECT_CONFIRM") {
    await ctx.reply({
      message: "Используйте кнопки выше для подтверждения или отмены.",
      keyboard: Keyboard.builder()
        .textButton({ label: "✅ Подтвердить", payload: { command: "direct_confirm" }, color: "positive" })
        .textButton({ label: "◀️ Назад",       payload: { command: "direct_back"    }, color: "secondary" })
        .textButton({ label: "❌ Отменить",    payload: { command: "direct_cancel"  }, color: "negative" })
        .inline(),
    });
    return;
  }
  // AWAITING_DIRECT_NICK_INPUT: user is typing a Roblox nick for the new direct flow
  if (state?.type === "AWAITING_DIRECT_NICK_INPUT") {
    // Ссылка вместо ника — тот же запасной вход, что и в WB-коридоре:
    // поиск по нику не видит пасс в скрытом плейсе, а ссылка на него есть.
    // Только ссылочные формы — голое число здесь всё ещё ник.
    const dirPassId = parseGamepassUrl(text);
    if (dirPassId) {
      await handleVkDirectGamepassLink(ctx, vkUserId, dirPassId);
      return;
    }
    const nick = text.replace(/^@/, "").trim();
    if (!ROBLOX_NICK_RE.test(nick)) {
      const kb = Keyboard.builder();
      kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
      kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
      await ctx.reply({ message: "⚠️ Ник Roblox: 3–20 символов (буквы, цифры, _). Или пришлите ссылку на геймпасс — тоже подойдёт:", keyboard: kb.inline() });
      return;
    }
    await handleVkDirectNickResolved(ctx, vkUserId, nick);
    return;
  }
  // AWAITING_DIRECT_GAMEPASS — экран «чего не хватает»: аккаунт уже найден, и
  // текстом принимаем Pass ID (как «🔢 Он у меня уже есть» в коридоре ВБ),
  // ссылку или другой ник.
  if (state?.type === "AWAITING_DIRECT_GAMEPASS") {
    const passId = parseGamepassRef(text);
    if (passId) {
      await handleVkDirectGamepassLink(ctx, vkUserId, passId);
      return;
    }
    const nick = text.replace(/^@/, "").trim();
    if (ROBLOX_NICK_RE.test(nick)) {
      await handleVkDirectNickResolved(ctx, vkUserId, nick);
      return;
    }
    await ctx.reply("Пришли Pass ID геймпасса, ссылку на него или другой ник — или выберите кнопку выше ☝️");
    return;
  }
  // AWAITING_DIRECT_NICK / AWAITING_DIRECT_SUMMARY: use buttons
  if (state?.type === "AWAITING_DIRECT_NICK" || state?.type === "AWAITING_DIRECT_SUMMARY") {
    await ctx.reply("Используйте кнопки выше ☝️");
    return;
  }
  // AWAITING_NICK_EDIT: user editing their nick from /menu
  if (state?.type === "AWAITING_NICK_EDIT") {
    clearState(vkUserId);
    const nick = text.replace(/^@/, "").trim();
    if (!ROBLOX_NICK_RE.test(nick)) {
      setState(vkUserId, { type: "AWAITING_NICK_EDIT" });
      await ctx.reply("⚠️ Ник Roblox: 3–20 символов (буквы, цифры, _). Попробуйте ещё раз:");
      return;
    }
    const { resolveRobloxUserId } = await import("../shared/roblox");
    const rId = await resolveRobloxUserId(nick);
    if (!rId) {
      setState(vkUserId, { type: "AWAITING_NICK_EDIT" });
      await ctx.reply(`❌ Пользователь ${nick} не найден на Roblox. Проверьте написание.`);
      return;
    }
    await db.user.updateMany({ where: { vkId: String(vkUserId) }, data: { robloxUsername: nick } });
    await ctx.reply(`✅ Ник сохранён: ${nick}`);
    return;
  }

  // ── Direct order payment screenshot (BEFORE review routing) ───────────────
  if (messageHasPhoto(ctx) || state?.type === "AWAITING_DIRECT_PAYMENT") {
    const photoUser = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
    if (photoUser) {
      const payOrder = state?.type === "AWAITING_DIRECT_PAYMENT"
        ? await db.wbOrder.findUnique({ where: { id: state.orderId } })
        : await db.wbOrder.findFirst({
            where: {
              userId: photoUser.id,
              status: "PAYMENT_PENDING",
              isDirectOrder: true,
              OR: [
                { paymentAttempts: { some: { provider: "MANUAL_TRANSFER", status: "INITIATED" } } },
                { paymentAttempts: { none: {} } },
              ],
            },
            orderBy: { createdAt: "desc" },
          });
      if (payOrder?.status === "PAYMENT_PENDING") {
        console.log(`[VK] payment screenshot routing: vkUserId=${vkUserId} orderId=${payOrder.id}`);
        await handleDirectPaymentScreenshot(ctx, vkUserId, photoUser, payOrder.id);
        return;
      }
    }
  }

  if (messageHasPhoto(ctx)) {
    console.log(`[VK] photo routing: vkUserId=${vkUserId} state=${state?.type ?? "none"}`);
    // Отзыв ли это? Сразу — только после кнопки «📸 Прислать отзыв»
    // (AWAITING_REVIEW). Иначе спрашиваем: скрин Pending уходил как отзыв (26.10).
    if (state?.type !== "AWAITING_REVIEW" && await hasPendingProofPhoto(vkUserId)) {
      const url = await extractPhotoUrl(ctx);
      if (url) {
        vkPendingPhotoKind.set(vkUserId, { url, at: Date.now() });
        await ctx.reply({
          message: photoKindQuestionText("plain"),
          keyboard: Keyboard.builder()
            .textButton({ label: PHOTO_KIND_BUTTONS.review, payload: { command: PHOTO_KIND_CMD.review }, color: "positive" })
            .row()
            .textButton({ label: PHOTO_KIND_BUTTONS.pending, payload: { command: PHOTO_KIND_CMD.pending }, color: "secondary" })
            .inline(),
        });
        return;
      }
    }
    await handleReviewScreenshot(ctx, vkUserId, state?.type === "AWAITING_REVIEW" ? state.orderId : undefined);
    return;
  }

  if (state?.type === "AWAITING_REVIEW") {
    clearState(vkUserId);
    console.log(`[VK] AWAITING_REVIEW text-escape: vkUserId=${vkUserId}, falling through to idle`);
  }

  // ── (C) No active state — DB-derived status / help message ───────────────
  // "status" button payload routes to the same handler as the "статус" keyword.
  const effectiveText = msgPayload?.command === "status" ? "статус" : text;
  await handleIdleMessage(ctx, vkUserId, effectiveText);
}

/** ✏️ Окно «Изменить заказ» (`change-nick-window.ts`). */
const changeNickWindow = createChangeNickWindow();

/**
 * П2 (стейл-стейт): перед обработкой стейта, привязанного к заказу
 * (AWAITING_LINK / AWAITING_ROBLOX_NICK), перепроверяем статус заказа в БД.
 * Терминальные события (gpw_ok, attach из TWA, выкуп) могли перевести заказ
 * дальше, а Map-стейт остался.
 *  - "valid"   — заказ всё ещё ждёт геймпасс (AWAITING_GAMEPASS/REJECTED) или
 *                БД недоступна: обрабатываем штатно;
 *  - "cleared" — стейт снят, текст (валидный WB-код) должен уйти обычным маршрутом;
 *  - "replied" — стейт снят, юзеру честно отвечено по фактическому статусу.
 */
async function sweepStaleVkOrderState(
  ctx: MessageContext,
  vkUserId: number,
  wbCode: string,
  text: string,
): Promise<"valid" | "cleared" | "replied"> {
  let order: any = null;
  try {
    order = await db.wbOrder.findFirst({
      where: { wbCode },
      select: { status: true, wbCode: true },
    });
  } catch { return "valid"; }
  if (!order || order.status === "AWAITING_GAMEPASS" || order.status === "REJECTED") return "valid";
  // ✏️ Покупатель сам нажал «Изменить заказ» — заказ в очереди менять можно (JDDR6UB).
  if (changeNickWindow.allows(vkUserId, order.wbCode, order.status)) return "valid";

  clearState(vkUserId);
  // План относился к заказу, который уже уехал дальше: держать его — значит
  // дать «Подтвердить» оформить набор по чужому, уже неактуальному разбору.
  clearQuestPlan(vkUserId);

  // Валидный существующий WB-код не глотаем — пусть активируется штатно.
  if (/^[A-Za-z0-9]{7}$/.test(text) && /[A-Za-z]/.test(text)) {
    const codeExists = await db.wbCode.findFirst({
      where: { code: { equals: text.toUpperCase(), mode: "insensitive" } },
      select: { id: true },
    }).catch(() => null);
    if (codeExists) return "cleared";
  }

  const statusKb = Keyboard.builder()
    .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "primary" })
    .inline();
  if (order.status === "PENDING" || order.status === "IN_PROGRESS") {
    await ctx.reply({
      message:
        `✅ По заказу ${order.wbCode} всё уже принято — он в очереди на выкуп, ничего присылать не нужно.\n\n` +
        `Как выкупим — сразу напишу сюда 💛`,
      keyboard: statusKb,
    });
  } else if (order.status === "COMPLETED") {
    await ctx.reply({
      message: `🎉 Заказ ${order.wbCode} уже выполнен!\n\nХотите ещё робуксов? Оформите прямой заказ — без карты WB, быстрее и выгоднее.`,
      keyboard: Keyboard.builder()
        .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "positive" })
        .row()
        .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "primary" })
        .inline(),
    });
  } else if (order.status === "AWAITING_PAYMENT" || order.status === "PAYMENT_PENDING") {
    await ctx.reply({
      message: `💳 Заказ ${order.wbCode} ждёт оплату — реквизиты выше в чате. После оплаты пришлите скрин сюда.`,
      keyboard: statusKb,
    });
  } else {
    await ctx.reply({
      message: `ℹ️ Статус заказа ${order.wbCode} изменился — проверьте кнопкой ниже.`,
      keyboard: statusKb,
    });
  }
  return "replied";
}

/**
 * Website Step-9 handoff (VK). Two cases when the user picked a gamepass on the
 * site:
 *   1. The site already materialised the order (PENDING/processing) → show
 *      "заказ оформлен, слежу за статусом", not another buy prompt.
 *   2. Still AWAITING_GAMEPASS/REJECTED → offer the one-tap "выкупаем?" as a
 *      fallback (routes into gp_pick → handleGpPick, full validation runs).
 * Returns true when something was shown.
 */
async function vkOfferPreselectedGamepass(
  ctx: MessageContext,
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
      await ctx.reply({
        message:
          `✅ Заказ уже оформлен — ваш геймпасс принят! 🙌\n\n` +
          `🔑 Код ВБ: ${code}\n` +
          `📊 Слежу за статусом: приняли → выкупаем → готово ✨\n\n` +
          `Как только выкупим — сразу напишу сюда.`,
        keyboard: Keyboard.builder()
          .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "positive" })
          .row()
          .textButton({ label: "💎 Купить ещё напрямую", payload: { command: "start_direct" }, color: "primary" })
          .inline(),
      });
      return true;
    }

    // Case 2 — fallback one-tap offer.
    await ctx.reply({
      message:
        `🎯 Вы уже выбрали геймпасс на сайте!\n\n` +
        `Выкупаем его за ${passPrice} R$? Жмите «✅ Да» — проверю и оформлю заказ.`,
      keyboard: Keyboard.builder()
        .textButton({ label: `✅ Да, выкупаем (${passPrice} R$)`, payload: { command: "gp_pick", passId: gpId }, color: "positive" })
        .row()
        .textButton({ label: "🔎 Выбрать другой", payload: { command: "find_gp_start" }, color: "primary" })
        .row()
        .urlButton({ label: "📖 Инструкция", url: guideUrl })
        .inline(),
    });
    return true;
  } catch (err: any) {
    console.error("[VK] vkOfferPreselectedGamepass:", err?.message ?? err);
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// A — Activation via ref link
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `?ref=WBHELP` — пришёл из инструкции, кода при себе нет.
 *
 * Пара к Telegram-ветке `wbhelp`. Сначала показываем ЕГО заказ, если он есть:
 * человек чаще всего просто потерял ссылку. Если заказа нет — просим код с
 * карточки или код доставки из чата WB; общий велком здесь читается как
 * «твоего заказа у нас нет».
 */
async function handleHelpRef(ctx: MessageContext, vkUserId: number): Promise<void> {
  const user = await db.user
    .findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } })
    .catch(() => null);
  if (user) {
    const live = await db.wbOrder.findFirst({
      where: { userId: user.id, status: { in: ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS"] } },
      orderBy: { createdAt: "desc" },
      select: { wbCode: true },
    }).catch(() => null);
    if (live) {
      // «статус» — тот же вход, что у кнопки «📊 Мой заказ»: покупатель с живым
      // заказом должен увидеть его, а не просьбу прислать код, который у него
      // уже принят.
      await handleIdleMessage(ctx, vkUserId, "статус");
      return;
    }
  }
  await ctx.reply({
    message:
      "Привет! 👋 Вы открыли меня со страницы инструкции — заказа за вами я пока не вижу.\n\n" +
      "Пришлите сюда одно из двух, и я его найду:\n" +
      "🔑 код с карточки WB — 7 символов, буквы и цифры\n" +
      "📦 код доставки — цифры из чата Wildberries, тот самый, которым закрывают доставку\n\n" +
      "Просто отправьте его сообщением — разберусь сам.",
    keyboard: Keyboard.builder()
      .urlButton({ label: "📖 Где взять код", url: "https://robloxbank.ru/guide?source=wb" })
      .row()
      .textButton({ label: "💬 Не нашёл код — помогите", payload: { command: "support", context: "wbhelp_no_code" }, color: "secondary" })
      .inline(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Б1: код гейта открывает заказ на любой площадке
// ─────────────────────────────────────────────────────────────────────────────

/** Спросить владельца кода там, где он есть: в TG или здесь же, в VK. */
async function askCodeOwnerFromVk(
  owner: CodeOwner,
  code: string,
  claimantUserId: string,
  claimantLabel: string,
): Promise<void> {
  const text = xlinkOwnerAskText(code, escapeHtml(claimantLabel), "VK");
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
 * Код предъявлен во ВКонтакте, а числится за другим профилем.
 *
 * Зеркало `settleForeignCodeClaim` из TG-бота: правила одни (`resolveCodeClaim`),
 * различаются только способ ответить человеку и клавиатура.
 */
async function settleForeignCodeClaimVk(
  ctx: MessageContext,
  vkUserId: number,
  code: string,
  denomination: number | null,
  claimantName: string,
): Promise<"proceed" | "handled"> {
  const vkId = String(vkUserId);
  const claimant = await db.user.findUnique({ where: { vkId }, select: { id: true, name: true } });
  const verdict = await resolveCodeClaim(db as any, {
    code,
    claimantUserId: claimant?.id ?? null,
    provider: "VK",
  });
  if (verdict.kind === "free" || verdict.kind === "mine") return "proceed";

  const claimantLabel = claimantName || `vk:${vkId}`;
  const notifyAdmins = (kind: "linked" | "asked" | "conflict", reason?: ConflictReason) =>
    // Красный по одному коду — не чаще раза в час: тупик человек жмёт повторно.
    // 15.11.2026: «перешёл на вторую площадку» и «просят открыть» админам не шлём —
    // делать нечего, решает владелец кода. Остался только второй аккаунт.
    (kind !== "conflict" || !allowConflictAlert(code)) ? Promise.resolve([]) : adminTargets(kind === "conflict" ? "action" : "feed", { loud: kind === "conflict" }).then((targets) => Promise.allSettled(targets.map((t) => tgSend(t.chatId, xlinkAdminNotice({
      kind, code, denomination, ownerLabel: escapeHtml(verdict.ownerLabel),
      claimantLabel: escapeHtml(claimantLabel), platform: "VK", reason,
    }), t.extra)))).catch(() => undefined);

  if (verdict.kind === "conflict") {
    // 🔗 Второй аккаунт на этой площадке (17.11.2026) — предложить подключить его к заказу.
    if (await offerInBotVk(ctx, vkUserId, code).catch((error) => {
      console.warn("[VK] контакты заказа:", (error as Error)?.message ?? error);
      return false;
    })) return "handled";
    await ctx.reply(stripHtml(xlinkConflictText()) + "\nhttps://t.me/RobloxBank_PA");
    void notifyAdmins("conflict", verdict.reason);
    return "handled";
  }

  if (verdict.kind === "ask_owner") {
    const claimantUser = claimant ?? await db.user.create({ data: { vkId, name: claimantName || null } });
    await askCodeOwnerFromVk(verdict.owner, code, claimantUser.id, claimantLabel).catch((error) =>
      console.warn("[VK] xlink: владельцу не ушло:", error?.message ?? error));
    await ctx.reply(stripHtml(xlinkWaitingText()));
    void notifyAdmins("asked");
    return "handled";
  }

  try {
    await linkClaimantToCodeOwner(db as any, {
      ownerUserId: verdict.owner.id,
      provider: "VK",
      subject: vkId,
      name: claimantName || null,
      method: "gate-code-bearer",
    });
  } catch (error) {
    console.error("[VK] xlink: слияние не прошло:", (error as Error)?.message ?? error);
    await ctx.reply(stripHtml(xlinkConflictText()) + "\nhttps://t.me/RobloxBank_PA");
    void notifyAdmins("conflict", "claimant_has_own_orders");
    return "handled";
  }
  await ctx.reply(stripHtml(xlinkLinkedText(code, verdict.owner.tgId ? "TG" : null)));
  void notifyAdmins("linked");
  return "proceed";
}

/**
 * Закреп «Код вашего заказа» (01.11.2026, зеркало TG). `messages.pin` в
 * диалоге сообщества с человеком VK разрешает не везде — не вышло, карточка
 * просто остаётся в чате.
 */
async function pinOrderCodeVk(ctx: MessageContext, vkUserId: number, code: string, denomination: number): Promise<void> {
  try {
    const sent: any = await ctx.reply(orderPinText({ code, amount: denomination, stage: "wait", format: "plain" }));
    const cmid = sent?.conversationMessageId ?? sent?.conversation_message_id;
    if (_vkApi && cmid) {
      await _vkApi.messages.pin({ peer_id: vkUserId, conversation_message_id: cmid });
      // Дальше карточку правит свип (bots/shared/order-pin.ts) по мере выкупа.
      await recordOrderPin(db, code, { platform: "VK", chatId: String(vkUserId), cmid, stage: "wait" });
    }
  } catch (err) {
    console.warn("[VK] закреп кода заказа:", (err as Error)?.message ?? err);
  }
}

/**
 * «Робуксы поступили» / «вижу в Pending» / «не вижу» — один ответ на кнопку бота
 * и на ref с сайта (`RBXGOT` / `RBXLOW`, кольцо Pending в ЛК, 13.12.2026).
 * Отзыв просим, только когда клиент видит робуксы (`reviewPitchDue`).
 */
async function replyVkRobuxSurvey(ctx: MessageContext, vkUserId: number, kind: "got" | "pend" | "low"): Promise<void> {
  const [user, sc] = await Promise.all([
    db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { reviewBonusGrantedAt: true } }).catch(() => null),
    selfCheckContextVk(vkUserId),
  ]);
  if (kind === "got") {
    // 🎁 Одна карточка: спасибо + отзыв с бонусом + купить напрямую (15.11.2026).
    const reviewPending = reviewPitchDue(user, sc.wbCode);
    const kb = Keyboard.builder();
    if (reviewPending) kb.textButton({ label: "📸 Прислать отзыв", payload: { command: "review_hint" }, color: "primary" }).row();
    kb.textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "positive" });
    await ctx.reply({ message: robuxGotCardText({ reviewPending, bonus: REVIEW_BONUS_AMOUNT, fmt: "plain" }), keyboard: kb.inline() });
    return;
  }
  if (kind === "pend") {
    const askReview = reviewPitchDue(user, sc.wbCode);
    const kb = Keyboard.builder();
    if (askReview) kb.textButton({ label: "📸 Прислать отзыв", payload: { command: "review_hint" }, color: "primary" }).row();
    kb.textButton({ label: ROBUX_CONFIRM.label, payload: { command: ROBUX_CONFIRM.command }, color: "positive" });
    await ctx.reply({
      message: robuxPendingSeenText("plain", { reviewBonus: askReview ? REVIEW_BONUS_AMOUNT : null }),
      keyboard: kb.inline(),
    });
    return;
  }
  await openIntake(intakeDb, intakeSubject(vkUserId), {
    platform: "VK",
    contextKey: ROBUX_LOW_PENDING_CONTEXT,
    wbCode: sc.wbCode ?? undefined,
    denomination: sc.amount ?? undefined,
  });
  await ctx.reply(robuxScreenshotRequestText("plain", sc));
}

async function handleRefActivation(
  ctx: MessageContext,
  vkUserId: number,
  rawCode: string
): Promise<void> {
  // Гость со страницы инструкции без кода (`?ref=WBHELP`). Кода у него нет, в
  // базе искать нечего — но и «код не найден» ему говорить не за что. Сначала
  // смотрим, нет ли за ним заказа, потом просим то, чем заказ находится.
  if (rawCode === VK_HELP_REF) {
    await handleHelpRef(ctx, vkUserId);
    return;
  }
  // ⏳ Кольцо Pending в ЛК сайта (13.12.2026): те же ответы, что на кнопки бота.
  if (rawCode === "RBXGOT" || rawCode === "RBXLOW") {
    await replyVkRobuxSurvey(ctx, vkUserId, rawCode === "RBXGOT" ? "got" : "low");
    return;
  }

  const isGuideMode = rawCode.startsWith("GD") && rawCode.length === 9;
  const code = isGuideMode ? rawCode.substring(2) : rawCode;

  // Case-insensitive code lookup
  const wbCode = await db.wbCode.findFirst({
    where: { code: { equals: code, mode: "insensitive" } },
  });
  if (!wbCode) {
    await ctx.reply("❌ Код не найден. Проверьте правильность ввода на карточке.\n💡 Часто путают букву «О» и цифру «0» — проверьте эти символы в коде.\n\nНужна помощь? Напишите прямо сюда — ответим здесь 👇 Если удобнее в Telegram: https://t.me/RobloxBank_PA");
    return;
  }

  // Заказ на WB отменён, деньги вернулись покупателю: активировать нечего.
  if (isRevokedCode(wbCode)) {
    await ctx.reply(`🚫 ${REVOKED_CODE_REFUSAL}\n\nНапишите прямо сюда — разберёмся 👇`);
    return;
  }
  // Block only when code was truly completed (isUsed=true + userId set).
  // isUsed=false + userId set = TG provisional claim — don't block VK activation.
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
      await ctx.reply({
        message: done
          ? `✅ Заказ выполнен — спасибо! 🎉\n\nХотите ещё робуксов? 💎`
          : `✅ Заказ оформлен — ваш геймпасс принят! 🙌\n\n` +
            `🔑 Код ВБ: ${code}\n` +
            `📊 Слежу за статусом: приняли → выкупаем → готово ✨\n\n` +
            `Как только выкупим — сразу напишу сюда.`,
        keyboard: Keyboard.builder()
          .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "positive" })
          .row()
          .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "primary" })
          .inline(),
      });
      return true;
    };

    const owner = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
    let justLinked = false;
    if (owner && owner.id === wbCode.userId) {
      if (await greetOwnerIfPlaced(owner.id)) return;
    } else {
      // Б1: код за другим профилем — чаще всего тот же человек со второй площадки.
      const claimantName = await vkGetName(vkUserId);
      if (await settleForeignCodeClaimVk(ctx, vkUserId, wbCode.code, wbCode.denomination, claimantName) === "handled") return;
      justLinked = true;
      const linked = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
      if (linked && await greetOwnerIfPlaced(linked.id)) return;
    }
    // Зеркало TG: после «нашёл твой заказ» фраза «код уже активирован» читается
    // как сбой. Ведём в «Мой заказ», а не в тупик.
    if (justLinked) {
      await ctx.reply({
        message: "📊 Заказ открыт здесь. Нажмите «Мой заказ» — покажу, на чём он сейчас.",
        keyboard: Keyboard.builder()
          .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "positive" })
          .inline(),
      });
      return;
    }
    await ctx.reply("⚠️ Этот код уже был активирован.\n\nЕсли карточка ваша — напишите нам: https://t.me/RobloxBank_PA");
    return;
  }

  // Fetch real name from VK API. У MessageContext нет свойства `vk` —
  // прежний `(ctx as any).vk.api` всегда падал в TypeError, и каждый новый
  // юзер записывался в БД как «VK User». vkGetName ходит в API по токену;
  // её фолбэк «VK #<id>» ниже самолечится (update при следующем контакте).
  const fullName = await vkGetName(vkUserId);

  // Lazy registration — always persist the real name
  let user = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
  /** Покупателя завели прямо сейчас — строка «новый клиент» в карточке DBS. */
  let userIsNew = false;
  if (!user) {
    userIsNew = true;
    user = await db.user.create({
      data: { vkId: String(vkUserId), name: fullName },
    });
  } else if (!user.name || user.name.startsWith("VK #")) {
    user = await db.user.update({
      where: { vkId: String(vkUserId) },
      data:  { name: fullName },
    });
  }

  // Код числится за другим профилем — Б1 решает, тупик это или вторая площадка.
  if (wbCode.status === "CLAIMED" && wbCode.userId && wbCode.userId !== user.id) {
    if (await settleForeignCodeClaimVk(ctx, vkUserId, wbCode.code, wbCode.denomination, fullName) === "handled") return;
    user = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
    if (!user) return;
  }

  // Bonus balance is NOT applied to WB-code orders — strictly for direct bot orders only.
  const totalAmount = wbCode.denomination;
  const passPrice = Math.ceil(totalAmount / 0.7);
  const custStatus = await getCustomerStatus(String(vkUserId), "VK");
  const firstName = fullName.split(" ")[0] || "друг";
  const greetLine = getGreeting(custStatus, firstName);

  setState(vkUserId, { type: "AWAITING_LINK", wbCode: wbCode.code, denomination: totalAmount });

  // ── Provisional order: claim code + notify admins BEFORE subscription gate ──
  // Mirrors TG flow — user identity is captured even if they skip the sub check.
  let provisionalCreated = false;
  let provisionalOrderId: string | null = null;
  /** Заказ существовал и висел на служебном аккаунте — мы его перевесили. */
  let adoptedExistingOrder = false;
  try {
    await db.$transaction(async (tx: any) => {
      const existingOrder = await tx.wbOrder.findUnique({
        where: { wbCode: wbCode.code },
        include: { user: { select: { tgId: true } } },
      });
      if (existingOrder) {
        // Зеркало TG: выкуп, открытый оператором из консоли DBS, висит на
        // служебном аккаунте. Приход настоящего покупателя должен его забрать,
        // иначе человек так и не получит ни уведомлений, ни «Мой заказ» (F3).
        if (isServiceOwned(existingOrder.user)) {
          await tx.wbOrder.update({
            where: { id: existingOrder.id },
            data: {
              userId: user.id,
              adminNote: `[ПРИВЯЗКА ${new Date().toISOString().slice(0, 10)} авто] покупатель пришёл по коду сам (VK)`
                + (existingOrder.adminNote ? `\n${existingOrder.adminNote}` : ""),
            },
          });
          await tx.wbCode.update({ where: { code: wbCode.code }, data: { userId: user.id } });
          adoptedExistingOrder = true;
        }
        return;
      }
      await tx.wbCode.update({
        where: { code: wbCode.code },
        data: { userId: user.id, status: "CLAIMED", isUsed: false },
      });
      const created = await tx.wbOrder.create({
        data: {
          amount: totalAmount,
          gamepassUrl: null,
          status: "AWAITING_GAMEPASS",
          platform: "VK",
          userId: user.id,
          wbCode: wbCode.code,
          orderSource: await resolveWbOrderSource(tx, wbCode.code),
          // Ник сюда НЕ подставляется — зеркало TG. `robloxUsername` означает
          // «робуксы придут на этот аккаунт», а у покупателя двух карточек
          // второй заказ обычно для другого аккаунта Roblox (кейс 21.08).
        },
      });
      provisionalOrderId = created.id;
      provisionalCreated = true;
    });
  } catch (err) {
    console.error("[VK] Provisional order creation failed:", err);
  }

  // 15.11.2026: увед «покупатель нашёлся сам» (🟢) убран — заказ перевесился сам.

  // DBS-заказ уже ведёт живую карточку: активация кода для него — шаг воронки,
  // а не задача, и уходит строкой в её таймлайн вместо второго сообщения об
  // одном и том же заказе.
  const foldedIntoDbsCard = provisionalCreated
    ? await noteDbsBuyerSignedIn(db, wbCode.code, "VK", {
        display: fullName,
        url: vkCommunityDialogUrl(vkUserId),
        isNew: userIsNew,
      }).catch(() => false)
    : false;

  // «Код активирован» — хроника, в беседы с 30.11.2026 не пишется (chronicleInChat).
  if (provisionalCreated && !foldedIntoDbsCard && chronicleInChat()) {
    try {
      const notifySource = await resolveWbOrderSource(db, wbCode.code);
      // Единый язык уведомлений админам. Мяч на стороне покупателя: 🟡 «waiting».
      const notifyText = formatAdminNotice({
        marker: "waiting",
        zone: notifySource === "WB_DBS" ? "DBS" : "WB",
        title: "код активирован — ждём геймпасс",
        lines: [
          orderRef({ code, denomination: totalAmount }, [`геймпасс ${passPrice} R$`]),
          wbDbsBadgeLine(notifySource).trim() || null,
          isGuideMode ? `📖 Режим: <b>Инструкция</b>` : null,
          `📘 VK · ${vkDialogLink(vkUserId, escapeHtml(fullName))}`,
        ],
        next: "покупатель присылает ссылку на геймпасс — бот напомнит трижды",
      });

      const targets = await adminTargetsForNotice({ marker: "waiting", zone: "WB" });
      // Карточка активации — КОРЕНЬ ветки обычного WB-заказа: карточка выкупа
      // придёт ответом на неё, а не вторым отдельным делом об одном коде.
      const sent = await Promise.allSettled(targets.map((t) => tgSend(t.chatId, notifyText, t.extra)));
      if (provisionalOrderId) {
        await recordOrderCardRoot(db, provisionalOrderId, Object.fromEntries(
          targets.map((t, index) => {
            const result = sent[index];
            return [t.key, result.status === "fulfilled" ? tgMessageId(result.value) : null];
          }),
        ));
      }
    } catch (err) {
      console.error("[VK] Admin provisional notify error:", err);
    }
  }

  // ── Subscription gate (after order is created so admin always gets the lead) ──
  if (!(await isVkSubscribed(ctx, vkUserId))) {
    await sendVkSubPrompt(ctx, rawCode, totalAmount);
    return;
  }

  const vkGuideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${code}`;
  // One-tap: gamepass already picked on the website → offer confirm.
  if (await vkOfferPreselectedGamepass(ctx, code, passPrice, vkGuideUrl)) return;
  // Ник со страницы кода — сразу разбор аккаунта (11.12.2026).
  if (await runVkGateNickSearch(ctx, vkUserId, code, totalAmount)) return;
  // Returning user with saved nick — show it and offer auto-search.
  //
  // Только когда заказ один. Вторая карточка почти всегда берётся на другой
  // аккаунт Roblox, и кнопка «✅ Найти у <прошлый ник>» толкает оформить её на
  // тот же — ровно то, на что пожаловалась покупательница 21.08.
  const vkParallelOrders = await findActiveOrders(user.id);
  const vkMultiOrder = vkParallelOrders.length > 1;
  const vkSavedNick = vkMultiOrder ? null : user.robloxUsername;
  const vkNickLine = vkSavedNick ? `\n🎮 Ник: ${vkSavedNick}` : "";
  const vkMultiLine = vkMultiOrder
    ? `\n\n📦 Активных заказов: ${vkParallelOrders.length} — они независимы. Для этого кода укажите ник Roblox, на который придут робуксы именно по нему.`
    : "";
  // Порядок кнопок = порядок шагов: сначала проверка аккаунта (она часто
  // закрывает заказ без единого действия), инструкция — вторым входом.
  const kb = Keyboard.builder();
  if (vkSavedNick) {
    kb.textButton({ label: `✅ Найти у ${vkSavedNick}`, payload: { command: "find_gp_saved" }, color: "positive" })
      .row()
      .textButton({ label: "🔎 Другой ник", payload: { command: "find_gp_start" }, color: "primary" });
  } else {
    kb.textButton({ label: "🔎 Проверить мой аккаунт", payload: { command: "find_gp_start" }, color: "positive" });
  }
  kb.row().urlButton({ label: "📖 Открыть инструкцию", url: vkGuideUrl });
  if (vkMultiOrder) {
    kb.row().textButton({ label: "📦 Мои заказы", payload: { command: "orders_list" }, color: "secondary" });
  }
  await pinOrderCodeVk(ctx, vkUserId, code, totalAmount);
  await ctx.reply({
    message:
      greetLine + `\n` +
      `✅ Код ${code} активирован · номинал ${totalAmount} R$${vkNickLine}\n\n` +
      `🔎 Начнём с ника Roblox: посмотрю, что у вас уже выставлено — часто заказ собирается из готового и создавать ничего не нужно. Если нужно — покажу, что именно, и дам выбрать способ.\n\n` +
      `📖 Та же проверка и инструкция со скринами — на сайте.` +
      vkMultiLine,
    keyboard: enforceVkInlineKbLimits(kb.inline(), "vk-code-activated"),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// B1 — Collect gamepass URL
// ─────────────────────────────────────────────────────────────────────────────

async function handleGamepassLink(
  ctx: MessageContext,
  vkUserId: number,
  input: string,
  wbCode: string,
  denomination: number,
  opts: { viaManualLink?: boolean; parts?: PlanPart[] } = {},
): Promise<void> {
  const passId = extractPassId(input);

  if (!passId) {
    // The bot's own prompts promise «пришли свой ник — найду геймпасс сам».
    // Honor that: nick-looking text routes into the nick search instead of
    // a format error.
    if (ROBLOX_NICK_RE.test(input.trim().replace(/^@/, ""))) {
      await handleRobloxNickInput(ctx, vkUserId, input, wbCode, denomination);
      return;
    }
    void recordBuyerDeadEnd(stepDb, { wbCode, via: "vk-bot", reason: "link_format", sentLength: input.length, sent: input });
    const fmtGuideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${wbCode}`;
    await ctx.reply({
      message:
        "⚠️ Не удалось распознать.\n\n" +
        "Подойдёт любое из двух:\n" +
        "• свой ник в Roblox (латиница, 3–20 символов) — найду геймпасс сам;\n" +
        "• ссылка на геймпасс или его номер — оформлю прямо по ней.\n\n" +
        "📖 Как создать геймпасс и найти ник — в инструкции:",
      keyboard: Keyboard.builder()
        .urlButton({ label: "📖 ИНСТРУКЦИЯ", url: fmtGuideUrl })
        .row()
        .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" })
        .row()
        .textButton({ label: GP_LINK_LABEL, payload: { command: "send_gp_link" }, color: "secondary" })
        .inline(),
    });
    return;
  }

  // ── Roblox API validation ─────────────────────────────────────────────
  // Warn the user — validation can take 10–30 s via bridge/retries.
  const checkingMsg: any = await ctx.reply("⏳ Проверяем геймпасс…");
  // Edit-in-place (пункт F): первый ответ ветки редактируется в «⏳ Проверяем…».
  const showResult = buildVkEditInPlace(ctx, vkUserId, checkingMsg);
  // Заказ может закрываться НЕСКОЛЬКИМИ пассами (2000 = 1500 + 500, либо размен
  // по тому, что уже выставлено). Тогда цена основного пасса сверяется с
  // номиналом ЕГО части: прайс-гард заказа к разбитому заказу неприменим по
  // построению — так же считает и сайт (`/api/wb-code/select-gamepass`).
  const parts = opts.parts && opts.parts.length > 1 ? opts.parts : null;
  const expectedPrice = parts ? parts[0].price : Math.ceil(denomination / 0.7);
  const gamepassInfo  = await getGamepassDetails(passId);

  if (!gamepassInfo) {
    // Roblox returned HTTP responses but no usable data → gamepass doesn't exist
    await showResult(
      "❌ Геймпасс не найден на Roblox.\n\n" +
      "Убедитесь, что:\n" +
      "• Геймпасс опубликован (не в черновиках)\n" +
      "• Ссылка ведёт именно на Game Pass, а не на саму игру\n" +
      "• Вы скопировали ссылку прямо из браузера Roblox\n\n" +
      "Если геймпасс точно существует — напишите сюда, ответим здесь. Или в Telegram: https://t.me/RobloxBank_PA"
    );
    return;
  }

  // Пасс дешевле заказа, но годится частью (1000 из 2000) — разбираем аккаунт
  // владельца: набор из уже выставленных пассов считается там (11.12.2026;
  // до этого здесь был донорский потолок 1500 на один пасс).
  const linkNet = netFromPrice(Number(gamepassInfo.price));
  // Цена = сумме заказа — забытые 30 %: это подсказка про цену ниже, а не набор.
  const forgotFee = Math.abs(Number(gamepassInfo.price) - denomination) <= 2;
  if (!parts && !forgotFee && gamepassInfo.isActive && Math.abs(Number(gamepassInfo.price) - expectedPrice) > 2 && linkNet < denomination && isAllowedPartAmount(linkNet, denomination)) {
    const owner = (gamepassInfo.creatorName ?? "").trim();
    if (ROBLOX_NICK_RE.test(owner)) {
      await showResult(`🔎 Геймпасс за ${gamepassInfo.price} R$ закрывает ${linkNet} из ${denomination} R$. Смотрю, что ещё выставлено на аккаунте ${owner}…`);
      await handleRobloxNickInput(ctx, vkUserId, owner, wbCode, denomination);
    } else {
      await showResult({
        message: `🔎 Геймпасс за ${gamepassInfo.price} R$ закрывает ${linkNet} из ${denomination} R$. Пришлите свой ник Roblox — посмотрю, что ещё выставлено, и скажу, чего не хватает.`,
        keyboard: Keyboard.builder()
          .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" })
          .row()
          .urlButton({ label: "📖 ИНСТРУКЦИЯ", url: `https://robloxbank.ru/guide?source=wb&skip=1&code=${wbCode}` })
          .inline(),
      });
    }
    return;
  }

  let validatedCreator: string | null = null;
  let validatedPrice: number | null = null;
  if (!gamepassInfo.validationSkipped) {
    // 17.11.2026: ошибка пасса — в ленту заказа, на третьей попытке —
    // «застрял на геймпассе» админам (`gamepass-stuck-notice.ts`).
    const stuckKey = `vk:${vkUserId}:${wbCode}`;
    const reportFail = (reason: GamepassFailReason, detail: string) => {
      void reportGamepassFail(db as unknown as BuyerStepClient, {
        via: "vk-bot",
        userKey: stuckKey,
        wbCode,
        denomination,
        buyerHtml: async () => vkDialogLink(vkUserId, escapeHtml(await vkGetName(vkUserId))),
        fail: { reason, detail, passId },
      });
    };
    // Normal validation — only runs when Roblox API was reachable

    // Early nick capture: Roblox already told us the creator — note it (в заметку
    // заказа) even if validation fails below (wrong price / not for sale), so
    // the manager sees the probable nick immediately.
    if (gamepassInfo.creatorName) {
      void noteProbableNick({ nick: gamepassInfo.creatorName, source: "gp-validation", wbCode });
    }

    if (!gamepassInfo.isActive) {
      // Закрытая игра — не помеха выкупу (11.12.2026). Сюда попадаем, когда
      // Roblox НЕ подтвердил продажу: пасс удалён, снят с продажи или сбой.
      if (gamepassInfo.isNotInCatalog || gamepassInfo.isGamePrivate) {
        reportFail(gamepassInfo.isNotInCatalog ? "pass_not_in_catalog" : "pass_private", gamepassInfo.isNotInCatalog ? "нет в каталоге" : "Roblox не подтвердил продажу (игра закрыта)");
        await showResult({
          message:
            `❌ Roblox не подтверждает, что геймпасс продаётся.\n\n` +
            `Откройте страницу геймпасса и проверьте: включено Item for sale, цена ${expectedPrice} R$, геймпасс не удалён. ` +
            `Если всё так — пришлите ссылку ещё раз через пару минут.\n\n` +
            `Закрытая игра — не помеха, открывать её не нужно.`,
          keyboard: Keyboard.builder()
            .urlButton({ label: "📖 ИНСТРУКЦИЯ", url: `https://robloxbank.ru/guide?source=wb&skip=1&code=${wbCode}` })
            .inline(),
        });
      } else {
        reportFail("pass_not_for_sale", "не в продаже");
        await showResult({
          message:
            passChecklist({ forSale: false, price: gamepassInfo.price, expected: expectedPrice, owner: gamepassInfo.creatorName, html: false }) + `\n\n` +
            `⚠️ Геймпасс №${passId} не выставлен на продажу.\n\n` +
            `Убедитесь, что он активен и доступен для покупки, затем пришлите ссылку снова.\n\n` +
            `📖 Как правильно создать и активировать — в инструкции:`,
          keyboard: Keyboard.builder()
            .urlButton({ label: "📖 ИНСТРУКЦИЯ", url: `https://robloxbank.ru/guide?source=wb&skip=1&code=${wbCode}` })
            .inline(),
        });
      }
      return;
    }

    if (Math.abs(gamepassInfo.price - expectedPrice) > 2) {
      // До 18.10.2026 VK не спрашивал product-info вовсе и валил несовпадение
      // на Managed pricing всегда. Теперь ветка выбирается по факту, а слова —
      // общие с TG (`priceMismatchMessage`).
      const prodInfo = await getGamepassProductInfo(passId).catch(() => null);
      reportFail("pass_price", prodInfo?.isManagedPricing
        ? `Managed pricing ${prodInfo.priceInRobux} вместо ${expectedPrice}`
        : `цена ${gamepassInfo.price} вместо ${expectedPrice}`);
      await showResult({
        message:
          passChecklist({ forSale: true, price: gamepassInfo.price, expected: expectedPrice, managed: prodInfo ? Boolean(prodInfo.isManagedPricing) : null, owner: gamepassInfo.creatorName, html: false }) + `\n\n` +
          stripHtml(
            priceMismatchMessage({
              expected: expectedPrice,
              actual: gamepassInfo.price,
              managed: prodInfo?.isManagedPricing ?? false,
              basePrice: prodInfo?.userBasePriceInRobux ?? null,
              part: Boolean(parts),
            }),
          ) + `\n\n📖 Подробная инструкция:`,
        keyboard: Keyboard.builder()
          .urlButton({ label: "📖 ИНСТРУКЦИЯ", url: `https://robloxbank.ru/guide?source=wb&skip=1&code=${wbCode}` })
          .inline(),
      });
      return;
    }

    // Store validated info for the merged confirmation message below
    validatedCreator = gamepassInfo.creatorName ?? null;
    validatedPrice = gamepassInfo.price;
    clearGamepassFails(stuckKey);
  } else {
    // Network-down fallback — Roblox API unreachable
    console.warn(
      `[VK] Roblox API unreachable — accepting passId=${passId} without validation. ` +
      `Admin must verify price manually.`
    );
    await showResult(
      `⚠️ Не удалось автоматически проверить геймпасс — серверы Roblox временно недоступны.\n\n` +
      `Убедитесь, что цена геймпасса установлена ровно ${Math.ceil(denomination / 0.7)} R$. ` +
      `Мы проверим вручную — просто ждите уведомления.`
    );
    // Alert admins
    const alertText =
      `⚠️ РУЧНАЯ ПРОВЕРКА (VK)\n` +
      `Roblox API недоступен — геймпасс принят без проверки цены.\n` +
      `Pass ID: ${passId} · Ожидаемая цена: ${Math.ceil(denomination / 0.7)} R$`;
    const { tgSend } = await import("../shared/notify");
    const chatIds = [
      ...ADMIN_IDS,
      ...((process.env.TG_CHAT_ID ?? "").split(",").map((s: string) => s.trim()).filter((s: string) => s && !ADMIN_IDS.includes(s))),
    ];
    await Promise.allSettled(chatIds.map((id: string) => tgSend(id, alertText)));
  }
  // ── End Roblox validation ─────────────────────────────────────────────

  // Набор: выше проверен только головной пасс. Остальные части — тем же общим
  // правилом, что у гейта ВБ на сайте: в продаже, цена = номиналу части,
  // и все пассы одного владельца (робуксы уходят владельцу КАЖДОГО пасса).
  if (parts) {
    const setCheck = await acceptDirectSelection({
      totalAmount: denomination,
      gamepassId: passId,
      parts,
      nick: validatedCreator ?? "",
    });
    if (!setCheck.ok) {
      await showResult({
        message: `⚠️ ${setCheck.message}`,
        keyboard: Keyboard.builder()
          .urlButton({ label: "📖 ИНСТРУКЦИЯ", url: `https://robloxbank.ru/guide?source=wb&skip=1&code=${wbCode}` })
          .inline(),
      });
      return;
    }
  }

  const cleanLink = `https://www.roblox.com/game-pass/${passId}`;

  const user = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
  if (!user) {
    await showResult("Ошибка сессии. Напишите нам: https://t.me/RobloxBank_PA — разберёмся вместе.");
    clearState(vkUserId);
    return;
  }

  // Count completed/pending/rejected orders only — exclude the current order
  // entirely (by wbCode): if it was already promoted to PENDING (e.g. by the
  // site one-tap a minute earlier), the old status-only filter counted the
  // order itself → false «ПОВТОРНЫЙ КЛИЕНТ» badge.
  const previousOrderCount = await countPreviousOrders(db as any, { userId: user.id, excludeWbCode: wbCode });

  // ── Atomic claim + order creation ──────────────────────────────────────
  // Roblox validation passed above — now commit in a single transaction:
  //  1. Claim the code (userId:null covers both fresh and web-pre-activated codes)
  //  2. Create the order
  // Bonus balance is preserved — only spent on direct bot orders.
  // If any step fails the whole transaction rolls back — code stays unclaimed.
  let order: any;
  let duplicateSubmission = false;
  let replacedGamepassUrl: string | null = null;
  try {
    const txResult = await db.$transaction(async (tx: any) => {
      const claimed = await tx.wbCode.updateMany({
        where: {
          code: { equals: wbCode, mode: "insensitive" },
          OR: [
            { status: "RESERVED" }, // site reservation — parity with the TG claim
            { userId: null },
            { status: "CLAIMED", isUsed: false, userId: user.id }, // provisional from handleRefActivation
          ],
        },
        data: { userId: user.id, isUsed: true, status: "CLAIMED", usedAt: new Date() },
      });
      console.log(
        `[VK] $transaction: wbCode.updateMany count=${claimed.count} for code=${wbCode}`
      );
      if (claimed.count === 0) {
        // Check whether the code already belongs to this user (retry after a crash/resubmit)
        const existingCode = await tx.wbCode.findFirst({
          where: { code: { equals: wbCode, mode: "insensitive" } },
        });
        if (!existingCode || existingCode.userId !== user.id) {
          throw Object.assign(new Error("Code already claimed"), { isClaimed: true });
        }
        // Code already assigned to this user — allow retry (skip re-update, proceed to order)
      }

      // Check if an order already exists for this WB code.
      // Since wbCode is @unique, we can only have one record per code.
      const existingOrder = await tx.wbOrder.findUnique({
        where: { wbCode: wbCode }
      });

      let newOrder;
      let replacedUrl: string | null = null;
      if (existingOrder) {
        // AWAITING_GAMEPASS / REJECTED → first gamepass; PENDING / IN_PROGRESS →
        // the user re-picked their nick ("передумал") before it was bought. Both
        // (re)bind the gamepass and (re)set PENDING so the manager re-checks.
        // COMPLETED is the only terminal block here.
        if (existingOrder.status === "COMPLETED") {
          throw Object.assign(new Error("Order already exists"), { code: "P2002" });
        }
        const isProcessing = existingOrder.status === "PENDING" || existingOrder.status === "IN_PROGRESS";
        if (isProcessing && existingOrder.gamepassUrl === cleanLink) {
          // Same gamepass re-submitted while the order is already queued —
          // idempotent no-op: no re-PENDING, no duplicate admin card (bug
          // «двойные карточки» J2XVS0: site one-tap + bot submit of same pass).
          return { order: existingOrder, duplicate: true, replacedUrl: null };
        }
        // A DIFFERENT pass on a queued order = замена — card gets a 🔁 marker.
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
        // Fresh order
        newOrder = await tx.wbOrder.create({
          data: {
            amount:      denomination,
            gamepassUrl: cleanLink,
            status:      "PENDING",
            pendingAt:   new Date(),
            platform:    "VK",
            userId:      user.id,
            wbCode,
            orderSource: await resolveWbOrderSource(tx, wbCode),
            ...(validatedCreator ? { robloxUsername: validatedCreator } : {}),
          },
        });
      }

      // Bonus balance is preserved — only spent on direct bot orders, not WB-code orders.

      // Разбивка: набор перезаписывается целиком, чтобы повторное оформление
      // того же кода не оставило хвост от прошлой попытки. Сумму частей
      // проверяем ещё раз — разошедшаяся сумма это не та сумма робуксов, за
      // которую человек заплатил.
      if (parts) {
        const sum = parts.reduce((acc, part) => acc + part.amount, 0);
        if (sum !== denomination) {
          throw Object.assign(new Error(`Разбивка не сходится: ${sum} ≠ ${denomination}`), { badSplit: true });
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
        // Пасс заменили на ОДИН (эта ветка — только когда пасс другой: тот же
        // вернулся выше как duplicate). Прежний набор относился к прежнему
        // пассу — оставить его значит показать менеджеру чужую разбивку.
        await tx.wbOrderGamepass.deleteMany({ where: { orderId: newOrder.id } });
      }

      return { order: newOrder, duplicate: false, replacedUrl, prevStatus: existingOrder?.status ?? null };
    });
    order = txResult.order;
    duplicateSubmission = txResult.duplicate;
    replacedGamepassUrl = txResult.replacedUrl;
    // Журнал перехода (13.12.2026): «Ждёт пасс»/«Отклонён» → «К выкупу» по пассу клиента.
    if ("prevStatus" in txResult && txResult.prevStatus) {
      await recordOrderMove(db as unknown as OrderMoveDb, {
        orderId: txResult.order.id, from: txResult.prevStatus, to: "PENDING", actor: "client:vk",
        reason: txResult.replacedUrl ? "клиент заменил геймпасс" : "клиент прислал геймпасс",
      });
    }
  } catch (err: any) {
    if (err.isClaimed) {
      clearState(vkUserId);
      await showResult("⚠️ Этот код уже был активирован другим пользователем. Обратись в поддержку.\nhttps://t.me/RobloxBank_PA");
      return;
    }
    if (err.badSplit) {
      console.error("[VK] Разбивка не сошлась:", err.message);
      await showResult("⚠️ Не сошлась разбивка заказа — проверим руками, чтобы вы получили ровно свою сумму. Напишите сюда, ответим здесь.");
      return;
    }
    if (err.code === "P2002") {
      clearState(vkUserId);
      await showResult("⚠️ Заказ по этому коду уже создан и сейчас обрабатывается. Напишите «статус» чтобы проверить.\n\nНужна помощь? Напишите прямо сюда — ответим здесь 👇 Если удобнее в Telegram: https://t.me/RobloxBank_PA");
      return;
    }
    console.error("[VK] Order/transaction error:", err);
    await showResult("❌ Ошибка при создании заказа. Попробуйте позже или напишите нам: https://t.me/RobloxBank_PA");
    return;
  }

  clearState(vkUserId);

  if (duplicateSubmission) {
    // Same pass on an already-queued order — confirm to the user, but do NOT
    // re-send the admin card (root cause of «двойные карточки»).
    await showResult({
      message: "✅ Этот геймпасс уже принят — заказ в обработке, выкупим, как только дойдёт очередь (сейчас у Roblox задержки — до нескольких суток).\n\nСтатус — по кнопке ниже 👇",
      keyboard: Keyboard.builder()
        .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "positive" })
        .inline(),
    });
    return;
  }

  if (validatedCreator) {
    try { await db.user.update({ where: { vkId: String(vkUserId) }, data: { robloxUsername: validatedCreator } }); } catch {}
  }

  // Аудит присланного геймпасса — зеркало TG, см. `bots/shared/order-audit.ts`.
  void auditGamepassSubmitted(db as unknown as OrderAuditClient, {
    gamepassId: String(passId),
    via: "link",
    wbCode,
    creatorName: validatedCreator,
    price: validatedPrice,
  });

  // Заказ заморожен (плохой отзыв, ручная заморозка): пасс принят, но обещать
  // «выкупим, просто ждите» нельзя — выкуп ждёт проверки.
  const heldNow = isOrderHeld(order) ? (order.heldReason ?? "заморожен") : null;
  if (heldNow) {
    await showResult({
      message: heldOrderBuyerText(heldNow, wbCode),
      keyboard: Keyboard.builder()
        .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "secondary" })
        .inline(),
    });
  }
  const creatorLine = validatedCreator ? `\n👤 Создатель: ${validatedCreator}` : "";
  const priceLine = validatedPrice != null ? `\n💰 Цена: ${validatedPrice} R$` : "";
  if (!heldNow) await showResult({
    message:
      `🎉 Ваш геймпасс принят!` +
      creatorLine +
      priceLine +
      `\n\n📋 Что будет дальше:\n` +
      `1. Выкупим ваш геймпасс\n` +
      `2. Пришлём уведомление сюда ✅\n` +
      `3. Робуксы попадут в Pending у Roblox — с этого момента с нашей стороны всё, на баланс их переводит сам Roblox\n\n` +
      `⚠️ Обязательно проверьте, что Managed pricing отключён (Sales → переключатель OFF). Если он включён — Roblox изменит цену и мы не сможем выкупить геймпасс, пока вы не исправите. Подробности — шаг 7 инструкции.\n\n` +
      `Ничего делать не нужно — просто ждите сообщение 👌` +
      BUYOUT_ETA_NOTE +
      `\n\nКод ВБ: ${wbCode} · Статус и бонусы — в меню 👇`,
    keyboard: Keyboard.builder()
      .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "positive" })
      .row()
      .textButton({ label: "👤 Открыть моё меню", payload: { command: "menu" }, color: "secondary" })
      .inline(),
  });

  // Soft subscription prompt — order is already saved, never blocks
  const groupId = process.env.VK_GROUP_ID;
  if (groupId) {
    try {
      if (!(await isVkSubscribed(ctx, vkUserId))) {
        const groupUrl = `https://vk.com/club${groupId}`;
        await ctx.reply({
          message:
            `⭐ Кстати — подпишитесь на наше сообщество, чтобы не пропустить акции и бонусы:\n${groupUrl}`,
          keyboard: Keyboard.builder()
            .urlButton({ label: "🔔 Подписаться", url: groupUrl })
            .inline(),
        });
      }
    } catch { /* non-fatal */ }
  }

  // 📲 Telegram-канал для тех, кто пришёл с WB через ВК (11.12.2026, владелец:
  // «сохранять трафик с ВБ подпиской в TG»). За 30 дней 232 из 453 заказов WB —
  // только ВК: канала они не видят вовсе. Мягко, после принятого заказа и
  // только тем, у кого Telegram к профилю не привязан.
  if (!user.tgId) {
    await ctx.reply({
      message: "📲 Есть Telegram? Там наш канал — акции, бонусы и новости RobloxBank приходят туда первыми.",
      keyboard: Keyboard.builder()
        .urlButton({ label: "📲 Канал в Telegram", url: TG_CHANNEL_URL })
        .inline(),
    }).catch(() => undefined);
  }

  // Fetch real name for admin card (non-blocking — fallback is "VK #id")
  const vkName = user.name ?? await vkGetName(vkUserId);

  // Пасс создан нашим ботом по ключу покупателя? Спрашиваем события заказа.
  const autoCreatedCount = await db.orderEvent.count({
    where: { orderId: order.id, type: ORDER_AUDIT_TYPE.GAMEPASS_AUTOCREATED },
  }).catch(() => 0);

  // Marker: did the customer pick this pass on the website? selectedGamepassId
  // is only ever written by /api/wb-code/select-gamepass. Non-fatal extra read.
  let viaWebOneTap = false;
  try {
    const codeRow = await db.wbCode.findFirst({
      where: { code: { equals: wbCode, mode: "insensitive" } },
      select: { selectedGamepassId: true },
    });
    viaWebOneTap = !!codeRow?.selectedGamepassId && cleanLink.includes(String(codeRow.selectedGamepassId));
  } catch { /* non-fatal — marker just won't show */ }

  // Notify Telegram admins
  await sendAdminOrderCard({
    id:                  order.id,
    amount:              denomination,
    gamepassUrl:         cleanLink,
    platform:            "VK",
    wbCode,
    userDisplay:         vkUserDisplay(vkName, vkUserId),
    createdAt:           order.createdAt,
    // Bonus balance is never spent on WB-code orders — passing user.balance
    // here used to falsely render «🎁 Использован бонус» on the admin card.
    previousOrderCount,
    creatorName:         validatedCreator ?? undefined,
    isAgeRestricted:     gamepassInfo.isAgeRestricted ?? false,
    viaWebOneTap,
    viaManualLink:       opts.viaManualLink === true,
    replacedGamepassUrl: replacedGamepassUrl ?? undefined,
    heldReason:          heldNow,
    // Признак «пасс создан по ключу» берём из СОБЫТИЙ заказа, а не со слов
    // клиента: маркер 🔑 говорит, что цену и «в продаже» выставили мы.
    viaKey:              autoCreatedCount > 0,
    splitParts:          parts ? parts.map((part) => ({ gamepassId: part.gamepassId, amount: part.amount })) : undefined,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// B2 — Gamepass search by Roblox nick (item 7)
// ─────────────────────────────────────────────────────────────────────────────


/**
 * Запасной вход в заказ, когда поиск по нику ничего не нашёл.
 *
 * Поиск живёт на публичных списках Roblox (`accessFilter=Public` + перебор игр)
 * и регулярно молчит при живом геймпассе: скрытый плейс (треть застрявших
 * заказов по разбору 22.08), только что созданный пасс, лаг API. Ссылку на свой
 * геймпасс покупатель при этом видит в браузере — она и становится входом.
 * Бот всегда умел принимать ссылку, но на тупиковых ветках об этом не говорил.
 */
const GP_LINK_LABEL = "🔗 Прислать ссылку на геймпасс";

/** 🧭 «Что дальше» под ответом умного FAQ — по этапу заказа (≤3 ряда: лимит VK — 6). */
function vkFaqNextRows(kb: any, order: any, stage: FaqStage): void {
  const guide = order?.isDirectOrder
    ? "https://robloxbank.ru/guide?source=direct"
    : order?.wbCode && !String(order.wbCode).startsWith("DIR-")
      ? `https://robloxbank.ru/guide?source=wb&skip=1&code=${order.wbCode}`
      : "https://robloxbank.ru/guide?source=wb";
  if (stage === "gp") {
    kb.urlButton({ label: "📖 Моя инструкция", url: guide }).row()
      .textButton({ label: GP_LINK_LABEL, payload: { command: "send_gp_link" }, color: "primary" }).row()
      .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "secondary" }).row();
  } else if (stage === "queue") {
    kb.textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "primary" }).row();
    if (!order?.isDirectOrder) kb.textButton({ label: "⚠️ Ошибся с ником? Изменить заказ", payload: { command: "change_nick" }, color: "negative" }).row();
  } else if (stage === "done") {
    kb.urlButton({ label: "🔍 Открыть Transactions", url: ROBLOX_TRANSACTIONS_URL }).row()
      .textButton({ label: NO_ROBUX_BUTTON, payload: { command: "rbx_chk" }, color: "secondary" }).row();
  } else {
    kb.urlButton({ label: "📖 Инструкция", url: guide }).row()
      .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "positive" }).row();
  }
}

/** Текст-подсказка, откуда взять ссылку. Общий для всех точек входа. */

/** «🔗 Прислать ссылку» — переводим в AWAITING_LINK и объясняем, где её взять. */
async function handleSendGpLink(ctx: MessageContext, vkUserId: number): Promise<void> {
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { id: true },
  });
  if (!user) {
    await ctx.reply("Сессия истекла — напишите «Начать», чтобы продолжить.");
    return;
  }
  const working = await resolveWorkingOrder(vkUserId, user.id);
  if (!working) {
    await ctx.reply("У вас сейчас нет активного заказа. Введите код WB чтобы начать.");
    return;
  }
  if ("choose" in working) {
    await replyOrderPicker(ctx, working.choose);
    return;
  }
  const order = working.order;
  setState(vkUserId, {
    type: "AWAITING_LINK",
    wbCode: order.wbCode,
    denomination: order.amount,
    viaManualLink: true,
  });
  const passPrice = Math.ceil(order.amount / 0.7);
  // VK не берёт фото по ссылке — качаем свой кадр и загружаем; не вышло — только текст.
  try {
    const img = await fetch(PASS_ID_IMAGE, { signal: AbortSignal.timeout(10_000) });
    if (!img.ok) throw new Error(`HTTP ${img.status}`);
    await vkSendPhoto(vkUserId, Buffer.from(await img.arrayBuffer()), PASS_ID_IMAGE_CAPTION);
  } catch (err: unknown) {
    console.warn("[VK] скрин Pass ID не ушёл:", errText(err));
  }
  await ctx.reply({
    message: passIdHelpText("plain", passPrice, order.robloxUsername),
    keyboard: Keyboard.builder()
      .urlButton({ label: "📖 ИНСТРУКЦИЯ", url: `https://robloxbank.ru/guide?source=wb&skip=1&code=${order.wbCode}` })
      .row()
      .textButton({ label: "🔎 Лучше поиск по нику", payload: { command: "find_gp_start" }, color: "secondary" })
      .inline(),
  });
}

/** "🔎 Найти по моему нику" tap — set state and ask for the nick. */
async function handleFindGpStart(ctx: MessageContext, vkUserId: number): Promise<void> {
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { id: true },
  });
  if (!user) {
    await ctx.reply("Сессия истекла — напишите «Начать», чтобы продолжить.");
    return;
  }
  const working = await resolveWorkingOrder(vkUserId, user.id);
  if (!working) {
    await ctx.reply("У вас сейчас нет активного заказа. Введите код WB чтобы начать.");
    return;
  }
  if ("choose" in working) {
    await replyOrderPicker(ctx, working.choose);
    return;
  }
  const order = working.order;
  if (!nickChangeAllowedFor(order.status)) {
    await ctx.reply(nickChangeTooLateText(order.status));
    return;
  }
  changeNickWindow.open(vkUserId, order.wbCode);
  setState(vkUserId, {
    type: "AWAITING_ROBLOX_NICK",
    wbCode: order.wbCode,
    denomination: order.amount,
  });
  // Код в тексте — не украшение: у покупателя нескольких карточек это
  // единственный способ убедиться, что ник уйдёт в тот заказ, который он выбрал.
  const forOrder = String(order.wbCode).startsWith("DIR-") ? "" : ` для заказа ${order.wbCode}`;
  // Обещание изменилось вместе с флоу: раньше бот искал пассы РОВНО за
  // `ceil(номинал/0.7)`, теперь смотрит аккаунт целиком и складывает заказ из
  // того, что уже выставлено (то же самое делает инструкция на сайте).
  await ctx.reply(
    `🔎 Введите ник Roblox${forOrder} — то, как вы заходите в игру.\n\n` +
    `Посмотрю, что у вас уже выставлено, и соберу заказ на ${order.amount} R$ из этого — создавать что-то новое нужно не всегда.\n` +
    `Если под рукой есть ссылка на геймпасс — пришлите её, этого тоже достаточно.`
  );
}

async function handleFindGpSaved(ctx: MessageContext, vkUserId: number): Promise<void> {
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { id: true, robloxUsername: true },
  });
  if (!user?.robloxUsername) {
    await handleFindGpStart(ctx, vkUserId);
    return;
  }
  const working = await resolveWorkingOrder(vkUserId, user.id);
  if (!working) {
    await ctx.reply("У вас сейчас нет активного заказа. Введите код WB чтобы начать.");
    return;
  }
  if ("choose" in working) {
    await replyOrderPicker(ctx, working.choose);
    return;
  }
  const order = working.order;
  setState(vkUserId, {
    type: "AWAITING_ROBLOX_NICK",
    wbCode: order.wbCode,
    denomination: order.amount,
  });
  await handleRobloxNickInput(ctx, vkUserId, user.robloxUsername, order.wbCode, order.amount);
}

/**
 * «🔎 Уже сделал/исправил — проверить» — повторный поиск по нику, который клиент
 * УЖЕ вводил (order.probableNick из раннего захвата → order.robloxUsername →
 * сохранённый User.robloxUsername). Раньше кнопка вела на find_gp_start и
 * заставляла вводить ник заново (жалоба владельца 2026-07-04). Если ника нигде
 * нет — фолбэк на обычный ввод.
 */
async function handleFindGpRecheck(ctx: MessageContext, vkUserId: number): Promise<void> {
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { id: true, robloxUsername: true },
  });
  if (!user) {
    await ctx.reply("Сессия истекла — напишите «Начать», чтобы продолжить.");
    return;
  }
  const working = await resolveWorkingOrder(vkUserId, user.id);
  if (!working) {
    await ctx.reply("У вас сейчас нет активного заказа. Введите код WB чтобы начать.");
    return;
  }
  if ("choose" in working) {
    await replyOrderPicker(ctx, working.choose);
    return;
  }
  const order = working.order;
  const nick = order.probableNick ?? order.robloxUsername ?? user.robloxUsername;
  if (!nick) {
    await handleFindGpStart(ctx, vkUserId);
    return;
  }
  setState(vkUserId, {
    type: "AWAITING_ROBLOX_NICK",
    wbCode: order.wbCode,
    denomination: order.amount,
  });
  await handleRobloxNickInput(ctx, vkUserId, nick, order.wbCode, order.amount);
}

/**
 * "Передумал" — re-pick nick / gamepass on an order that hasn't been bought yet.
 * Same machinery as {@link handleFindGpStart} but with copy that makes the intent
 * explicit (we re-bind the order to the newly chosen gamepass). Direct/paid
 * orders are excluded — only WB orders re-route through the nick search.
 */
async function handleChangeNick(ctx: MessageContext, vkUserId: number): Promise<void> {
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { id: true },
  });
  if (!user) {
    await ctx.reply("Сессия истекла — напишите «Начать», чтобы продолжить.");
    return;
  }
  const working = await resolveWorkingOrder(vkUserId, user.id, { wbOnly: true });
  if (!working) {
    await ctx.reply("Нет заказа, который можно изменить.");
    return;
  }
  if ("choose" in working) {
    await replyOrderPicker(ctx, working.choose);
    return;
  }
  const order = working.order;
  setState(vkUserId, {
    type: "AWAITING_ROBLOX_NICK",
    wbCode: order.wbCode,
    denomination: order.amount,
  });
  const passPrice = Math.ceil(order.amount / 0.7);
  await ctx.reply(
    `⚠️ Внимание: меняем ник и геймпасс в заказе!\n\n` +
    `Текущий геймпасс будет заменён на новый.\n` +
    `Пришлите новый ник Roblox — найду геймпассы за ${passPrice} R$ и переоформлю заказ.\n\n` +
    `Используйте это только если ошибся с ником при оформлении.`
  );
}

/**
 * User typed a Roblox nick — same 5-branch tree as the TG version, text-only
 * (VK keyboards are text buttons; no photo card variant).
 */
/**
 * Кнопки квеста в клавиатуру VK.
 *
 * Каждый экран квеста уложен в 3–4 ряда по одной кнопке — это внутри лимитов
 * VK (10 кнопок / 6 рядов / 5 в ряду), но страховка всё равно обязательна:
 * превышение отвергает ВСЮ отправку, и клиент видит «Произошла ошибка»
 * (P0 04.07.2026), а не сообщение.
 */
function questVkKeyboard(screen: QuestScreen, tag: string): string {
  const kb = Keyboard.builder();
  screen.rows.forEach((row, rowIndex) => {
    if (rowIndex > 0) kb.row();
    for (const button of row) buildQuestVkButton(kb, button);
  });
  return enforceVkInlineKbLimits(kb.inline(), tag);
}

function buildQuestVkButton(kb: ReturnType<typeof Keyboard.builder>, button: QuestButton): void {
  if (button.id === "url" && button.url) {
    kb.urlButton({ label: vkButtonLabel(button.label), url: button.url });
    return;
  }
  // Payload-команды VK исторически называются иначе, чем callback'и TG
  // (`find_gp_start` против `find_gp`), поэтому общий id переводится здесь.
  const command = ({
    [QUEST.confirm]: "quest_ok",
    [QUEST.fork]: "quest_fork",
    [QUEST.key]: "quest_key",
    [QUEST.keyStored]: "quest_key_saved",
    [QUEST.keyRetry]: "quest_key_retry",
    [QUEST.keyOwner]: "quest_key_owner",
    [QUEST.nick]: "find_gp_start",
    [QUEST.recheck]: "find_gp_recheck",
    [QUEST.passid]: "send_gp_link",
  } as Record<string, string>)[button.id] ?? button.id;
  kb.textButton({
    label: vkButtonLabel(button.label),
    payload: { command },
    color: button.tone === "positive" ? "positive" : button.tone === "secondary" ? "secondary" : "primary",
  });
}

/** Показать экран квеста (VK: тот же текст без HTML). */
async function showVkQuest(
  ctx: MessageContext,
  screen: QuestScreen,
  tag: string,
  edit?: (payload: { message: string; keyboard?: unknown }) => Promise<void>,
): Promise<void> {
  // Экран без кнопок («ключ принят») — без клавиатуры: пустую inline VK не гарантирует.
  const payload = screen.rows.length > 0
    ? { message: plainText(screen.text), keyboard: questVkKeyboard(screen, tag) }
    : { message: plainText(screen.text) };
  if (edit) await edit(payload);
  else await ctx.reply(payload);
}

/** Пассы аккаунта в том виде, в каком их читает разбор плана. */
function vkOwnedFromSearch(all: { gamepassId: number | string; name: string; robux: number; image?: string }[]): OwnedPass[] {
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
 * Разбор аккаунта → экран результата. Одна точка на все входы (ввод ника,
 * перепроверка, возврат из ветки ключа) — и та же, что в TG: разбор считает
 * общий `gamepass-plan`, поэтому бот и сайт отвечают про аккаунт одинаково.
 */
async function showVkQuestPlan(
  ctx: MessageContext,
  vkUserId: number,
  opts: {
    wbCode: string;
    denomination: number;
    nick: string;
    owned: OwnedPass[];
    /** Видны ли игры аккаунта — чтобы пустой результат не звучал как «игры нет». */
    gamesVisibility?: GamesVisibility | null;
    /** Год аккаунта для карточки «Проверили аккаунт» (аватар ВК не показывает). */
    account?: AccountFacts | null;
    /** Карточка после ввода ника (13.12.2026): сохранённым ключом создаём сами. */
    fromNick?: boolean;
  },
  edit?: (payload: { message: string; keyboard?: unknown }) => Promise<void>,
): Promise<CheckPlan> {
  const plan = planFromOwned(opts.denomination, opts.owned);
  // Ключ уже привязан — первая кнопка результата создаёт пасс сразу (13.11.2026).
  const keyUserId = gamepassAutocreateEnabled() && targetsToCreate(plan).length > 0 ? await vkDbUserId(vkUserId).catch(() => null) : null;
  const storedKey = keyUserId ? await hasStoredKeyFor(db as any, keyUserId, opts.nick).catch(() => false) : false;
  setQuestPlan(vkUserId, {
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
    await handleQuestStoredKey(ctx, vkUserId, { edit });
    return plan;
  }
  await showVkQuest(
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
    "VK/quest-result",
    edit,
  );
  return plan;
}

/**
 * Пасс создан по ключу (присланному или сохранённому): сообщаем и сразу
 * оформляем заказ (13.12.2026) — пасс сделали мы сами на аккаунте владельца
 * ключа, переспрашивать «это ваш?» нечего. Зеркало `finishKeyCreated` в TG.
 */
async function finishVkKeyCreated(
  ctx: MessageContext,
  vkUserId: number,
  quest: { wbCode: string; denomination: number; nick: string; owned: OwnedPass[]; gamesVisibility?: GamesVisibility | null },
  created: Array<{ gamePassId: number | string; name?: string | null; priceInRobux: number }>,
  showResult: (payload: string | { message: string; keyboard?: unknown }) => Promise<void>,
): Promise<void> {
  heldGameKeys.drop(vkUserId);
  setState(vkUserId, { type: "AWAITING_LINK", wbCode: quest.wbCode, denomination: quest.denomination });
  await showResult(
    `✅ Геймпасс готов\n\n${keyCreateSuccessText(created.map((c) => c.priceInRobux), quest.nick)}\n\nОформляем заказ — это несколько секунд.`,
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
  setQuestPlan(vkUserId, { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick, plan, owned, gamesVisibility: quest.gamesVisibility ?? null });
  if (planIsReady(plan)) {
    await handleQuestConfirm(ctx, vkUserId);
    return;
  }
  await showVkQuestPlan(ctx, vkUserId, { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick, owned });
}

async function handleRobloxNickInput(
  ctx: MessageContext,
  vkUserId: number,
  raw: string,
  wbCode: string,
  denomination: number,
): Promise<void> {
  // Мы сами предлагаем «не нашли — пришли ссылку», и часть покупателей
  // присылает ссылку, не дожидаясь кнопки. Раньше на это отвечало «⚠️ Ник не
  // похож на ник Roblox» — тупик ровно там, где у человека уже есть всё, что
  // нам нужно. Ссылка/ID уходит в тот же канонический разбор геймпасса.
  // Только ссылочные формы: поле подписано «ник», а чисто цифровой ник Roblox
  // проходит ROBLOX_NICK_RE — голое число обязано остаться ником.
  if (parseGamepassUrl(raw)) {
    setState(vkUserId, { type: "AWAITING_LINK", wbCode, denomination, viaManualLink: true });
    await handleGamepassLink(ctx, vkUserId, raw, wbCode, denomination, { viaManualLink: true });
    return;
  }

  const nick = raw.trim().replace(/^@/, "");
  if (!ROBLOX_NICK_RE.test(nick)) {
    void recordBuyerDeadEnd(stepDb, { wbCode, via: "vk-bot", reason: "nick_format", sentLength: nick.length, sent: nick });
    await ctx.reply({
      message:
        "⚠️ Ник не похож на ник Roblox.\n\n" +
        "Должно быть 3–20 символов: буквы, цифры или подчёркивание. Например: lokomotiv_2018\n\n" +
        "Если под рукой есть ссылка на сам геймпасс — пришлите её, этого тоже достаточно.",
      keyboard: Keyboard.builder()
        .textButton({ label: GP_LINK_LABEL, payload: { command: "send_gp_link" }, color: "primary" })
        .inline(),
    });
    return;
  }

  const searchingMsg: any = await ctx.reply(`🔎 Ищу геймпассы у ${nick}…`);
  const showResult = buildVkEditInPlace(ctx, vkUserId, searchingMsg);
  const expectedPrice = Math.ceil(denomination / 0.7);

  let outcome: GamepassSearchOutcome;
  try {
    outcome = await searchGamepassesByNick(nick, expectedPrice);
  } catch (err: any) {
    // Infra failure (bridge/Roblox down) is NOT «ника нет на Roblox» — be honest.
    console.error("[VK/find-gp] searchGamepassesByNick failed:", err?.message ?? err);
    setState(vkUserId, { type: "AWAITING_LINK", wbCode, denomination });
    const downGuideUrl = `https://robloxbank.ru/guide?source=wb&skip=1&code=${wbCode}`;
    await showResult({
      message:
        "⚠️ Поиск по нику временно недоступен — не получилось связаться с Roblox.\n\n" +
        "Попробуйте ещё раз через минуту или пришлите ссылку на геймпасс вручную.\n\n" +
        "📖 Вся инструкция по созданию и оформлению — по кнопке ниже.",
      keyboard: Keyboard.builder()
        .urlButton({ label: "📖 ИНСТРУКЦИЯ", url: downGuideUrl })
        .row()
        .textButton({ label: "🔎 Попробовать ещё раз", payload: { command: "find_gp_recheck" }, color: "primary" })
        .row()
        .textButton({ label: GP_LINK_LABEL, payload: { command: "send_gp_link" }, color: "secondary" })
        .inline(),
    });
    return;
  }

  // Возврат в LINK-стейт: следующим сообщением всё ещё может прийти ссылка.
  setState(vkUserId, { type: "AWAITING_LINK", wbCode, denomination });

  // Early nick capture: every branch except user_not_found means the nick is a
  // real Roblox account — note it on the order (заметка, не основное поле:
  // юзер мог опечататься), even if the gamepass never materialises (VFNCQMT).
  if (outcome.status !== "user_not_found") {
    void noteProbableNick({
      nick, source: "nick-search", wbCode,
      passesFound: outcome.status === "ok" ? outcome.all.length : 0,
      gamesVisibility: outcome.games?.visibility,
    });
  }

  // ── Аккаунта нет на Roblox — почти всегда опечатка ───────────────────────
  if (outcome.status === "user_not_found") {
    await showVkQuest(ctx, questNoAccountScreen({ nick, wbCode }), "VK/quest-nonick", showResult);
    return;
  }

  // ── Дальше решает разбор плана, а не число найденных пассов ──────────────
  // Было пять текстовых веток, и каждая просила ОДИН пасс ровно за
  // `ceil(номинал/0.7)`. Сайт с 06.09.2026 смотрит, что уже выставлено, и
  // просит создать только недостающее; здесь тот же модуль (`gamepass-plan`),
  // поэтому на один и тот же аккаунт бот и сайт отвечают одинаково.
  const owned = outcome.status === "no_gamepasses" ? [] : vkOwnedFromSearch(outcome.all);
  await showVkQuestPlan(
    ctx,
    vkUserId,
    {
      wbCode,
      denomination,
      nick,
      owned,
      gamesVisibility: outcome.games?.visibility,
      account: { ...outcome.account, gamesCount: outcome.games?.count ?? null },
      fromNick: true,
    },
    showResult,
  );
}

/**
 * «Подтвердить заказ» — оформление по сохранённому плану.
 *
 * Первая часть едет в `gamepassUrl` заказа (на неё смотрит вся старая
 * машинерия), весь набор — в `WbOrderGamepass`.
 */
async function handleQuestConfirm(ctx: MessageContext, vkUserId: number): Promise<void> {
  const quest = getQuestPlan(vkUserId);
  if (!quest || quest.plan.kind === "empty") {
    await ctx.reply({
      message: "Проверка устарела — пришлите ник ещё раз, посмотрим аккаунт заново.",
      keyboard: Keyboard.builder()
        .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" })
        .inline(),
    });
    return;
  }
  if (!planIsReady(quest.plan)) {
    await showVkQuest(ctx, questForkScreen({
      targets: targetsToCreate(quest.plan),
      keyEnabled: gamepassAutocreateEnabled(),
      wbCode: quest.wbCode,
      nick: quest.nick,
    }), "VK/quest-fork");
    return;
  }
  const parts = quest.plan.parts;
  setState(vkUserId, { type: "AWAITING_LINK", wbCode: quest.wbCode, denomination: quest.denomination });
  // Ссылкой, а не голым числом: `parseGamepassRef` берёт голый ID только от 7
  // цифр (короткое число у покупателя почти всегда цена или номинал), а у
  // старого пасса ID бывает короче — свой же выбор мы отвергать не должны.
  await handleGamepassLink(
    ctx,
    vkUserId,
    `https://www.roblox.com/game-pass/${parts[0].gamepassId}`,
    quest.wbCode,
    quest.denomination,
    { parts },
  );
}

/** Id нашего пользователя по VK-аккаунту — нужен, чтобы взять ЕГО ключ. */
async function vkDbUserId(vkUserId: number): Promise<string | null> {
  const user = await db.user
    .findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } })
    .catch(() => null);
  return user?.id ?? null;
}

/**
 * Экран выбора способа. Если ключ уже привязан в кабинете, первой дверью
 * становится «создать за меня» — ради этого ключи и хранятся.
 */
async function handleQuestFork(ctx: MessageContext, vkUserId: number): Promise<void> {
  const quest = getQuestPlan(vkUserId);
  if (!quest) {
    await ctx.reply({
      message: "Сначала посмотрим ваш аккаунт — пришлите ник Roblox.",
      keyboard: Keyboard.builder()
        .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" })
        .inline(),
    });
    return;
  }
  setState(vkUserId, { type: "AWAITING_LINK", wbCode: quest.wbCode, denomination: quest.denomination });
  const userId = gamepassAutocreateEnabled() ? await vkDbUserId(vkUserId) : null;
  const storedKey = userId ? await hasStoredKeyFor(db as any, userId, quest.nick) : false;
  await showVkQuest(ctx, questForkScreen({
    targets: targetsToCreate(quest.plan),
    keyEnabled: gamepassAutocreateEnabled(),
    wbCode: quest.wbCode,
    nick: quest.nick,
    storedKey,
  }), "VK/quest-fork");
}

/**
 * «✨ Создать за меня» — сохранённым ключом, без единого действия покупателя.
 */
async function handleQuestStoredKey(
  ctx: MessageContext,
  vkUserId: number,
  /** Сам, после ввода ника: строка «создаём сами» встаёт на место «Ищу…». */
  opts: { edit?: (payload: { message: string; keyboard?: unknown }) => Promise<void> } = {},
): Promise<void> {
  const quest = getQuestPlan(vkUserId);
  const targets = quest && targetsToCreate(quest.plan).length > 0
    ? createTargetsFor(quest.denomination)
    : [];
  const userId = quest && gamepassAutocreateEnabled() ? await vkDbUserId(vkUserId) : null;
  if (!quest || targets.length === 0 || !userId) {
    await ctx.reply({
      message: "Проверка устарела — пришлите ник ещё раз, посмотрим аккаунт заново.",
      keyboard: Keyboard.builder()
        .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" })
        .inline(),
    });
    return;
  }
  const prices = targets.map((t) => t.price);
  let showResult: (payload: string | { message: string; keyboard?: unknown }) => Promise<void>;
  if (opts.edit) {
    await opts.edit({ message: plainText(questStoredKeyWorkingText(prices, quest.nick)) });
    // Пузырь «Ищу…» уже занят строкой «создаём сами» — итог приходит ниже
    // (редактор без сообщения сразу уходит в обычный reply).
    showResult = buildVkEditInPlace(ctx, vkUserId, null);
  } else {
    const workingMsg: any = await ctx.reply(plainText(questKeyWorkingText(prices)));
    showResult = buildVkEditInPlace(ctx, vkUserId, workingMsg);
  }

  const outcome = await createPassesWithStoredKey(db as any, {
    userId,
    nick: quest.nick,
    targets: prices,
    wbCode: quest.wbCode,
  });

  if (!outcome) {
    // Ключ успели удалить между показом кнопки и нажатием — обычная развилка.
    await showResult("Сохранённого ключа больше нет — выберите способ ниже.");
    await handleQuestFork(ctx, vkUserId);
    return;
  }
  if (outcome.error && outcome.created.length === 0) {
    // Ключ сохранён у нас — после правки прав его повторяет кнопка (11.12.2026).
    // Сохранённый ключ умер (клиент сделал новый) — так и говорим (12.12.2026).
    const verdict = keyStoredVerdict(outcome.error);
    // Следующий присланный ключ — в работу, без лишней кнопки.
    setState(vkUserId, { type: "AWAITING_API_KEY", wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick });
    // Игры по нику не видны: сохранённый ключ годный, ждём ссылку на игру
    // следующим сообщением — тем же путём, что и присланный ключ.
    if (verdict.needsGameLink) {
      const stored = await loadRobloxApiKeyForUser(db as any, userId, quest.nick).catch(() => null);
      if (stored) heldGameKeys.hold(vkUserId, stored.key);
    }
    // О чём просим — для повтора на «не то» и для ИИ (`key-wait.ts`).
    keyAsks.remember(vkUserId, verdict);
    if (await quietKeyVk(vkUserId, { wbCode: quest.wbCode, nick: quest.nick, code: outcome.error ?? null, title: verdict.title, text: verdict.text }, showResult)) return;
    await showVkQuest(ctx, questKeyFailScreen({ verdict, wbCode: quest.wbCode, nick: quest.nick, scopes: outcome.keyScopes }), "VK/quest-keyfail", showResult);
    if (verdict.placeHelp) await sendPlaceHelpVk(ctx, vkUserId, verdict.placeHelp, { wbCode: quest.wbCode, denomination: quest.denomination, nick: quest.nick });
    return;
  }
  await finishVkKeyCreated(ctx, vkUserId, quest, outcome.created, showResult);
}

/** Ветка «сделаем за тебя»: просим ключ. */
async function handleQuestKey(ctx: MessageContext, vkUserId: number): Promise<void> {
  const quest = getQuestPlan(vkUserId);
  if (!gamepassAutocreateEnabled()) {
    // Кнопка живёт в диалоге дольше флага: старое сообщение не имеет права
    // обещать то, чего уже нет.
    await ctx.reply({
      message: "Этот способ сейчас недоступен — создайте геймпасс по инструкции, там всё по шагам.",
      keyboard: Keyboard.builder()
        .textButton({ label: "↩️ Другой способ", payload: { command: "quest_fork" }, color: "secondary" })
        .inline(),
    });
    return;
  }
  if (!quest || targetsToCreate(quest.plan).length === 0) {
    await ctx.reply({
      message: "Сначала посмотрим ваш аккаунт — пришлите ник Roblox.",
      keyboard: Keyboard.builder()
        .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" })
        .inline(),
    });
    return;
  }
  setState(vkUserId, {
    type: "AWAITING_API_KEY",
    wbCode: quest.wbCode,
    denomination: quest.denomination,
    nick: quest.nick,
  });
  await showVkQuest(ctx, questKeyScreen({
    // Эталонный набор под номинал, а не «чего не хватает»: см. createTargetsFor.
    targets: createTargetsFor(quest.denomination),
    wbCode: quest.wbCode,
    nick: quest.nick,
    gamesVisibility: quest.gamesVisibility,
    // Сообщество ВК не может удалить сообщение человека — просим его самого.
  }), "VK/quest-key");
}

/**
 * Ключ годный, а игры нет (или не видна) — почти всегда новый аккаунт без
 * плейса (20.10.2026). Экран отказа это уже сказал; здесь кадры Studio фото,
 * шаги текстом и карточка админам. Зеркало `sendPlaceHelpTg`.
 */
async function sendPlaceHelpVk(
  ctx: MessageContext,
  vkUserId: number,
  verdict: string,
  info: { wbCode: string | null; denomination: number | null; nick: string | null },
): Promise<void> {
  const shown = { via: "vk-bot" as const, verdict, ...info, buyer: `vk.com/id${vkUserId}` };
  void recordPlaceHelp(db as unknown as PlaceHelpClient, shown);
  if (chronicleInChat() && shouldNotifyPlaceHelp(`vk:${vkUserId}`)) {
    const card = placeHelpAdminText(shown);
    void adminTargets("action", { loud: true }).then((targets) =>
      Promise.allSettled(targets.map((t) => tgSend(t.chatId, card, t.extra))));
  }
  // Шаги (право ключу, Studio запасным) — уже на экране отказа
  // (`questKeyFailScreen`, 11.12.2026): одно сообщение вместо пяти (три кадра,
  // экран, шаги). Здесь — запись, карточка админам и ожидание того же ключа.
  if (info.wbCode && info.nick && info.denomination && getState(vkUserId)?.type !== "AWAITING_API_KEY") {
    setState(vkUserId, { type: "AWAITING_API_KEY", wbCode: info.wbCode, denomination: info.denomination, nick: info.nick });
  }
}

/**
 * Бот ждёт ключ, а пришла ссылка на пасс или ник — отвечаем на присланное.
 * `true` = обработано. Зеркало `routeOffKeyInput` в TG.
 */
async function routeVkOffKeyInput(
  ctx: MessageContext,
  vkUserId: number,
  keyState: { wbCode: string; denomination: number; nick: string },
  text: string,
): Promise<boolean> {
  const input = classifyBuyerInput(text);
  if (input.kind === "gamepass") {
    heldGameKeys.drop(vkUserId);
    setState(vkUserId, { type: "AWAITING_LINK", wbCode: keyState.wbCode, denomination: keyState.denomination, viaManualLink: true });
    await handleGamepassLink(ctx, vkUserId, text, keyState.wbCode, keyState.denomination, { viaManualLink: true });
    return true;
  }
  const nick = text.trim().replace(/^@/, "");
  if (!heldGameKeys.get(vkUserId) && !looksLikeApiKey(nick) && ROBLOX_NICK_RE.test(nick)) {
    setState(vkUserId, { type: "AWAITING_ROBLOX_NICK", wbCode: keyState.wbCode, denomination: keyState.denomination });
    await handleRobloxNickInput(ctx, vkUserId, nick, keyState.wbCode, keyState.denomination);
    return true;
  }
  return false;
}

/**
 * Ключ пришёл вне шага ключа: ищем заказ клиента, ник — из заказа или из
 * самого ключа. Заказа нет — ключ откладываем на клиента (`key-no-order.ts`).
 */
async function handleVkStrayApiKey(ctx: MessageContext, vkUserId: number, raw: string): Promise<void> {
  if (!gamepassAutocreateEnabled()) {
    await ctx.reply("Ключ получили, но этот способ сейчас выключен — создайте геймпасс по инструкции (кнопка «Статус»).");
    return;
  }
  const user = await strayKeyDb.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true, robloxUsername: true } });
  const orders = user
    ? await strayKeyDb.wbOrder.findMany({
        // Замороженный заказ тоже ждёт пасс: заморозка запрещает выкуп, а не
        // приём пасса (`held-order-notice.ts`, 8L3JCD5).
        where: { userId: user.id, status: { in: STRAY_KEY_STATUSES } },
        orderBy: { createdAt: "desc" },
      })
    : [];
  const st = getState(vkUserId) as { wbCode?: string } | undefined;
  const order = orders.find((o) => o.wbCode === st?.wbCode) ?? (orders.length === 1 ? orders[0] : null);
  if (!order) {
    if (orders.length > 1) {
      await ctx.reply("🔑 Ключ получили. У вас несколько заказов — выберите, для какого он, и пришлите ключ ещё раз.");
      await replyOrderPicker(ctx, orders);
      return;
    }
    await handleVkKeyWithoutOrder(ctx, vkUserId, raw);
    return;
  }

  /* 12.12.2026 (владелец): ника нет — не гоняем «сначала ник, потом ключ ещё
     раз». Владелец зашит в самом ключе: пасс создаётся на его аккаунте. */
  const nick = (order.robloxUsername ?? order.probableNick ?? user?.robloxUsername ?? "").trim()
    || ((await keyOwnerName(raw).catch(() => null)) ?? "");
  if (!nick) {
    void recordBuyerDeadEnd(stepDb, { orderId: order.id, via: "vk-bot", reason: "key_no_nick" });
    setState(vkUserId, { type: "AWAITING_ROBLOX_NICK", wbCode: order.wbCode, denomination: order.amount });
    await ctx.reply("🔑 Ключ получили. Чтобы создать пасс на нужный аккаунт, сначала пришлите свой ник в Roblox — а потом ключ ещё раз.");
    return;
  }

  let owned: OwnedPass[] = [];
  try {
    const outcome = await searchGamepassesByNick(nick, Math.ceil(order.amount / 0.7));
    if (outcome.status === "user_not_found") {
      setState(vkUserId, { type: "AWAITING_ROBLOX_NICK", wbCode: order.wbCode, denomination: order.amount });
      await ctx.reply(`Аккаунта ${nick} нет на Roblox. Пришлите свой ник ещё раз — потом ключ.`);
      return;
    }
    owned = outcome.status === "no_gamepasses" ? [] : vkOwnedFromSearch(outcome.all);
  } catch (err: unknown) {
    console.error("[VK/stray-key] поиск по нику упал:", errText(err));
    await ctx.reply("⚠️ Roblox сейчас не отвечает. Пришлите ключ ещё раз через минуту.");
    return;
  }

  const plan = planFromOwned(order.amount, owned);
  setQuestPlan(vkUserId, { wbCode: order.wbCode, denomination: order.amount, nick, plan, owned });
  if (targetsToCreate(plan).length === 0) {
    await showVkQuestPlan(ctx, vkUserId, { wbCode: order.wbCode, denomination: order.amount, nick, owned });
    return;
  }
  const pending = { wbCode: order.wbCode, denomination: order.amount, nick };
  setState(vkUserId, { type: "AWAITING_API_KEY", ...pending });
  await handleVkApiKeyInput(ctx, vkUserId, raw, pending);
}

/** Ключ есть, заказа нет: сохранить на клиента, ответить по ситуации. */
async function handleVkKeyWithoutOrder(ctx: MessageContext, vkUserId: number, raw: string): Promise<void> {
  const key = raw.trim();
  const nick = await keyOwnerName(key).catch(() => null);
  // Клиент из поста мог ещё ничего не покупать: строки в базе нет, и ключ было
  // не к кому сохранить (13.12.2026). Заводим, как при активации кода.
  if (nick) await ensureVkBuyer(vkUserId);
  const saved = nick
    ? await parkRobloxKey(db, { key, nick, error: NO_ORDER_PARK_REASON, vkId: vkUserId })
    : false;
  if (await vkManagerOnLine(vkUserId)) {
    await ctx.reply(quietKeyBuyerText("vk"));
    const card = keyNoOrderAdminText({ via: "vk-bot", buyer: `vk.com/id${vkUserId}`, nick, key, saved });
    void adminTargets("action", { loud: true }).then((targets) =>
      Promise.allSettled(targets.map((t) => tgSend(t.chatId, card, t.extra))));
    console.log(`[VK/stray-key] без заказа при менеджере: сохранён=${saved} (vkUserId=${vkUserId})`);
    return;
  }
  // Права — сразу, а не на заказе: не хватает строки — клиент узнает сейчас.
  // Ника нет — проверяем всё равно: битый ключ получит понятный ответ, а не круг.
  const check = await checkKeyWithoutOrder(key, nick, verifyGamePassKeyBridgeFirst);
  console.log(`[VK/stray-key] без заказа: сохранён=${saved}, права=${check.kind}${"code" in check ? `:${check.code}` : ""} (vkUserId=${vkUserId})`);
  await ctx.reply(keyNoOrderBuyerText({ nick, saved, check }));
}

/** Завести покупателя по ВК, если его ещё нет (как ленивая регистрация по коду). */
async function ensureVkBuyer(vkUserId: number): Promise<void> {
  const vkId = String(vkUserId);
  try {
    const known = await db.user.findUnique({ where: { vkId }, select: { id: true } });
    if (known) return;
    const name = await vkGetName(vkUserId).catch(() => "");
    await db.user.upsert({ where: { vkId }, create: { vkId, name: name || null }, update: {} });
  } catch (err) {
    console.warn("[VK/stray-key] покупателя не завели:", err instanceof Error ? err.message : err);
  }
}

/**
 * Альбом «как выпустить ключ» (пост 13.12.2026: инструкция с картинками в боте).
 * Кадры — из образа (`key-album.ts`), загружаем в диалог по одному.
 * Не вышло — шаги текстом уже у клиента, молчим.
 */
async function sendVkKeyAlbum(ctx: MessageContext, vkUserId: number): Promise<void> {
  try {
    // По три кадра разом и с повторами: сервер загрузки ВК теряет 1–2 кадра из 10
    // (замер 13.12.2026), а без кадра инструкция рвётся на середине.
    const photos = await vkUploadMessagePhotos(vkUserId, keyAlbumBuffers().map((bytes) => new Uint8Array(bytes)), { type: "image/jpeg", name: "step.jpg" });
    const attachments = photos.filter((p): p is string => Boolean(p));
    if (attachments.length > 0) await ctx.send({ message: "📸", attachment: attachments.join(",") });
    console.log(`[VK/key-start] альбом: ${attachments.length}/${KEY_ALBUM_FRAMES.length} кадров (vkUserId=${vkUserId})`);
  } catch (err) {
    console.warn("[VK/key-start] альбом не ушёл:", err instanceof Error ? err.message : err);
  }
}

/**
 * «✅ Да, робуксы на <владельца ключа>» (11.12.2026). Ник заказа меняется на
 * аккаунт из ключа: перепроверяем его, как будто человек сам прислал этот ник,
 * и тем же ключом создаём пасс — второй раз ничего присылать не нужно.
 */
async function handleVkKeyOwnerSwitch(ctx: MessageContext, vkUserId: number): Promise<void> {
  const sw = keyOwnerSwitch.take(vkUserId);
  const st = getState(vkUserId);
  const pending = st?.type === "AWAITING_API_KEY" ? { wbCode: st.wbCode, denomination: st.denomination, nick: st.nick } : null;
  if (!sw || !pending) {
    await ctx.reply("Ключ уже не у нас — пришлите его ещё раз.");
    return;
  }
  let search: GamepassSearchOutcome;
  try {
    search = await searchGamepassesByNick(sw.owner, Math.ceil(pending.denomination / 0.7));
  } catch {
    keyOwnerSwitch.hold(vkUserId, sw);
    await ctx.reply("Roblox не ответил — нажмите кнопку ещё раз через минуту.");
    return;
  }
  if (search.status === "user_not_found") {
    await ctx.reply(`Аккаунт ${sw.owner} сейчас не открывается в Roblox — пришлите ключ ещё раз или выберите другой способ.`);
    return;
  }
  void noteProbableNick({
    nick: sw.owner, source: "nick-search", wbCode: pending.wbCode,
    passesFound: search.status === "ok" ? search.all.length : 0,
    gamesVisibility: search.games?.visibility,
  });
  const owned = search.status === "no_gamepasses" ? [] : vkOwnedFromSearch(search.all);
  const plan = planFromOwned(pending.denomination, owned);
  setQuestPlan(vkUserId, { wbCode: pending.wbCode, denomination: pending.denomination, nick: sw.owner, plan, owned, gamesVisibility: search.games?.visibility ?? null });
  // На аккаунте владельца ключа пассы уже есть — создавать нечего, сразу итог.
  if (targetsToCreate(plan).length === 0) {
    await showVkQuestPlan(ctx, vkUserId, { wbCode: pending.wbCode, denomination: pending.denomination, nick: sw.owner, owned, gamesVisibility: search.games?.visibility });
    return;
  }
  const next = { ...pending, nick: sw.owner };
  setState(vkUserId, { type: "AWAITING_API_KEY", ...next });
  await handleVkApiKeyInput(ctx, vkUserId, sw.key, next);
}

/** Шаг, на котором бот ждёт текст (ключ, ссылку на пасс, ник), — по состоянию ВК. */
function textStepOf(stateType: string | undefined): TextStep | null {
  if (stateType === "AWAITING_API_KEY" || stateType === "AWAITING_DIRECT_API_KEY") return "key";
  if (stateType === "AWAITING_LINK") return "pass_link";
  if (stateType === "AWAITING_ROBLOX_NICK" || stateType === "AWAITING_DIRECT_NICK_INPUT" || stateType === "AWAITING_NICK_EDIT") return "nick";
  return null;
}

/**
 * 📷 Фото без подписи на шаге, где бот ждёт текст (13.12.2026, RPYW7XB).
 * Картинку смотрит ИИ поддержки: он знает шаг и последнюю просьбу бота и
 * читает ошибки Roblox («…inappropriate content» — Roblox не пропустил имя
 * ключа). ИИ выключен или фото не скачалось — скриншот уходит менеджеру.
 */
async function handleVkStepScreenshot(ctx: MessageContext, vkUserId: number, step: TextStep): Promise<void> {
  const url = await extractPhotoUrl(ctx).catch(() => undefined);
  const image = url ? await fetchSupportImage(url).catch(() => undefined) : undefined;
  const where = step === "key"
    ? keyStepForAi(keyAsks.get(vkUserId), { screenshot: true })
    : textStepForAi(step, { screenshot: true });
  console.log(`[VK] скриншот на шаге ${step}: vkUserId=${vkUserId}, картинка ${image ? "есть" : "не скачалась"}`);
  const took = image
    ? await tryVkAi(vkUserId, STEP_SCREENSHOT_TEXT, {
        reply: (message) => ctx.reply(message),
        escalate: (problemText) => triggerSupport(ctx, vkUserId, "ai", { problemText }),
        firstName: () => vkGetName(vkUserId),
        step: where,
      }, image).catch((err) => { console.error("[VK] ИИ по скриншоту шага:", err); return false; })
    : false;
  if (took) return;
  await deliverSupportIntake(ctx, vkUserId, `Скриншот на шаге: ${where}`, url);
}

async function handleVkApiKeyInput(
  ctx: MessageContext,
  vkUserId: number,
  raw: string,
  pending: { wbCode: string; denomination: number; nick: string },
): Promise<void> {
  const quest = getQuestPlan(vkUserId);
  // Ключ уже у нас и ждёт ссылку на игру (по нику игры не видны).
  const heldKey = heldGameKeys.get(vkUserId);
  const game = heldKey ? parseExperienceRef(raw) : null;
  const key = game && heldKey ? heldKey : raw.trim();

  if (!game && !looksLikeApiKey(key)) {
    void recordBuyerDeadEnd(stepDb, { wbCode: pending.wbCode, via: "vk-bot", reason: "key_format", sentLength: key.length, sent: key });
    // Ожидание ключа НЕ бесконечно. Раньше любой текст получал «это не похоже
    // на ключ» — человек писал менеджеру, а бот отвечал ему этой фразой снова и
    // снова (11.09 — четыре раза подряд, в том числе на «спасибо, чуть позже
    // скину»). Второй промах заканчивает ожидание и зовёт живого человека.
    if (noteKeyMiss(vkUserId) >= MAX_KEY_MISSES) {
      resetKeyMisses(vkUserId);
      clearState(vkUserId);
      await ctx.reply("Похоже, с ключом не выходит — не мучайтесь, сейчас подключу живого человека 🤝");
      // Бот только что обещал живого человека — алерт уходит сразу, и в нём
      // последние слова клиента: описание у нас уже есть.
      await triggerSupport(ctx, vkUserId, "key-stuck", { problemText: raw });
      return;
    }
    // Повтор — о том, о чём просил последний отказ (13.12.2026, RPYW7XB): после
    // «не та строка universe» не «жду ссылку на игру», а «добавьте universe».
    const last = keyAsks.get(vkUserId);
    const ask = last?.ask ?? (heldKey ? "game_link" : "key");
    const kb = Keyboard.builder();
    if (keyWaitOffersStoredRetry(ask, Boolean(last?.saved))) {
      kb.textButton({ label: "🔄 Поправил — проверить", payload: { command: "quest_key_saved" }, color: "positive" }).row();
    }
    await ctx.reply({
      message: plainText(keyWaitRepromptText(ask)),
      keyboard: kb
        .urlButton({ label: "📸 Шаги с картинками", url: guideUrlFor(pending.wbCode, pending.nick, "key") })
        .row()
        .textButton({ label: "↩️ Другой способ", payload: { command: "quest_fork" }, color: "secondary" })
        .inline(),
    });
    return;
  }
  resetKeyMisses(vkUserId);

  const targets = quest && targetsToCreate(quest.plan).length > 0
    ? createTargetsFor(quest.denomination)
    : [];
  if (targets.length === 0) {
    setState(vkUserId, { type: "AWAITING_LINK", wbCode: pending.wbCode, denomination: pending.denomination });
    await ctx.reply({
      message: "Создавать больше нечего — проверим аккаунт заново.",
      keyboard: Keyboard.builder()
        .textButton({ label: "🔄 Проверить ещё раз", payload: { command: "find_gp_recheck" }, color: "primary" })
        .inline(),
    });
    return;
  }

  const prices = targets.map((t) => t.price);
  const workingMsg: any = await ctx.reply(plainText(questKeyWorkingText(prices)));
  const showResult = buildVkEditInPlace(ctx, vkUserId, workingMsg);

  const outcome = await createPassesByKey({ apiKey: key, nick: pending.nick, targets: prices, game, wbCode: pending.wbCode });

  if (outcome.created.length > 0) {
    heldGameKeys.drop(vkUserId);
    keyAsks.forget(vkUserId);
    // След пишем ДО ответа покупателю: пасс уже создан на чужом аккаунте, и
    // админ должен видеть, что именно он выкупает.
    await recordAutocreateTrace(db as any, {
      wbCode: pending.wbCode,
      nick: pending.nick,
      apiKey: key,
      created: outcome.created,
      partial: Boolean(outcome.error),
      scopes: outcome.keyScopes,
    }).catch((err: any) => console.warn("[VK/key] след не записан:", err?.message ?? err));
  }

  if (!outcome.error && outcome.created.length > 0 && quest) {
    await finishVkKeyCreated(ctx, vkUserId, quest, outcome.created, showResult);
    return;
  }

  // Годный ключ упёрся не в себя — сохраняем, воркер применит сам (`parked-key.ts`).
  const parked = outcome.created.length === 0
    ? await parkRobloxKey(db, { key, nick: pending.nick, error: outcome.error, vkId: vkUserId, wbCode: pending.wbCode, scopes: outcome.keyScopes })
    : false;
  // Отложенный ключ при сбое Roblox — «ключ принят», без «попробуйте ещё раз» (11.12.2026).
  let verdict = parked ? keyParkedVerdict(outcome.error) : keyCreateVerdict(outcome.error);
  // Ключ с другого аккаунта — один вопрос «робуксы на владельца ключа?» (11.12.2026).
  if (outcome.error === "key_other_account" && outcome.created.length === 0) {
    const owner = await keyOwnerName(key).catch(() => null);
    if (owner && owner.toLowerCase() !== pending.nick.toLowerCase()) {
      keyOwnerSwitch.hold(vkUserId, { key, owner });
      verdict = keyOtherAccountVerdict(owner, pending.nick);
    }
  }
  // Ключ годный, не хватает ссылки на игру — держим его до следующего сообщения.
  if (verdict.needsGameLink && outcome.created.length === 0) heldGameKeys.hold(vkUserId, key);
  else heldGameKeys.drop(vkUserId);
  // О чём просим — для повтора на «не то» и для ИИ (`key-wait.ts`).
  keyAsks.remember(vkUserId, verdict);
  // Менеджер ведёт клиента — бот не спорит с ним о ключе (12.12.2026, `key-quiet.ts`).
  if (!verdict.switchTo && await quietKeyVk(vkUserId, { wbCode: pending.wbCode, nick: pending.nick, code: outcome.error ?? null, title: verdict.title, text: verdict.text }, showResult)) return;
  await showVkQuest(
    ctx,
    questKeyFailScreen({ verdict, wbCode: pending.wbCode, nick: pending.nick, scopes: outcome.keyScopes }),
    "VK/quest-keyfail",
    showResult,
  );
  if (verdict.placeHelp) await sendPlaceHelpVk(ctx, vkUserId, verdict.placeHelp, { wbCode: pending.wbCode, denomination: pending.denomination, nick: pending.nick });
}

/**
 * Ключ не сработал, а клиента прямо сейчас ведёт менеджер (писал в диалог за
 * последние 3 часа): клиенту — «ключ получили, менеджер на связи», менеджеру —
 * причина и готовый текст. `true` — ответили тихо, экран отказа не нужен.
 */
async function quietKeyVk(
  vkUserId: number,
  info: { wbCode: string | null; nick: string | null; code: string | null; title: string; text: string },
  show: (text: string) => Promise<unknown>,
): Promise<boolean> {
  if (!(await vkManagerOnLine(vkUserId))) return false;
  await show(quietKeyBuyerText("vk"));
  const card = quietKeyAdminText({ via: "vk-bot", wbCode: info.wbCode, nick: info.nick, buyer: `vk.com/id${vkUserId}`, code: info.code, title: info.title, text: info.text });
  void adminTargets("action", { loud: true }).then((targets) =>
    Promise.allSettled(targets.map((t) => tgSend(t.chatId, card, t.extra))));
  console.log(`[VK/key] при менеджере: ${info.code ?? "?"} — клиенту «менеджер на связи», причина в беседу (vkUserId=${vkUserId})`);
  return true;
}

/** User tapped a "💎 ${name} · ${price} R$" button → run the canonical flow. */
async function handleGpPick(
  ctx: MessageContext,
  vkUserId: number,
  passId: string,
): Promise<void> {
  if (!/^\d{3,15}$/.test(passId)) {
    await ctx.reply("⚠️ Не удалось распознать геймпасс.");
    return;
  }
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { id: true },
  });
  if (!user) {
    await ctx.reply("Сессия истекла — напишите «Начать».");
    return;
  }
  const working = await resolveWorkingOrder(vkUserId, user.id);
  if (!working) {
    await ctx.reply("У вас сейчас нет активного заказа.");
    return;
  }
  if ("choose" in working) {
    // Стейт отвалился, а заказов несколько — угадывать нельзя: выкуп ушёл бы
    // не в тот заказ. Просим выбрать явно.
    await replyOrderPicker(ctx, working.choose);
    return;
  }
  const order = working.order;
  setState(vkUserId, {
    type: "AWAITING_LINK",
    wbCode: order.wbCode,
    denomination: order.amount,
  });
  const url = `https://www.roblox.com/game-pass/${passId}`;
  await handleGamepassLink(ctx, vkUserId, url, order.wbCode, order.amount);
}

/** Покупатель выбрал, с каким из своих заказов работает. Выбор ложится в стейт,
 * и дальше ник и геймпасс уходят именно в него. */
async function handleOrderPick(ctx: MessageContext, vkUserId: number, code: string): Promise<void> {
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { id: true },
  });
  const order = user
    ? await db.wbOrder.findFirst({
        where: { userId: user.id, wbCode: code, status: { in: VK_ACTIVE_STATUSES } },
      })
    : null;
  if (!order) {
    await ctx.reply("Этот заказ уже не активен. Напишите «статус», чтобы увидеть актуальные.");
    return;
  }
  setState(vkUserId, { type: "AWAITING_LINK", wbCode: order.wbCode, denomination: order.amount });
  const passPrice = Math.ceil(order.amount / 0.7);
  const guideUrl = String(order.wbCode).startsWith("DIR-")
    ? `https://robloxbank.ru/guide?source=direct`
    : `https://robloxbank.ru/guide?source=wb&skip=1&code=${order.wbCode}`;
  const nick = order.robloxUsername ?? order.probableNick;
  await ctx.reply({
    message:
      `📦 Работаем с заказом ${order.wbCode} · ${order.amount} R$ → геймпасс ${passPrice} R$\n` +
      (nick ? `🎮 Ник: ${nick}\n` : `🎮 Ник ещё не указан — робуксы придут на тот аккаунт, который назовёте здесь.\n`) +
      `📊 Статус: ${VK_STATUS_LABEL[order.status] ?? order.status}\n\n` +
      `📖 Инструкция по этому заказу: ${guideUrl}`,
    keyboard: Keyboard.builder()
      .urlButton({ label: "📖 ОТКРЫТЬ ИНСТРУКЦИЮ", url: guideUrl })
      .row()
      .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" })
      .row()
      .textButton({ label: "📦 Другой заказ", payload: { command: "orders_list" }, color: "secondary" })
      .inline(),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// B3 — Direct order flow (no WB card needed)
// ─────────────────────────────────────────────────────────────────────────────

const corridorOverride = createCorridorOverride();

/**
 * Рельса «сначала закончим оплаченное» — зеркало телеграмной.
 *
 * `true` = экран показан, дальше идти не надо. Отдельной функцией, потому что
 * дверей в платную воронку две: `handleStartDirect` и payload `direct_pack` —
 * тап по паку в СТАРОМ сообщении, который до 15.09.2026 обходил рельсу целиком.
 */
async function corridorHoldShown(
  ctx: MessageContext,
  vkUserId: number,
  opts?: { force?: boolean },
): Promise<boolean> {
  if (opts?.force || corridorOverride.taken(vkUserId)) return false;
  const user = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
  if (!user?.id) return false;
  const held = await findUnfinishedCorridorOrder(db as unknown as CorridorGuardClient, user.id);
  if (!held) return false;
  const kb = Keyboard.builder()
    .urlButton({ label: "📖 ОТКРЫТЬ ИНСТРУКЦИЮ", url: guideUrlFor(held.wbCode, held.nick ?? undefined) })
    .row()
    .textButton({ label: "🔎 Продолжить заказ", payload: { command: "find_gp_start" }, color: "primary" })
    .row()
    .textButton({ label: "💎 Всё равно купить напрямую", payload: { command: "start_direct_any" }, color: "secondary" });
  await ctx.reply({ message: plainText(corridorHoldText(held)), keyboard: kb.inline() });
  return true;
}

async function handleStartDirect(
  ctx: MessageContext,
  vkUserId: number,
  opts?: { force?: boolean },
): Promise<void> {
  // Subscription gate — same as TG bot
  if (process.env.VK_GROUP_ID) {
    const subbed = await isVkSubscribed(ctx, vkUserId);
    if (!subbed) {
      // after: "start_direct" — после «Я вступил» продолжаем прямой заказ, а не
      // просим код ВБ (шов 2 гейта); маркер — для group_join, где payload нет.
      gateDirectPending.set(vkUserId, Date.now());
      await sendVkSubPrompt(ctx, null, undefined, "start_direct");
      return;
    }
  }

  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { id: true, balance: true, bonusExpiresAt: true, rubleDiscount: true, robloxUsername: true },
  });
  const now = new Date();
  const rawBonus = user?.balance ?? 0;
  const bonusExpired = user?.bonusExpiresAt ? user.bonusExpiresAt <= now : false;
  const bonus = rawBonus > 0 && !bonusExpired ? rawBonus : 0;
  const rubleDiscount = user?.rubleDiscount ?? 0;
  const robloxNick = user?.robloxUsername;

  let lastOrderAmount: number | undefined;
  if (user?.id) {
    const lastOrder = await db.wbOrder.findFirst({
      where: { userId: user.id, status: "COMPLETED", isDirectOrder: true },
      orderBy: { createdAt: "desc" },
      select: { amount: true },
    });
    if (lastOrder) lastOrderAmount = lastOrder.amount;
  }

  // Сначала — оплаченное. Тот же экран, что и в Telegram: не запрет, а выбор,
  // где «продолжить заказ» стоит первым.
  if (await corridorHoldShown(ctx, vkUserId, opts)) return;

  const notes: string[] = [];
  if (bonus > 0) notes.push(`🎁 Бонус ${bonus} R$ — добавится автоматически.`);
  if (rubleDiscount > 0) notes.push(`💰 Скидка ${rubleDiscount} ₽ на этот заказ.`);
  const nickNote = robloxNick ? `\n🎮 Ник: ${robloxNick}` : "";
  const notesBlock = notes.length > 0 ? "\n" + notes.join("\n") : "";

  setState(vkUserId, { type: "AWAITING_DIRECT_AMOUNT" });

  await ctx.reply({
    message: `${stepBar(1, bonus > 0 ? 5 : 4, "Выберите пак")}\n\n💎 Прямой заказ Robux${nickNote}${notesBlock}\n\nВыберите количество:`,
    keyboard: buildVkPackKb(bonus, rubleDiscount, lastOrderAmount),
  });
}

async function handleDirectAmountInput(ctx: MessageContext, vkUserId: number, text: string): Promise<void> {
  const num = parseInt(text.replace(/[\s,]/g, ""), 10);
  if (isNaN(num) || num < CUSTOM_MIN || num > CUSTOM_MAX) {
    const kb = Keyboard.builder();
    kb.textButton({ label: "◀️ К пакам", payload: { command: "start_direct" }, color: "secondary" });
    kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    await ctx.reply({
      message: `⚠️ Введите число от ${CUSTOM_MIN} до ${CUSTOM_MAX.toLocaleString("ru-RU")}.\n\nНапример: 500`,
      keyboard: kb.inline(),
    });
    return;
  }
  await handleDirectPackSelect(ctx, vkUserId, num);
}

async function handleDirectPackSelect(ctx: MessageContext, vkUserId: number, amount: number): Promise<void> {
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) },
    select: { balance: true, bonusExpiresAt: true, rubleDiscount: true },
  });
  const rawBonus = user?.balance ?? 0;
  const bonusExpired = user?.bonusExpiresAt ? user.bonusExpiresAt <= new Date() : false;
  const bonus = rawBonus > 0 && !bonusExpired && amount >= BONUS_MIN_PACK ? rawBonus : 0;
  const totalAmount = amount + bonus;
  const passPrice = Math.ceil(totalAmount / 0.7);
  const baseRublePrice = directPrice(amount);
  const discount = user?.rubleDiscount ?? 0;
  const rublePrice = discount > 0 ? Math.max(0, baseRublePrice - discount) : baseRublePrice;

  const flowData = { amount, totalAmount, bonus, rubleDiscount: discount, rublePrice, hasBonusStep: bonus > 0 };

  // О1: без бонуса экран «Подтверждение» был пустым лишним кликом — сразу к нику
  // (4 шага). Решение о бонусе обязано быть ДО геймпасса: passPrice зависит от него.
  if (bonus === 0) {
    await showVkNickStep(ctx, vkUserId, flowData);
    return;
  }

  setState(vkUserId, { type: "AWAITING_DIRECT_CONFIRM", ...flowData });

  const discountLine = discount > 0 ? `💰 Скидка:          −${discount} ₽\n` : "";
  const customerRate = totalAmount > 0 ? rublePrice / totalAmount : customRate(amount);
  const rateLine = `📊 Ваш курс:       ${customerRate.toFixed(3)} ₽/R$\n`;

  const kb = Keyboard.builder();
  kb.textButton({ label: `✅ С бонусом (+${bonus} R$)`, payload: { command: "direct_confirm" }, color: "positive" });
  kb.row();
  kb.textButton({ label: "Без бонуса", payload: { command: "direct_confirm_nb" }, color: "secondary" });
  kb.row();
  kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
  kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });

  await ctx.reply({
    message:
      `${stepBar(2, 5, "Бонус")}\n\n` +
      `🎁 У вас бонус +${bonus} R$ — использовать в этом заказе?\n\n` +
      `💎 Запрос:          ${amount} R$\n` +
      `🎁 Ваш бонус:     +${bonus} R$\n` +
      `─────────────────\n` +
      `📦 Итого получите:  ${totalAmount} R$\n` +
      rateLine + discountLine +
      `💰 К оплате:       ${fmtRub(rublePrice)} (бонус бесплатный)\n\n` +
      `📌 С бонусом цена геймпасса — ${passPrice} R$ (без бонуса — ${Math.ceil(amount / 0.7)} R$).`,
    keyboard: kb.inline(),
  });
}

async function handleDirectConfirm(ctx: MessageContext, vkUserId: number, skipBonus = false): Promise<void> {
  const state = getState(vkUserId);
  if (state?.type !== "AWAITING_DIRECT_CONFIRM") {
    await ctx.reply({
      message: "⏳ Время подтверждения вышло. Начните заново:",
      keyboard: Keyboard.builder()
        .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "primary" })
        .inline(),
    });
    return;
  }

  const { amount, bonus: stateBonus, rubleDiscount, rublePrice } = state;
  const bonus = skipBonus ? 0 : stateBonus;
  const totalAmount = amount + bonus;
  const recalcedRublePrice = skipBonus
    ? Math.max(0, directPrice(amount) - rubleDiscount)
    : rublePrice;

  // hasBonusStep остаётся true и при «Без бонуса» — нумерация шагов не скачет.
  const flowData = { amount, totalAmount, bonus, rubleDiscount, rublePrice: recalcedRublePrice, hasBonusStep: state.hasBonusStep };
  setState(vkUserId, { type: "AWAITING_DIRECT_NICK", ...flowData });
  await showVkNickStep(ctx, vkUserId, flowData);
}

async function showVkNickStep(ctx: MessageContext, vkUserId: number, flowData: { amount: number; totalAmount: number; bonus: number; rubleDiscount: number; rublePrice: number; hasBonusStep: boolean }): Promise<void> {
  const user = await db.user.findUnique({
    where: { vkId: String(vkUserId) }, select: { robloxUsername: true },
  });
  const savedNick = user?.robloxUsername;
  const nickHeader = stepBar(...dirStep(flowData, "nick"), "Ник Roblox");

  if (savedNick) {
    setState(vkUserId, { type: "AWAITING_DIRECT_NICK", ...flowData });
    const kb = Keyboard.builder();
    kb.textButton({ label: `✅ ${savedNick}`, payload: { command: "direct_nick_ok", nick: savedNick }, color: "positive" });
    kb.row();
    kb.textButton({ label: "✏️ Другой ник", payload: { command: "direct_nick_new" }, color: "secondary" });
    kb.row();
    kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
    kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    await ctx.reply({
      message: `${nickHeader}\n\nВаш сохранённый ник: ${savedNick}\n\nПродолжить с ним?`,
      keyboard: kb.inline(),
    });
  } else {
    setState(vkUserId, { type: "AWAITING_DIRECT_NICK_INPUT", ...flowData });
    const kb = Keyboard.builder();
    kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
    kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    await ctx.reply({
      message: `${nickHeader}\n\nВведите свой ник Roblox — напишите его в чат:`,
      keyboard: kb.inline(),
    });
  }
}

/**
 * Прямой заказ: покупатель прислал ссылку (или ID) геймпасса вместо ника.
 *
 * Та же дыра, что и в WB-коридоре: поиск по нику опирается на публичные списки
 * Roblox и молчит при скрытом плейсе или свежем пассе, а шаг «ник» отвечал на
 * ссылку формат-ошибкой. Ник получателя берём у владельца геймпасса — он
 * надёжнее набранного вручную.
 */
async function handleVkDirectGamepassLink(ctx: MessageContext, vkUserId: number, passId: string): Promise<void> {
  const state = getState(vkUserId);
  if (!state || (state.type !== "AWAITING_DIRECT_NICK" && state.type !== "AWAITING_DIRECT_NICK_INPUT" && state.type !== "AWAITING_DIRECT_GAMEPASS")) return;

  const flowData = { amount: state.amount, totalAmount: state.totalAmount, bonus: state.bonus, rubleDiscount: state.rubleDiscount, rublePrice: state.rublePrice, hasBonusStep: state.hasBonusStep };
  // Пассы того же аккаунта, найденные по нику, остаются в плане.
  const knownNick = state.type === "AWAITING_DIRECT_GAMEPASS" ? state.robloxUsername : null;
  const knownOwned = state.owned ?? [];

  const checkingMsg = await ctx.reply("⏳ Проверяем геймпасс по ссылке…");
  const showResult = buildVkEditInPlace(ctx, vkUserId, checkingMsg);
  const backKb = () => {
    const kb = Keyboard.builder();
    kb.urlButton({ label: "📖 Инструкция", url: "https://robloxbank.ru/guide?source=direct" });
    kb.row();
    kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
    kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    return kb.inline();
  };

  const gp = await getGamepassDetails(passId).catch(() => null);
  setState(vkUserId, { type: "AWAITING_DIRECT_NICK_INPUT", ...flowData });

  if (!gp || gp.validationSkipped) {
    await showResult({
      message: "⚠️ Не удалось проверить геймпасс — Roblox сейчас не отвечает.\n\nПодождите минуту и пришлите ссылку (или свой ник) ещё раз:",
      keyboard: backKb(),
    });
    return;
  }
  if (!gp.isActive) {
    await showResult({
      message: `⚠️ Геймпасс ${gp.name} не выставлен на продажу.\n\nВключите Item for sale и пришлите ссылку ещё раз:`,
      keyboard: backKb(),
    });
    return;
  }
  if (!gp.creatorName) {
    await showResult({
      message: "⚠️ Геймпасс найден, но не удалось определить его владельца.\n\nПришли, пожалуйста, свой ник Roblox — на него придут робуксы:",
      keyboard: backKb(),
    });
    return;
  }

  const owner = gp.creatorName;
  await db.user.updateMany({ where: { vkId: String(vkUserId) }, data: { robloxUsername: owner } });

  // Правило коридора ВБ: для заказа нужен только Pass ID; получатель —
  // владелец пасса. Пасс достраивает план этого аккаунта.
  const linked: OwnedPass = { gamepassId: passId, name: gp.name, price: gp.price, isForSale: true };
  const sameAccount = (knownNick ?? "").toLowerCase() === owner.toLowerCase();
  const owned = mergeOwned(sameAccount ? knownOwned : [], [linked]);
  const plan = directPlan(state.totalAmount, owned);
  const parts = readyParts(plan);
  if (parts) {
    await applyVkDirectParts(ctx, vkUserId, flowData, owner, parts, showResult);
    return;
  }
  // Пасс не под этот объём и заказ им не достроить — честный пересчёт под него.
  if (plan.kind !== "build" && !passFitsAmount(gp.price, state.totalAmount)) {
    setState(vkUserId, {
      type: "AWAITING_DIRECT_SUMMARY",
      robloxUsername: owner,
      gamepassId: passId, gamepassUrl: `https://www.roblox.com/game-pass/${passId}`, gamepassName: gp.name, gamepassRobux: gp.price,
      ...flowData,
      owned,
    });
    await showVkSummary(ctx, { ...flowData }, owner, passId, gp.price, gp.name, showResult);
    return;
  }
  await showVkDirectPlan(ctx, vkUserId, flowData, owner, owned, state.gamesVisibility ?? null, showResult);
}

/** Клиент хранилища ключей поверх общего `db` ботов. */
const vkKeyStore = db as unknown as RobloxApiKeyClient;
type VkDirectFlowBase = { amount: number; totalAmount: number; bonus: number; rubleDiscount: number; rublePrice: number; hasBonusStep: boolean };
type VkEdit = (payload: { message: string; keyboard?: unknown }) => Promise<void>;

/** Кнопки экрана прямого плана → payload'ы VK. */
function vkDirectPlanKb(screen: DirectPlanScreen, nick: string) {
  const kb = Keyboard.builder();
  screen.rows.forEach((row, index) => {
    if (index > 0) kb.row();
    for (const button of row) {
      const color = button.action === "cancel" ? "negative"
        : button.tone === "positive" ? "positive"
          : button.tone === "primary" ? "primary" : "secondary";
      switch (button.action) {
        case "guide": kb.urlButton({ label: button.label, url: button.url ?? "https://robloxbank.ru/guide?source=direct" }); break;
        case "keyStored": kb.textButton({ label: button.label, payload: { command: "direct_key_saved", nick }, color }); break;
        case "key": kb.textButton({ label: button.label, payload: { command: "direct_key", nick }, color }); break;
        case "pick": kb.textButton({ label: button.label, payload: { command: "direct_gp_pick", passId: button.gamepassId ?? "" }, color }); break;
        case "nick": kb.textButton({ label: button.label, payload: { command: "direct_nick_new" }, color }); break;
        case "back": kb.textButton({ label: button.label, payload: { command: "direct_back" }, color }); break;
        default: kb.textButton({ label: button.label, payload: { command: "direct_cancel" }, color }); break;
      }
    }
  });
  return enforceVkInlineKbLimits(kb.inline(), "VK/direct-plan");
}

/** Готовый план → итог прямого заказа (одна часть — обычный пасс, несколько — набор). */
async function applyVkDirectParts(
  ctx: MessageContext,
  vkUserId: number,
  fd: VkDirectFlowBase,
  nick: string,
  parts: PlanPart[],
  edit?: VkEdit,
): Promise<void> {
  const head = parts[0];
  const set = parts.length > 1 ? parts : undefined;
  setState(vkUserId, {
    type: "AWAITING_DIRECT_SUMMARY",
    robloxUsername: nick,
    gamepassId: head.gamepassId,
    gamepassUrl: `https://www.roblox.com/game-pass/${head.gamepassId}`,
    gamepassName: head.name,
    gamepassRobux: head.price,
    ...fd,
    parts: set,
  });
  await showVkSummary(ctx, { ...fd, parts: set }, nick, head.gamepassId, head.price, head.name, edit);
}

/**
 * Разбор аккаунта в прямом заказе: готово — итог, нет — экран «чего не хватает»
 * теми же словами, что квест ВБ. Пока экран открыт, текстом принимается ник,
 * ссылка или Pass ID (стейт AWAITING_DIRECT_GAMEPASS).
 */
async function showVkDirectPlan(
  ctx: MessageContext,
  vkUserId: number,
  fd: VkDirectFlowBase,
  nick: string,
  owned: OwnedPass[],
  gamesVisibility: GamesVisibility | null,
  edit?: VkEdit,
): Promise<void> {
  const plan = directPlan(fd.totalAmount, owned);
  const parts = readyParts(plan);
  if (parts) {
    await applyVkDirectParts(ctx, vkUserId, fd, nick, parts, edit);
    return;
  }
  setState(vkUserId, { type: "AWAITING_DIRECT_GAMEPASS", robloxUsername: nick, ...fd, owned, gamesVisibility });
  const keyEnabled = gamepassAutocreateEnabled();
  const userId = keyEnabled ? await vkDbUserId(vkUserId) : null;
  const storedKey = userId ? await hasStoredKeyFor(vkKeyStore, userId, nick) : false;
  const screen = directNeedsScreen({
    totalAmount: fd.totalAmount,
    nick,
    plan,
    owned,
    keyEnabled,
    storedKey,
    gamesVisibility,
    bonus: fd.bonus,
    guideUrl: `https://robloxbank.ru/guide?source=direct&username=${encodeURIComponent(nick)}`,
  });
  const header = stepBar(...dirStep(fd, "gamepass"), "Геймпасс");
  const payload = { message: plainText(`${header}\n\n${screen.text}`), keyboard: vkDirectPlanKb(screen, nick) };
  if (edit) await edit(payload);
  else await ctx.reply(payload);
}

/**
 * Итог работы ключа в прямом заказе: созданные пассы достраивают план того же
 * аккаунта; отказ — кнопками прямого заказа, а не квеста ВБ.
 */
async function finishVkDirectKey(
  ctx: MessageContext,
  vkUserId: number,
  fd: VkDirectFlowBase & { owned?: OwnedPass[] },
  nick: string,
  outcome: { created: { gamePassId: number; priceInRobux: number; name?: string }[]; error?: string },
): Promise<void> {
  if (outcome.created.length === 0) {
    const verdict = keyCreateVerdict(outcome.error);
    const kb = Keyboard.builder();
    kb.textButton({ label: verdict.retry ? "🔁 Попробовать ещё раз" : "🔑 Прислать другой ключ", payload: { command: "direct_key", nick }, color: "positive" });
    kb.row();
    kb.urlButton({ label: "📖 Создам сам (инструкция)", url: "https://robloxbank.ru/guide?source=direct" });
    kb.row();
    kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
    kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    setState(vkUserId, { type: "AWAITING_DIRECT_GAMEPASS", robloxUsername: nick, ...fd });
    // «Шаги ниже» в тексте вердикта — шаги и есть ниже (11–12.12.2026).
    const fix = verdict.placeHelp ?? verdict.fixScope;
    const help = fix ? scopeHelp(fix, "вы") : null;
    const helpText = help
      ? `\n\n${help.lead}\n${help.steps.map((step, i) => `${i + 1}. ${step}`).join("\n")}${help.alt ? `\n\n${help.alt}` : ""}\n\nДобавили право — пришлите ключ ещё раз (сделали новый — пришлите новый).`
      : "";
    await ctx.reply({ message: `❌ ${verdict.title}\n\n${plainText(verdict.text)}${helpText}`, keyboard: kb.inline() });
    return;
  }
  const created: OwnedPass[] = outcome.created.map((pass) => ({
    gamepassId: String(pass.gamePassId),
    name: pass.name || `Пасс ${pass.priceInRobux}`,
    price: pass.priceInRobux,
    isForSale: true,
  }));
  await ctx.reply(`✅ Сделали за вас\n\n${plainText(keyCreateSuccessText(outcome.created.map((p) => p.priceInRobux), nick))}`);
  const base: VkDirectFlowBase = {
    amount: fd.amount, totalAmount: fd.totalAmount, bonus: fd.bonus,
    rubleDiscount: fd.rubleDiscount, rublePrice: fd.rublePrice, hasBonusStep: fd.hasBonusStep,
  };
  await showVkDirectPlan(ctx, vkUserId, base, nick, mergeOwned(fd.owned ?? [], created), null);
}

async function handleVkDirectNickResolved(ctx: MessageContext, vkUserId: number, nick: string): Promise<void> {
  const state = getState(vkUserId);
  if (!state || (state.type !== "AWAITING_DIRECT_NICK" && state.type !== "AWAITING_DIRECT_NICK_INPUT" && state.type !== "AWAITING_DIRECT_GAMEPASS")) return;

  const passPrice = Math.ceil(state.totalAmount / 0.7);
  const flowData = { amount: state.amount, totalAmount: state.totalAmount, bonus: state.bonus, rubleDiscount: state.rubleDiscount, rublePrice: state.rublePrice, hasBonusStep: state.hasBonusStep };

  setState(vkUserId, { type: "AWAITING_DIRECT_GAMEPASS", robloxUsername: nick, ...flowData });

  const searchingMsg: any = await ctx.reply(`🔎 Ищу геймпассы у ${nick}…`);
  const showResult = buildVkEditInPlace(ctx, vkUserId, searchingMsg);
  let result: GamepassSearchOutcome;
  try {
    result = await searchGamepassesByNick(nick, passPrice);
  } catch (err: any) {
    // Инфра-сбой (Roblox/мост) ≠ «ника нет» — честный ответ + возврат к вводу
    // ника, как в WB-коридоре. Раньше исключение улетало в глобальный catch
    // («⚠️ Произошла ошибка») и юзер оставался в AWAITING_DIRECT_GAMEPASS-тупике.
    console.error("[VK/direct] searchGamepassesByNick failed:", err?.message ?? err);
    setState(vkUserId, { type: "AWAITING_DIRECT_NICK_INPUT", ...flowData });
    const kb = Keyboard.builder();
    kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
    kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    await showResult({
      message: "⚠️ Поиск по нику временно недоступен — не получилось связаться с Roblox.\n\nПодождите минуту и пришлите ник ещё раз:",
      keyboard: kb.inline(),
    });
    return;
  }

  if (result.status !== "user_not_found") {
    // Nick confirmed by Roblox (userId resolved) — only now persist it.
    await db.user.updateMany({ where: { vkId: String(vkUserId) }, data: { robloxUsername: nick } });
  }

  if (result.status === "user_not_found") {
    setState(vkUserId, { type: "AWAITING_DIRECT_NICK_INPUT", ...flowData });
    const kb = Keyboard.builder();
    kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
    kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    await showResult({ message: `❌ Пользователь ${nick} не найден на Roblox.\n\nПроверьте написание и отправьте ещё раз — или пришлите ссылку на геймпасс, этого тоже достаточно:`, keyboard: kb.inline() });
    return;
  }
  // ── Дальше решает разбор плана, как в коридоре ВБ ────────────────────────
  // До 24.09.2026 здесь искался ОДИН пасс на всю сумму: пак 2000 требовал пасс
  // за 2858, который не выкупит ни один донор, а выставленные пассы покупателя
  // не засчитывались. Теперь — тот же модуль, что квест ВБ (`gamepass-plan`).
  const owned = result.status === "no_gamepasses" ? [] : vkOwnedFromSearch(result.all);
  await showVkDirectPlan(ctx, vkUserId, flowData, nick, owned, result.games?.visibility ?? null, showResult);
}

async function showVkSummary(ctx: MessageContext, flowState: { totalAmount: number; bonus: number; rubleDiscount: number; rublePrice: number; hasBonusStep: boolean; parts?: PlanPart[] }, nick: string, gamepassId: string, gpRobux: number, gpName: string, edit?: (p: { message: string; keyboard?: unknown }) => Promise<void>): Promise<void> {
  const bonusLine = flowState.bonus > 0 ? `\n🎁 Бонус:       +${flowState.bonus} R$` : "";
  const discountLine = flowState.rubleDiscount > 0 ? `\n💰 Скидка:      −${flowState.rubleDiscount} ₽` : "";
  /* Набор (как коридор ВБ): каждая часть сверена со своим номиналом при
     разборе, общая «цена пасса» к нему неприменима. */
  const set = flowState.parts && flowState.parts.length > 1 ? flowState.parts : null;

  let mpLine = "";
  if (!set) try {
    const info = await getGamepassProductInfo(gamepassId);
    if (info && info.priceInRobux !== info.userBasePriceInRobux) {
      mpLine = `\n⚠️ Managed pricing ВКЛЮЧЁН — выкуп может задержаться`;
    } else if (info) {
      mpLine = `\n✅ Managed pricing отключён`;
    }
  } catch { /* non-critical */ }

  /* Цена пасса ≠ расчётной. Зеркало TG: не предупреждение при живой кнопке
     «Оформить», а развилка с честным пересчётом (разбор DIR-39544969). */
  const expectedGp = expectedGamepassPrice(flowState.totalAmount);
  const mismatch = !set && expectedGp > 0 && Math.abs(gpRobux - expectedGp) > 2;
  if (mismatch) {
    const requote = requoteForPass({
      passPrice: gpRobux,
      bonus: flowState.bonus,
      rubleDiscount: flowState.rubleDiscount,
    });
    const kbM = Keyboard.builder();
    if (requote) {
      kbM.textButton({
        label: `✅ Едем на ${requote.totalAmount} R$ — ${fmtRub(requote.rublePrice)}`,
        payload: { command: "direct_requote" },
        color: "positive",
      });
      kbM.row();
    }
    // Ключ — только когда метод включён: иначе кнопка вела в «способ недоступен».
    if (gamepassAutocreateEnabled()) {
      kbM.textButton({ label: "🔑 Сделайте пасс за меня", payload: { command: "direct_key", nick }, color: "primary" });
      kbM.row();
    }
    kbM.textButton({ label: "✏️ Другой ник", payload: { command: "direct_nick_new" }, color: "secondary" });
    kbM.row();
    kbM.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
    kbM.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    const text = priceMismatchText({ passRobux: gpRobux, totalAmount: flowState.totalAmount, requote, plain: true })
      + `\n\n📖 Инструкция: https://robloxbank.ru/guide?source=direct`;
    const kbInline = enforceVkInlineKbLimits(kbM.inline(), "VK/direct-mismatch");
    if (edit) await edit({ message: text, keyboard: kbInline });
    else await ctx.reply({ message: text, keyboard: kbInline });
    return;
  }

  const summaryText =
    `${stepBar(...dirStep(flowState, "summary"), "Подтверждение")}\n\n` +
    `📦 Получите:    ${flowState.totalAmount} R$${bonusLine}\n` +
    `🎮 Ник:         ${nick}\n` +
    (set
      ? `🧩 Соберём из ${set.length} геймпассов — каждую часть выкупаем отдельно:\n${plainText(directPartsLines(set).join("\n"))}${discountLine}\n`
      : `🎫 Геймпасс:    ${gpRobux} R$ · "${gpName.slice(0, 30)}"${discountLine}\n`) +
    `📊 Ваш курс:   ${(flowState.rublePrice / flowState.totalAmount).toFixed(3)} ₽/R$\n` +
    `💰 К оплате:    ${fmtRub(flowState.rublePrice)}` +
    mpLine;

  const kb = Keyboard.builder();
  kb.textButton({ label: "✅ Оформить", payload: { command: "direct_submit" }, color: "positive" });
  kb.row();
  kb.textButton({ label: "◀️ Назад", payload: { command: "direct_back" }, color: "secondary" });
  kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });

  // Автопропуск после текстового ввода ника: итог редактируется в пузырь
  // «Ищу…», чтобы ответ был виден без пролистывания (edit-in-place, пункт F).
  if (edit) await edit({ message: summaryText, keyboard: kb.inline() });
  else await ctx.reply({ message: summaryText, keyboard: kb.inline() });
}

/**
 * «Сделайте пасс за меня» в прямом заказе (VK).
 *
 * Зеркало телеграмной ветки: следующий текст — ключ Open Cloud, а после
 * создания пасса человек возвращается к подтверждению заказа, а не в квест WB.
 */
async function startVkDirectKey(ctx: MessageContext, vkUserId: number, nickFromPayload?: string): Promise<void> {
  const st = getState(vkUserId);
  /* Ник берём из стейта, а на экране «пассов нет» — из payload кнопки: там стейт
     ждёт ник или ссылку и самого ника не хранит. */
  const nick = st && "robloxUsername" in st ? (st as { robloxUsername: string }).robloxUsername : nickFromPayload;
  const flowState = st && nick && (st.type === "AWAITING_DIRECT_SUMMARY" || st.type === "AWAITING_DIRECT_GAMEPASS" || st.type === "AWAITING_DIRECT_NICK_INPUT")
    ? { ...st, robloxUsername: nick }
    : null;
  if (!flowState) {
    await ctx.reply("⏳ Сессия истекла. Начните заново.");
    return;
  }
  if (!gamepassAutocreateEnabled()) {
    await ctx.reply({
      message: "Этот способ сейчас недоступен — создайте геймпасс по инструкции: https://robloxbank.ru/guide?source=direct",
    });
    return;
  }
  // Эталонный набор под сумму — как у квеста ВБ (под 2000 это 1500 + 500).
  const targets = directKeyTargets(flowState.totalAmount);
  setState(vkUserId, {
    type: "AWAITING_DIRECT_API_KEY",
    robloxUsername: flowState.robloxUsername,
    targets: targets.map((t) => t.price),
    owned: "owned" in flowState ? flowState.owned : undefined,
    amount: flowState.amount,
    totalAmount: flowState.totalAmount,
    bonus: flowState.bonus,
    rubleDiscount: flowState.rubleDiscount,
    rublePrice: flowState.rublePrice,
    hasBonusStep: flowState.hasBonusStep,
  });
  await showVkQuest(ctx, questKeyScreen({
    targets,
    wbCode: "",
    nick: flowState.robloxUsername,
    // Сообщество ВК не может удалить сообщение человека — просим его самого.
    backTo: "direct_back",
  }), "VK/direct-key");
}

/** Ключ пришёл в прямом заказе: создаём пасс и возвращаем к подтверждению. */
async function handleVkDirectApiKey(ctx: MessageContext, vkUserId: number, raw: string): Promise<void> {
  const st = getState(vkUserId);
  if (!st || st.type !== "AWAITING_DIRECT_API_KEY") return;
  // Ключ ждёт ссылку на игру — см. ту же развилку в `handleVkApiKeyInput`.
  const heldKey = heldGameKeys.get(vkUserId);
  const game = heldKey ? parseExperienceRef(raw) : null;
  const key = game && heldKey ? heldKey : raw.trim();

  if (!game && !looksLikeApiKey(key)) {
    // Тот же предел, что и в ветке заказа по коду: два промаха — и разговор
    // уходит человеку, а не крутится на одной фразе.
    if (noteKeyMiss(vkUserId) >= MAX_KEY_MISSES) {
      resetKeyMisses(vkUserId);
      clearState(vkUserId);
      await ctx.reply("Похоже, с ключом не выходит — не мучайтесь, сейчас подключу живого человека 🤝");
      // Бот только что обещал живого человека — алерт уходит сразу, и в нём
      // последние слова клиента: описание у нас уже есть.
      await triggerSupport(ctx, vkUserId, "key-stuck-direct", { problemText: raw });
      return;
    }
    // Повтор — о том, о чём просил последний отказ (`key-wait.ts`).
    await ctx.reply(plainText(keyWaitRepromptText(keyAsks.get(vkUserId)?.ask ?? (heldKey ? "game_link" : "key"))));
    return;
  }
  resetKeyMisses(vkUserId);

  await ctx.reply(questKeyWorkingText(st.targets).replace(/<\/?b>/g, ""));
  const outcome = await createPassesByKey({ apiKey: key, nick: st.robloxUsername, targets: st.targets, game });

  if (outcome.created.length === 0) {
    const parked = await parkRobloxKey(db, { key, nick: st.robloxUsername, error: outcome.error, vkId: vkUserId, scopes: outcome.keyScopes });
    const verdict = parked ? keyParkedVerdict(outcome.error, { autoRetry: false }) : keyCreateVerdict(outcome.error);
    if (verdict.needsGameLink) heldGameKeys.hold(vkUserId, key);
    else heldGameKeys.drop(vkUserId);
    // Кнопки «Поправил — проверить» в прямом заказе нет (нет кода) — повтор без неё.
    keyAsks.remember(vkUserId, { ...verdict, saved: false });
    await showVkQuest(ctx, questKeyFailScreen({ verdict, wbCode: "", nick: st.robloxUsername }), "VK/direct-key-fail");
    if (verdict.placeHelp) await sendPlaceHelpVk(ctx, vkUserId, verdict.placeHelp, { wbCode: null, denomination: null, nick: st.robloxUsername });
    return;
  }
  heldGameKeys.drop(vkUserId);
  keyAsks.forget(vkUserId);

  const user = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
  await rememberRobloxApiKey(db as any, {
    key,
    robloxUsername: st.robloxUsername,
    userId: user?.id ?? null,
    orderId: null,
    result: outcome.error ? "partial" : "ok",
    createdPasses: outcome.created.length,
    scopes: outcome.keyScopes,
  }).catch((err: any) => console.warn("[VK/direct-key] ключ не сохранён:", err?.message ?? err));

  // Созданные пассы достраивают план (набор 1500 + 500 под 2000 и т. п.).
  await finishVkDirectKey(ctx, vkUserId, st, st.robloxUsername, outcome);
}

/**
 * «✨ Создать за меня» в прямом заказе: ключ уже привязан (кабинет или прошлый
 * заказ) — создаём недостающие пассы сами, без единого действия покупателя.
 */
async function startVkDirectStoredKey(ctx: MessageContext, vkUserId: number, nickFromPayload?: string): Promise<void> {
  const st = getState(vkUserId);
  const nick = st && "robloxUsername" in st ? (st as { robloxUsername: string }).robloxUsername : nickFromPayload;
  if (!st || !nick || (st.type !== "AWAITING_DIRECT_GAMEPASS" && st.type !== "AWAITING_DIRECT_SUMMARY")) {
    await ctx.reply("⏳ Сессия истекла. Начните заново.");
    return;
  }
  const userId = gamepassAutocreateEnabled() ? await vkDbUserId(vkUserId) : null;
  const stored = userId ? await loadRobloxApiKeyForUser(vkKeyStore, userId, nick) : null;
  if (!stored) {
    // Ключ отвязали — обычная ветка ключа.
    await startVkDirectKey(ctx, vkUserId, nick);
    return;
  }
  const targets = directKeyTargets(st.totalAmount).map((t) => t.price);
  await ctx.reply(questKeyWorkingText(targets).replace(/<\/?b>/g, ""));
  const outcome = await createPassesByKey({ apiKey: stored.key, nick, targets });
  if (outcome.created.length > 0) {
    await rememberRobloxApiKey(vkKeyStore, {
      key: stored.key,
      robloxUsername: nick,
      userId,
      orderId: null,
      result: outcome.error ? "partial" : "ok",
      createdPasses: outcome.created.length,
      scopes: outcome.keyScopes,
    }).catch(() => {});
  }
  await finishVkDirectKey(ctx, vkUserId, st, nick, outcome);
}

async function handleVkDirectGpPick(ctx: MessageContext, vkUserId: number, passId: string): Promise<void> {
  const state = getState(vkUserId);
  if (!state || state.type !== "AWAITING_DIRECT_GAMEPASS") {
    await ctx.reply("⏳ Сессия истекла. Начните заново.");
    return;
  }

  const gpDetails = await getGamepassDetails(passId);
  if (!gpDetails) {
    await ctx.reply("❌ Геймпасс не найден. Попробуйте другой.");
    return;
  }

  const gamepassUrl = `https://www.roblox.com/game-pass/${passId}`;
  const fd = {
    amount: state.amount, totalAmount: state.totalAmount, bonus: state.bonus,
    rubleDiscount: state.rubleDiscount, rublePrice: state.rublePrice,
    hasBonusStep: state.hasBonusStep,
  };
  // Выбор пасса из списка — одиночный пасс (под пересчёт), набор сбрасывается.
  setState(vkUserId, {
    type: "AWAITING_DIRECT_SUMMARY",
    robloxUsername: state.robloxUsername,
    gamepassId: passId,
    gamepassUrl,
    gamepassName: gpDetails.name,
    gamepassRobux: gpDetails.price,
    ...fd,
    owned: state.owned,
  });

  await showVkSummary(ctx, fd, state.robloxUsername, passId, gpDetails.price, gpDetails.name);
}

async function handleVkDirectSubmit(ctx: MessageContext, vkUserId: number): Promise<void> {
  const state = getState(vkUserId);
  if (!state || state.type !== "AWAITING_DIRECT_SUMMARY") {
    await ctx.reply("⏳ Сессия истекла. Начните заново.");
    return;
  }
  // Последняя проверка — общее правило приёма (как гейт ВБ и касса сайта).
  const accepted = await acceptDirectSelection({
    totalAmount: state.totalAmount,
    gamepassId: state.gamepassId,
    parts: state.parts,
    nick: state.robloxUsername,
  });
  if (!accepted.ok) {
    const kb = Keyboard.builder();
    kb.textButton({ label: "🔄 Проверить заново", payload: { command: "direct_back" }, color: "primary" });
    kb.textButton({ label: "❌ Отменить", payload: { command: "direct_cancel" }, color: "negative" });
    await ctx.reply({ message: `⚠️ ${accepted.message}`, keyboard: kb.inline() });
    return;
  }
  clearState(vkUserId);
  const recipient = accepted.recipient ?? state.robloxUsername;

  let user = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
  if (!user) {
    const name = await vkGetName(vkUserId);
    user = await db.user.create({ data: { vkId: String(vkUserId), name } });
  }

  // Guard: one active intent at a time
  const existingIntent = await db.directIntent.findFirst({
    where: { userId: user.id, status: "PENDING" },
  });
  if (existingIntent) {
    await ctx.reply({
      message: `⏳ У вас уже есть активная заявка на ${existingIntent.totalAmount} R$.\n\nВыберите, как оплатить: на готовой странице сайта, через Т‑Банк здесь или переводом по реквизитам.`,
      keyboard: vkPaymentChoiceKb(existingIntent.id),
    });
    return;
  }
  const existingOrder = await db.wbOrder.findFirst({
    where: { userId: user.id, status: { in: ["AWAITING_PAYMENT", "PAYMENT_PENDING"] } },
  });
  if (existingOrder) {
    await ctx.reply({
      message: `⏳ У вас уже есть активный заказ на ${existingOrder.amount} R$.\n\nЗаверши или дождитесь обработки текущей оплаты, а затем оформите новый.`,
      keyboard: vkFaqKb(),
    });
    return;
  }

  let intent: any;
  try {
    intent = await db.directIntent.create({
      data: {
        userId:        user.id,
        amount:        state.amount,
        bonus:         state.bonus,
        totalAmount:   state.totalAmount,
        rubleDiscount: state.rubleDiscount,
        rublePrice:    state.rublePrice,
        robloxUsername: recipient,
        gamepassId:    state.gamepassId,
        gamepassUrl:   state.gamepassUrl,
        parts:         intentPartsJson(state.parts),
        platform:      "VK",
      },
    });
  } catch (err) {
    console.error("[VK] DirectIntent create error:", err);
    await ctx.reply({ message: "❌ Не удалось оформить заявку. Попробуйте снова.", keyboard: vkFaqKb() });
    return;
  }

  // Цена пасса в карточке заявки обязательна — см. тот же комментарий в TG.
  const gpExpected = expectedGamepassPrice(state.totalAmount);
  const gpOk = Math.abs((state.gamepassRobux ?? gpExpected) - gpExpected) <= 2;
  await Promise.allSettled((await adminTargets("direct", { loud: true })).map((t) => tgSend(
    t.chatId,
    `🔷 <b>Новая заявка · клиент выбирает оплату</b>\n` +
    `Канал: VK · Ник: <b>${escapeHtml(recipient)}</b> · ${state.totalAmount} R$ · ${fmtRub(state.rublePrice)}\n` +
    (state.parts && state.parts.length > 1
      ? `🧩 Набор: <b>${state.parts.map((p) => p.amount).join(" + ")} R$</b> (${state.parts.map((p) => `${p.price} R$`).join(", ")}) — каждая часть сверена`
      : `🎫 Пасс: <b>${state.gamepassRobux ?? "?"} R$</b>` + (gpOk ? ` (норма)` : ` ⚠️ <b>ожидалось ${gpExpected} R$</b>`)) +
    (accepted.ownerSwitchedFrom ? `\n⚠️ Назван ${escapeHtml(accepted.ownerSwitchedFrom)}, пасс принадлежит ${escapeHtml(recipient)} — робуксы владельцу пасса` : ""),
    t.extra,
  )));

  const receiptLine = user.email
    ? `\n🧾 Чек: ${user.email}`
    : `\n🧾 Перед оплатой попрошу email для чека.`;
  await ctx.reply({
    message:
      `✅ Заказ подготовлен\n\n` +
      `📦 ${state.totalAmount} R$ → ${recipient}\n` +
      `💰 К оплате: ${fmtRub(state.rublePrice)}${receiptLine}\n\n` +
      `🌐 На сайте удобнее: всё уже будет заполнено. Но можно остаться здесь — оплатить через Т‑Банк или переводом по реквизитам.\n\n` +
      `Нажимая способ оплаты, вы принимаете оферту и политику конфиденциальности.`,
    keyboard: vkPaymentChoiceKb(intent.id),
  });

  console.log(`[VK] DirectIntent created: ${intent.id} vkUserId=${vkUserId} amount=${state.totalAmount}`);
}

async function handleDirectPaymentScreenshot(
  ctx: MessageContext,
  vkUserId: number,
  user: any,
  orderId: string
): Promise<void> {
  const url = await extractPhotoUrl(ctx);

  if (!url) {
    await ctx.reply("📸 Не удалось получить фото. Отправьте скриншот оплаты как фотографию (не файлом) 👇");
    return;
  }

  clearState(vkUserId);

  await ctx.reply("✅ Скриншот получен! Менеджер проверит — обычно до 15 минут.");

  try {
    await sendAdminPaymentCard({
      orderId,
      userId:      user.id,
      photoFileId: url,
      userDisplay: vkUserDisplay(user.name ?? `VK #${vkUserId}`, vkUserId),
      amount:      undefined,
    });
  } catch (err) {
    console.error("[VK] sendAdminPaymentCard failed:", err);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// B2 — Collect review screenshot
// ─────────────────────────────────────────────────────────────────────────────

async function handleReviewScreenshot(
  ctx: MessageContext,
  vkUserId: number,
  knownOrderId?: string,
  /** URL уже извлечён (ответ «🎁 Отзыв на WB» на вопрос «что на скриншоте?»). */
  heldUrl?: string,
): Promise<void> {
  console.log(`[VK] handleReviewScreenshot: vkUserId=${vkUserId} knownOrderId=${knownOrderId ?? "none"}`);

  const url = heldUrl ?? await extractPhotoUrl(ctx);
  console.log(`[VK] handleReviewScreenshot: url=${url ? "found" : "NOT_FOUND"}`);

  if (!url) {
    // Extraction failed. If the user genuinely has a review pending, don't trap
    // them in a "resend" loop — alert admins for manual handling and reassure.
    if (await hasPendingProofPhoto(vkUserId)) {
      await ctx.reply(
        "📸 Скриншот получили, но не смогли обработать его автоматически.\n" +
        "Менеджер проверит вручную — это займёт немного времени. 🙌"
      );
      try {
        for (const t of await adminTargets("reviews", { loud: true })) {
          await tgSend(
            t.chatId,
            `⚠️ <b>VK отзыв: не удалось извлечь фото — нужна ручная проверка</b>\n` +
            `VK ID: <code>${vkUserId}</code> (${vkDialogLink(vkUserId, "диалог")})\n\n` +
            `Пользователь прислал скрин отзыва, авто-извлечение URL не сработало. Проверьте диалог и начисли бонус вручную.`,
            t.extra,
          );
        }
      } catch (err) {
        console.error("[VK] admin notify for unextractable review photo failed:", err);
      }
      return;
    }
    if (knownOrderId) {
      await ctx.reply({
        message:
          "📸 Оставьте отзыв на Wildberries с текстом и фото, пришлите скриншот в виде фотографии (не файлом).\n" +
          "После проверки получите +100 R$ к следующей прямой покупке в боте или на robloxbank.ru. Отдельно бонус не выдаётся и к покупке на WB не добавляется.",
        keyboard: Keyboard.builder()
          .textButton({ label: "📊 Мой заказ", payload: { command: "status" }, color: "secondary" })
          .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "positive" })
          .inline(),
      });
    } else {
      // Photo was detected at routing level but URL extraction failed — guide user
      await ctx.reply(
        "📸 Не удалось получить фото. Попробуйте отправить скриншот ещё раз — именно как фотографию (не файлом).\n\n" +
        "Если не получается — напишите нам: https://t.me/RobloxBank_PA"
      );
    }
    return;
  }

  const user = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
  if (!user) {
    console.log(`[VK] handleReviewScreenshot: user not found for vkId=${vkUserId} — notifying admins`);
    await ctx.reply(
      "📸 Получили ваш скриншот, но не смогли найти ваш заказ в базе.\n\n" +
      "Свяжитесь с нами напрямую: https://t.me/RobloxBank_PA — " +
      "укажите свой VK ID, и мы разберёмся вручную."
    );
    try {
      for (const t of await adminTargets("reviews", { loud: true })) {
        await tgSend(
          t.chatId,
          `⚠️ <b>Скриншот ВБ отзыва — пользователь не найден в БД</b>\n` +
          `VK ID: <code>${vkUserId}</code> (${vkDialogLink(vkUserId, "диалог")})\n\n` +
          `Пользователь отправил скрин, но записи в базе нет. Нужна ручная проверка.`,
          t.extra,
        );
      }
    } catch (err) {
      console.error("[VK] admin notify for unknown reviewer failed:", err);
    }
    return;
  }

  // Resolve the order to attach this review to. П1: eligibility ищет заказ и по
  // кодам юзера (кросс-платформенный заказ может висеть на другом User-ряду).
  let orderId = knownOrderId;
  if (!orderId) {
    const elig = await resolveReviewEligibility(user);

    if (elig.kind !== "eligible") {
      console.log(`[VK] handleReviewScreenshot: not eligible (${elig.kind}) for userId=${user.id} vkId=${vkUserId}`);
      if (elig.kind === "already_granted") {
        await ctx.reply({
          message: reviewIneligibleMessage(elig, { html: false }),
          keyboard: Keyboard.builder()
            .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "positive" })
            .inline(),
        });
      } else if (elig.kind === "active_order") {
        await ctx.reply(reviewIneligibleMessage(elig, { html: false }));
      } else {
        await ctx.reply(
          "📸 У вас сейчас нет выполненных заявок, ожидающих отзыва.\n\n" +
          "Если у вас возникла проблема или вопрос — напишите сюда, ответим здесь. Или в Telegram: https://t.me/RobloxBank_PA"
        );
      }
      return;
    }
    orderId = elig.orderId;
  }

  clearState(vkUserId);

  // 🎁 Сверка с WB (29.11.2026, W34975Z) — через Web: у ВК-бота нет токена WB и zod.
  await ctx.reply("🔎 Проверяю ваш отзыв на Wildberries…");
  const claim = await reviewClaimViaWeb(orderId, user.id as string);
  if (!claim) {
    await ctx.reply("✅ Скриншот получили — менеджер проверит отзыв. После одобрения +100 R$ появятся на бонусном балансе для следующей прямой покупки в боте или на robloxbank.ru.");
  } else {
    if (claim.buyerText) await ctx.reply(claim.buyerText);
    if (claim.bonusHtml) {
      await ctx.reply({
        message: claim.bonusHtml.replace(/<[^>]+>/g, ""),
        keyboard: Keyboard.builder().textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" }, color: "positive" }).inline(),
      });
    }
  }

  // Forward to Telegram admins
  const reviewerName = user.name ?? await vkGetName(vkUserId);
  try {
    await sendAdminReviewCard({
      orderId,
      userId:      user.id as string,
      photoSource: url,
      userDisplay: vkUserDisplay(reviewerName, vkUserId),
      wbLine:      claim?.adminLine ?? "WB: не сверили — Web не ответил",
      granted:     claim?.granted ?? false,
    });
  } catch (err) {
    console.error("[VK] sendAdminReviewCard failed:", err);
    // Fallback: plain alert so admins can approve manually
    for (const t of await adminTargets("reviews", { loud: true })) {
      try {
        await tgSend(t.chatId,
          `⚠️ <b>Ошибка доставки карточки отзыва — требуется ручная проверка</b>\n\n` +
          `👤 Юзер: ${vkUserDisplay(reviewerName, vkUserId)}\n` +
          `📦 Заказ: <code>${orderId}</code>\n` +
          `🖼 Фото: ${url}`,
          t.extra,
        );
      } catch {}
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// C — Idle: status check or help
// ─────────────────────────────────────────────────────────────────────────────

// «Живой заказ», списки статусов и подпись в списке выбора — общие с TG и сайтом:
// bots/shared/active-order.ts (с 12.12.2026; до этого здесь была своя копия без
// правила «брошенная оплата старше 2 ч — не живая»).
async function findRelevantOrder(userId: string): Promise<any | null> {
  return findRelevantOrderIn(db, userId);
}

const VK_STATUS_LABEL: Record<string, string> = {
  AWAITING_PAYMENT:  "⏳ Ожидаем реквизиты",
  PAYMENT_PENDING:   "💳 Ожидаем оплату",
  AWAITING_GAMEPASS: "⌛ Ожидаем геймпасс",
  PENDING:           "⏳ В обработке",
  IN_PROGRESS:       "🔧 В работе",
  COMPLETED:         "✅ Выполнен",
  REJECTED:          "❌ Отклонён",
};

/** Зеркало TG. Клавиатура VK жёстче (≤10 кнопок, ≤6 рядов), поэтому список
 * короче: четыре заказа + «Моё меню» укладываются с запасом. */
const VK_ORDER_PICKER_LIMIT = 4;

/** Все живые заказы покупателя, свежие сверху. Одна покупка WB может содержать
 * несколько наших карточек — по карточке на получателя. */
async function findActiveOrders(userId: string): Promise<any[]> {
  return findLiveOrders(db, userId);
}

/**
 * Заказ, с которым покупатель работает прямо сейчас: закреплённый в стейте код →
 * единственный кандидат → просьба выбрать. Раньше все ветки брали «самый свежий
 * изменяемый заказ», и у покупателя двух карточек геймпасс второго заказа мог
 * уйти в первый.
 */
async function resolveWorkingOrder(
  vkUserId: number,
  userId: string,
  opts: { wbOnly?: boolean } = {},
): Promise<{ order: any } | { choose: any[] } | null> {
  const orders = await db.wbOrder.findMany({
    where: {
      userId,
      status: { in: VK_CHANGEABLE_ORDER_STATUSES },
      ...(opts.wbOnly ? { isDirectOrder: false } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
  if (orders.length === 0) return null;
  const state = getState(vkUserId);
  const pinned = state && (state.type === "AWAITING_ROBLOX_NICK" || state.type === "AWAITING_LINK")
    ? state.wbCode
    : null;
  const pinnedOrder = pinned ? orders.find((o: any) => o.wbCode === pinned) : undefined;
  if (pinnedOrder) return { order: pinnedOrder };
  if (orders.length === 1) return { order: orders[0] };
  return { choose: orders };
}

/** Экран «какой из заказов?» — один и тот же для «Начать», статуса и ветки ника. */
async function replyOrderPicker(ctx: MessageContext, orders: any[]): Promise<void> {
  const shown = orders.slice(0, VK_ORDER_PICKER_LIMIT);
  const rest = orders.length - shown.length;
  const kb = Keyboard.builder();
  for (const o of shown) {
    kb.textButton({ label: orderPickerLabel(o), payload: { command: "order_pick", code: o.wbCode }, color: "primary" }).row();
  }
  kb.textButton({ label: "👤 Моё меню", payload: { command: "menu" }, color: "secondary" });
  await ctx.reply({
    message:
      `📦 Активных заказов: ${orders.length} — они независимы: у каждого свой код, ` +
      `свой ник Roblox и свой геймпасс.\n\n` +
      shown.map((o, i) => `${i + 1}. ${orderPickerLabel(o)}`).join("\n") +
      (rest > 0 ? `\n…и ещё ${rest}` : "") +
      `\n\nВыберите, с каким работаем 👇`,
    // 5 рядов при лимите 6 — но пикер строится из данных, так что рубеж лишним
    // не бывает: переполнение клавиатуры VK отвергает целиком (P0 04.07).
    keyboard: enforceVkInlineKbLimits(kb.inline(), "vk-order-picker"),
  });
}

// Ф7 (2026-07-12): нейтральная нота вместо прежнего алармистского баннера
// «Roblox ввёл ограничения… 1–3 дня». Зеркало — bots/tg/handlers.ts.
const BUYOUT_ETA_NOTE = `\n\n⏱ Сейчас у Roblox задержки, поэтому выкуп может занять до нескольких суток — часто получается быстрее. Заказ в очереди и никуда не пропадёт: уведомим сразу, как выкупим.`;

/**
 * Plain-text VK mirror of the TG `pendingStage` — gives a PENDING order a sense
 * of forward motion from elapsed time so the status visibly "moves" even with no
 * real change. Stays within queued/checking/preparing semantics — never claims a
 * manager has actually started (that's the real IN_PROGRESS).
 */
function vkPendingStage(createdAt: Date | string): { label: string; note: string } {
  const mins = (Date.now() - new Date(createdAt).getTime()) / 60_000;
  if (mins < 3)   return { label: "🆕 Заказ создан",             note: "Только что приняли — ставим в очередь на выкуп." };
  if (mins < 12)  return { label: "🔍 Проверяем геймпасс",      note: "Сверяем геймпасс и цену перед выкупом." };
  if (mins < 30)  return { label: "📋 Поставлен в очередь",     note: "Заказ в очереди — скоро возьмём в работу." };
  if (mins < 90)  return { label: "💼 Готовим к выкупу",        note: "Менеджер вот-вот возьмёт ваш геймпасс в работу." };
  if (mins < 360) return { label: "⏳ В очереди на выкуп",      note: "Сейчас у Roblox задержки, поэтому очередь движется медленнее обычного. Заказ на месте — уведомим сразу, как выкупим 🙏" };
  return            { label: "⏳ В очереди на выкуп",        note: "Заказ в очереди и никуда не пропадёт — из-за задержек Roblox выкуп сейчас может занять до нескольких суток. Уведомим сразу, как выкупим 🙏" };
}

const vkRobuxEtaDb = db as unknown as RobuxEtaDb;

/** Живой невыкупленный заказ человека (свежий) — или `null`. */
async function vkActiveOrderId(vkUserId: number): Promise<string | null> {
  try {
    const user = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
    if (!user) return null;
    const order = await db.wbOrder.findFirst({
      where: { userId: user.id, status: { in: ACTIVE_ORDER_STATUSES } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    return order?.id ?? null;
  } catch {
    return null;
  }
}

async function vkHasActiveOrder(vkUserId: number): Promise<boolean> {
  return (await vkActiveOrderId(vkUserId)) !== null;
}

/** Заказ для самопроверки «Робуксов нет»: сумма, аккаунт, код. */
async function selfCheckContextVk(vkUserId: number): Promise<SelfCheckContext & { wbCode?: string | null }> {
  try {
    const user = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
    if (!user) return {};
    const orders = await loadRobuxEtaOrders(vkRobuxEtaDb, user.id);
    const target = orders ? selfCheckTarget(orders) : null;
    return target ? { amount: target.amount, robloxUsername: target.robloxUsername, wbCode: target.wbCode } : {};
  } catch {
    return {};
  }
}

/**
 * Ответ на «где мои робуксы?» (зеркало TG `replyRobuxEta`, 23.10.2026).
 * `false` — таймер не к месту, сообщение идёт дальше штатно.
 */
async function replyVkRobuxEta(ctx: MessageContext, vkUserId: number, opts: { forceFull?: boolean } = {}): Promise<boolean> {
  const user = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } }).catch(() => null);
  if (!user) return false;
  const orders = await loadRobuxEtaOrders(vkRobuxEtaDb, user.id).catch(() => null);
  if (!orders) return false;
  const reply = buildRobuxEtaReply(orders, "plain");
  if (!reply) return false;
  const short = !opts.forceFull && isRepeatEtaQuestion(`vk:${vkUserId}`) ? buildRobuxEtaShort(orders, "plain") : null;
  // Самопроверка доступна сразу (26.10.2026) — срока больше нет.
  const kb = Keyboard.builder()
    .textButton({ label: ROBUX_CONFIRM.label, payload: { command: ROBUX_CONFIRM.command }, color: "positive" })
    .row()
    .urlButton({ label: "🔍 Открыть Transactions", url: ROBLOX_TRANSACTIONS_URL })
    .row()
    .textButton({ label: NO_ROBUX_BUTTON, payload: { command: "rbx_chk" }, color: "secondary" });
  await ctx.reply({ message: short ?? reply.text, keyboard: kb.inline() });
  void recordSupportMetric(db as any, {
    type: SUPPORT_METRIC_EVENT.SELF_SERVED, wbCode: orders[0]?.wbCode, via: "vk-bot",
    payload: { kind: "eta" },
  });
  return true;
}

/**
 * Buyer "mini profile" / home hub (VK mirror of TG `buildBuyerMenu`). The place
 * a customer lands once the WB flow is done, so the bot becomes the habit for
 * the next (direct) purchase. Loyalty-aware; fail-open.
 */
async function sendVkBuyerMenu(ctx: MessageContext, vkUserId: number): Promise<void> {
  let user: any = null;
  let activeOrders: any[] = [];
  let lastCompleted: any = null;
  let status = { isReturning: false, orderCount: 0 };
  try {
    user = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
    status = await getCustomerStatus(String(vkUserId), "VK");
    if (user) {
      activeOrders = (await findActiveOrders(user.id)).slice(0, 5);
      lastCompleted = await db.wbOrder.findFirst({
        where: { userId: user.id, status: "COMPLETED" },
        orderBy: { completedAt: "desc" },
      });
    }
  } catch (err) {
    console.error("[VK] sendVkBuyerMenu lookup failed:", err);
  }

  const firstName = await vkGetName(vkUserId);
  const balance = user?.balance ?? 0;
  const bonusExpiresAt = user?.bonusExpiresAt ? new Date(user.bonusExpiresAt) : null;
  const bonusExpired = bonusExpiresAt ? bonusExpiresAt <= new Date() : false;
  const robloxNick = user?.robloxUsername as string | undefined;

  /* Тот же текст, что в TG (`bots/shared/buyer-menu.ts`), — VK получает его без
     HTML. Две копии экрана разъехались бы за месяц, а меню покупателя у нас
     одно. */
  const menu = buildBuyerMenuText({
    nick: robloxNick ?? null,
    firstName: firstName ?? null,
    orderCount: status.orderCount,
    isReturning: status.isReturning,
    bonus: balance > 0 && !bonusExpired ? balance : 0,
    bonusExpiresAt,
    rubleDiscount: user?.rubleDiscount ?? 0,
    active: activeOrders,
    lastCompleted,
  });

  // Инструкция показывается только пока есть активный заказ, которому она нужна.
  // Все заказы выполнены → никакого WB, только прямой заказ (решение владельца).
  const firstActiveWb = activeOrders.find(o => o.wbCode && !String(o.wbCode).startsWith("DIR-") && !o.isDirectOrder);
  const firstActiveDirect = activeOrders.find(o => o.isDirectOrder || String(o.wbCode).startsWith("DIR-"));
  const guideUrl = firstActiveWb
    ? `https://robloxbank.ru/guide?source=wb&skip=1&code=${firstActiveWb.wbCode}`
    : firstActiveDirect
    ? "https://robloxbank.ru/guide?source=direct"
    : null;

  /* Лимиты VK (≤10 кнопок, ≤6 рядов) — не рекомендация: превышение отдаёт
     клиенту «Произошла ошибка» без следа (P0 прямых заказов 04.07.2026).
     Поэтому рядов здесь максимум шесть (15.11.2026 добавлен ряд кодов). */
  const kb = Keyboard.builder();
  if (robloxNick) {
    kb.textButton({ label: `💎 Ещё на ${robloxNick}`, payload: { command: "start_direct" }, color: "positive" }).row();
  } else {
    kb.textButton({ label: "💎 Купить Robux напрямую", payload: { command: "start_direct" }, color: "positive" }).row();
  }
  kb.textButton({ label: CODES_MENU_BTN.codes, payload: { command: CODES_CB.open }, color: "positive" })
    .textButton({ label: CODES_MENU_BTN.invite, payload: { command: CODES_CB.invite }, color: "secondary" })
    .row();
  if (activeOrders.length > 0) kb.textButton({ label: "📦 Мой заказ", payload: { command: "status" }, color: "primary" }).row();
  // Подробно показан ОДИН заказ (решение владельца О4) — к остальным кнопка.
  if (menu.othersCount > 0) {
    kb.textButton({ label: `📦 Другие заказы (${menu.othersCount})`, payload: { command: "orders_list" }, color: "secondary" }).row();
  }
  if (guideUrl) kb.urlButton({ label: "📖 Инструкция", url: guideUrl }).row();
  const relevantOrder = activeOrders[0] ?? lastCompleted;
  if (relevantOrder && orderAgeMsFromOrder(relevantOrder) < SUPPORT_COOLDOWN_MS) {
    kb.textButton({ label: "❓ Частые вопросы", payload: { command: "faq" }, color: "secondary" });
  } else {
    kb.textButton({ label: "💬 Поддержка", payload: { command: "support", context: "menu" }, color: "secondary" });
  }

  await ctx.reply({ message: stripHtml(menu.text), keyboard: kb.inline() });

  // Separate nick edit button
  const nickKb = Keyboard.builder();
  if (robloxNick) {
    nickKb.textButton({ label: `✏️ Ник: ${robloxNick.slice(0, 18)}`, payload: { command: "edit_nick" }, color: "secondary" });
  } else {
    nickKb.textButton({ label: "🎮 Привязать ник Roblox", payload: { command: "edit_nick" }, color: "secondary" });
  }
  // 📲 Э6 (18.11.2026): Telegram — главный канал. Тихая кнопка в настройках для
  // тех, у кого его ещё нет: один тап — и бот в Telegram знает все заказы.
  if (user?.id && !user.tgId) {
    const bind = await issueBindToken(db, user.id).catch(() => null);
    if (bind) nickKb.row().urlButton({ label: "📲 Статус в Telegram", url: bind.url });
  }
  await ctx.reply({ message: "⚙️ Настройки:", keyboard: nickKb.inline() });
}

/** Зеркало TG-ветки: покупатель прислал код доставки Wildberries вместо нашего.
 *
 * Внутри трёхчасового окна (О5) заказ привязывается сам; за пределами — бот
 * зовёт оператора и отвечает ровно тем же текстом, что и при промахе, чтобы по
 * разнице ответов нельзя было перебирать пятизначный код. */
type VkDeliveryCodeCtx = { reply: (text: string) => Promise<unknown> };

async function handleVkDeliveryCodeEntry(ctx: VkDeliveryCodeCtx, vkUserId: number, code: string): Promise<boolean> {
  if (!allowDeliveryCodeAttempt(`vk:${vkUserId}`)) return false;
  const match = await findDbsOrderByDeliveryCode(db, code);

  const askSupport = async () => {
    await ctx.reply(
      "Похоже, это код доставки Wildberries, а не код для активации.\n\n" +
      // 15.11.2026: без обещания «передал менеджеру» — с первого раза админов
      // не зовём (повтор зовёт, notifyDbsUnknownDeliveryCode). Текст один на все исходы.
      "🔑 Нам нужен семизначный код — он пришёл вам в чат заказа на WB. Пришлите его сюда, и заказ откроется сразу.\n\n" +
      "Не находите код — напишите менеджеру, он поможет.",
    );
  };

  // Ответ ОДИН на все исходы — иначе по разнице ответов перебирается код.
  // Раньше промах возвращал `false` и падал в общее «нет активных заявок».
  if (!match) {
    await askSupport();
    notifyDbsUnknownDeliveryCode(`vk:${vkUserId}`, code);
    return true;
  }
  if (match.alreadyOwned) {
    await askSupport();
    return true;
  }
  if (!match.withinAutoWindow || !match.activationCode) {
    await askSupport();
    if (match.activationCode) {
      notifyDbsBuyerFoundLate(
        await dbsRef(db, match.marketplaceOrderId, match.wbOrderId),
        `vk:${vkUserId}`,
        Math.round((Date.now() - match.receivedAt.getTime()) / 3_600_000),
      );
    }
    return true;
  }

  let user = await db.user.findFirst({ where: { vkId: String(vkUserId) } });
  if (!user) {
    user = await db.user.create({ data: { vkId: String(vkUserId), name: await vkGetName(vkUserId) } });
  }
  const linked = await linkWbOrderToBuyer(db, match.activationCode, user.id, `vk:${vkUserId}`);
  if (!linked.ok) {
    await askSupport();
    return true;
  }
  await ctx.reply(
    `✅ Нашёл ваш заказ по коду доставки!\n\n` +
    `🔑 Ваш код активации: ${match.activationCode}\n\n` +
    `Отправьте его мне сообщением — и я открою вашу персональную инструкцию.\n` +
    wbGateUrl(match.activationCode, "https://robloxbank.ru"),
  );
  return true;
}

async function handleIdleMessage(
  ctx: MessageContext,
  vkUserId: number,
  text: string
): Promise<void> {
  const lower = text.toLowerCase();

  // ── PRIORITY 0: Subscription gate for idle messages ────────────────────
  // Runs before loyalty/state logic. Fail-open: if the VK API is down,
  // isVkSubscribed returns true and the user is not blocked.
  //
  // Шов 1 гейта (PLAN +5.D): валидный WB-код активируем ДО гейта — внутри
  // handleRefActivation свой гейт с ref в payload, после «Я вступил» активация
  // продолжается сама. Раньше idle-гейт съедал код, и после подписки бот просил
  // «отправь код» заново. Остальной текст стэшим и переигрываем после подписки.
  const trimmedIdle = text.trim();
  const looksLikeWbCode = /^[A-Za-z0-9]{7}$/.test(trimmedIdle) && /[A-Za-z]/.test(trimmedIdle);
  if (looksLikeWbCode) {
    const preGateCode = await db.wbCode.findFirst({
      where: { code: { equals: trimmedIdle.toUpperCase(), mode: "insensitive" } },
      select: { id: true },
    }).catch(() => null);
    if (preGateCode) {
      await handleRefActivation(ctx, vkUserId, trimmedIdle.toUpperCase());
      return;
    }
  }
  if (process.env.VK_GROUP_ID) {
    const subbed = await isVkSubscribed(ctx, vkUserId);
    if (!subbed) {
      if (trimmedIdle.length > 0) gateStash.set(vkUserId, { text: trimmedIdle, at: Date.now() });
      await sendVkSubPrompt(ctx, null);
      return;
    }
  }

  // Покупателю в чате WB велели «прислать код», и часть людей присылает код
  // доставки Wildberries сюда. Раньше это был тупик; у нас есть точный ключ
  // поиска по нему (F14). Зеркало TG-ветки.
  if (/^\d{5,6}$/.test(trimmedIdle)) {
    if (await handleVkDeliveryCodeEntry(ctx, vkUserId, trimmedIdle)) return;
  }

  // ── PRIORITY 1: Direct WB code entry (7 alphanumeric chars, at least one letter) ──
  if (looksLikeWbCode) {
    // Код с валидным lookup обработан до гейта; сюда доходит только не-найденный
    // 7-символьник — возможно, это ник Roblox для активного заказа.
    // Not a known code — could be a 7-char Roblox nick for an active order
    // (e.g. a direct order right after payment confirmation, when the VK bot
    // has no in-memory state). Restore from DB and route into the link flow,
    // which understands nicks.
    const nickOutcome = await tryRestoreState(vkUserId);
    if (nickOutcome === "restored") {
      const st = getState(vkUserId) as { type: "AWAITING_LINK"; wbCode: string; denomination: number };
      await handleGamepassLink(ctx, vkUserId, text.trim(), st.wbCode, st.denomination);
      return;
    }
    await ctx.reply(
      "❌ Код не найден. Проверьте правильность ввода на карточке.\n" +
      "💡 Часто путают букву «О» и цифру «0» — проверьте эти символы в коде.\n\n" +
      "Нужна помощь? Напишите прямо сюда — ответим здесь 👇 Если удобнее в Telegram: https://t.me/RobloxBank_PA"
    );
    return;
  }

  // ── PRIORITY 2: Loyalty check FIRST for every idle message ─────────────
  const status = await getCustomerStatus(String(vkUserId), "VK");
  console.log(`[VK] User ${vkUserId} isReturning: ${status.isReturning}, orderCount: ${status.orderCount}`);

  // Guard: user sent a gamepass URL/ID but state machine has no active code.
  // Try DB auto-pickup first — they may have activated the code on the site.
  // Pass no ctx: we want orphan recovery to fall back to plain setState here
  // (legacy path), so we can immediately dispatch to handleGamepassLink with
  // the link the user just sent — rather than ping-ponging through the
  // handleRefActivation welcome flow.
  if (extractPassId(text) !== null) {
    const outcome = await tryRestoreState(vkUserId);
    if (outcome === "restored") {
      // State is now AWAITING_LINK — re-dispatch to gamepass handler
      const restoredState = getState(vkUserId) as { type: "AWAITING_LINK"; wbCode: string; denomination: number };
      await handleGamepassLink(ctx, vkUserId, text, restoredState.wbCode, restoredState.denomination);
      return;
    }
    await ctx.reply(
      "⚠️ Сначала активируйте код с WB-карты — напишите его прямо сюда или на сайте:\n" +
      "🔗 https://robloxbank.ru/guide?source=wb\n\n" +
      "После активации пришлите свой ник в Roblox или ссылку на геймпасс.\n" +
      "Нужна помощь? Напишите прямо сюда — ответим здесь 👇 Если удобнее в Telegram: https://t.me/RobloxBank_PA"
    );
    return;
  }

  // A customer with a LIVE order (placed / in payment / being processed) must
  // never get the generic idle/upsell greeting — that reads as "the bot forgot my
  // order" and shows stale info. Surface their real order status for ANY message.
  // Bug fix (order 5Q8V6LJ): only AWAITING_GAMEPASS/REJECTED were treated as
  // active here (via tryRestoreState), so a website one-tap order (PENDING) left
  // the client with a «рады видеть снова, покупай напрямую» upsell instead.
  let hasLiveOrder = false;
  try {
    const liveU = await db.user.findUnique({ where: { vkId: String(vkUserId) }, select: { id: true } });
    if (liveU) {
      const liveOrder = await db.wbOrder.findFirst({
        where: { userId: liveU.id, status: { in: ["AWAITING_PAYMENT", "PAYMENT_PENDING", "PENDING", "IN_PROGRESS"] } },
        select: { id: true },
      });
      hasLiveOrder = !!liveOrder;
    }
  } catch { /* fail-open: fall through to the normal greeting */ }

  // "статус" keyword (also triggered via payload routing in handleMessage) → show last order in rich format
  if (lower.includes("статус") || lower.includes("заявк") || lower.includes("заказ") || hasLiveOrder) {
    const user = await db.user.findUnique({ where: { vkId: String(vkUserId) } });
    if (!user) {
      await ctx.reply(
        "У вас пока нет заявок.\n\n" +
        "Есть код с WB-карты? Напишите его прямо сюда — и мы всё оформим.\n" +
        "Нужна помощь? Напишите прямо сюда — ответим здесь 👇 Если удобнее в Telegram: https://t.me/RobloxBank_PA"
      );
      return;
    }

    // Несколько живых заказов у одного человека — норма (две карточки WB, два
    // аккаунта Roblox). Без явного выбора статус показывал только самый свежий,
    // и второй заказ для покупателя просто не существовал.
    const activeOrders = await findActiveOrders(user.id);
    if (activeOrders.length > 1) {
      await replyOrderPicker(ctx, activeOrders);
      return;
    }

    const order = activeOrders[0] ?? await findRelevantOrder(user.id);

    if (!order) {
      await ctx.reply("У вас пока нет заказов.\n\nЕсть код с WB-карты? Напишите его прямо сюда.\nНужна помощь? Напишите прямо сюда — ответим здесь 👇 Если удобнее в Telegram: https://t.me/RobloxBank_PA");
      return;
    }

    const label: Record<string, string> = {
      AWAITING_PAYMENT:  "⏳ Ожидаем реквизиты",
      PAYMENT_PENDING:   "💳 Ожидаем оплату",
      AWAITING_GAMEPASS: "⌛ Ожидаем геймпасс",
      PENDING:           "⏳ В обработке",
      IN_PROGRESS:       "🔧 В работе",
      COMPLETED:         "✅ Выполнен",
      REJECTED:          "❌ Отклонён",
    };

    const passPrice = Math.ceil((order.amount as number) / 0.7);
    const pendingAgeMs   = Date.now() - new Date(order.createdAt).getTime();
    const pendingOver120 = order.status === "PENDING" && pendingAgeMs > 120 * 60 * 1000;
    // PENDING shows a time-based pseudo-stage so it visibly "moves" over time.
    const stage     = order.status === "PENDING" ? vkPendingStage(order.createdAt) : null;
    const statusStr = stage ? stage.label : (label[order.status] ?? order.status);

    // For COMPLETED: check if review bonus was already claimed
    let reviewClaimed = true;
    if (order.status === "COMPLETED") {
      try {
        const wbCodeRec = await db.wbCode.findFirst({ where: { code: order.wbCode } });
        reviewClaimed = wbCodeRec?.reviewBonusClaimed ?? true;
      } catch {}
    }

    const hint =
      order.status === "AWAITING_PAYMENT"
        ? "\n\n💡 Менеджер скоро пришлёт реквизиты для оплаты. Если прошло больше 15 минут — напишите нам."
        : order.status === "PAYMENT_PENDING"
        ? "\n\n💳 Пришлите скриншот оплаты сюда (фотографией, не файлом)."
        : order.status === "AWAITING_GAMEPASS"
        ? `\n\nПройди инструкцию, создайте геймпасс — затем напишите свой ник в Roblox 🔎\nЦена геймпасса: ${passPrice} R$` +
          "\n💡 Ник, ссылку на геймпасс или ключ можно прислать прямо сюда — одним сообщением."
        : order.status === "PENDING"
        ? `\n\n💬 ${stage!.note}` + (pendingOver120 ? "\n💡 Ответы на частые вопросы — в кнопке ниже 👇" : "")
        : order.status === "IN_PROGRESS"
        ? "\n\n🔧 Менеджер уже работает над вашим заказом. Скоро всё будет готово!"
        : order.status === "COMPLETED"
        ? "\n\n💎 Робуксы уже у вас в Roblox — в статусе Pending. С нашей стороны всё сделано, дальше решает Roblox: когда перевести их на баланс, он определяет сам." +
          "\n💡 Проверить: roblox.com/transactions → строка Pending Robux (Ожидание робуксов), там должна быть сумма заказа. Только в браузере — в приложении Roblox этой страницы нет." +
          (reviewClaimed
            ? "\n\n🚀 Хотите заказать ещё? Постоянным клиентам — прямое обслуживание без очереди по лучшему курсу! Пишите: https://t.me/RobloxBank_PA"
            : "\n\n🎁 Оставьте отзыв на Wildberries с текстом и фото — получите +100 R$ к следующей прямой покупке в боте или на robloxbank.ru. Отдельно бонус не выдаётся.\nПришлите скриншот отзыва сюда фотографией.")
        : order.status === "REJECTED" && order.isDirectOrder
        ? `\n\n${order.rejectionReason ? `Причина: ${order.rejectionReason}\n\n` : ""}Если хотите — оформите новый заказ.`
        : order.status === "REJECTED"
        ? `\n\n${order.rejectionReason ? `Причина: ${order.rejectionReason}\n\n` : ""}Исправьте геймпасс и нажмите кнопку ниже — отправим на проверку заново.`
        : "";

    // Выполненный WB-заказ отработан: код и ссылка на геймпасс больше не нужны —
    // карточка уводит в прямые заказы (владелец: никакого WB после выкупа).
    const isCompletedCard = order.status === "COMPLETED";
    const gamepassLine = order.gamepassUrl && !isCompletedCard ? `🔗 Геймпасс: ${order.gamepassUrl}\n` : "";
    // Spell out that this nick is the recipient — so the user reads it as "robux
    // land HERE", not just some technical field.
    const nickLine = order.robloxUsername ? `🎮 Робуксы придут на ник: ${order.robloxUsername}\n` : "";

    // Status-specific rows first, then always a "👤 В моё меню" row so the user
    // never dead-ends on the status screen (mirror of the TG menuRow).
    const kb = Keyboard.builder();
    if (order.status === "AWAITING_PAYMENT" && order.isDirectOrder) {
      kb.textButton({ label: "❌ Отменить заказ", payload: { command: "user_cancel_direct", orderId: order.id }, color: "negative" }).row();
    } else if (order.status === "REJECTED" && order.isDirectOrder) {
      kb.textButton({ label: "💎 Заказать напрямую", payload: { command: "start_direct" }, color: "positive" }).row();
    } else if (order.status === "REJECTED") {
      kb.textButton({ label: "🔄 Исправить ссылку", payload: { command: "resubmit", code: order.wbCode }, color: "primary" }).row();
    } else if (order.status === "AWAITING_GAMEPASS") {
      kb.urlButton({ label: "📖 ИНСТРУКЦИЯ", url: `https://robloxbank.ru/guide?source=wb&skip=1&code=${order.wbCode}` }).row()
        .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" }).row()
        // Пасс уже создан, а поиск по нику его не видит — вход по ссылке.
        .textButton({ label: GP_LINK_LABEL, payload: { command: "send_gp_link" }, color: "secondary" }).row();
    } else if (order.status === "COMPLETED") {
      // Всегда уводим в прямой заказ. Кнопка отзыва — только пока бонус не начислен.
      kb.textButton({ label: "💎 Заказать напрямую", payload: { command: "start_direct" }, color: "positive" }).row();
      if (!reviewClaimed && !order.isDirectOrder) {
        kb.textButton({ label: "📸 Отзыв → бонус к покупке", payload: { command: "review_hint" }, color: "primary" }).row();
      }
    } else if ((order.status === "PENDING" || order.status === "IN_PROGRESS") && !order.isDirectOrder) {
      // "Передумал" — re-pick nick/gamepass while the order isn't bought yet.
      kb.textButton({ label: "⚠️ Ошибся с ником? Изменить заказ", payload: { command: "change_nick" }, color: "negative" }).row();
    }
    if (orderAgeMsFromOrder(order) < SUPPORT_COOLDOWN_MS) {
      kb.row().textButton({ label: "❓ Частые вопросы", payload: { command: "faq" }, color: "secondary" });
    } else {
      kb.row().textButton({ label: "💬 Нужна помощь?", payload: { command: "support", context: "status" }, color: "secondary" });
    }
    // 📖 Про геймпасс и Pending (15.11.2026). Рядов не больше 6 — лимит VK.
    kb.row().urlButton({ label: PENDING_PAGE_BUTTON, url: PENDING_PAGE_URL });
    kb.row().textButton({ label: "👤 В моё меню", payload: { command: "menu" }, color: "secondary" });

    const vkShowEtaNote = order.status === "PENDING" || order.status === "IN_PROGRESS";

    await ctx.reply({
      message:
        (isCompletedCard
          ? `✅ Заказ выполнен\n`
          : String(order.wbCode).startsWith("DIR-")
          ? `📦 Прямой заказ\n`
          : `🔑 Код ВБ: ${order.wbCode}\n`) +
        `📅 ${new Date(order.createdAt).toLocaleDateString("ru-RU")}\n` +
        `💎 Номинал: ${order.amount} R$\n` +
        nickLine +
        gamepassLine +
        `📊 Статус: ${statusStr}` +
        hint +
        (vkShowEtaNote ? BUYOUT_ETA_NOTE : ""),
      keyboard: kb.inline(),
    });
    return;
  }

  // Try to restore a pending WB code before falling back to the greeting.
  // "handled" = orphan code → handleRefActivation already sent the full welcome
  // with the gamepass-instruction link and created the provisional order.
  const outcome = await tryRestoreState(vkUserId, ctx);
  if (outcome === "handled") return;
  if (outcome === "restored") {
    const restoredState = getState(vkUserId) as { type: "AWAITING_LINK"; wbCode: string; denomination: number };
    if (ROBLOX_NICK_RE.test(text.trim().replace(/^@/, ""))) {
      await handleGamepassLink(ctx, vkUserId, text.trim(), restoredState.wbCode, restoredState.denomination);
      return;
    }
    const passPrice = Math.ceil(restoredState.denomination / 0.7);
    const firstName = await vkGetName(vkUserId);
    const isDirect = restoredState.wbCode.startsWith("DIR-");
    const idleGuideUrl = isDirect
      ? `https://robloxbank.ru/guide?source=direct`
      : `https://robloxbank.ru/guide?source=wb&skip=1&code=${restoredState.wbCode}`;
    await ctx.reply({
      message:
        `${getGreeting(status, firstName)}\n` +
        `✅ Код активирован! 📌 Цена геймпасса: ${passPrice} R$\n\n` +
        `📖 Откройте свою персональную инструкцию — заказ оформляется там же: создайте геймпасс и найдите его по нику Roblox 🔎\n` +
        `👉 ${idleGuideUrl}\n\n` +
        `🔔 Здесь, в боте, придут уведомления о заказе.`,
      keyboard: Keyboard.builder()
        .urlButton({ label: "📖 ОТКРЫТЬ МОЮ ИНСТРУКЦИЮ", url: idleGuideUrl })
        .row()
        .textButton({ label: "🔎 Ввести ник Roblox", payload: { command: "find_gp_start" }, color: "primary" })
        .inline(),
    });
    return;
  }

  // ── PRIORITY 2: IDLE greeting ──────────────────────────────────────────
  const firstName = await vkGetName(vkUserId);

  if (status.isReturning) {
    await ctx.reply({
      message: getIdleGreeting(status, firstName) + "\n\nНужна помощь? Напишите прямо сюда — ответим здесь 👇 Если удобнее в Telegram: https://t.me/RobloxBank_PA",
      keyboard: Keyboard.builder()
        .textButton({ label: "👤 Моё меню",        payload: { command: "menu" },         color: "primary"   })
        .row()
        .textButton({ label: "📊 Мой заказ",        payload: { command: "status" },       color: "secondary" })
        .textButton({ label: "💎 Купить напрямую", payload: { command: "start_direct" },  color: "positive"  })
        .row()
        .textButton({ label: "❓ Частые вопросы",   payload: { command: "faq" }, color: "secondary" })
        .inline(),
    });
  } else {
    const greeting = getGreeting(status, firstName);
    await ctx.reply({
      message:
        `${greeting}Я помогу получить робуксы за код с карты Wildberries 💎\n\n` +
        `🔑 Есть код с WB-карты? Напишите его прямо сюда — дам вашу персональную инструкцию, заказ оформите по ней, а тут будете получать уведомления о заказе.\n\n` +
        `💎 Нет кода? Можно купить Robux напрямую — без карты WB, быстрее и выгоднее.`,
      keyboard: Keyboard.builder()
        .urlButton({ label: "📖 ИНСТРУКЦИЯ", url: "https://robloxbank.ru/guide?source=wb" })
        .row()
        .textButton({ label: "💬 Нужна помощь?", payload: { command: "support", context: "general" }, color: "secondary" })
        .inline(),
    });
  }
}
