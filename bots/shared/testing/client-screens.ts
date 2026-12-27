/* ─────────────────────────────────────────────────────────────────────────────
   Все экраны, которые видит клиент, — на примерах (27.12.2026).

   Один список на тест (`client-screens.test.ts`: влезает ли подпись под
   картинку, примет ли Telegram разметку, хватит ли места в ВК, нет ли
   внутренних кодов и технических слов) и на просмотр глазами. Новый экран —
   сразу сюда: без строки в этом списке его никто не проверит.

   Имена и коды выдуманные, `ABC1234` — не настоящая карта.
   ───────────────────────────────────────────────────────────────────────── */

import { orderLinkedScreen, orderRejectedScreen, keyStillWaitsScreen, passBrokenScreen, passCreatedScreen, passFoundScreen, passNeededAgainScreen } from "../client-notices";
import { directNeedsScreen, directOtherAmountScreen, directPassProblemScreen, directPlan } from "../direct-plan";
import type { AcceptanceErrorCode } from "../gamepass-acceptance";
import { BotPaymentApiError } from "../bot-payment-api";
import { buildCompletedMessages, type CompletedMessagesInput } from "../completed-messages";
import {
  corridorHoldScreen, directBonusScreen, directCancelledScreen, directCustomScreen, directNickScreen, directPacksScreen, directSummaryScreen,
  leaveRow,
} from "../flows/direct-order";
import {
  directClosedScreen, directPayScreen, payByDetailsScreen, payByQrScreen, payNotSeenScreen, paymentFailedScreen, paymentReadyScreen, receiptEmailScreen, unpaidOrderScreen,
} from "../flows/direct-pay";
import {
  codeUsedScreen, directPassChangedScreen, directRefundedScreen, keyOffScreen, nickFirstScreen, nickMissingScreen, nickSavedScreen, orderClosedScreen,
  orderHereScreen, photoNotFileScreen, receiptGotScreen, subThanksScreen,
} from "../flows/replies";
import { FAQ_ITEMS, faqAnswerScreen, faqMenuScreen } from "../flows/faq";
import {
  boughtScreen, checkPendingScreen, pendingFineScreen, pendingPhotoScreen, robuxGotScreen, screenshotAgainScreen, screenshotFineScreen, screenshotScreen,
  wherePendingScreen, whereRobuxAgainScreen, whereRobuxScreen, whatPhotoScreen,
} from "../flows/pending";
import {
  commitResultScreen, gamepassAcceptedScreen, notForSaleScreen, offlineAcceptedScreen, offlineRetryScreen, passNotFoundScreen, splitScreen, wrongPriceScreen,
} from "../flows/gamepass-answers";
import {
  directResetScreen, findOrderScreen, nickFormatScreen, nickPromptScreen, noOrderScreen, orderPickerScreen, orderStartScreen, placedOrderScreen, searchDownScreen,
  staleCheckScreen, startHello, unclearInputScreen, type OrderStartReason,
} from "../flows/order-start";
import { bonusExpiredScreen, bonusReminderScreen, gamepassReminderScreen } from "../flows/reminders";
import { reviewBonusScreen, reviewRejectedScreen } from "../flows/review";
import { codeNotFoundScreen, codeRevokedScreen, helpScreen, idleScreen, menuNickScreen, nothingToGuideScreen, passBeforeCodeScreen, welcomeScreen } from "../flows/welcome";
import { staleStepScreen } from "../flows/step-sweep";
import { keyCreateVerdict, keyOtherAccountVerdict, keyParkedVerdict, keyStoredVerdict } from "../gamepass-create-messages";
import { createTargetsFor, planFromOwned, type OwnedPass } from "../gamepass-plan";
import { keyManualScreen, keyStartScreen, questForkScreen, questKeyFailScreen, questKeyScreen, questNoAccountScreen, questResultScreen } from "../gamepass-quest";
import { GAMEPASS_WRITE } from "../key-scopes";
import { orderStatusScreen, type StatusCardOrder } from "../order-status-screen";
import { passIdScreen } from "../passid-help";
import { wrongPageScreen } from "../pending-ocr";
import type { ScreenLook, ScreenTone } from "../screen-look";
import { faqStage, type FaqOrder } from "../smart-faq";
import { subGateOrderText } from "../sub-gate";

/** Кнопка любого экрана: у квеста, сценариев и прямого заказа свои `id`, рисуются они одинаково. */
interface AnyButton {
  label: string;
  tone?: ScreenTone;
  url?: string;
  copy?: string;
}

export interface ScreenExample {
  id: string;
  /** Когда клиент это видит. */
  when: string;
  screen: ScreenLook & { rows?: readonly (readonly AnyButton[])[]; support?: { label: string } };
}

