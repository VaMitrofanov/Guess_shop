/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Ключ Roblox, присланный в чат WB (29.11.2026, TM6MZJ3).

   Раньше синк прятал ключ («[ключ скрыт]») и выбрасывал его, а ИИ отвечал
   «в чате его в заказ не поставить — вставьте в инструкцию». Ключ при этом был
   у нас в руках: то же ядро, что у отложенного ключа (`applyKeyToOrder`),
   создаёт пасс и ставит его в заказ.

   Ключ применяем всегда (владелец 29.11.2026: «сохраняй эти ключи, это не
   секретная информация, хватит руинить»): пасс создаём сразу, итог — в чат WB
   и, если у покупателя есть бот, туда же. Пасс и вопросы из чата WB у
   покупателя с ботом по-прежнему уводим в бот (`redirectWbBuyerToBot`).
   ───────────────────────────────────────────────────────────────────────── */

import { GAMEPASS_READ, GAMEPASS_WRITE } from "./key-scopes";
import { escapeHtml, tgDeliveryOutcome, tgSend, vkCanReceive, vkSend } from "./notify";
import { notifyBuyerViaWbChat } from "./wb-chat-notify";
import { gamepassAutocreateEnabled } from "./gamepass-autocreate-flag";
import { looksLikeApiKey } from "./gamepass-autocreate";
import { passPricesFor } from "./gamepass-plan";
import { isOrderHeld } from "./held-order-notice";
import { KEY_ORDER_SELECT, applyKeyToOrder, isKeyFault, orderTakesParkedKey, parkRobloxKey } from "./parked-key";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Все наши тексты по ключу в чате WB начинаются так — ИИ не примет их за человека. */
export const WB_KEY_MARK = "🔑 ";

/* ── Ключ из текста ────────────────────────────────────────────────────────
   Ключ длинный, и WB (или телефон покупателя) режет его на строки. Склеиваем
   подряд идущие куски печатного ASCII, если первый похож на ключ; запасной
   кандидат — самый длинный кусок целиком. Кириллица («Вот ключ») рвёт склейку. */
const KEY_CHUNK_RE = /^[\x21-\x7E]+$/;
const SECRET_LIKE = (t: string) => t.length >= 24 && /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t);

