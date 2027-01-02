/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Ключ Roblox, присланный в чат WB (29.11.2026, TM6MZJ3).

   Раньше синк прятал ключ («[ключ скрыт]») и выбрасывал его, а ИИ отвечал
   «в чате его в заказ не поставить — вставьте в инструкцию». Ключ при этом был
   у нас в руках: то же ядро, что у отложенного ключа (`applyKeyToOrder`),
   создаёт пасс и ставит его в заказ.

   Ключ применяем всегда (владелец 29.11.2026: «сохраняй эти ключи, это не
   секретная информация, хватит руинить»): пасс создаём сразу, итог — в чат WB
   и, если у покупателя есть бот, туда же. Пасс у покупателя с ботом просим
   прислать в бот (`redirectWbBuyerToBot`), на вопрос отвечаем там же сами —
   один раз на заказ (`wb-chat-ai.ts`).

   `applyKeyInChat` — то же для любого чата, где нет шагов и кнопок: им же
   принимает ключ поддержка @RobloxBank_PA (`bots/tg/pa-key.ts`).
   ───────────────────────────────────────────────────────────────────────── */

import { sendAdminNotice, type NoticeArgs } from "./admin-notice";
import { adminRouteDb } from "./admin-route";
import { deliverOrderCard } from "./order-card-live";
import { keyFailedNotice, keyNoOrderPassesNotice, keyPartialNotice } from "./key-notices";
import { escapeHtml, tgDeliveryOutcome, tgSend, vkCanReceive, vkSend } from "./notify";
import { sendClientScreen, type SendScreenOptions } from "./client-screen";
import type { FlowScreen } from "./flows/screen";
import { notifyBuyerViaWbChat } from "./wb-chat-notify";
import { gamepassAutocreateEnabled } from "./gamepass-autocreate-flag";
import { createPassesByKey, looksLikeApiKey, recordAutocreateTrace } from "./gamepass-autocreate";
import { createTargetsFor } from "./gamepass-plan";
import { chatOrderSource, createChatOrder, type ChatOrderSource } from "./wb-chat-gamepass";
import { passUrl } from "./flows/order-passes";
import { withKeyClaim } from "./key-claim";
import { isOrderHeld } from "./held-order-notice";
import { brokenKeyOf, brokenKeyText, readPastedKey } from "./key-extract";
import { showsPlaceHelp, showsScopeFix } from "./no-place";
import { KEY_BUSY_TEXT } from "./gamepass-create-messages";
import { keyFixText } from "./key-steps";
import { isMoneyBackHold } from "./order-hold";
import { keyOwnerName } from "./roblox";
import { KEY_ORDER_SELECT, OTHER_ACCOUNT_PARK_REASON, applyKeyToOrder, isKeyFault, nickForKey, orderTakesParkedKey, parkRobloxKey, type KeyOrder } from "./parked-key";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Все наши тексты по ключу в чате WB начинаются так — ИИ не примет их за человека. */
export const WB_KEY_MARK = "🔑 ";

/* ── Ключ из текста ────────────────────────────────────────────────────────
   Целый ключ узнаёт `readPastedKey` — точно, по строению. Ключ незнакомого
   строения собираем на глаз: подряд идущие куски печатного ASCII, если первый
   похож на ключ (WB и телефон режут его на строки); запасной кандидат — самый
   длинный кусок целиком. Кириллица («Вот ключ») рвёт склейку. */
const KEY_CHUNK_RE = /^[\x21-\x7E]+$/;
const SECRET_LIKE = (t: string) => t.length >= 24 && /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t);

export function extractChatApiKeys(text: string): string[] {
  const pasted = readPastedKey(text);
  if (pasted.kind === "key") return [pasted.key];
  const tokens = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!SECRET_LIKE(tokens[i]) || !KEY_CHUNK_RE.test(tokens[i]) || /^https?:/i.test(tokens[i])) continue;
    let joined = tokens[i];
    let j = i + 1;
    while (j < tokens.length && KEY_CHUNK_RE.test(tokens[j]) && !/^https?:/i.test(tokens[j]) && tokens[j].length >= 4) {
      joined += tokens[j];
      j += 1;
    }
    if (looksLikeApiKey(joined)) out.push(joined);
    i = j - 1;
  }
  const longest = tokens.filter((t) => SECRET_LIKE(t) && looksLikeApiKey(t)).sort((a, b) => b.length - a.length)[0];
  if (longest && !out.includes(longest)) out.push(longest);
  return out.slice(0, 2);
}