const CODE = "ABC1234";
const NICK = "Lisa_2015";
/** Самый длинный ник Roblox — 20 знаков: на нём и проверяем, влезает ли экран. */
const LONG_NICK = "A_very_long_nick_20c";
const GUIDE = "https://robloxbank.ru/guide?source=direct";
const pass = (gamepassId: string, price: number, name = "VIP"): OwnedPass => ({ gamepassId, name, price, isForSale: true });
const at = Date.parse("2026-12-27T12:00:00Z");
const ago = (minutes: number): Date => new Date(at - minutes * 60_000);

function quest(): ScreenExample[] {
  const base = { nick: NICK, keyEnabled: true, wbCode: CODE, account: { created: "2024-05-01", gamesCount: 0 } };
  const result = (id: string, when: string, amount: number, owned: OwnedPass[], over: Partial<Parameters<typeof questResultScreen>[0]> = {}): ScreenExample =>
    ({ id, when, screen: questResultScreen({ ...base, amount, plan: planFromOwned(amount, owned), owned, ...over }) });
  const targets = createTargetsFor(1000);
  const set = createTargetsFor(2000);
  return [
    { id: "key-start", when: "Нужен ключ Roblox", screen: keyStartScreen() },
    result("check-none", "Проверили аккаунт: геймпассов нет", 1000, []),
    result("check-hidden", "Проверили аккаунт: игры скрыты", 1000, [], { gamesVisibility: "hidden" }),
    result("check-other", "Есть геймпасс, но не той цены", 1000, [pass("1", 300)]),
    result("check-part", "Есть часть нужного", 2000, [pass("1", 2143)]),
    result("check-stored-key", "Ключ уже у нас", 2000, [], { storedKey: true, nick: LONG_NICK }),
    result("check-ready", "Геймпасс подходит", 1000, [pass("1", 1429)]),
    result("check-ready-set", "Заказ собран из двух", 2000, [pass("1", 1429, "Меч"), pass("2", 1429, "Щит")]),
    { id: "fork", when: "Как сделаем геймпасс", screen: questForkScreen({ targets, keyEnabled: true, wbCode: CODE, nick: NICK }) },
    { id: "fork-stored", when: "Как сделаем: ключ уже у нас", screen: questForkScreen({ targets: set, keyEnabled: true, wbCode: CODE, nick: NICK, storedKey: true }) },
    { id: "key", when: "Ключ под этот заказ", screen: questKeyScreen({ targets }) },
    { id: "key-set", when: "Ключ под заказ больше 1500", screen: questKeyScreen({ targets: set }) },
    { id: "key-manual", when: "Ключ по картинкам", screen: keyManualScreen({ wbCode: CODE, nick: NICK }) },
    { id: "no-account", when: "Такого ника в Roblox нет", screen: questNoAccountScreen({ nick: LONG_NICK, wbCode: CODE }) },
  ];
}

/** Что пошло не так с ключом: сохранили его или нет, прямой заказ или по карте. */
function keyFails(): ScreenExample[] {
  const codes = [
    "bad_key", "key_disabled", "bad_scope", "bad_scope_write", "scope_wrong_universe", "not_authorized", "no_universe", "games_hidden",
    "bad_game_link", "nick_not_found", "bad_price", "roblox_error", "network", "rate_limited", null,
  ];
  return [
    ...codes.flatMap((code) => [
      { id: `key-fail:${code}`, when: `Ключ: ${code ?? "неизвестная ошибка"}`, screen: questKeyFailScreen({ verdict: keyCreateVerdict(code), wbCode: CODE }) },
      { id: `key-parked:${code}`, when: `Ключ сохранили: ${code ?? "неизвестная ошибка"}`, screen: questKeyFailScreen({ verdict: keyParkedVerdict(code), wbCode: CODE }) },
      { id: `key-stored:${code}`, when: `Прежний ключ: ${code ?? "неизвестная ошибка"}`, screen: questKeyFailScreen({ verdict: keyStoredVerdict(code), wbCode: "" }) },
    ]),
    {
      id: "key-scopes", when: "В ключе отмечено соседнее право",
      screen: questKeyFailScreen({ verdict: keyParkedVerdict("scope_wrong_universe"), wbCode: CODE, scopes: [GAMEPASS_WRITE, "universe.audience-restriction:write"] }),
    },
    { id: "key-other-account", when: "Ключ от другого аккаунта", screen: questKeyFailScreen({ verdict: keyOtherAccountVerdict(LONG_NICK, NICK), wbCode: CODE }) },
    { id: "key-still-waits", when: "Поправили ключ, но не до конца", screen: keyStillWaitsScreen({ code: CODE, fault: "no_universe", scopes: [GAMEPASS_WRITE] }) },
  ];
}