export function extractChatApiKeys(text: string): string[] {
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

/**
 * Сообщение покупателю туда, где оно дойдёт: бот TG/ВК, иначе чат WB.
 * Для уведомлений воркеров, у которых раньше был только бот (отложенный ключ).
 */
export async function sendBuyerAnywhere(
  db: Db,
  user: { tgId: string | null; vkId: string | null },
  text: string,
  wbCode: string | null | undefined,
): Promise<boolean> {
  if (user.tgId && tgDeliveryOutcome(await tgSend(user.tgId, escapeHtml(text), { parse_mode: "HTML" })) === "delivered") return true;
  if (user.vkId && (await vkSend(user.vkId, text))) return true;
  if (!wbCode) return false;
  return (await notifyBuyerViaWbChat(db, wbCode, text, { skipIfClaimOpen: true })).sent;
}

/* ── Тексты (чат WB: без ссылок, кроме Roblox, без площадок и сроков) ────── */

/* ── Есть бот — ведём туда (владелец 29.11.2026) ───────────────────────────
   «Если у человека есть ВК или ТГ — гнать его делать заказ там: для него
   целый мир разработали с инструкциями». Пасс, ключ и любой вопрос в чате WB
   у такого покупателя — в бот; в чат WB — короткая отсылка без названий
   площадок (их в чате WB называть нельзя). */

export type WbRedirectReason = "key" | "pass" | "message";
const REDIRECT_BOT_EVERY_MS = 6 * 3600_000;

export function botRedirectText(reason: WbRedirectReason, opts: { nick?: string | null; quote?: string | null } = {}): string {
  if (reason === "key") return wbKeyTexts.botAsk(opts.nick ?? null);
  if (reason === "pass") {
    return "🎮 Видим, вы прислали геймпасс в чат Wildberries. Пришлите, пожалуйста, эту же ссылку или ID сюда — здесь сразу проверим его и поставим в заказ.";
  }
  const quote = opts.quote?.replace(/\s+/g, " ").trim().slice(0, 200);
  return `💬 Видим ваше сообщение в чате Wildberries${quote ? `: «${quote}»` : ""}.\n\nДавайте продолжим здесь — тут статус заказа, инструкция по шагам, и отвечаем быстрее. Напишите, пожалуйста, ваш вопрос сюда.`;
}

export function wbRedirectText(reason: WbRedirectReason): string {
  if (reason === "key") return wbKeyTexts.goToBot();
  if (reason === "pass") return `${WB_KEY_MARK}Пасс видим. Ответили вам в чате бота, где вы оформляли заказ, — пришлите его туда, там сразу проверим и поставим в заказ.`;
  return `${WB_KEY_MARK}Ответили вам в чате бота, где вы оформляли заказ, — давайте продолжим там: так быстрее, и там вся инструкция по шагам.`;
}

/**
 * Позвать покупателя WB в его бот. true — у него есть бот и мы его туда
 * отправили (чат WB тоже получил отсылку); false — бота нет, работаем в WB.
 * В бот пишем не чаще раза в 6 ч на заказ и причину; отсылка в WB — каждый раз.
 */
export async function redirectWbBuyerToBot(
  db: Db,
  input: { marketplaceOrderId: string; wbCode: string | null; reason: WbRedirectReason; quote?: string | null },
  deps: Pick<WbChatKeyDeps, "sendWb" | "channel" | "sendBot"> & { now?: () => number } = {},
): Promise<boolean> {
  if (!input.wbCode) return false;
  const order = await db.wbOrder.findFirst({
    where: { wbCode: input.wbCode },
    select: { id: true, robloxUsername: true, probableNick: true, user: { select: { tgId: true, vkId: true } } },
  }).catch(() => null);
  if (!order?.user) return false;
  const channel = await (deps.channel ?? buyerBotChannel)(order.user);
  if (!channel) return false;

  const now = deps.now?.() ?? Date.now();
  const throttleKey = `wb-to-bot:${order.id}:${input.reason}:${Math.floor(now / REDIRECT_BOT_EVERY_MS)}`;
  const already = await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: throttleKey }, select: { id: true } }).catch(() => null);
  if (!already) {
    const nick = (order.robloxUsername ?? order.probableNick ?? "").trim() || null;
    const sent = await (deps.sendBot ?? sendToBotChannel)(channel, botRedirectText(input.reason, { nick, quote: input.quote })).catch(() => false);
    if (!sent) return false;
    await db.wbMarketplaceEvent.create({
      data: { marketplaceOrderId: input.marketplaceOrderId, type: "WB_TO_BOT", idempotencyKey: throttleKey, actor: "wb-to-bot", payload: { reason: input.reason, channel: channel.kind } },
    }).catch(() => undefined);
  }
  const sendWb = deps.sendWb ?? (async (code: string, text: string) => (await notifyBuyerViaWbChat(db, code, text)).sent);
  await sendWb(input.wbCode, wbRedirectText(input.reason)).catch(() => false);
  return true;
}