/* ── Куда боту писать покупателю ───────────────────────────────────────── */

export type BotChannel = { kind: "tg"; id: string } | { kind: "vk"; id: string };

/**
 * Канал бота, в который покупателю можно написать. Telegram — если есть tgId
 * (он сам нажал «Старт»). ВК — только когда сообщество точно может писать:
 * вход через VK ID на сайте даёт vkId без диалога (VK 901). «Не знаем»
 * (VK не ответил) — канала нет: покупателя не бросаем.
 */
export async function buyerBotChannel(
  user: { tgId: string | null; vkId: string | null } | null | undefined,
  canReceiveVk: (id: string) => Promise<boolean | null> = vkCanReceive,
): Promise<BotChannel | null> {
  if (user?.tgId) return { kind: "tg", id: user.tgId };
  if (user?.vkId && (await canReceiveVk(user.vkId).catch(() => null)) === true) return { kind: "vk", id: user.vkId };
  return null;
}

/** Текст (без HTML) в бот. true — доставлено. */
export async function sendToBotChannel(channel: BotChannel, text: string): Promise<boolean> {
  if (channel.kind === "tg") return tgDeliveryOutcome(await tgSend(channel.id, escapeHtml(text), { parse_mode: "HTML" })) === "delivered";
  return vkSend(channel.id, text);
}

/** Одно событие для двух мест: в боте — экран с кнопками, в чате WB — текст (кнопок и ссылок там нет). */
export interface BuyerMessage {
  screen: FlowScreen;
  chat: string;
}

/**
 * Сообщение покупателю туда, где оно дойдёт: бот TG/ВК, иначе чат WB.
 * Для уведомлений воркеров, у которых раньше был только бот (отложенный ключ).
 */
export async function sendBuyerAnywhere(
  db: Db,
  user: { tgId: string | null; vkId: string | null },
  message: BuyerMessage,
  wbCode: string | null | undefined,
  opts: SendScreenOptions = {},
): Promise<boolean> {
  if (await sendClientScreen(user, message.screen, opts)) return true;
  if (!wbCode) return false;
  return (await notifyBuyerViaWbChat(db, wbCode, message.chat, { skipIfClaimOpen: true })).sent;
}

/* ── Тексты (чат WB: без ссылок, кроме Roblox, без площадок и сроков) ────── */

/* ── Есть бот — ведём туда (владелец 29.11.2026) ───────────────────────────
   «Если у человека есть ВК или ТГ — гнать его делать заказ там: для него
   целый мир разработали с инструкциями». Пасс у такого покупателя просим
   прислать в бот; в чат WB — короткая отсылка без названий площадок (их в чате
   WB называть нельзя). Вопросы — `answerInBuyerBot`. */

const REDIRECT_BOT_EVERY_MS = 6 * 3600_000;
const BOT_PASS_TEXT = "🎮 Видим, вы прислали геймпасс в чат Wildberries. Пришлите, пожалуйста, эту же ссылку или ID сюда — здесь сразу проверим его и поставим в заказ.";
export const WB_PASS_TO_BOT_TEXT = `${WB_KEY_MARK}Пасс видим. Ответили вам в чате бота, где вы оформляли заказ, — пришлите его туда, там сразу проверим и поставим в заказ.`;

/** Бот покупателя по коду заказа WB. `null` — писать некуда. */
export async function wbBuyerBot(db: Db, wbCode: string, channel: typeof buyerBotChannel = buyerBotChannel): Promise<BotChannel | null> {
  const order = await db.wbOrder.findFirst({ where: { wbCode }, select: { user: { select: { tgId: true, vkId: true } } } }).catch(() => null);
  return order?.user ? channel(order.user) : null;
}