function passAnswers(): ScreenExample[] {
  const refused = (id: string, when: string, result: Parameters<typeof commitResultScreen>[0]): ScreenExample => ({ id, when, screen: commitResultScreen(result) });
  return [
    { id: "pass-id", when: "Где взять номер геймпасса", screen: passIdScreen({ code: CODE, prices: [2143, 715], nick: NICK }) },
    { id: "pass-price", when: "Цена не та", screen: wrongPriceScreen({ wbCode: CODE, expected: 1429, actual: 1000, owner: NICK, byKey: true }) },
    { id: "pass-price-part", when: "Цена одной части не та", screen: wrongPriceScreen({ wbCode: CODE, expected: 2143, actual: 1000, owner: LONG_NICK, part: true, byKey: true }) },
    { id: "pass-managed", when: "Roblox сам меняет цену", screen: wrongPriceScreen({ wbCode: CODE, expected: 1429, actual: 1690, managed: true, basePrice: 1429 }) },
    { id: "pass-not-for-sale", when: "Геймпасс не продаётся", screen: notForSaleScreen({ wbCode: CODE, denomination: 1000, expected: 1429, wantsSet: false, unsure: false }) },
    { id: "pass-sale-unsure", when: "Roblox не подтвердил продажу", screen: notForSaleScreen({ wbCode: CODE, denomination: 2000, expected: 2143, wantsSet: true, unsure: true }) },
    { id: "pass-split", when: "Один геймпасс на 2000", screen: splitScreen({ wbCode: CODE, orderAmount: 2000, byKey: true }) },
    { id: "pass-split-three", when: "Один геймпасс на 3200", screen: splitScreen({ wbCode: CODE, orderAmount: 3200 }) },
    { id: "pass-not-found", when: "Такого геймпасса нет", screen: passNotFoundScreen() },
    { id: "pass-retry", when: "Roblox молчит, пришлите ещё раз", screen: offlineRetryScreen(CODE, 2000) },
    { id: "pass-offline", when: "Roblox молчит, приняли", screen: offlineAcceptedScreen(1429) },
    { id: "accepted", when: "Геймпасс принят", screen: gamepassAcceptedScreen({ wbCode: CODE, amount: 1000, creator: NICK, parts: 1, held: null }) },
    { id: "accepted-set", when: "Приняты два геймпасса", screen: gamepassAcceptedScreen({ wbCode: CODE, amount: 2000, creator: LONG_NICK, parts: 2, held: null }) },
    { id: "accepted-direct", when: "Принят, прямой заказ", screen: gamepassAcceptedScreen({ wbCode: "DIR-12345678", amount: 1000, creator: NICK, parts: 1, held: null }) },
    { id: "accepted-held", when: "Принят, заказ на проверке", screen: gamepassAcceptedScreen({ wbCode: CODE, amount: 1000, creator: NICK, parts: 1, held: "плохой отзыв" }) },
    refused("order-duplicate", "Этот геймпасс уже принят", { kind: "duplicate" }),
    refused("order-claimed", "Код активирован на другом аккаунте", { kind: "claimed" }),
    refused("order-changed", "Заказ успел измениться", { kind: "changed" }),
    refused("order-bad-split", "Сумма геймпассов не сошлась", { kind: "bad_split" }),
    refused("order-exists", "Заказ уже создан", { kind: "exists", completed: false }),
    refused("order-done", "Заказ уже выполнен", { kind: "exists", completed: true }),
    refused("order-error", "Заказ не сохранился", { kind: "error" }),
  ];
}

