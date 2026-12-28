import { prisma } from "@/lib/prisma";
import { sitePicture } from "@/lib/site-picture";
import {
  BUYER_STEP_COMMANDS,
  buyerStepMessage,
  stripHtml,
  type BuyerStepKind,
  type BuyerStepOrder,
} from "../../bots/shared/buyer-step";
import { heldOrderScreen } from "../../bots/shared/flows/gamepass-answers";
import type { ClosingPass } from "../../bots/shared/gamepass-plan";
import { sendClientScreen, tgText } from "../../bots/shared/client-screen";
import { orderLinkedScreen, passCreatedScreen } from "../../bots/shared/client-notices";
import type { FlowScreen } from "../../bots/shared/flows/screen";
import { gpWatchPing } from "../../bots/shared/gp-watch-ping";
import { tellWatchers } from "../../bots/shared/order-watchers";
import { effectExtra } from "../../bots/shared/tg-flair";
import { vkSend } from "../../bots/shared/notify";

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

/** Экран бота от имени менеджера (`client-notices.ts`): те же слова, кнопки и картинка. */
const sendScreen = (user: UserRef, screen: FlowScreen, effect: Record<string, unknown> = {}): Promise<"tg" | "vk" | null> =>
  sendClientScreen(user, screen, { effect, picture: sitePicture });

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
  await tellWatchers(prisma, { wbCode: order.wbCode }, { kind: "buyer_step" });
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
 * Менеджер вручную привязал геймпасс к заказу (лист заказа, TWA и сайт):
 * тот же экран «геймпасс принят», что показывает бот, — разницы клиент не видит.
 * Возвращает канал реальной доставки — TWA показывает менеджеру честный статус.
 */
export async function notifyGamepassAttached(user: UserRef, order: { wbCode: string; amount: number }): Promise<"tg" | "vk" | null> {
  await tellWatchers(prisma, { wbCode: order.wbCode }, { kind: "pass_accepted" });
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
  await tellWatchers(prisma, { wbCode }, { kind: "pass_accepted" });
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

/** Короткое сообщение человеку по правилу «Telegram, при отказе — ВК» (склейка профилей и т.п.). */
export async function notifyPersonText(user: UserRef, html: string): Promise<"tg" | "vk" | null> {
  return tgThenVk(user, html, html.replace(/<[^>]+>/g, ""));
}
