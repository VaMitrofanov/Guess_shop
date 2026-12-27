import { prisma } from "@/lib/prisma";
import { refreshDbsCardByCode } from "../../bots/shared/wb-dbs-thread";
import { grantDirectDiscountOnCompletion } from "../../bots/shared/direct-discount";
import {
  BUYER_STEP_COMMANDS,
  buyerStepMessage,
  stripHtml,
  type BuyerStepKind,
  type BuyerStepOrder,
} from "../../bots/shared/buyer-step";
import { notifyOrderWatchers, type WatcherEvent } from "../../bots/shared/order-contacts";
import { heldOrderScreen } from "../../bots/shared/flows/gamepass-answers";
import type { ClosingPass } from "../../bots/shared/gamepass-plan";
import { sendClientScreen, tgText, vkScreenKeyboard } from "../../bots/shared/client-screen";
import { orderLinkedScreen, orderRejectedScreen, passCreatedScreen, passNeededAgainScreen } from "../../bots/shared/client-notices";
import { vkScreenText, type FlowScreen } from "../../bots/shared/flows/screen";
import { tgInviteScreen } from "../../bots/shared/flows/second-account";
import { SCREEN_PICTURE_FILES } from "../../bots/shared/screen-look";
import { gpWatchPing } from "../../bots/shared/gp-watch-ping";
import { prepareTgInvite } from "../../bots/shared/bot-bind";
import { vkUploadMessagePhoto } from "../../bots/shared/vk-photo";
import { effectExtra } from "../../bots/shared/tg-flair";
import { buildCompletedMessages, fmtDateRu } from "../../bots/shared/completed-messages";
import { vkSend } from "../../bots/shared/notify";
import { readFile } from "node:fs/promises";
import path from "node:path";

interface UserRef {
  id: string;
  tgId?: string | null;
  vkId?: string | null;
}

/**
 * 📲 Telegram первым, ВК — запасным (Э3, 18.11.2026). После склейки у человека
 * бывают оба канала: шлём в Telegram (главный), а если он не доставил (бот
 * заблокирован, чат не найден) — во ВК. Раньше при живом `tgId` отказ
 * Telegram означал «клиент ничего не узнал».
 */
async function tgThenVk(user: UserRef, html: string, vkText: string, tgExtra: Record<string, unknown> = {}, vkExtra: Record<string, string> = {}): Promise<"tg" | "vk" | null> {
  if (user.tgId && await tgText(user.tgId, html, tgExtra)) return "tg";
  if (user.vkId && await vkSend(user.vkId, vkText, vkExtra)) {
    if (user.tgId) console.warn(`[notify] Telegram не доставил ${user.tgId} — ушло во ВК`);
    return "vk";
  }
  return null;
}

/** Картинки сайта лежат в `public/brand`: нет файла — сообщение уйдёт текстом. */
const brandPicture = (file: string): Promise<Buffer | null> =>
  readFile(path.join(process.cwd(), "public", "brand", file)).catch(() => null);

/** Экран бота от имени менеджера (`client-notices.ts`): те же слова, кнопки и картинка. */
const sendScreen = (user: UserRef, screen: FlowScreen, effect: Record<string, unknown> = {}): Promise<"tg" | "vk" | null> =>
  sendClientScreen(user, screen, { effect, picture: (name) => brandPicture(SCREEN_PICTURE_FILES[name]) });

/**
 * 🔗 Копия события аккаунтам, подключённым к заказу с другого TG/VK
 * (`OrderContact`, 17.11.2026). Короткая, без кнопок и без кода ВБ; владелец
 * получает полное сообщение, как раньше. Ошибки не бросает.
 */
function copyToWatchers(ref: { orderId?: string | null; wbCode?: string | null }, ev: WatcherEvent): Promise<number> {
  return notifyOrderWatchers(prisma, ref, ev, {
    tg: (chatId, html) => tgText(chatId, html),
    vk: (vkId, text) => vkSend(vkId, text),
  });
}