function orderStart(): ScreenExample[] {
  const reasons: [OrderStartReason, string][] = [
    ["activated", "Код активирован"], ["subscribed", "Подписались на канал"], ["back", "Вернулись к заказу"], ["paid", "Оплата прошла"], ["fix", "Исправляем заказ"],
  ];
  return [
    ...reasons.map(([reason, when]): ScreenExample => ({ id: `start:${reason}`, when, screen: orderStartScreen({ reason, code: CODE, amount: 1000 }) })),
    { id: "start:known-nick", when: "Ник уже знаем", screen: orderStartScreen({ reason: "activated", code: CODE, amount: 2000, nick: LONG_NICK }) },
    {
      id: "start:returning", when: "Постоянный клиент, заказов несколько",
      screen: orderStartScreen({ reason: "back", code: CODE, amount: 1000, nick: NICK, orders: 3, hello: startHello({ isReturning: true, orderCount: 5 }, "Анна") }),
    },
    { id: "nick", when: "Просим ник", screen: nickPromptScreen({ amount: 1000, code: CODE }) },
    { id: "nick-change", when: "Меняем ник", screen: nickPromptScreen({ amount: 1000, code: CODE, change: true }) },
    { id: "nick-format", when: "Прислали не ник", screen: nickFormatScreen() },
    { id: "unclear", when: "Не поняли сообщение", screen: unclearInputScreen(CODE) },
    { id: "search-down", when: "Roblox не отвечает", screen: searchDownScreen(CODE) },
    { id: "stale-check", when: "Проверка устарела", screen: staleCheckScreen() },
    { id: "no-order", when: "Заказов нет", screen: noOrderScreen() },
    { id: "find-order", when: "Пришли по ссылке с карты", screen: findOrderScreen() },
    { id: "order-picker", when: "Какой заказ оформляем", screen: orderPickerScreen([{ code: CODE, label: "1 000 R$ · ABC1234" }, { code: "DEF5678", label: "500 R$ · DEF5678" }], 7) },
    { id: "direct-reset", when: "Прямой заказ начат заново", screen: directResetScreen() },
    { id: "placed", when: "Заказ оформлен на сайте", screen: placedOrderScreen({ code: CODE, done: false }) },
    { id: "placed-done", when: "Заказ с сайта выполнен", screen: placedOrderScreen({ code: CODE, done: true }) },
    { id: "sub-gate-tg", when: "Просим подписаться, Telegram", screen: { text: subGateOrderText({ code: CODE, denomination: 1000, nick: LONG_NICK, check: "checking", channel: "tg" }) } },
    { id: "sub-gate-vk", when: "Просим подписаться, ВК", screen: { text: subGateOrderText({ code: CODE, denomination: 1000, channel: "vk", groupUrl: "https://vk.com/robloxbank" }) } },
    ...[["PENDING", "в очереди"], ["IN_PROGRESS", "выкупаем"], ["COMPLETED", "выполнен"], ["REJECTED", "вернули"]].map(([status, now]): ScreenExample =>
      ({ id: `stale-step:${status}`, when: `Прислали лишнее, заказ ${now}`, screen: staleStepScreen({ status, wbCode: CODE }) })),
  ];
}

function direct(): ScreenExample[] {
  const needs = (id: string, when: string, totalAmount: number, owned: OwnedPass[], storedKey = false): ScreenExample => ({
    id, when, screen: directNeedsScreen({ totalAmount, nick: NICK, plan: directPlan(totalAmount, owned), owned, keyEnabled: true, storedKey, guideUrl: GUIDE }),
  });
  return [
    needs("direct-needs", "Прямой заказ: геймпасса нет", 1000, []),
    needs("direct-needs-other", "Прямой заказ: есть другие геймпассы", 1000, [pass("1", 715), pass("2", 300)]),
    needs("direct-needs-stored", "Прямой заказ: ключ уже у нас", 2000, [], true),
    { id: "direct-other", when: "Прямой заказ: геймпасс на другую сумму", screen: directOtherAmountScreen({ passPrice: 1000, totalAmount: 1000, requote: { totalAmount: 700, rublePrice: 560 } as never, keyEnabled: true }) },
    { id: "direct-other-big", when: "Прямой заказ: геймпасс крупнее 1500", screen: directOtherAmountScreen({ passPrice: 2858, totalAmount: 2000, requote: null, keyEnabled: true }) },
    { id: "direct-offline", when: "Прямой заказ: Roblox молчит", screen: directPassProblemScreen({ kind: "offline" }) },
    { id: "direct-not-for-sale", when: "Прямой заказ: геймпасс не продаётся", screen: directPassProblemScreen({ kind: "notForSale", name: "VIP" }) },
    { id: "direct-no-owner", when: "Прямой заказ: чей геймпасс, неизвестно", screen: directPassProblemScreen({ kind: "noOwner" }) },
    { id: "direct-no-nick", when: "Прямой заказ: ника нет в Roblox", screen: directPassProblemScreen({ kind: "noNick", nick: LONG_NICK }) },
    ...directSteps(),
    ...payments(),
  ];
}