/**
 * Покупатель прислал пасс в чат WB, а у него есть бот — просим прислать туда.
 * true — позвали (чат WB тоже получил отсылку); false — бота нет, пасс ставим
 * сами. В бот пишем не чаще раза в 6 ч на заказ; отсылка в WB — каждый раз.
 */
export async function redirectWbBuyerToBot(
  db: Db,
  input: { marketplaceOrderId: string; wbCode: string | null },
  deps: Pick<WbChatKeyDeps, "sendWb" | "channel" | "sendBot"> & { now?: () => number } = {},
): Promise<boolean> {
  if (!input.wbCode) return false;
  const channel = await wbBuyerBot(db, input.wbCode, deps.channel);
  if (!channel) return false;

  const now = deps.now?.() ?? Date.now();
  const throttleKey = `wb-to-bot:${input.marketplaceOrderId}:pass:${Math.floor(now / REDIRECT_BOT_EVERY_MS)}`;
  const already = await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: throttleKey }, select: { id: true } }).catch(() => null);
  if (!already) {
    if (!(await (deps.sendBot ?? sendToBotChannel)(channel, BOT_PASS_TEXT).catch(() => false))) return false;
    await db.wbMarketplaceEvent.create({
      data: { marketplaceOrderId: input.marketplaceOrderId, type: "WB_TO_BOT", idempotencyKey: throttleKey, actor: "wb-to-bot", payload: { reason: "pass", channel: channel.kind } },
    }).catch(() => undefined);
  }
  const sendWb = deps.sendWb ?? (async (code: string, text: string) => (await notifyBuyerViaWbChat(db, code, text)).sent);
  await sendWb(input.wbCode, WB_PASS_TO_BOT_TEXT).catch(() => false);
  return true;
}

export const WB_ANSWERED_IN_BOT_TEXT = "💬 Ответили вам в чате бота, где вы оформляли заказ: там быстрее, и там вся инструкция по шагам. Удобнее здесь — напишите ещё раз, ответим в этом чате.";