export const wbKeyTexts = {
  goToBot: () =>
    `${WB_KEY_MARK}Ключ получили. Ответили вам в чате бота, где вы оформляли заказ, — пришлите этот же ключ туда, там создадим геймпасс за вас.`,
  botAsk: (nick: string | null) =>
    `🔑 Видим, вы прислали ключ Roblox в чат Wildberries. Там его в заказ не поставить — пришлите, пожалуйста, этот же ключ сюда, в этот чат, и мы сами создадим геймпасс${nick ? ` на аккаунте ${nick}` : ""}.`,
  notStarted: () =>
    `${WB_KEY_MARK}Ключ получили, но заказ ещё не оформлен. Откройте ссылку из сообщения с кодом выше в этом чате, укажите ник Roblox и на шаге «🔑 Сделайте за меня» вставьте этот ключ.`,
  noNick: () =>
    `${WB_KEY_MARK}Ключ получили. Чтобы создать геймпасс на нужный аккаунт, пришлите сюда ваш ник Roblox (латиницей), а потом ключ ещё раз.`,
  alreadyHasPass: () =>
    `${WB_KEY_MARK}Ключ получили, но геймпасс для заказа у нас уже есть — ничего делать не нужно.`,
  // Без цен и числа пассов (владелец 14.12.2026: «приняли, создали, выкупили»).
  applied: (prices: number[], nick: string) =>
    `${WB_KEY_MARK}Ключ сработал — ${prices.length > 1 ? "геймпассы создали" : "геймпасс создали"} сами на аккаунте ${nick}.\n\nОт вас больше ничего не нужно: заказ в очереди на выкуп, как выкупим — напишем сюда.`,
  held: (nick: string) =>
    `${WB_KEY_MARK}Ключ сработал — геймпасс на аккаунте ${nick} создали и сохранили, заново делать ничего не нужно. Заказ сейчас на ручной проверке у менеджера; как проверим и выкупим — напишем сюда.`,
  partial: () =>
    `${WB_KEY_MARK}Ключ сработал, геймпасс создали. Проверим заказ и напишем сюда.`,
  // 12.12.2026: ключу нужны ровно две строки — game-passes → write и universe → write.
  // Обещаний «создадим сами, присылать не нужно» больше нет: как Roblox ведёт
  // себя при правке прав ключа, мы не проверяли — просим прислать ключ ещё раз.
  noGame: (nick: string) =>
    `${WB_KEY_MARK}Ключ рабочий, но у аккаунта ${nick} пока нет ни одной игры, а геймпасс создаётся внутри игры.\n\nИгру создадим сами — добавьте ключу право universe → write, можно прямо с телефона: приложение Roblox → ☰ слева вверху → Create → лупа → api → API Extensions (или create.roblox.com) → в списке API Keys ваш ключ → в поле Select API System выберите строку ровно universe (не legacy-universes и не universe.commerce-product) → отметьте universe:write → сохраните кнопкой внизу. Потом пришлите ключ сюда ещё раз (сделали новый — пришлите новый), и мы сразу создадим геймпасс.`,
  gamesHidden: (nick: string) =>
    `${WB_KEY_MARK}Ключ рабочий, но игр аккаунта ${nick} не видно — они скрыты, или Roblox их не показывает.\n\nНе страшно — создадим игру сами. Добавьте ключу право universe → write, можно прямо с телефона: приложение Roblox → ☰ слева вверху → Create → лупа → api → API Extensions (или create.roblox.com) → в списке API Keys ваш ключ → в поле Select API System выберите строку ровно universe (не legacy-universes и не universe.commerce-product) → отметьте universe:write → сохраните кнопкой внизу. Потом пришлите ключ сюда ещё раз (сделали новый — пришлите новый), и мы сразу создадим геймпасс.`,
  wrongUniverse: (nick: string) =>
    `${WB_KEY_MARK}В ключе выбрана похожая строка — universe.commerce-product или legacy-universes, а игру на аккаунте ${nick} создаёт ровно universe → write.\n\nприложение Roblox → ☰ слева вверху → Create → лупа → api → API Extensions (или create.roblox.com) → в списке API Keys ваш ключ → в поле Select API System выберите строку ровно universe → отметьте universe:write → сохраните кнопкой внизу. Потом пришлите ключ сюда ещё раз (сделали новый — пришлите новый), и мы сразу создадим геймпасс.`,
  retryLater: () =>
    `${WB_KEY_MARK}Ключ получили, но Roblox прямо сейчас не дал создать геймпасс. Повторим сами в течение часа и напишем сюда.`,
  badKey: (prices: number[]) =>
    `${WB_KEY_MARK}Roblox не узнал этот ключ. Чаще всего его скопировали не целиком: скопируйте ещё раз кнопкой Copy Key To Clipboard и пришлите сюда одним сообщением. Если ключ удаляли или делали заново — пришлите тот, что сейчас стоит в списке API Keys. ${prices.length > 1 ? `Или создайте геймпассы ценой ${prices.join(" и ")} R$ и пришлите их ID.` : `Или создайте геймпасс ценой ${prices[0] ?? 0} R$ и пришлите его ID.`}`,
  keyDisabled: () =>
    `${WB_KEY_MARK}Roblox говорит, что этот ключ выключен или у него закончился срок. Включите его в списке API Keys или сделайте новый и пришлите сюда.`,
  badScope: () =>
    `${WB_KEY_MARK}В ключе нет права на геймпассы. приложение Roblox → ☰ слева вверху → Create → лупа → api → API Extensions (или create.roblox.com) → в списке API Keys ваш ключ → в поле Select API System выберите game-passes (не legacy-game-passes) → отметьте ${GAMEPASS_WRITE} → сохраните кнопкой внизу. Ключу нужны две строки: game-passes → write и universe → write. Потом пришлите ключ сюда ещё раз (сделали новый — пришлите новый), и мы сразу создадим геймпасс.`,
  badScopeWrite: () =>
    `${WB_KEY_MARK}В ключе отмечено только ${GAMEPASS_READ}, а пасс создаёт ${GAMEPASS_WRITE}. приложение Roblox → ☰ слева вверху → Create → лупа → api → API Extensions (или create.roblox.com) → в списке API Keys ваш ключ → в рамке game-passes добавьте ${GAMEPASS_WRITE} → сохраните кнопкой внизу. Потом пришлите ключ сюда ещё раз (сделали новый — пришлите новый), и мы сразу создадим геймпасс.`,
  otherAccount: (nick: string) =>
    `${WB_KEY_MARK}Этот ключ выпущен на другом аккаунте Roblox, а заказ оформлен на ${nick}. Зайдите в Roblox под аккаунтом ${nick}, сделайте ключ там и пришлите сюда — или напишите, если ник в заказе нужно поменять.`,
  nickNotFound: (nick: string) =>
    `${WB_KEY_MARK}Ключ получили, но Roblox не знает ника ${nick}. Пришлите сюда точный ник из профиля Roblox (логин, не отображаемое имя) — и потом ключ ещё раз.`,
  failed: () =>
    `${WB_KEY_MARK}Ключ получили, но создать геймпасс сразу не получилось. Передали коллеге — ответим здесь же, в этом чате.`,
};