/** Прямой заказ от суммы до проверки. */
function directSteps(): ScreenExample[] {
  const packs = { bonus: 0, rubleDiscount: 0 };
  const summary = { hasBonusStep: true, totalAmount: 600, bonus: 100, rubleDiscount: 50, rublePrice: 390, nick: LONG_NICK, pass: { name: "Поддержка игры и подарок другу", price: 858 } };
  const parts = Array.from({ length: 9 }, (_, i) => ({ gamepassId: String(100 + i), name: `VIP ${i + 1}`, price: 2143, amount: 1500, repeat: false }));
  return [
    { id: "direct-packs:TG", when: "Прямой заказ: сколько робуксов", screen: directPacksScreen({ ...packs, platform: "TG" }) },
    { id: "direct-packs:VK", when: "Прямой заказ: сколько робуксов", screen: directPacksScreen({ ...packs, platform: "VK", bonus: 100, rubleDiscount: 50, lastAmount: 800 }) },
    { id: "direct-packs-all:TG", when: "Прямой заказ: все суммы", screen: directPacksScreen({ ...packs, platform: "TG", catalog: true }) },
    { id: "direct-packs-all:VK", when: "Прямой заказ: все суммы", screen: directPacksScreen({ ...packs, platform: "VK", catalog: true }) },
    { id: "direct-custom", when: "Прямой заказ: своя сумма", screen: directCustomScreen() },
    { id: "direct-custom-wrong", when: "Прямой заказ: прислали не число", screen: directCustomScreen({ wrong: true }) },
    { id: "direct-bonus", when: "Прямой заказ: добавить бонус", screen: directBonusScreen({ amount: 500, bonus: 100, rublePrice: 440 }) },
    { id: "direct-bonus-set", when: "Прямой заказ: с бонусом нужен набор", screen: directBonusScreen({ amount: 1500, bonus: 100, rublePrice: 1290 }) },
    { id: "direct-nick", when: "Прямой заказ: ник знаем", screen: directNickScreen({ nick: LONG_NICK }) },
    { id: "direct-nick-ask", when: "Прямой заказ: ника не знаем", screen: directNickScreen({ hasBonusStep: true }) },
    { id: "direct-summary", when: "Прямой заказ: проверьте", screen: directSummaryScreen(summary) },
    { id: "direct-summary-set", when: "Прямой заказ: проверьте, набор", screen: directSummaryScreen({ ...summary, totalAmount: 13_500, parts, managedPrice: false }) },
    { id: "direct-summary-managed", when: "Прямой заказ: Roblox меняет цену", screen: directSummaryScreen({ ...summary, bonus: 0, rubleDiscount: 0, managedPrice: true }) },
    { id: "direct-cancelled", when: "Прямой заказ: передумал", screen: directCancelledScreen() },
    { id: "direct-hold", when: "Идёт покупать, а оплаченный заказ не собран", screen: corridorHoldScreen({ wbCode: CODE, amount: 1000, nick: NICK }) },
  ];
}

/** Оплата прямого заказа и решения менеджера по ней. */
function payments(): ScreenExample[] {
  const order = { intentId: "cm123456789012345678901234", totalAmount: 600, rublePrice: 440, nick: LONG_NICK };
  const failed = (id: string, when: string, error: unknown, afterEmail = false): ScreenExample => ({
    id: `pay-failed:${id}`, when, screen: paymentFailedScreen(error, { intentId: order.intentId, afterEmail }),
  });
  const ready = { amountKopecks: 44_000, statusUrl: "https://robloxbank.ru/payment/status?orderId=1" };
  return [
    { id: "pay", when: "Выбор способа оплаты", screen: directPayScreen(order) },
    { id: "pay-email", when: "Выбор способа, почта есть", screen: directPayScreen({ ...order, email: "lisa.very.long.address@example.com" }) },
    { id: "pay-waiting", when: "Прошлый заказ ждёт оплаты", screen: directPayScreen({ ...order, waiting: true }) },
    { id: "pay-unpaid", when: "Прошлый заказ ждёт денег", screen: unpaidOrderScreen({ amount: 500 }) },
    { id: "pay-receipt", when: "Почта для чека", screen: receiptEmailScreen() },
    { id: "pay-receipt-wrong", when: "Прислали не почту", screen: receiptEmailScreen({ wrong: true }) },
    { id: "pay-transfer", when: "Перевод по реквизитам", screen: paymentReadyScreen({ ...ready, method: "MANUAL_TRANSFER", manual: { bank: "Т‑Банк", recipient: "Иван И.", phone: "+79990000000" } }) },
    { id: "pay-site", when: "Оплата на сайте", screen: paymentReadyScreen({ ...ready, method: "SITE", paymentUrl: "https://bank.test/pay" }) },
    { id: "pay-card", when: "Оплата картой или СБП", screen: paymentReadyScreen({ ...ready, method: "BOT_ACQUIRING", paymentUrl: "https://bank.test/pay" }) },
    failed("network", "Оплата не открылась: сеть", new Error("fetch failed"), true),
    failed("config", "Перевод недоступен", new BotPaymentApiError("Перевод сейчас недоступен", "CONFIGURATION")),
    failed("manual", "Уже выбран перевод", new BotPaymentApiError("Уже выбран перевод", "MANUAL_CHOSEN")),
    failed("card", "Уже открыта оплата картой", new BotPaymentApiError("Оплата картой уже открыта", "TBANK_CHOSEN")),
    failed("opening", "Второе нажатие подряд", new BotPaymentApiError("Оплата уже открывается", "PAYMENT_OPENING")),
    failed("expired", "Заказ слишком долго ждал оплаты", new BotPaymentApiError("Заказ слишком долго ждал оплаты, и мы его закрыли", "EXPIRED")),
    { id: "pay-qr", when: "Менеджер прислал QR", screen: payByQrScreen({ amount: 500, rublePrice: 440 }) },
    { id: "pay-details", when: "Менеджер прислал реквизиты", screen: payByDetailsScreen({ amount: 500, details: "Т-Банк, +7 999 000-00-00, Иван И." }) },
    { id: "pay-not-seen", when: "Менеджер не нашёл оплату", screen: payNotSeenScreen({ details: "Т-Банк, +7 999 000-00-00, Иван И." }) },
    { id: "pay-closed", when: "Менеджер отменил заказ", screen: directClosedScreen({ amount: 500 }) },
  ];
}