/** Ответ на вопрос из чата WB — для бота. Картинку без подписи не цитируем. */
export function botAnswerText(asked: string, reply: string): string {
  const quote = asked.replace(/\[прислал[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
  const head = quote ? `💬 Ваш вопрос из чата Wildberries: «${quote.length > 200 ? `${quote.slice(0, 199)}…` : quote}»` : "💬 По вашему сообщению в чате Wildberries:";
  return `${head}\n\n${reply}\n\nПишите дальше сюда: здесь статус заказа и инструкция по шагам.`;
}

/**
 * Ответить на вопрос из чата WB в боте покупателя, в чат WB — короткая отсылка.
 *
 * Один раз на заказ. Раньше отсылка уходила на каждое сообщение, а в боте вместо
 * ответа просили задать вопрос заново: за 30 дней 301 отсылка на 146 заказов, до
 * восьми подряд в один чат; в бот написали 28 человек, снова в WB — 61. Кто
 * после отсылки пишет в WB, тому отвечаем в WB. `false` — бот не доставил.
 */
export async function answerInBuyerBot(
  db: Db,
  input: { marketplaceOrderId: string; wbCode: string; bot: BotChannel; asked: string; reply: string },
  deps: Pick<WbChatKeyDeps, "sendWb" | "sendBot"> = {},
): Promise<boolean> {
  try {
    // Отметка до отправки: бот не доставил — второй раз туда не зовём, ответим в WB.
    await db.wbMarketplaceEvent.create({
      data: {
        marketplaceOrderId: input.marketplaceOrderId, type: "WB_TO_BOT", idempotencyKey: `wb-to-bot:${input.marketplaceOrderId}`,
        actor: "wb-chat-ai", payload: { reason: "message", channel: input.bot.kind, answer: input.reply },
      },
    });
    if (!(await (deps.sendBot ?? sendToBotChannel)(input.bot, botAnswerText(input.asked, input.reply)))) return false;
  } catch {
    return false;
  }
  const sendWb = deps.sendWb ?? (async (code: string, text: string) => (await notifyBuyerViaWbChat(db, code, text)).sent);
  await sendWb(input.wbCode, WB_ANSWERED_IN_BOT_TEXT).catch(() => false);
  return true;
}

export const wbKeyTexts = {
  notStarted: () =>
    `${WB_KEY_MARK}Ключ получили, но заказ ещё не оформлен. Откройте ссылку из сообщения с кодом выше в этом чате, укажите ник Roblox и на шаге «🔑 Сделайте за меня» вставьте этот ключ.`,
  noNick: () =>
    `${WB_KEY_MARK}Ключ получили. Чтобы создать геймпасс на нужный аккаунт, пришлите сюда ваш ник Roblox (латиницей), а потом ключ ещё раз.`,
  moneyBack: () =>
    `${WB_KEY_MARK}Ключ получили, но заказ отменён, и деньги за него вернулись — ключ больше не нужен.`,
  alreadyHasPass: () =>
    `${WB_KEY_MARK}Ключ получили, но геймпасс для заказа у нас уже есть — ничего делать не нужно.`,
  // Без цен и числа пассов (владелец 14.12.2026: «приняли, создали, выкупили»).
  applied: (prices: number[], nick: string) =>
    `${WB_KEY_MARK}Ключ сработал — ${prices.length > 1 ? "геймпассы создали" : "геймпасс создали"} сами на аккаунте ${nick}.\n\nОт вас больше ничего не нужно: заказ в очереди на выкуп, как выкупим — напишем сюда.`,
  held: (nick: string) =>
    `${WB_KEY_MARK}Ключ сработал — геймпасс на аккаунте ${nick} создали и сохранили, заново делать ничего не нужно. Заказ сейчас на ручной проверке у менеджера; как проверим и выкупим — напишем сюда.`,
  partial: () =>
    `${WB_KEY_MARK}Ключ сработал, геймпасс создали. Проверим заказ и напишем сюда.`,
  /**
   * Не хватает прав. Слова и шаги — общие со всеми каналами (`key-steps.ts`).
   * Первым — новый ключ по ссылке с готовыми правами. Правка прав не меняет сам ключ: 22 из 44 человек дошли до конца тем же
   * ключом (25.12.2026). Сохранён — присылать его второй раз не просим,
   * исправленный найдёт `runFreshKeyWatch`.
   */
  fixRights: (error: string | undefined, scopes: readonly string[] | null | undefined, parked: boolean) =>
    `${WB_KEY_MARK}${keyFixText(error, scopes)}\n\n${parked
      ? "Поправите прежний ключ — присылать его заново не нужно, увидим сами и напишем сюда."
      : "Поправите прежний ключ — пришлите его сюда ещё раз."}`,
  retryLater: () =>
    `${WB_KEY_MARK}Ключ получили, но Roblox прямо сейчас не дал создать геймпасс. Повторим сами в течение часа и напишем сюда.`,
  badKey: () =>
    `${WB_KEY_MARK}Roblox не узнал этот ключ. Чаще всего его скопировали не целиком: скопируйте ещё раз кнопкой Copy Key To Clipboard и пришлите сюда одним сообщением. Если ключ удаляли или делали заново — пришлите тот, что сейчас стоит в списке API Keys.`,
  keyDisabled: () =>
    `${WB_KEY_MARK}Roblox говорит, что этот ключ выключен или у него закончился срок. Включите его в списке API Keys или сделайте новый и пришлите сюда.`,
  otherAccount: (nick: string) =>
    `${WB_KEY_MARK}Этот ключ выпущен на другом аккаунте Roblox, а заказ оформлен на ${nick}. Зайдите в Roblox под аккаунтом ${nick}, сделайте ключ там и пришлите сюда — или напишите, если ник в заказе нужно поменять.`,
  // Ключ сохранён под ником владельца: сменят ник заказа — пасс создастся сам.
  ownerDiffers: (owner: string, nick: string) =>
    `${WB_KEY_MARK}Этот ключ от аккаунта ${owner}, а заказ оформлен на ${nick}.\n\nРобуксы нужны на ${owner} — так и напишите: поменяем ник в заказе и создадим геймпасс этим же ключом. Нужны на ${nick} — зайдите в Roblox под этим аккаунтом, сделайте ключ там и пришлите сюда.`,
  nickNotFound: (nick: string) =>
    `${WB_KEY_MARK}Ключ получили, но Roblox не знает ника ${nick}. Пришлите сюда точный ник из профиля Roblox (логин, не отображаемое имя) — и потом ключ ещё раз.`,
  failed: () =>
    `${WB_KEY_MARK}Ключ получили, но создать геймпасс сразу не получилось. Передали коллеге — ответим здесь же, в этом чате.`,
};

/** Ответ в чат по коду отказа. `parked` — ключ сохранён и применится сам, `scopes` — права ключа по ответу Roblox. */
export function wbKeyFailText(error: string | undefined, nick: string, parked: boolean, scopes?: readonly string[] | null): string {
  if (showsPlaceHelp(error) || showsScopeFix(error)) return wbKeyTexts.fixRights(error, scopes, parked);
  switch (error) {
    case "bad_key": return wbKeyTexts.badKey();
    case "key_disabled": return wbKeyTexts.keyDisabled();
    case "key_other_account":
    case "not_authorized": return wbKeyTexts.otherAccount(nick);
    case "nick_not_found": return wbKeyTexts.nickNotFound(nick);
    default: return parked ? wbKeyTexts.retryLater() : wbKeyTexts.failed();
  }
}

/* ── Обработка ─────────────────────────────────────────────────────────── */

export type WbChatKeyOutcome =
  | "off" | "duplicate" | "no_key" | "to_bot" | "not_started" | "no_nick" | "has_pass" | "money_back"
  | "busy" | "applied" | "partial" | "parked" | "key_fault" | "failed";

export interface WbChatKeyDeps {
  /** В чат WB заказа. По умолчанию — `notifyBuyerViaWbChat`. */
  sendWb?: (wbCode: string, text: string) => Promise<boolean>;
  channel?: typeof buyerBotChannel;
  sendBot?: typeof sendToBotChannel;
  /** Увед админам: пассы созданы не все (`partial`) или ключ не сработал (`failed`). */
  alertAdmins?: (about: "partial" | "failed", ...notice: NoticeArgs) => Promise<unknown>;
  /** Карточка выкупа после привязки пасса. */
  orderCard?: (order: KeyOrder & { gamepassUrl: string }, opts: { heldReason: string | null; parts: number }) => Promise<void>;
  apply?: typeof applyKeyToOrder;
  park?: typeof parkRobloxKey;
  /** Ник владельца ключа — когда в заказе его нет. */
  ownerOfKey?: typeof keyOwnerName;
  /** Создать пассы ключом, когда заказа ещё нет. */
  createPasses?: typeof createPassesByKey;
}

async function defaultOrderCard(order: KeyOrder & { gamepassUrl: string }, opts: { heldReason: string | null; from: string }): Promise<void> {
  await deliverOrderCard(adminRouteDb() as never, {
    id: order.id, amount: order.amount, gamepassUrl: order.gamepassUrl,
    platform: order.platform === "VK" ? "VK" : "TG", orderSource: order.orderSource,
    wbCode: order.wbCode, userDisplay: `ключ ${opts.from}`, createdAt: order.createdAt,
    creatorName: order.robloxUsername ?? undefined, viaKey: true, heldReason: opts.heldReason,
  } as never);
}

/** Чем кончился ключ и что ответить клиенту (текст с меткой 🔑, «сюда» — тот же чат). */
export interface ChatKeyResult {
  outcome: "applied" | "partial" | "has_pass" | "busy" | "parked" | "key_fault" | "failed";
  text: string;
  /** Код отказа Roblox. */
  error?: string | null;
  /** Права ключа по ответу Roblox. */
  scopes?: readonly string[] | null;
  /** Сколько пассов создано. */
  passes?: number;
}

/**
 * Ключ → заказ в чате без шагов и кнопок: создаём пассы, не вышло — ключ
 * откладываем (`parked-key.ts`). Клиенту отвечает вызывающий, админам — мы.
 */
export async function applyKeyInChat(
  db: Db,
  input: {
    /** Кандидаты: запасной пробуем, только если первый Roblox не узнал. */
    keys: string[];
    nick: string;
    order: KeyOrder;
    /** Откуда ключ — в карточку админам: «из чата WB», «из поддержки». */
    from: string;
    noteTag: string;
  },
  deps: Pick<WbChatKeyDeps, "alertAdmins" | "orderCard" | "apply" | "park" | "ownerOfKey"> = {},
): Promise<ChatKeyResult> {
  const { nick, order } = input;
  const alert = deps.alertAdmins ?? ((_about: string, ...notice: NoticeArgs) => sendAdminNotice(...notice));
  const apply = deps.apply ?? applyKeyToOrder;
  let applied: Awaited<ReturnType<typeof applyKeyToOrder>> = { kind: "failed", error: undefined };
  let usedKey = input.keys[0];
  for (const key of input.keys) {
    usedKey = key;
    applied = await apply(db, { key, nick, order, noteTag: input.noteTag });
    // Склейка могла захватить лишнее — пробуем запасной кандидат только при «ключ не тот».
    if (applied.kind !== "failed" || applied.error !== "bad_key") break;
  }

  if (applied.kind === "applied") {
    const heldReason = isOrderHeld(order) ? (order.heldReason ?? "заморожен") : null;
    if (!applied.complete) {
      await alert("partial", ...keyPartialNotice({ order, nick, from: input.from, created: applied.created.length, needed: applied.targets.length })).catch(() => {});
      return { outcome: "partial", text: wbKeyTexts.partial() };
    }
    const card = deps.orderCard ?? ((o: KeyOrder & { gamepassUrl: string }, opts: { heldReason: string | null; parts: number }) => defaultOrderCard(o, { heldReason: opts.heldReason, from: input.from }));
    await card({ ...order, gamepassUrl: applied.headUrl, robloxUsername: order.robloxUsername ?? nick }, { heldReason, parts: applied.created.length }).catch(() => {});
    const prices = applied.created.map((c) => c.priceInRobux);
    return { outcome: "applied", text: heldReason ? wbKeyTexts.held(nick) : wbKeyTexts.applied(prices, nick), passes: applied.created.length };
  }

  if (applied.kind === "skipped") {
    return applied.why === "busy"
      ? { outcome: "busy", text: `${WB_KEY_MARK}${KEY_BUSY_TEXT}` }
      : { outcome: "has_pass", text: wbKeyTexts.alreadyHasPass() };
  }

  const { error, scopes } = applied;
  const park = (over: { nick: string; error: string | undefined }) =>
    (deps.park ?? parkRobloxKey)(db, { key: usedKey, userId: order.userId, wbCode: order.wbCode, scopes, ...over });
  if (error === "key_other_account") {
    const owner = await (deps.ownerOfKey ?? keyOwnerName)(usedKey).catch(() => null);
    if (owner && owner.toLowerCase() !== nick.toLowerCase() && await park({ nick: owner, error: OTHER_ACCOUNT_PARK_REASON })) {
      return { outcome: "key_fault", text: wbKeyTexts.ownerDiffers(owner, nick), error };
    }
  }
  const parked = await park({ nick, error });
  if (!parked && !isKeyFault(error) && error !== "nick_not_found") {
    await alert("failed", ...keyFailedNotice({ order, nick, from: input.from, error })).catch(() => {});
  }
  return {
    outcome: parked ? "parked" : isKeyFault(error) ? "key_fault" : "failed",
    text: wbKeyFailText(error, nick, parked, scopes),
    error: error ?? null,
    scopes,
  };
}

/**
 * Ключ в чате WB, а заказа по коду нет (02.01.2027): покупатель без Telegram и
 * ВК сайт не проходит. Раньше ему отвечали «откройте ссылку» — из пяти таких
 * покупателей двое вернули деньги (YMS2FSE, WDMRQYS). Теперь создаём пассы на
 * аккаунте владельца ключа и ими же заказ — той же записью, что по пассу из чата.
 *
 * Заказ появляется только с полным набором пассов: не сработал ключ — код
 * остаётся нетронутым, и покупатель может пройти по ссылке сам.
 * `null` — пока брали замок, заказ уже появился: дальше обычным путём.
 */
async function createOrderByKey(
  db: Db,
  input: { keys: string[]; wbCode: string; source: ChatOrderSource },
  deps: WbChatKeyDeps,
): Promise<ChatKeyResult | null> {
  const { keys, wbCode, source } = input;
  const amount = source.denomination;
  const from = "из чата WB";
  const alert = deps.alertAdmins ?? ((_about: string, ...notice: NoticeArgs) => sendAdminNotice(...notice));
  /** Дальше решает человек: покупателю «передали коллеге», админам — причина. */
  const toHuman = async (error: string | undefined, nick = ""): Promise<ChatKeyResult> => {
    await alert("failed", ...keyFailedNotice({ order: { wbCode, amount }, nick, from, error })).catch(() => {});
    return { outcome: "failed", text: wbKeyTexts.failed(), error: error ?? null };
  };
  if (source.stop === "claim") return toHuman("claim_open");
  if (source.stop === "held") return toHuman("code_held");

  const code = source.mp.wbCode;
  const nick = await nickForKey({ probableNick: code?.robloxNick, user: code?.user }, keys[0], deps.ownerOfKey ?? keyOwnerName);
  if (!nick) return toHuman("nick_not_found");

  const claimed = await withKeyClaim(db, { wbCode }, async (): Promise<ChatKeyResult | null> => {
    if (await db.wbOrder.findFirst({ where: { wbCode }, select: { id: true } })) return null;
    const targets = createTargetsFor(amount);
    const create = deps.createPasses ?? createPassesByKey;
    let usedKey = keys[0];
    let made = await create({ apiKey: usedKey, nick, targets: targets.map((t) => t.price), wbCode });
    // Склейка могла захватить лишнее — запасной кандидат только при «ключ не тот».
    if (!made.created.length && made.error === "bad_key" && keys[1]) {
      usedKey = keys[1];
      made = await create({ apiKey: usedKey, nick, targets: targets.map((t) => t.price), wbCode });
    }
    const { created, error, keyScopes: scopes } = made;
    if (!created.length) {
      if (!isKeyFault(error) && !showsPlaceHelp(error) && !showsScopeFix(error)) return toHuman(error, nick);
      return { outcome: "key_fault", text: wbKeyFailText(error, nick, false, scopes), error: error ?? null, scopes };
    }

    const passes = created.map((pass, i) => ({ gamepassId: String(pass.gamePassId), amount: targets[i].amount, price: pass.priceInRobux, creator: nick }));
    const complete = passes.length === targets.length;
    const order = complete ? await createChatOrder(db, { source, wbCode, passes, nick, what: "ключ" }) : null;
    // След — после заказа: ключ и пассы ложатся на него.
    await recordAutocreateTrace(db, { wbCode, nick, apiKey: usedKey, created, partial: !complete, scopes }).catch(() => {});
    if (!order) {
      await alert("partial", ...keyNoOrderPassesNotice({ order: { wbCode, amount }, nick, passes: passes.map((p) => p.gamepassId), needed: targets.length })).catch(() => {});
      return { outcome: "partial", text: wbKeyTexts.partial(), passes: passes.length };
    }
    const card = deps.orderCard ?? ((o: KeyOrder & { gamepassUrl: string }, opts: { heldReason: string | null; parts: number }) => defaultOrderCard(o, { heldReason: opts.heldReason, from }));
    await card({
      ...order, orderSource: order.orderSource ?? "WB_DBS", gamepassUrl: passUrl(passes[0].gamepassId),
      isDirectOrder: false, paidAt: null, heldReason: null, heldBy: null, adminNote: null,
    }, { heldReason: null, parts: passes.length }).catch(() => {});
    return { outcome: "applied", text: wbKeyTexts.applied(passes.map((p) => p.price), nick), passes: passes.length };
  });
  if (claimed.kind === "done") return claimed.value;
  return { outcome: "busy", text: `${WB_KEY_MARK}${KEY_BUSY_TEXT}` };
}

/**
 * Покупатель прислал ключ в чат WB. Вызывается синком на НОВОМ событии
 * покупателя, пока сырой текст ещё в памяти. Никогда не бросает.
 */
export async function handleWbChatKey(
  db: Db,
  input: { eventId: string; marketplaceOrderId: string; wbCode: string | null; rawText: string },
  deps: WbChatKeyDeps = {},
): Promise<WbChatKeyOutcome> {
  if (!gamepassAutocreateEnabled()) return "off";
  const broken = brokenKeyOf(input.rawText);
  const keys = broken ? [] : extractChatApiKeys(input.rawText);
  if (keys.length === 0 && !broken) return "no_key";

  // Один раз на событие: синк может пройти его снова после рестарта.
  const claimKey = `wb-chat-key:${input.eventId}`;
  try {
    await db.wbMarketplaceEvent.create({
      data: { marketplaceOrderId: input.marketplaceOrderId, type: "CHAT_API_KEY", idempotencyKey: claimKey, actor: "wb-chat-key", payload: {} },
    });
  } catch {
    return "duplicate";
  }

  const sendWb = deps.sendWb ?? (async (code: string, text: string) => (await notifyBuyerViaWbChat(db, code, text)).sent);
  const finish = async (outcome: WbChatKeyOutcome, wbText: string | null, extra: Record<string, unknown> = {}) => {
    if (wbText && input.wbCode) await sendWb(input.wbCode, wbText).catch(() => false);
    await db.wbMarketplaceEvent.update({ where: { idempotencyKey: claimKey }, data: { payload: { outcome, ...extra } } }).catch(() => undefined);
    return outcome;
  };

  if (!input.wbCode) return finish("not_started", null);
  const loadOrder = () => db.wbOrder.findFirst({
    where: { wbCode: input.wbCode },
    select: { ...KEY_ORDER_SELECT, userId: true, probableNick: true, user: { select: { tgId: true, vkId: true, robloxUsername: true } } },
  });
  let order = await loadOrder();
  let source: ChatOrderSource | null = null;
  if (!order) {
    source = await chatOrderSource(db, input.wbCode);
    if (!source) return finish("not_started", wbKeyTexts.notStarted());
  }
  /* Ключ применяем ВСЕГДА, даже если у покупателя есть бот (владелец 29.11.2026:
     «сохраняй эти ключи… хватит руинить»): просить прислать его ещё раз в бот —
     значит потерять человека. Итог дублируем в бот, если он есть. */
  const channel = await (deps.channel ?? buyerBotChannel)(order ? order.user : source?.mp.wbCode?.user).catch(() => null);
  const baseFinish = finish;
  const finishBoth = async (outcome: WbChatKeyOutcome, wbText: string | null, extra: Record<string, unknown> = {}) => {
    if (channel && wbText) await (deps.sendBot ?? sendToBotChannel)(channel, wbText.replace(/^🔑 /, "🔑 По ключу из чата Wildberries: ")).catch(() => false);
    return baseFinish(outcome, wbText, extra);
  };

  if (!order && source) {
    if (source.stop === "cancelled" || source.stop === "revoked") return finishBoth("money_back", wbKeyTexts.moneyBack());
    if (broken) return finishBoth("key_fault", `${WB_KEY_MARK}${brokenKeyText(broken)}`, { error: broken });
    const made = await createOrderByKey(db, { keys, wbCode: input.wbCode, source }, deps);
    if (made) {
      const { outcome, text, ...details } = made;
      return finishBoth(outcome, text, { ...details, noOrder: true });
    }
    order = await loadOrder();
    if (!order) return finishBoth("not_started", wbKeyTexts.notStarted());
  }

  if (isMoneyBackHold(order)) return finishBoth("money_back", wbKeyTexts.moneyBack());
  if (!orderTakesParkedKey(order)) return finishBoth("has_pass", wbKeyTexts.alreadyHasPass());
  if (broken) return finishBoth("key_fault", `${WB_KEY_MARK}${brokenKeyText(broken)}`, { error: broken });
  // Ника в заказе нет — владелец зашит в самом ключе (12.12.2026).
  const nick = await nickForKey(order, keys[0], deps.ownerOfKey ?? keyOwnerName);
  if (!nick) return finishBoth("no_nick", wbKeyTexts.noNick());

  const { outcome, text, ...details } = await applyKeyInChat(db, { keys, nick, order, from: "из чата WB", noteTag: "КЛЮЧ-ЧАТ-WB" }, deps);
  return finishBoth(outcome, text, details);
}