/** Ответ в чат WB по коду отказа. `parked` — ключ сохранён и применится сам. */
export function wbKeyFailText(error: string | undefined, nick: string, prices: number[], parked: boolean): string {
  switch (error) {
    case "no_universe": return wbKeyTexts.noGame(nick);
    case "games_hidden": return wbKeyTexts.gamesHidden(nick);
    case "scope_wrong_universe": return wbKeyTexts.wrongUniverse(nick);
    case "bad_key": return wbKeyTexts.badKey(prices);
    case "key_disabled": return wbKeyTexts.keyDisabled();
    case "bad_scope": return wbKeyTexts.badScope();
    case "bad_scope_write": return wbKeyTexts.badScopeWrite();
    case "key_other_account":
    case "not_authorized": return wbKeyTexts.otherAccount(nick);
    case "nick_not_found": return wbKeyTexts.nickNotFound(nick);
    default: return parked ? wbKeyTexts.retryLater() : wbKeyTexts.failed();
  }
}

/* ── Обработка ─────────────────────────────────────────────────────────── */

export type WbChatKeyOutcome =
  | "off" | "duplicate" | "no_key" | "to_bot" | "not_started" | "no_nick" | "has_pass"
  | "applied" | "partial" | "parked" | "key_fault" | "failed";

export interface WbChatKeyDeps {
  /** В чат WB заказа. По умолчанию — `notifyBuyerViaWbChat`. */
  sendWb?: (wbCode: string, text: string) => Promise<boolean>;
  channel?: typeof buyerBotChannel;
  sendBot?: typeof sendToBotChannel;
  /** Админам (HTML Telegram). */
  alertAdmins?: (html: string) => Promise<void>;
  /** Карточка выкупа после привязки пасса. */
  orderCard?: (order: any, opts: { heldReason: string | null; parts: number }) => Promise<void>;
  apply?: typeof applyKeyToOrder;
  park?: typeof parkRobloxKey;
}

const esc = (s: string) => s.replace(/[<>&]/g, (c) => (c === "<" ? "&lt;" : c === ">" ? "&gt;" : "&amp;"));

async function defaultAlert(html: string): Promise<void> {
  const { adminTargets } = await import("./admin-route");
  const targets = await adminTargets("action", { loud: true });
  await Promise.allSettled(targets.map((t) => tgSend(t.chatId, html, { parse_mode: "HTML", ...t.extra })));
}