/** Короткие ответы: не тот ник, код занят, заказ закрыт. */
function replies(): ScreenExample[] {
  const changed = (code: AcceptanceErrorCode, when: string, expectedPrice?: number): ScreenExample => ({
    id: `pass-changed:${code}`, when: `Перед оплатой: ${when}`, screen: directPassChangedScreen({ code, expectedPrice }),
  });
  return [
    { id: "nick-first", when: "Старая кнопка, аккаунт не смотрели", screen: nickFirstScreen() },
    { id: "nick-missing", when: "Меняют ник, а такого нет", screen: nickMissingScreen("Lissa_2015") },
    { id: "nick-saved", when: "Ник из меню сохранён", screen: nickSavedScreen(LONG_NICK) },
    { id: "nick-format-menu", when: "Из меню прислали не ник", screen: nickFormatScreen({ rows: [] }) },
    { id: "nick-format-direct", when: "Прямой заказ: прислали не ник", screen: nickFormatScreen({ rows: [leaveRow] }) },
    { id: "key-off", when: "Создание по ключу выключено", screen: keyOffScreen() },
    { id: "key-off-direct", when: "То же в прямом заказе", screen: keyOffScreen({ direct: true }) },
    { id: "code-used", when: "Код активировал кто-то другой", screen: codeUsedScreen() },
    { id: "order-here", when: "Заказ открыли с другой площадки", screen: orderHereScreen() },
    { id: "sub-thanks", when: "Подписались, кода ещё нет", screen: subThanksScreen() },
    { id: "receipt-got", when: "Прислали чек перевода", screen: receiptGotScreen() },
    { id: "order-closed", when: "Кнопка закрытого заказа", screen: orderClosedScreen() },
    { id: "direct-refunded", when: "Отменил прямой заказ сам", screen: directRefundedScreen({ amount: 1000, bonusRobux: 0, discountRub: 0 }) },
    { id: "direct-refunded-all", when: "Отменил, бонус и скидка вернулись", screen: directRefundedScreen({ amount: 1000, bonusRobux: 100, discountRub: 60 }) },
    { id: "photo-not-file", when: "Прислали файлом", screen: photoNotFileScreen() },
    changed("WRONG_PRICE", "цена изменилась", 1429),
    changed("NOT_FOR_SALE", "сняли с продажи"),
    changed("MIXED_OWNERS", "разные аккаунты"),
    changed("ROBLOX_UNAVAILABLE", "Roblox молчит"),
    changed("BAD_SPLIT", "набор не сошёлся"),
  ];
}