// Ф5: «выкуплено» = два сообщения. Тексты — ОДНИ на ботов и сайт
// (`bots/shared/completed-messages.ts`, 18.11.2026: копия здесь расходилась).
export { fmtDateRu };

/** Чем закончилась попытка сказать покупателю «выкуплен». */
export interface CompletedNoticeResult {
  /** Главное (операционное) сообщение дошло. */
  delivered: boolean;
  /** Второе, бонусное сообщение дошло. */
  bonusDelivered: boolean;
  /** Какой именно питч ушёл вторым сообщением. */
  kind: "review_pitch" | "bonus_reminder" | "tier2" | "thanks";
  channel: "tg" | "vk" | "none";
}

/**
 * Сказать покупателю, что заказ выкуплен.
 *
 * **Возвращает исход доставки, и его обязан проверять вызывающий.** До
 * 08.09.2026 функция ничего не возвращала, а звали её как
 * `notifyOrderCompleted(...).catch(() => {})` — недоставленное сообщение не
 * оставляло следа нигде. По 49ANALQ покупательница три дня не знала, что заказ
 * закрыт, и пришла в поддержку с «долго в обработке», а карточка показывала
 * «📸 Ждёт отзыв», как будто питч ушёл.
 */
export async function notifyOrderCompleted(
  user: UserRef,
  orderId: string,
  amount: number,
  isDirectOrder: boolean
): Promise<CompletedNoticeResult> {
  const [completedCount, order, dbUser] = await Promise.all([
    prisma.wbOrder.count({ where: { userId: user.id, status: "COMPLETED" } }),
    prisma.wbOrder.findUnique({ where: { id: orderId }, select: { wbCode: true, robloxUsername: true } }),
    prisma.user.findUnique({ where: { id: user.id }, select: { balance: true, reviewBonusGrantedAt: true } }),
  ]);

  // Код этого заказа существует как WbCode и отзыв по нему ещё не оплачен
  // (отсекает AV-/DIR-/MN- псевдокоды — отзыв на WB там невозможен).
  const codeRow = order?.wbCode
    ? await prisma.wbCode.findFirst({ where: { code: order.wbCode }, select: { reviewBonusClaimed: true } })
    : null;

  // Скидка 60 ₽ на вторую прямую покупку — общая политика с ботами
  // (bots/shared/direct-discount.ts). Здесь была вторая копия правила; копии
  // расходятся, а эта ещё и начисляла скидку по кругу.
  const discount = await grantDirectDiscountOnCompletion(prisma, {
    userId: user.id,
    orderId,
    amount,
    isDirectOrder,
  }).catch((err) => {
    console.warn("[twa-notify] failed to grant the direct discount:", err);
    return { granted: false as const, reason: "not_direct" as const };
  });
  const discountGranted = discount.granted;

  const m = buildCompletedMessages({
    isDirectOrder,
    amount,
    completedCount,
    bonusGrantedAt: dbUser?.reviewBonusGrantedAt ? new Date(dbUser.reviewBonusGrantedAt) : null,
    bonusBalance: dbUser?.balance ?? 0,
    codeUnclaimed: codeRow ? codeRow.reviewBonusClaimed === false : false,
    discountGranted,
    nick: order?.robloxUsername ?? null,
  });
  if (m.kind === "tier2") console.log(`[CRM] Direct pitch sent for order #${completedCount}`);

  // 🎉 Картинка, кнопки и конфетти — как в боте; Telegram не доставил — тот же экран во ВК (Э3).
  const via = await sendScreen(user, m.done, effectExtra("party"));
  const bonusDelivered = (await sendScreen(user, m.more)) !== null;
  const delivered = via !== null;
  const channel: CompletedNoticeResult["channel"] = via ?? (user.tgId ? "tg" : user.vkId ? "vk" : "none");
  // 📲 Э6: только-ВК клиента мягко зовём в Telegram (раз в 14 дней, `prepareTgInvite`).
  if (via === "vk" && !user.tgId) await inviteToTelegramVk(user).catch(() => undefined);

  // Живая карточка DBS — единственное место, где виден весь заказ целиком;
  // «выкуплен» обязан появиться и в ней, а не только в чате с покупателем.
  await refreshDbsCardByCode(prisma, order?.wbCode ?? null).catch(() => {});
  await copyToWatchers({ orderId }, { kind: "completed" });

  return { delivered, bonusDelivered, kind: m.kind, channel };
}