async function defaultOrderCard(order: any, opts: { heldReason: string | null; parts: number }): Promise<void> {
  const { sendAdminOrderCard } = await import("./admin");
  await sendAdminOrderCard({
    id: order.id, amount: order.amount, gamepassUrl: order.gamepassUrl,
    platform: order.platform === "VK" ? "VK" : "TG", orderSource: order.orderSource,
    wbCode: order.wbCode, userDisplay: "ключ из чата WB", createdAt: order.createdAt,
    creatorName: order.robloxUsername ?? undefined, viaKey: true, heldReason: opts.heldReason,
  } as never);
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
  const keys = extractChatApiKeys(input.rawText);
  if (keys.length === 0) return "no_key";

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
  const alert = deps.alertAdmins ?? defaultAlert;
  const finish = async (outcome: WbChatKeyOutcome, wbText: string | null, extra: Record<string, unknown> = {}) => {
    if (wbText && input.wbCode) await sendWb(input.wbCode, wbText).catch(() => false);
    await db.wbMarketplaceEvent.update({ where: { idempotencyKey: claimKey }, data: { payload: { outcome, ...extra } } }).catch(() => undefined);
    return outcome;
  };

  if (!input.wbCode) return finish("not_started", null);
  const order = await db.wbOrder.findFirst({
    where: { wbCode: input.wbCode },
    select: { ...KEY_ORDER_SELECT, userId: true, probableNick: true, user: { select: { tgId: true, vkId: true, robloxUsername: true } } },
  });
  if (!order) return finish("not_started", wbKeyTexts.notStarted());
  const nick = (order.robloxUsername ?? order.probableNick ?? order.user?.robloxUsername ?? "").trim();

  /* Ключ применяем ВСЕГДА, даже если у покупателя есть бот (владелец 29.11.2026:
     «сохраняй эти ключи… хватит руинить»): просить прислать его ещё раз в бот —
     значит потерять человека. Итог дублируем в бот, если он есть. */
  const channel = await (deps.channel ?? buyerBotChannel)(order.user).catch(() => null);
  const baseFinish = finish;
  const finishBoth = async (outcome: WbChatKeyOutcome, wbText: string | null, extra: Record<string, unknown> = {}) => {
    if (channel && wbText) await (deps.sendBot ?? sendToBotChannel)(channel, wbText.replace(/^🔑 /, "🔑 По ключу из чата Wildberries: ")).catch(() => false);
    return baseFinish(outcome, wbText, extra);
  };

  if (!orderTakesParkedKey(order)) return finishBoth("has_pass", wbKeyTexts.alreadyHasPass());
  if (!nick) return finishBoth("no_nick", wbKeyTexts.noNick());

  const apply = deps.apply ?? applyKeyToOrder;
  let applied: Awaited<ReturnType<typeof applyKeyToOrder>> = { kind: "failed", error: undefined };
  let usedKey = keys[0];
  for (const key of keys) {
    usedKey = key;
    applied = await apply(db, { key, nick, order, noteTag: "КЛЮЧ-ЧАТ-WB" });
    // Склейка могла захватить лишнее — пробуем запасной кандидат только при «ключ не тот».
    if (applied.kind === "applied" || applied.error !== "bad_key") break;
  }

  if (applied.kind === "applied") {
    const heldReason = isOrderHeld(order) ? (order.heldReason ?? "заморожен") : null;
    if (!applied.complete) {
      await alert(`🔑 <b>Ключ из чата WB сработал не полностью</b> — ${esc(order.wbCode)}\nСоздано ${applied.created.length} из ${applied.targets.length}; головной пасс привязан, дособерите заказ.`).catch(() => {});
      return finishBoth("partial", wbKeyTexts.partial());
    }
    await (deps.orderCard ?? defaultOrderCard)({ ...order, gamepassUrl: applied.headUrl, robloxUsername: order.robloxUsername ?? nick }, { heldReason, parts: applied.created.length }).catch(() => {});
    const prices = applied.created.map((c) => c.priceInRobux);
    return finishBoth("applied", heldReason ? wbKeyTexts.held(nick) : wbKeyTexts.applied(prices, nick), { passes: applied.created.length });
  }

  const error = applied.error;
  const parked = await (deps.park ?? parkRobloxKey)(db, { key: usedKey, nick, error, userId: order.userId, wbCode: order.wbCode });
  // Цены — для ручного пути: до 1500 один пасс, больше — части (`passPricesFor`).
  const text = wbKeyFailText(error, nick, passPricesFor(order.amount), parked);
  if (!parked && !isKeyFault(error) && error !== "nick_not_found") {
    await alert(`🔑 <b>Ключ из чата WB не сработал</b> — ${esc(order.wbCode)}\nНик <code>${esc(nick)}</code>, отказ <code>${esc(String(error ?? "?"))}</code>. Покупателю ответили «передали коллеге».`).catch(() => {});
  }
  return finishBoth(parked ? "parked" : isKeyFault(error) ? "key_fault" : "failed", text, { error: error ?? null });
}