/** После выкупа: готово, где робуксы, робуксов нет, поступили. */
function afterBuyout(): ScreenExample[] {
  const bought = (id: string, when: string, over: Partial<CompletedMessagesInput>): ScreenExample => ({
    id: `bought:${id}`, when,
    screen: buildCompletedMessages({ isDirectOrder: false, completedCount: 1, amount: 1000, bonusGrantedAt: null, bonusBalance: 0, codeUnclaimed: false, discountGranted: false, nick: LONG_NICK, ...over }).more,
  });
  const orders = [{ amount: 1500, completedAt: ago(3000) }, { amount: 500, completedAt: ago(6000) }];
  const check = { amount: 1500, robloxUsername: LONG_NICK };
  return [
    { id: "bought", when: "Заказ выкуплен", screen: boughtScreen({ amount: 1500, nick: LONG_NICK }) },
    { id: "bought-unknown", when: "Выкуплен, суммы и ника нет", screen: boughtScreen({}) },
    bought("codes", "Следом: коды без ожидания", { codeUnclaimed: true }),
    bought("bonus", "Следом: бонус на счёте", { bonusGrantedAt: new Date(at), bonusBalance: 100 }),
    bought("regular", "Следом: постоянному клиенту", { completedCount: 7 }),
    bought("first-direct", "Следом: первый прямой заказ", { isDirectOrder: true, discountGranted: true }),
    bought("direct-again", "Следом: прямой заказ не первый", { isDirectOrder: true, completedCount: 3 }),
    { id: "where-robux", when: "Где мои робуксы?", screen: whereRobuxScreen(orders.slice(0, 1), new Date(at))! },
    { id: "where-robux-many", when: "Где мои робуксы, заказов несколько", screen: whereRobuxScreen(orders, new Date(at))! },
    { id: "where-robux-again", when: "Тот же вопрос через пару минут", screen: whereRobuxAgainScreen() },
    { id: "robux-check", when: "Робуксов нет — проверим вместе", screen: checkPendingScreen(check) },
    { id: "robux-row", when: "Не нахожу эту строку", screen: wherePendingScreen(check) },
    { id: "robux-fine", when: "Число на месте", screen: pendingFineScreen() },
    { id: "robux-shot", when: "Число меньше — нужен скриншот", screen: screenshotScreen(check) },
    { id: "robux-shot-again", when: "Вместо скриншота текст", screen: screenshotAgainScreen() },
    { id: "robux-shot-fine", when: "Скриншот прочитали сами", screen: screenshotFineScreen(1500) },
    { id: "photo-what", when: "Непонятно, что на скриншоте", screen: whatPhotoScreen() },
    { id: "photo-pending", when: "На скриншоте страница Roblox", screen: pendingPhotoScreen() },
    { id: "robux-got", when: "Робуксы поступили", screen: robuxGotScreen({ askReview: false }) },
    { id: "robux-got-review", when: "Робуксы поступили, отзыва ещё нет", screen: robuxGotScreen({ askReview: true }) },
  ];
}

/** Первые слова, помощь, код с карты и бонус за отзыв. */
function welcome(): ScreenExample[] {
  const vip = { isReturning: true, orderCount: 7 };
  return [
    { id: "welcome:TG", when: "Пришёл впервые", screen: welcomeScreen({ platform: "TG", name: "Александра", channelUrl: "https://t.me/Roblox_Bank_Tg" }) },
    { id: "welcome:VK", when: "Пришёл впервые", screen: welcomeScreen({ platform: "VK", channelUrl: "https://vk.com/club1" }) },
    { id: "idle:TG", when: "Уже покупал", screen: idleScreen({ platform: "TG", status: vip, name: "Александра" }) },
    { id: "idle:VK", when: "Уже покупал", screen: idleScreen({ platform: "VK", status: { isReturning: true, orderCount: 1 } }) },
    { id: "help", when: "Команда /help", screen: helpScreen() },
    { id: "help-order", when: "/help, заказ ждёт геймпасс", screen: helpScreen({ guideUrl: GUIDE }) },
    { id: "no-guide", when: "Просят инструкцию, заказов нет", screen: nothingToGuideScreen() },
    { id: "menu-nick", when: "Поменять ник из меню", screen: menuNickScreen() },
    { id: "code-unknown", when: "Такого кода нет", screen: codeNotFoundScreen() },
    { id: "code-revoked", when: "Покупку на WB отменили", screen: codeRevokedScreen() },
    { id: "code-first", when: "Геймпасс раньше кода", screen: passBeforeCodeScreen() },
    { id: "review-bonus", when: "Бонус за отзыв", screen: reviewBonusScreen(new Date("2027-01-26T09:00:00Z")) },
    { id: "review-rejected", when: "Скриншот отзыва не подошёл", screen: reviewRejectedScreen("На скриншоте не видно отзыва") },
  ];
}

function status(): ScreenExample[] {
  const order = (over: Partial<StatusCardOrder>): StatusCardOrder =>
    ({ wbCode: CODE, amount: 1000, status: "PENDING", createdAt: ago(5), robloxUsername: NICK, gamepassUrl: "https://www.roblox.com/game-pass/123456", ...over });
  const cases: [string, string, Partial<StatusCardOrder>][] = [
    ["wait", "ждём геймпасс", { status: "AWAITING_GAMEPASS", amount: 2000, gamepassUrl: null }],
    ["new", "только что приняли", { createdAt: ago(1) }],
    ["queue", "в очереди", { createdAt: ago(60) }],
    ["long", "в очереди давно", { createdAt: ago(3000) }],
    ["held", "на проверке", { heldAt: ago(10) }],
    ["error", "выкуп споткнулся", { status: "ERROR" }],
    ["buying", "выкупаем", { status: "IN_PROGRESS" }],
    ["done", "выполнен", { status: "COMPLETED", completedAt: ago(30) }],
    ["rejected", "вернули", { status: "REJECTED", rejectionReason: "Геймпасс снят с продажи" }],
    ["rejected-direct", "отменён, прямой", { status: "REJECTED", wbCode: "DIR-12345678", isDirectOrder: true }],
    ["payment-details", "готовим реквизиты", { status: "AWAITING_PAYMENT", wbCode: "DIR-12345678", isDirectOrder: true, createdAt: ago(40), gamepassUrl: null }],
    ["payment", "ждём оплату", { status: "PAYMENT_PENDING", wbCode: "DIR-12345678", isDirectOrder: true, gamepassUrl: null }],
  ];
  return cases.map(([id, when, over]) => ({ id: `status:${id}`, when: `Мой заказ: ${when}`, screen: orderStatusScreen(order(over), at) }));
}