/** A safe full-price replacement was not found after Roblox enabled a donor-specific price. */
export async function notifyRegionalPriceNeeded(
  user: UserRef,
  wbCode: string,
  expectedPrice: number,
): Promise<boolean> {
  await copyToWatchers({ wbCode }, { kind: "new_pass_needed", price: expectedPrice });
  return (await sendScreen(user, passNeededAgainScreen({ code: wbCode, price: expectedPrice }))) !== null;
}

/**
 * Менеджер привязал заказ к аккаунту клиента (rebind из TWA — кросс-платформенный
 * логин, Авито-заказ и т.п.). Текст выглядит как обычная активация кода — клиент
 * не должен чувствовать «за меня что-то сделали руками» (запрос владельца 04.07).
 * Возвращает канал реальной доставки (как notifyGamepassAttached) — TWA показывает
 * менеджеру честный статус.
 */
export async function notifyRebind(
  user: UserRef,
  amount: number,
  wbCode: string,
  hasGamepass: boolean,
): Promise<"tg" | "vk" | null> {
  return sendScreen(user, orderLinkedScreen({ code: wbCode, amount, hasPass: hasGamepass }));
}

/**
 * Пинг GP-watch из TWA-карточки («📣 Оповестить»): тот же текст и те же кнопки
 * ✅/❌, что шлёт воркер (`gp-watch-ping.ts`) — для клиента источник
 * неотличим. Возвращает канал реальной доставки.
 */
export async function notifyGpWatchPing(
  user: UserRef,
  orderId: string,
  nick: string,
  passes: readonly ClosingPass[],
): Promise<"tg" | "vk" | null> {
  const ping = gpWatchPing(orderId, nick, passes);
  if (user.tgId) return (await tgText(user.tgId, ping.html, { reply_markup: ping.tgMarkup })) ? "tg" : null;
  if (user.vkId) return (await vkSend(user.vkId, ping.plain, { keyboard: ping.vkKeyboard })) ? "vk" : null;
  return null;
}

/**
 * «📨 Попросить у покупателя» — админка отправляет нужный шаг геймпасса.
 *
 * Текст и кнопки — из `bots/shared/buyer-step` (общие с ботами). Кнопки
 * действия ведут в обработчики самих ботов (`find_gp`, `send_gp_link`),
 * поэтому ответ покупателя обрабатывает бот так же, как на свою кнопку.
 * Возвращает канал реальной доставки.
 */
export async function notifyBuyerStep(
  user: UserRef,
  order: BuyerStepOrder,
  kind: BuyerStepKind,
  customText?: string,
): Promise<"tg" | "vk" | null> {
  const msg = buyerStepMessage(kind, order, customText);
  await copyToWatchers({ wbCode: order.wbCode }, { kind: "buyer_step" });
  if (user.tgId) {
    const inline_keyboard = msg.buttons.map((row) => row.map((b) =>
      "url" in b ? { text: b.label, url: b.url } : { text: b.label, callback_data: BUYER_STEP_COMMANDS.tg[b.action] },
    ));
    return (await tgText(user.tgId, msg.html, { reply_markup: { inline_keyboard } })) ? "tg" : null;
  }
  if (user.vkId) {
    const buttons = msg.buttons.map((row) => row.map((b) =>
      "url" in b
        ? { action: { type: "open_link", link: b.url, label: b.label.slice(0, 40) } }
        : { action: { type: "text", label: b.label.slice(0, 40), payload: JSON.stringify({ command: BUYER_STEP_COMMANDS.vk[b.action] }) }, color: "primary" },
    ));
    const keyboard = JSON.stringify({ inline: true, buttons });
    return (await vkSend(user.vkId, stripHtml(msg.html), { keyboard })) ? "vk" : null;
  }
  return null;
}