function faq(): ScreenExample[] {
  const base: FaqOrder = { wbCode: CODE, amount: 2000, status: "AWAITING_GAMEPASS", completedAt: null, robloxUsername: NICK };
  const orders: [string, FaqOrder | null][] = [
    ["none", null], ["gp", base], ["queue", { ...base, status: "PENDING" }], ["done", { ...base, status: "COMPLETED", completedAt: new Date() }],
  ];
  return orders.flatMap(([name, order]) => {
    const stage = faqStage(order);
    return [
      ...(["stage", "all", "more"] as const).flatMap((page) => (["TG", "VK"] as const).map((platform): ScreenExample =>
        ({ id: `faq:${name}:${page}:${platform}`, when: `Вопросы, этап ${name}`, screen: faqMenuScreen(order, stage, platform, page) }))),
      ...FAQ_ITEMS.map((item) => item.key).flatMap((key): ScreenExample[] => {
        const screen = faqAnswerScreen(key, order, stage);
        return screen ? [{ id: `faq:${name}:${key}`, when: `Ответ «${key}», этап ${name}`, screen }] : [];
      }),
    ];
  });
}

function notices(): ScreenExample[] {
  return [
    { id: "rejected", when: "Менеджер вернул заказ", screen: orderRejectedScreen({ code: CODE, amount: 2000, reason: "Геймпасс снят с продажи" }) },
    { id: "rejected-manual", when: "Вернули ручной заказ", screen: orderRejectedScreen({ code: "MN-AB12CD", amount: 500, reason: null }) },
    { id: "pass-again", when: "Нужен новый геймпасс", screen: passNeededAgainScreen({ code: CODE, price: 1429 }) },
    { id: "pass-created", when: "Создали геймпасс ключом", screen: passCreatedScreen({ code: CODE, nick: LONG_NICK, many: true }) },
    { id: "pass-found", when: "Нашли геймпасс сами", screen: passFoundScreen({ code: CODE, nick: NICK, prices: [2143, 715] }) },
    { id: "pass-off-sale", when: "Геймпасс сняли с продажи", screen: passBrokenScreen({ kind: "off_sale", code: CODE, price: 1429 }) },
    { id: "pass-price-changed", when: "Цена геймпасса изменилась", screen: passBrokenScreen({ kind: "price", code: CODE, price: 1429, was: 1000 }) },
    { id: "linked", when: "Заказ завёл менеджер", screen: orderLinkedScreen({ code: CODE, amount: 1000, hasPass: false }) },
    { id: "linked-pass", when: "Заказ с геймпассом завёл менеджер", screen: orderLinkedScreen({ code: "MN-AB12CD", amount: 1000, hasPass: true, nick: NICK }) },
    { id: "wrong-page", when: "Скрин не той страницы", screen: wrongPageScreen() },
    ...[1, 2, 3, 4].map((level): ScreenExample => ({
      id: `reminder:${level}`, when: `Напоминание ${level}: ждём геймпасс`,
      screen: gamepassReminderScreen({ level, code: CODE, amount: 2000, nick: level % 2 ? NICK : null, hint: level === 2 ? "Геймпасс уже создан? Пришлите сюда ссылку на него." : null }),
    })),
    { id: "bonus", when: "Бонус скоро сгорит", screen: bonusReminderScreen({ amount: 100, daysLeft: 7, until: "3 января", last: false }) },
    { id: "bonus-last", when: "Последний день бонуса", screen: bonusReminderScreen({ amount: 100, daysLeft: 1, until: "28 декабря", last: true }) },
    { id: "bonus-expired", when: "Бонус сгорел", screen: bonusExpiredScreen({ amount: 100, days: 30 }) },
  ];
}

export const clientScreens = (): ScreenExample[] => [
  ...quest(), ...keyFails(), ...passAnswers(), ...orderStart(), ...direct(), ...status(), ...faq(), ...notices(), ...welcome(), ...replies(), ...afterBuyout(),
];