/**
 * Менеджер вручную привязал геймпасс к заказу из TWA («Поиск и выкуп» → 📎):
 * тот же экран «геймпасс принят», что показывает бот, — разницы клиент не видит.
 * Возвращает канал реальной доставки — TWA показывает менеджеру честный статус.
 */
export async function notifyGamepassAttached(user: UserRef, order: { wbCode: string; amount: number }): Promise<"tg" | "vk" | null> {
  await copyToWatchers({ wbCode: order.wbCode }, { kind: "pass_accepted" });
  // ✨ З7: 🔥 — эффект на «геймпасс принят».
  return sendScreen(user, orderLinkedScreen({ code: order.wbCode, amount: order.amount, hasPass: true }), effectExtra("fire"));
}

/**
 * Геймпасс создали МЫ — ключом, который покупатель прислал в чат менеджеру.
 *
 * Обычный «геймпасс принят» здесь соврал бы дважды: человек ничего не присылал
 * боту и ничего больше делать не должен. Поэтому отдельное сообщение: что
 * сделано, на каком аккаунте и что от него больше ничего не нужно (владелец,
 * 18.10.2026 — «проще самим его вставить в заказ и сделать все за них»).
 */
export async function notifyGamepassCreatedForBuyer(
  user: UserRef,
  wbCode: string,
  opts: { nick: string; prices: number[] },
): Promise<"tg" | "vk" | null> {
  await copyToWatchers({ wbCode }, { kind: "pass_accepted" });
  return sendScreen(user, passCreatedScreen({ code: wbCode, nick: opts.nick, many: opts.prices.length > 1 }));
}

/** Пасс создан по ключу, но заказ заморожен: принят, выкуп ждёт проверки. */
export async function notifyHeldOrderPassForBuyer(
  user: UserRef,
  wbCode: string,
  heldReason: string,
): Promise<"tg" | "vk" | null> {
  return sendScreen(user, heldOrderScreen(heldReason, wbCode));
}

export async function notifyOrderRejected(
  user: UserRef,
  wbCode: string,
  reason: string,
  amount: number,
) {
  await sendScreen(user, orderRejectedScreen({ code: wbCode, amount, reason }));
  await copyToWatchers({ wbCode }, { kind: "rejected", reason: reason && reason !== "не указана" ? reason : null });
}

/**
 * 📲 Приглашение из ВК в Telegram (Э6, 18.11.2026; владелец: «переманивать
 * аккуратно»). После радостного события, одной кнопкой-ссылкой, не чаще раза
 * в 14 дней (`User.tgInviteAt`). ВКонтакте остаётся — клиента не теряем.
 */
export async function inviteToTelegramVk(user: UserRef): Promise<boolean> {
  if (!user.vkId || user.tgId) return false;
  const url = await prepareTgInvite(prisma, user.id);
  if (!url) return false;
  // 🎨 И4: картинка «Ваши заказы уже ждут в Telegram» (public/brand/tg-invite.png,
  // scripts/render-brand-cards.mjs). Не загрузилась — то же приглашение текстом.
  const png = await brandPicture("tg-invite.png");
  const attachment = png ? await vkUploadMessagePhoto(user.vkId, png) : null;
  const screen = tgInviteScreen(url);
  return vkSend(user.vkId, vkScreenText(screen), { ...(attachment ? { attachment } : {}), keyboard: vkScreenKeyboard(screen) ?? "" });
}

/** Короткое сообщение человеку по правилу «Telegram, при отказе — ВК» (склейка профилей и т.п.). */
export async function notifyPersonText(user: UserRef, html: string): Promise<"tg" | "vk" | null> {
  return tgThenVk(user, html, html.replace(/<[^>]+>/g, ""));
}
