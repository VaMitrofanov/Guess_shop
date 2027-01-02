/**
 * Геймпасс, присланный покупателем в чат Wildberries.
 *
 * Покупатели регулярно шлют ссылку на свой пасс не нам, а прямо в переписку WB
 * — там, где им до этого писали про доставку. До 07.09.2026 автоматика такие
 * сообщения не разбирала вовсе: оператору уходило только превью текста, а
 * заказ продолжал висеть в «ждёт геймпасс». Решение владельца 07.09.2026:
 * «если видишь в чате ВБ айди пасса — подставляй его в заказ автоматически,
 * ник при подстановке айди тоже парси и вставляй».
 *
 * Что здесь нельзя ослабить — иначе это дыра, а не удобство:
 *
 * 1. **Проверяем у Roblox, а не верим тексту.** Пасс должен существовать, быть
 *    выставлен на продажу и стоить ровно ту цену, которую мы просим (те же
 *    ±2 R$, что и в ботах). Закрытая игра и возрастной рейтинг — не причина
 *    отказа (решение владельца 21.09.2026): выкуп ручной, нужен только Pass ID.
 *    Заказ больше 1500 R$ на руки одним пассом не закрываем (27.12.2026,
 *    `needsSplit`): собираем набор и говорим покупателю, какие пассы нужны.
 * 2. **Ник берём у пасса, а не у заказа.** Робуксы Roblox переводит ВЛАДЕЛЬЦУ
 *    пасса. Если у заказа уже стоит подтверждённый ник и он не совпал с
 *    владельцем — не подставляем ничего и зовём оператора: это ровно тот
 *    случай, ради которого на сайте живёт `OWNER_MISMATCH`.
 * 3. **Молчим, когда не уверены.** Число, которое Roblox не признал пассом
 *    (телефон, номер заказа WB), не порождает ни действия, ни уведомления.
 * 4. **Заморозку уважаем.** Замороженный заказ не собирается автоматикой.
 * 5. **Нет заказа — создаём** (31.10.2026). Покупатель без Telegram и VK не
 *    может пройти сайт и шлёт пасс в чат WB. Раньше такой пасс молча терялся
 *    (PXGLH7F: оператор попросил ID, покупатель прислал, заказа так и не
 *    появилось). Теперь бот после тех же проверок создаёт заказ сам — той же
 *    функцией, что кнопка в консоли DBS, — и отвечает покупателю в чате.
 *    Чего бот НЕ делает: не создаёт заказ при отмене, открытом возврате,
 *    заморозке кода и при пассе, на который уже есть живой заказ.
 *
 * Оператор узнаёт о каждой подстановке отдельным сообщением — требование
 * владельца: «обязательно нужен увед, что в такой-то заказ поставил такой-то
 * гп айди». Карточка выкупа уходит следом обычным путём.
 */

import { getGamepassDetails } from "./roblox";
import {
  MAX_AUTO_PARTS, MIN_AUTO_PART_ROBUX, PASS_PRICE_TOLERANCE, expectedGamepassPrice, idealTargetsFor, isAllowedPartAmount,
  isPassPrice, maxPartsFor, needText, needsSplit, netFromPrice, passPricesFor, passesText, type ClosingPass,
} from "./gamepass-plan";
import { passNotSoldDetail, splitStepsText } from "./gamepass-acceptance";
import { auditGamepassSubmitted, type OrderAuditClient } from "./order-audit";
import { countPreviousOrders } from "./order-loyalty";
import { deliverOrderCard } from "./order-card-live";
import { notifyDbsChatGamepassAttached, notifyDbsChatGamepassRejected } from "./wb-delivery-admin-notify";
import type { DbsRef } from "./wb-delivery-admin-notify";
import { createDbsBuyoutOrder } from "./dbs-buyout-order";
import { moveOrder, type OrderMoveDb } from "./order-status";
import { passUrl, putPassesOnOrder } from "./flows/order-passes";
import { notifyBuyerViaWbChat } from "./wb-chat-notify";
import { wbChatSafeText } from "./wb-gate-link";
import { vkDialogLink } from "./vk-links";
import { exactCode } from "./search-keys";
import { isRevokedCode } from "./wb-code-revocation";

/**
 * Ссылки на пасс: самый надёжный признак, ищем в любом месте строки.
 *
 * Третий шаблон — адрес Creator Hub (`…/experiences/<universeId>/passes/<passId>/…`).
 * Без него такая ссылка проваливалась в разбор голых чисел и держалась там
 * только на том, что universeId длиннее десяти цифр, — то есть на удаче.
 */
const URL_PATTERNS = [
  /game-pass(?:es)?\/(\d+)/i,
  /game_pass(?:es)?\/(\d+)/i,
  /\bpasses\/(\d+)/i,
];

/**
 * Служебная строка самого Wildberries: «Чат с покупателем по товару <nmId>».
 *
 * Она приходит в переписку с номером НАШЕГО товара — девятизначным числом,
 * неотличимым по форме от старого пасса. WB помечает её то `seller`, то
 * `client` (проверено на живых данных 07.09.2026: 175 таких строк, одна из них
 * от `client`), поэтому фильтра по отправителю недостаточно.
 */
const WB_SYSTEM_LINE_RE = /чат с покупателем по товару/i;
/**
 * Голый ID отдельным словом.
 *
 * 9–10 цифр — рабочее окно: пассы, которые создают сейчас, лежат около
 * 1 900 000 000, живые старые начинаются с девяти знаков. Одиннадцать — это уже
 * телефон, и такие числа в переписке о доставке встречаются чаще пассов.
 */
const BARE_RE = /(?<!\d)(\d{9,10})(?!\d)/g;

/**
 * Кандидат в геймпассы из текста сообщения.
 *
 * Ссылка выигрывает всегда. Голое число берём, только если оно в сообщении
 * ОДНО: две длинные цифры в одном сообщении — это уже догадка, а догадка здесь
 * стоит чужого пасса в заказе.
 */
/**
 * Все пассы из сообщения (28.11.2026: «и в одном сообщении несколько гп принимал»).
 * Ссылки — где угодно; голые числа — из текста без ссылок (иначе id плейса из
 * адреса игры сойдёт за пасс). Каждый id потом проверяется у Roblox, чужой или
 * не-пасс отсеется там, поэтому несколько голых чисел больше не догадка.
 */
export function findGamepassRefsInChatText(text: string, nmId?: number | null): string[] {
  if (WB_SYSTEM_LINE_RE.test(text)) return [];
  const ids: string[] = [];
  for (const pattern of URL_PATTERNS) {
    for (const m of text.matchAll(new RegExp(pattern.source, pattern.flags + "g"))) if (m[1]) ids.push(m[1]);
  }
  const bare = text.replace(/https?:\/\/\S+|\S*roblox\.com\S*/gi, " ");
  for (const m of bare.matchAll(BARE_RE)) if (!nmId || m[1] !== String(nmId)) ids.push(m[1]);
  return [...new Set(ids)].slice(0, MAX_AUTO_PARTS);
}

export function findGamepassRefInChatText(text: string, nmId?: number | null): string | null {
  if (WB_SYSTEM_LINE_RE.test(text)) return null;
  for (const pattern of URL_PATTERNS) {
    const m = text.match(pattern);
    if (m?.[1]) return m[1];
  }
  const bare = [...new Set([...text.matchAll(BARE_RE)].map((m) => m[1]))]
    // Номер нашего же товара на WB — не пасс. Точная проверка вдобавок к тексту
    // служебной строки: формулировку WB может поменять, номер товара — нет.
    .filter((id) => !nmId || id !== String(nmId));
  return bare.length === 1 ? bare[0] : null;
}

type ChatGamepassOutcome =
  | { kind: "skipped" }
  | { kind: "attached"; gamepassId: string; price: number; nick: string; wbCode: string }
  | { kind: "rejected"; gamepassId: string; reason: string }
  /** Пасс дешевле заказа, но годится частью набора — решает `collectFromChat`. */
  | { kind: "part"; gamepassId: string };

/** Строки, которые модуль читает. Точный список полей — он же и `select`. */
export interface ChatOrderRow {
  id: string;
  amount: number;
  status: string;
  platform: string;
  orderSource: string | null;
  wbCode: string;
  robloxUsername: string | null;
  gamepassUrl: string | null;
  userId: string;
  createdAt: Date;
  heldAt: Date | null;
}

interface ChatMarketplaceRow {
  id: string;
  wbOrderId: string;
  cancelledAt: Date | null;
  claimOpenedAt: Date | null;
  denominationSnapshot: number | null;
  finalPriceKopecks: number | null;
  priceKopecks: number | null;
  wbCodeId: string | null;
  wbCode: {
    userId: string | null; status: string | null; isUsed: boolean;
    robloxNick?: string | null; user?: { tgId: string | null; vkId: string | null; robloxUsername: string | null } | null;
  } | null;
}

interface ChatBuyerRow {
  tgId: string | null;
  vkId: string | null;
  name: string | null;
  username: string | null;
}

type Args = Record<string, unknown>;

/**
 * Клиент Prisma приходит снаружи: модуль живёт в воркере TG-бота, но своего
 * импорта базы не делает — иначе его нельзя было бы проверить тестом.
 */
export type ChatGamepassDb = {
  wbOrder: {
    findFirst: (args: Args) => Promise<ChatOrderRow | null>;
    updateMany: (args: Args) => Promise<{ count: number }>;
    count: (args: Args) => Promise<number>;
  };
  wbCode: { updateMany: (args: Args) => Promise<{ count: number }> };
  /** Заказ маркетплейса по коду — нужен, только когда нашего заказа ещё нет. */
  wbMarketplaceOrder?: { findFirst: (args: Args) => Promise<ChatMarketplaceRow | null> };
  $transaction?: unknown;
  orderHold: { findUnique: (args: Args) => Promise<{ releasedAt: Date | null } | null> };
  user: { findUnique: (args: Args) => Promise<ChatBuyerRow | null> };
};

interface AttachInput {
  /** Заказ маркетплейса — только чтобы связать уведомление с его карточкой. */
  ref: DbsRef;
  /** Код гейта, выданный по этому заказу. */
  wbCode: string;
  text: string;
  /** Номер товара на WB: он же приходит в служебной строке чата и пассом не является. */
  nmId?: number | null;
}

/**
 * Разобрать сообщение покупателя и, если в нём годный пасс, собрать им заказ.
 *
 * Возвращает исход для счётчиков воркера; уведомления шлёт сама.
 */
export async function tryAttachGamepassFromChat(db: ChatGamepassDb, input: AttachInput): Promise<ChatGamepassOutcome> {
  const ids = findGamepassRefsInChatText(input.text, input.nmId);
  if (!ids.length) return { kind: "skipped" };

  const order = await db.wbOrder
    .findFirst({
      where: { wbCode: exactCode(input.wbCode) },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, amount: true, status: true, platform: true, orderSource: true,
        wbCode: true, robloxUsername: true, gamepassUrl: true, userId: true,
        createdAt: true, heldAt: true,
      },
    })
    .catch(() => null);

  // Заказа нет — покупатель не проходил сайт (нет Telegram и VK): создаём его
  // сами после тех же проверок (31.10.2026, PXGLH7F).
  if (!order) return createOrderFromChat(db, input, ids);
  // Заказ уже собран — подставлять некуда. Молчим: покупатель мог прислать
  // ссылку «на всякий случай» уже после того, как оформил заказ.
  if (order.status !== "AWAITING_GAMEPASS") return { kind: "skipped" };
  if (order.heldAt) return { kind: "skipped" };

  const active = await db.orderHold
    .findUnique({ where: { wbCode: order.wbCode }, select: { releasedAt: true } })
    .catch(() => null);
  if (active && !active.releasedAt) return { kind: "skipped" };

  // Заказ больше 1500 — только набор; меньше — набор, если он уже начат.
  if (needsSplit(order.amount) || (await loadSplitParts(db, order)).length > 0) return collectFromChat(db, input, order, ids);
  // Один пасс на весь заказ — сразу в заказ.
  let last: ChatGamepassOutcome = { kind: "skipped" };
  let parts = false;
  for (const id of ids) {
    last = await attachOneFromChat(db, input, order, id);
    if (last.kind === "attached") return last;
    if (last.kind === "part") parts = true;
  }
  // Пассы дешевле заказа, которые годятся частями (2 × 1000 на 2000) — собираем набор.
  if (parts) return collectFromChat(db, input, order, ids);
  return last;
}

async function attachOneFromChat(db: ChatGamepassDb, input: AttachInput, order: ChatOrderRow, gamepassId: string): Promise<ChatGamepassOutcome> {
  const details = await getGamepassDetails(gamepassId).catch(() => null);
  // Число оказалось не пассом (телефон, номер заказа WB) — ни действия, ни шума.
  if (!details) return { kind: "skipped" };
  // Roblox недоступен: принимать вслепую в автоматическом пути нельзя — за
  // цену в этом случае отвечать некому.
  if (details.validationSkipped) return { kind: "skipped" };

  const prices = passPricesFor(order.amount);
  const verdict = checkChatPass(details, order.amount);
  if (!verdict.ok) {
    if (details.isActive && partAmountForPrice(details.price, order.amount) !== null) return { kind: "part", gamepassId };
    notifyDbsChatGamepassRejected(input.ref, { gamepassId, reason: verdict.reason, prices });
    return { kind: "rejected", gamepassId, reason: verdict.reason };
  }
  const creator = verdict.creator;

  // Робуксы уйдут ВЛАДЕЛЬЦУ пасса. Расхождение с подтверждённым ником заказа —
  // не мелочь, а другой человек на том конце: решает оператор, не автоматика.
  if (order.robloxUsername && order.robloxUsername.toLowerCase() !== creator.toLowerCase()) {
    const reason = `пасс принадлежит ${creator}, а в заказе ник ${order.robloxUsername}`;
    notifyDbsChatGamepassRejected(input.ref, { gamepassId, reason, prices });
    return { kind: "rejected", gamepassId, reason };
  }

  const gamepassUrl = `https://www.roblox.com/game-pass/${gamepassId}`;
  // Условие по статусу — защёлка от гонки: пока мы ходили в Roblox, покупатель мог оформить заказ
  // сам в боте или на сайте.
  const updated = await moveOrder(db as unknown as OrderMoveDb, {
    orderId: order.id, from: "AWAITING_GAMEPASS", to: "PENDING", actor: "bot:wb-chat",
    reason: "пасс прислан в чат WB",
    data: { gamepassUrl, gamepassId, robloxUsername: creator, pendingAt: new Date(), rejectionReason: null },
  }).catch(() => ({ count: 0 }));
  if (updated.count !== 1) return { kind: "skipped" };

  await db.wbCode
    .updateMany({
      where: { code: exactCode(order.wbCode), isUsed: false },
      data: { isUsed: true, usedAt: new Date(), status: "CLAIMED" },
    })
    .catch(() => {});

  void auditGamepassSubmitted(db as unknown as OrderAuditClient, {
    gamepassId,
    via: "wb-chat",
    orderId: order.id,
    wbCode: order.wbCode,
    creatorName: creator,
    price: details.price,
  });

  notifyDbsChatGamepassAttached(input.ref, {
    wbCode: order.wbCode,
    gamepassId,
    nick: creator,
    price: details.price,
    amount: order.amount,
  });

  await sendBuyoutCard(db, order, gamepassUrl, creator).catch((err: unknown) => {
    console.warn("[wb-chat-gamepass] карточка выкупа не ушла:", err instanceof Error ? err.message : err);
  });
  await confirmToBuyer(db, order.wbCode, order.amount, creator);

  return { kind: "attached", gamepassId, price: details.price, nick: creator, wbCode: order.wbCode };
}

/** Что Roblox сказал о пассе — годится ли он для заказа на этот номинал. */
type PassDetails = NonNullable<Awaited<ReturnType<typeof getGamepassDetails>>>;
type PassVerdict = { ok: true; creator: string } | { ok: false; reason: string };

/** Годится ли один пасс на весь заказ. Заказ больше 1500 сюда не доходит — его собирает `collectSplitPart`. */
function checkChatPass(details: PassDetails, orderAmount: number): PassVerdict {
  // Закрытый плейс сам по себе больше не отказ: выкуп ручной, и если Roblox
  // подтверждает продажу и цену, заказ собирается (решение владельца 13.09.2026,
  // проверка первоисточника — в `getGamepassDetailsDirect`). Признаки остаются
  // причиной отказа только когда пасс и правда не продаётся.
  if (!details.isActive) {
    // Те же слова, что у ботов (`passNotSoldDetail`): закрытая игра — не отказ (11.12.2026).
    return { ok: false, reason: passNotSoldDetail(details) };
  }
  if (!isPassPrice(details.price, orderAmount)) {
    return { ok: false, reason: `цена ${details.price} R$ вместо ${expectedGamepassPrice(orderAmount)} R$` };
  }
  const creator = details.creatorName?.trim();
  if (!creator) return { ok: false, reason: "Roblox не отдал владельца пасса" };
  return { ok: true, creator };
}

/** Статусы, в которых пасс уже занят живым заказом. */
const LIVE_ORDER_STATUSES = ["AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR"];

/** Почему по коду нельзя создать заказ: деньги вернулись, покупатель просит их назад, код заморожен. */
export type ChatOrderStop = "cancelled" | "claim" | "revoked" | "held";

export interface ChatOrderSource {
  mp: ChatMarketplaceRow;
  wbCodeId: string;
  denomination: number;
  stop: ChatOrderStop | null;
}

/**
 * Заказ маркетплейса, по коду которого нашего заказа ещё нет, — для пасса и для
 * ключа из чата WB. `null` — создавать не из чего.
 *
 * Любой статус кода, кроме аннулированного, годится (владелец, 01.01.2027): заказа по нему нет, а второй не
 * даст создать уникальность `wbCode`. До этого код, открытый на сайте (RESERVED), молча терял пасс — ESVPTWB.
 */
export async function chatOrderSource(db: ChatGamepassDb, wbCode: string): Promise<ChatOrderSource | null> {
  if (!db.wbMarketplaceOrder || !db.$transaction) return null;
  const mp = await db.wbMarketplaceOrder.findFirst({
    where: { wbCode: { code: wbCode }, isTest: false },
    orderBy: { firstSeenAt: "desc" },
    select: {
      id: true, wbOrderId: true, cancelledAt: true, claimOpenedAt: true,
      denominationSnapshot: true, finalPriceKopecks: true, priceKopecks: true, wbCodeId: true,
      wbCode: { select: { userId: true, status: true, isUsed: true, robloxNick: true, user: { select: { tgId: true, vkId: true, robloxUsername: true } } } },
    },
  }).catch(() => null);
  if (!mp?.wbCodeId || !mp.denominationSnapshot) return null;
  const source = (stop: ChatOrderStop | null): ChatOrderSource =>
    ({ mp, wbCodeId: mp.wbCodeId as string, denomination: mp.denominationSnapshot as number, stop });
  if (mp.cancelledAt) return source("cancelled");
  if (mp.claimOpenedAt) return source("claim");
  if (isRevokedCode(mp.wbCode)) return source("revoked");
  const hold = await db.orderHold
    .findUnique({ where: { wbCode }, select: { releasedAt: true } })
    .catch(() => null);
  return source(hold && !hold.releasedAt ? "held" : null);
}

/** Заказ «К выкупу» из проверенных пассов. `null` — заказ по коду уже появился (гонка) или база не ответила. */
export async function createChatOrder(
  db: ChatGamepassDb,
  input: { source: ChatOrderSource; wbCode: string; passes: SplitPart[]; nick: string; what: string },
): Promise<ChatOrderRow | null> {
  const { source: { mp, wbCodeId, denomination }, wbCode, passes, nick } = input;
  const gamepassUrl = passUrl(passes[0].gamepassId);
  const created = await createDbsBuyoutOrder(db, {
    activationCode: wbCode,
    wbCodeId,
    wbCodeUserId: mp.wbCode?.userId ?? null,
    denomination,
    saleAmountKopecks: mp.finalPriceKopecks ?? mp.priceKopecks ?? null,
    gamepassId: passes[0].gamepassId,
    gamepassUrl,
    parts: passes,
    nick,
    adminNote: `[DBS CHAT ${new Date().toISOString().slice(0, 10)}] заказ WB #${mp.wbOrderId}: покупатель прислал ${input.what} в чат WB, заказ создан автоматически`,
  }).catch((err: unknown) => {
    // Уникальность `wbCode` — защёлка от гонки двух сообщений подряд.
    console.warn("[wb-chat-gamepass] заказ из чата не создан:", err instanceof Error ? err.message : err);
    return null;
  });
  if (!created) return null;
  return {
    id: created.id, amount: created.amount, status: created.status, platform: created.platform, orderSource: created.orderSource,
    wbCode: created.wbCode, robloxUsername: nick, gamepassUrl, userId: created.userId, createdAt: created.createdAt, heldAt: null,
  };
}

/**
 * Заказа по коду нет — создать его из пасса, присланного в чат WB.
 *
 * Те же проверки, что у кнопки в консоли DBS, но без «создать принудительно»:
 * всё сомнительное уходит оператору с причиной. Номинал больше 1500 — набором:
 * части копим по коду, а заказ создаём, когда сумма сошлась.
 */
async function createOrderFromChat(
  db: ChatGamepassDb,
  input: AttachInput,
  ids: string[],
): Promise<ChatGamepassOutcome> {
  const gamepassId = ids[0];
  const source = await chatOrderSource(db, input.wbCode);
  // Отменён или покупатель просит деньги назад — заказ не открываем.
  if (!source || source.stop === "cancelled" || source.stop === "claim") return { kind: "skipped" };
  const { denomination } = source;
  const reject = (reason: string): ChatGamepassOutcome => {
    notifyDbsChatGamepassRejected(input.ref, { gamepassId, reason, prices: passPricesFor(denomination) });
    return { kind: "rejected", gamepassId, reason };
  };
  if (source.stop === "revoked") return reject("код аннулирован: деньги за заказ вернулись покупателю");
  if (source.stop === "held") return reject("код заморожен — заказ не создан, решает оператор");

  /** Заказ из проверенных пассов: запись, аудит, карточка выкупа. `null` — заказ уже появился (гонка). */
  const create = async (passes: SplitPart[], nick: string): Promise<{ gamepassUrl: string } | null> => {
    const row = await createChatOrder(db, { source, wbCode: input.wbCode, passes, nick, what: passes.length > 1 ? "набор пассов" : "пасс" });
    if (!row) return null;
    const gamepassUrl = passUrl(passes[0].gamepassId);
    for (const pass of passes) {
      void auditGamepassSubmitted(db as unknown as OrderAuditClient, {
        gamepassId: pass.gamepassId, via: "wb-chat", orderId: row.id, wbCode: input.wbCode, creatorName: nick, price: pass.price,
      });
    }
    await sendBuyoutCard(db, row, gamepassUrl, nick).catch((err: unknown) => {
      console.warn("[wb-chat-gamepass] карточка выкупа не ушла:", err instanceof Error ? err.message : err);
    });
    return { gamepassUrl };
  };

  if (needsSplit(denomination)) {
    const draft: ChatOrderRow = {
      id: draftOrderId(input.wbCode), amount: denomination, status: "AWAITING_GAMEPASS", platform: "TG", orderSource: "WB_DBS",
      wbCode: input.wbCode, robloxUsername: null, gamepassUrl: null, userId: "", createdAt: new Date(), heldAt: null,
    };
    return collectFromChat(db, input, draft, ids, async (parts, nick) => {
      const done = await create(parts, nick);
      if (done) await dropSplitParts(db, draft);
      return done;
    });
  }

  const details = await getGamepassDetails(gamepassId).catch(() => null);
  if (!details) return { kind: "skipped" };
  if (details.validationSkipped) return { kind: "skipped" };
  const verdict = checkChatPass(details, denomination);
  if (!verdict.ok) return reject(verdict.reason);

  const busy = await db.wbOrder
    .count({ where: { gamepassId, status: { in: LIVE_ORDER_STATUSES } } })
    .catch(() => 0);
  if (busy > 0) return reject("на этот пасс уже есть живой заказ — заказ не создан");

  const nick = verdict.creator;
  if (!await create([{ gamepassId, amount: denomination, price: details.price, creator: nick }], nick)) return { kind: "skipped" };
  notifyDbsChatGamepassAttached(input.ref, { wbCode: input.wbCode, gamepassId, nick, price: details.price, amount: denomination, created: true });
  await confirmToBuyer(db, input.wbCode, denomination, nick);
  return { kind: "attached", gamepassId, price: details.price, nick, wbCode: input.wbCode };
}

/**
 * Ответ покупателю в чат WB: пасс принят. Без него человек, приславший пасс,
 * не знает, дошло ли (PXGLH7F написал «??» и ждал сутки). Не ушло — не беда:
 * оператор видит заказ и уведомление.
 */
async function confirmToBuyer(db: ChatGamepassDb, wbCode: string, amount: number, nick: string): Promise<void> {
  const text = wbChatSafeText(
    `Геймпасс принят, спасибо! ${amount} R$ поставлены в очередь на зачисление на аккаунт ${nick}. `
    + "Как только робуксы будут отправлены, напишем сюда же.",
  );
  await notifyBuyerViaWbChat(db as never, wbCode, text, { skipIfClaimOpen: true }).catch(() => undefined);
}

/** Обычная карточка выкупа — та же, что у заказа из бота или с сайта. */
async function sendBuyoutCard(
  db: ChatGamepassDb,
  order: ChatOrderRow,
  gamepassUrl: string,
  creatorName: string,
  via: true | "support" = true,
): Promise<void> {
  const [user, previousOrderCount] = await Promise.all([
    db.user.findUnique({
      where: { id: order.userId },
      select: { tgId: true, vkId: true, name: true, username: true },
    }).catch(() => null),
    countPreviousOrders(db as never, { userId: order.userId, excludeOrderId: order.id }),
  ]);

  const safeName = (user?.name ?? "Покупатель")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const userDisplay = user?.username
    ? `@${user.username}`
    : user?.vkId
      ? vkDialogLink(user.vkId, safeName)
      : user?.tgId
        ? `<a href="tg://user?id=${user.tgId}">${safeName}</a>`
        : safeName;

  await deliverOrderCard(db as never, {
    id: order.id,
    amount: order.amount,
    gamepassUrl,
    platform: order.platform === "VK" ? "VK" : "TG",
    orderSource: order.orderSource,
    wbCode: order.wbCode,
    userDisplay,
    createdAt: order.createdAt,
    previousOrderCount,
    creatorName,
    viaChat: via,
  });
}

/* ── Пасс, присланный в поддержку @RobloxBank_PA (17.11.2026) ───────────────
   Владелец: «нужно сделать автоматическую привязку id gamepass, если её в
   саппорт кинут, чтобы вручную не привязывать». Правила те же, что для чата
   WB (проверка у Roblox, цена ±2, ник = владелец пасса, заморозка), но заказ
   выбирается из заказов САМОГО ОТПРАВИТЕЛЯ (свои + подключённые), ждущих пасс.
   Несколько таких заказов — решает цена пасса; не решает — к оператору.
   ───────────────────────────────────────────────────────────────────────── */

export type SupportPassOutcome =
  | { kind: "skipped"; why: "no_orders" | "not_a_pass" | "roblox_down" | "ambiguous" | "race" }
  | { kind: "attached"; order: ChatOrderRow; gamepassId: string; price: number; nick: string; parts?: SplitPart[] }
  /** Часть набора принята, заказ ещё не собран (27.11.2026). */
  | { kind: "partial"; order: ChatOrderRow; gamepassId: string; price: number; nick: string; parts: SplitPart[]; remaining: number; need: number[] }
  /** `toBuyer` — причину можно сказать покупателю (цена, не в продаже); иначе только оператору. */
  | {
      kind: "rejected"; order: ChatOrderRow; gamepassId: string; reason: string; toBuyer: boolean;
      /** Цены пассов, которых заказ ждёт сейчас: одна или несколько (набор). */
      prices: number[];
      /** Готовый текст покупателю вместо стандартного «нужен пасс за N R$» (заказ требует набора). */
      buyerText?: string;
    };

export async function attachGamepassFromSupport(
  db: ChatGamepassDb & { wbOrder: ChatGamepassDb["wbOrder"] & { findMany: (args: Args) => Promise<ChatOrderRow[]> } },
  input: { orderIds: string[]; gamepassId: string },
): Promise<SupportPassOutcome> {
  if (!input.orderIds.length) return { kind: "skipped", why: "no_orders" };
  const rows = await db.wbOrder.findMany({
    where: { id: { in: input.orderIds }, status: "AWAITING_GAMEPASS", heldAt: null, isTest: false },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, amount: true, status: true, platform: true, orderSource: true,
      wbCode: true, robloxUsername: true, gamepassUrl: true, userId: true,
      createdAt: true, heldAt: true,
    },
  }).catch(() => [] as ChatOrderRow[]);
  const open: ChatOrderRow[] = [];
  for (const o of rows) {
    const hold = await db.orderHold.findUnique({ where: { wbCode: o.wbCode }, select: { releasedAt: true } }).catch(() => null);
    if (!hold || hold.releasedAt) open.push(o);
  }
  if (!open.length) return { kind: "skipped", why: "no_orders" };

  const details = await getGamepassDetails(input.gamepassId).catch(() => null);
  if (!details) return { kind: "skipped", why: "not_a_pass" };
  if (details.validationSkipped) return { kind: "skipped", why: "roblox_down" };

  // Какой заказ: тот, чьей цене пасс соответствует. Один заказ — он и есть.
  // Иначе — единственный заказ под набор, к которому пасс годится частью.
  const isFullPrice = (o: ChatOrderRow) => isPassPrice(details.price, o.amount);
  const fits = open.filter((o) => !needsSplit(o.amount) && isFullPrice(o));
  if (fits.length > 1) return { kind: "skipped", why: "ambiguous" };
  const splitFits = open.filter((o) => partAmountForPrice(details.price, o.amount) !== null);
  // Пасс на весь заказ больше 1500: не примем, но понятно, о каком заказе речь.
  const tooBig = open.filter((o) => needsSplit(o.amount) && isFullPrice(o));
  const order = fits[0] ?? (open.length === 1 ? open[0] : splitFits.length === 1 ? splitFits[0] : tooBig.length === 1 ? tooBig[0] : null);
  if (!order) {
    return {
      kind: "rejected", order: open[0], gamepassId: input.gamepassId, toBuyer: true,
      reason: `цена ${details.price} R$ не подходит ни к одному заказу (нужно ${open.map((o) => passPricesFor(o.amount).join(" + ")).join(" или ")} R$)`,
      prices: passPricesFor(open[0].amount),
    };
  }

  const prices = passPricesFor(order.amount);
  // Больше 1500 — только набор. Дешевле заказа, но годится частью, или набор уже начат — тоже копим набор.
  if (needsSplit(order.amount)) return collectSplitPart(db, order, input.gamepassId, details);
  if (!isFullPrice(order) && details.isActive && partAmountForPrice(details.price, order.amount) !== null) {
    return collectSplitPart(db, order, input.gamepassId, details);
  }
  if ((await loadSplitParts(db, order)).length > 0) return collectSplitPart(db, order, input.gamepassId, details);
  const verdict = checkChatPass(details, order.amount);
  if (!verdict.ok) {
    return { kind: "rejected", order, gamepassId: input.gamepassId, reason: verdict.reason, prices, toBuyer: verdict.reason !== "Roblox не отдал владельца пасса" };
  }
  const creator = verdict.creator;
  if (order.robloxUsername && order.robloxUsername.toLowerCase() !== creator.toLowerCase()) {
    return {
      kind: "rejected", order, gamepassId: input.gamepassId, prices, toBuyer: false,
      reason: `пасс принадлежит ${creator}, а в заказе ник ${order.robloxUsername}`,
    };
  }
  const busy = await db.wbOrder.count({ where: { gamepassId: input.gamepassId, status: { in: LIVE_ORDER_STATUSES }, id: { not: order.id } } }).catch(() => 0);
  if (busy > 0) {
    return { kind: "rejected", order, gamepassId: input.gamepassId, prices, toBuyer: false, reason: "этот пасс уже стоит в другом живом заказе" };
  }

  const gamepassUrl = `https://www.roblox.com/game-pass/${input.gamepassId}`;
  const updated = await moveOrder(db as unknown as OrderMoveDb, {
    orderId: order.id, from: "AWAITING_GAMEPASS", to: "PENDING", actor: "bot:wb-chat",
    reason: "пасс прислан в чат WB",
    data: { gamepassUrl, gamepassId: input.gamepassId, robloxUsername: creator, pendingAt: new Date(), rejectionReason: null },
  }).catch(() => ({ count: 0 }));
  if (updated.count !== 1) return { kind: "skipped", why: "race" };

  await db.wbCode.updateMany({
    where: { code: exactCode(order.wbCode), isUsed: false },
    data: { isUsed: true, usedAt: new Date(), status: "CLAIMED" },
  }).catch(() => {});
  void auditGamepassSubmitted(db as unknown as OrderAuditClient, {
    gamepassId: input.gamepassId, via: "pa-support", orderId: order.id, wbCode: order.wbCode,
    creatorName: creator, price: details.price,
  });
  await sendBuyoutCard(db, order, gamepassUrl, creator, "support").catch((err: unknown) => {
    console.warn("[pa-gamepass] карточка выкупа не ушла:", err instanceof Error ? err.message : err);
  });
  return { kind: "attached", order: { ...order, robloxUsername: creator, gamepassUrl }, gamepassId: input.gamepassId, price: details.price, nick: creator };
}


/* ── Набор из нескольких пассов, присланных по одному (27.11.2026) ──────────
   Владелец: «надо обучить воркера принимать несколько, считать их сумму,
   ориентироваться в них». Заказ закрывается набором, если покупатель прислал
   пассы дешевле заказа (2 × 1000 на 2000). Заказ больше 1500 R$ закрывается
   ТОЛЬКО набором (27.12.2026). Покупатель шлёт пассы по одному — каждый
   проверяем, номинал части выводим из цены, копим в
   `WbSyncCursor(split-collect:<orderId>)`; сумма сошлась — заказ уходит в
   выкуп со строками `WbOrderGamepass`. Заказа ещё нет (код не открыли, пассы
   пришли в чат WB) — копим по коду: `split-collect:code:<код>`.
   ───────────────────────────────────────────────────────────────────────── */

export type SplitPart = { gamepassId: string; amount: number; price: number; creator: string };

/** Номинал части по цене пасса (±2 R$) или null, если такая часть заказу не годится. */
export function partAmountForPrice(price: number, orderAmount: number): number | null {
  // Цена = сумма заказа — это забытые 30 % комиссии, а не часть набора:
  // покупателю нужна подсказка про цену, а не «осталось 300».
  if (Math.abs(price - orderAmount) <= PASS_PRICE_TOLERANCE) return null;
  // Из чата видна одна цена, без аккаунта. Частью считаем только круглый
  // номинал (кратный 100: 500, 1000, 1500) — иначе любая опечатка в цене
  // начинала бы набор. В допуск ±2 R$ попадает несколько номиналов
  // (2143 → 1499…1501), круглый среди них один.
  for (let a = orderAmount - 1; a > 0; a--) {
    if (a % 100 !== 0) continue;
    if (isPassPrice(price, a) && isAllowedPartAmount(a, orderAmount)) return a;
  }
  return null;
}

/** Чего не хватает: остаток и пассы (в робуксах на руки), которыми его закрыть, — не крупнее 1500 каждый. */
export function splitRemaining(orderAmount: number, parts: SplitPart[]): { remaining: number; need: number[] } {
  const remaining = orderAmount - parts.reduce((s, p) => s + p.amount, 0);
  return { remaining, need: remaining > 0 ? idealTargetsFor(remaining) : [] };
}

/** Текст покупателю: что принято, сколько осталось, какой пасс прислать. */
export function splitProgressText(orderAmount: number, parts: SplitPart[]): string {
  const { remaining, need } = splitRemaining(orderAmount, parts);
  const got = orderAmount - remaining;
  const sum = parts.length > 1 ? `${parts.map((p) => p.amount).join(" + ")} = ${got}` : `${got}`;
  const head = `Геймпасс принят ✅ Собрано ${sum} из ${orderAmount} R$.`;
  if (remaining <= 0) return head;
  return `${head}\nОсталось ${remaining} R$ — пришлите ${passesText(need.map(expectedGamepassPrice))} (ссылку или ID).`;
}

/** Ключ набора по коду, пока заказа ещё нет. */
const draftOrderId = (wbCode: string) => `code:${wbCode}`;
const splitStream = (orderId: string) => `split-collect:${orderId}`;

/** Собранный набор больше не копим: под заказом и под кодом. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dropSplitParts = (db: any, order: { id: string; wbCode: string }): Promise<unknown> =>
  db.wbSyncCursor.deleteMany({ where: { stream: { in: [splitStream(order.id), splitStream(draftOrderId(order.wbCode))] } } }).catch(() => undefined);

type CommitSet = (parts: SplitPart[], creator: string) => Promise<{ gamepassUrl: string } | null>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function collectSplitPart(db: any, order: ChatOrderRow, gamepassId: string, details: PassDetails, via: true | "support" = "support", commit?: CommitSet): Promise<SupportPassOutcome> {
  const stream = splitStream(order.id);
  const parts = await loadSplitParts(db, order);
  const { remaining, need } = splitRemaining(order.amount, parts);
  const needPrices = need.map(expectedGamepassPrice);
  const reject = (reason: string, toBuyer = true, buyerText?: string): SupportPassOutcome =>
    ({ kind: "rejected", order, gamepassId, reason, prices: needPrices, toBuyer, ...(buyerText ? { buyerText } : {}) });

  if (parts.some((p) => p.gamepassId === gamepassId)) {
    return reject("этот пасс уже принят в набор", true, splitProgressText(order.amount, parts).replace("Геймпасс принят ✅", "Этот геймпасс уже приняли."));
  }
  if (parts.length >= maxPartsFor(order.amount)) return reject(`в наборе уже ${parts.length} пасса — дальше вручную`, false);
  if (!details.isActive) return reject(details.isGamePrivate ? "Roblox не подтвердил продажу пасса" : "пасс не выставлен на продажу");
  const creator = details.creatorName?.trim();
  if (!creator) return reject("Roblox не отдал владельца пасса", false);
  const amount = partAmountForPrice(details.price, order.amount);
  if (amount === null || amount > remaining || (remaining - amount > 0 && remaining - amount < MIN_AUTO_PART_ROBUX)) {
    return reject(`цена ${details.price} R$ не подходит к набору (осталось ${remaining} R$)`, true,
      parts.length
        ? `Проверили геймпасс: цена ${details.price} R$ не подходит. ${splitProgressText(order.amount, parts).replace(/^Геймпасс принят ✅ /, "")}`
        : needsSplit(order.amount)
          ? splitStepsText({ orderAmount: order.amount, price: details.price, html: false })
          : `Проверили геймпасс: цена ${details.price} R$ не подходит — нужен геймпасс за ${expectedGamepassPrice(order.amount)} R$ (придёт ${order.amount} R$). Можно и несколько дешевле, если в сумме выходит ${order.amount} R$.`);
  }
  const owner = order.robloxUsername ?? parts[0]?.creator ?? null;
  if (owner && owner.toLowerCase() !== creator.toLowerCase()) {
    return reject(`пасс принадлежит ${creator}, а в заказе ник ${owner}`, false);
  }
  const busy = await db.wbOrder.count({ where: { gamepassId, status: { in: LIVE_ORDER_STATUSES }, id: { not: order.id } } }).catch(() => 0);
  if (busy > 0) return reject("этот пасс уже стоит в другом живом заказе", false);

  const next = [...parts, { gamepassId, amount, price: details.price, creator }];
  const left = splitRemaining(order.amount, next);
  if (left.remaining > 0) {
    await db.wbSyncCursor.upsert({ where: { stream }, create: { stream, metadata: { parts: next } }, update: { metadata: { parts: next } } });
    return { kind: "partial", order, gamepassId, price: details.price, nick: creator, parts: next, ...left };
  }

  const done = await (commit ? commit(next, creator) : commitSplitSet(db, order, next, creator, via));
  if (!done) return { kind: "skipped", why: "race" };
  return { kind: "attached", order: { ...order, robloxUsername: creator, gamepassUrl: done.gamepassUrl }, gamepassId, price: details.price, nick: creator, parts: next };
}

/**
 * Набор собран: заказ в выкуп, части — строками WbOrderGamepass (как ручной
 * набор в консоли). Общий финал для чата, поддержки и автоподхвата
 * (`gp-autopickup.ts`). `null` — заказ уже ушёл из «ждём пасс» (гонка).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function commitSplitSet(db: any, order: ChatOrderRow, next: SplitPart[], creator: string, via: true | "support" | "autopickup"): Promise<{ gamepassUrl: string } | null> {
  const gamepassUrl = passUrl(next[0].gamepassId);
  const done = await putPassesOnOrder(db, {
    order: { ...order, status: "AWAITING_GAMEPASS" }, passes: next,
    actor: via === "autopickup" ? "bot:autopickup" : "bot:wb-chat", reason: `набор из ${next.length} пассов собран`,
    data: { robloxUsername: creator },
    also: (tx) => tx.wbSyncCursor.deleteMany({ where: { stream: { in: [splitStream(order.id), splitStream(draftOrderId(order.wbCode))] } } }),
  }).catch((e: unknown) => { console.warn("[split-collect]", e instanceof Error ? e.message : e); return false; });
  if (!done) return null;
  await db.wbCode.updateMany({
    where: { code: exactCode(order.wbCode), isUsed: false },
    data: { isUsed: true, usedAt: new Date(), status: "CLAIMED" },
  }).catch(() => {});
  for (const p of next) {
    void auditGamepassSubmitted(db as OrderAuditClient, { gamepassId: p.gamepassId, via: via === true ? "wb-chat" : via === "autopickup" ? "gp-autopickup" : "pa-support", orderId: order.id, wbCode: order.wbCode, creatorName: creator, price: p.price });
  }
  await sendBuyoutCard(db, order, gamepassUrl, creator, via === "autopickup" ? "support" : via).catch((err: unknown) => {
    console.warn("[split-collect] карточка выкупа не ушла:", err instanceof Error ? err.message : err);
  });
  return { gamepassUrl };
}

/** Набор из уже выставленных пассов: живая проверка каждой части у Roblox. */
async function liveSetParts(passes: readonly ClosingPass[], nick: string): Promise<SplitPart[] | null> {
  const out: SplitPart[] = [];
  for (const pass of passes) {
    const d = await getGamepassDetails(pass.gamepassId).catch(() => null);
    if (!d || d.validationSkipped || !d.isActive) return null;
    if (netFromPrice(Number(d.price)) !== pass.amount && !isPassPrice(Number(d.price), pass.amount)) return null;
    const creator = d.creatorName?.trim();
    if (!creator || creator.toLowerCase() !== nick.toLowerCase()) return null;
    out.push({ gamepassId: pass.gamepassId, amount: pass.amount, price: Number(d.price), creator });
  }
  return out;
}

/**
 * Поставить в заказ то, что нашли на аккаунте сами (`closingPasses`): один пасс —
 * обычным путём, набор — целиком и только если каждая часть у Roblox жива и
 * принадлежит этому нику. `null` — не вышло, заказ не тронут.
 */
export async function attachClosingPasses(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any, order: ChatOrderRow, passes: readonly ClosingPass[], nick: string,
): Promise<{ nick: string; prices: number[] } | null> {
  if (passes.length === 1) {
    const r = await attachGamepassFromSupport(db, { orderIds: [order.id], gamepassId: passes[0].gamepassId });
    return r.kind === "attached" ? { nick: r.nick, prices: [r.price] } : null;
  }
  const parts = await liveSetParts(passes, nick);
  if (!parts?.length || !await commitSplitSet(db, order, parts, parts[0].creator, "autopickup")) return null;
  return { nick: parts[0].creator, prices: parts.map((part) => part.price) };
}

/** Уже принятые части набора по заказу; начали до активации кода — те, что лежат под кодом. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadSplitParts(db: any, order: { id: string; wbCode: string }): Promise<SplitPart[]> {
  for (const id of new Set([order.id, draftOrderId(order.wbCode)])) {
    const row = await db.wbSyncCursor?.findUnique({ where: { stream: splitStream(id) } }).catch(() => null);
    const parts = (row?.metadata as { parts?: SplitPart[] } | null)?.parts;
    if (parts?.length) return parts;
  }
  return [];
}

/**
 * Итог разбора нескольких пассов для покупателя: отказы по каждому, затем
 * состояние набора. `null` — сказать нечего (ни один id не оказался пассом).
 */
export function splitBatchText(orderAmount: number, parts: SplitPart[], outcomes: SupportPassOutcome[]): string | null {
  const done = outcomes.find((o) => o.kind === "attached" && o.parts);
  if (done && done.kind === "attached" && done.parts) {
    return `Все геймпассы приняты ✅ ${done.parts.map((p) => p.amount).join(" + ")} = ${orderAmount} R$. `
      + `Поставили в очередь на зачисление на аккаунт ${done.nick}. Как только робуксы будут отправлены, напишем сюда же.`;
  }
  const rejects = outcomes.filter((o): o is Extract<SupportPassOutcome, { kind: "rejected" }> => o.kind === "rejected" && o.toBuyer);
  const accepted = outcomes.some((o) => o.kind === "partial");
  if (!rejects.length && !accepted) return null;
  // Один пасс и готовый ответ про него (крупнее 1500 — как разбить) — им и отвечаем.
  if (!accepted && rejects.length === 1 && rejects[0].buyerText) return rejects[0].buyerText;
  const lines = rejects.map((r) => `Геймпасс ${r.gamepassId}: ${r.reason}.`);
  const progress = parts.length
    ? splitProgressText(orderAmount, parts).replace(/^Геймпасс принят ✅ /, accepted ? "Принято ✅ " : "")
    : needsSplit(orderAmount)
      ? `${needText(passPricesFor(orderAmount))} (вместе придёт ${orderAmount} R$). Пришлите ссылки или ID, можно по одному.`
      : `Нужен геймпасс за ${expectedGamepassPrice(orderAmount)} R$ (придёт ${orderAmount} R$) — или несколько дешевле, если в сумме выходит ${orderAmount} R$. Пришлите ссылку или ID.`;
  return [...lines, progress].join("\n");
}

/** Чат WB: пассы частями набора — копим, покупателю один ответ. */
async function collectFromChat(db: ChatGamepassDb, input: AttachInput, order: ChatOrderRow, ids: string[], commit?: CommitSet): Promise<ChatGamepassOutcome> {
  const outcomes: SupportPassOutcome[] = [];
  for (const id of ids) {
    const details = await getGamepassDetails(id).catch(() => null);
    if (!details || details.validationSkipped) continue;
    const r = await collectSplitPart(db, order, id, details, true, commit);
    outcomes.push(r);
    if (r.kind === "rejected") notifyDbsChatGamepassRejected(input.ref, { gamepassId: id, reason: r.reason, prices: r.prices });
    if (r.kind === "attached") break;
  }
  if (!outcomes.length) return { kind: "skipped" };
  const parts = await loadSplitParts(db, order);
  const text = splitBatchText(order.amount, parts, outcomes);
  if (text) await notifyBuyerViaWbChat(db as never, order.wbCode, wbChatSafeText(text), { skipIfClaimOpen: true }).catch(() => undefined);
  const done = outcomes.find((o) => o.kind === "attached");
  if (done && done.kind === "attached") {
    notifyDbsChatGamepassAttached(input.ref, { wbCode: order.wbCode, gamepassId: (done.parts ?? []).map((p) => p.gamepassId).join(" + "), nick: done.nick, price: done.price, amount: order.amount, ...(commit ? { created: true } : {}) });
    return { kind: "attached", gamepassId: done.gamepassId, price: done.price, nick: done.nick, wbCode: order.wbCode };
  }
  const last = outcomes[outcomes.length - 1];
  return last.kind === "rejected" ? { kind: "rejected", gamepassId: last.gamepassId, reason: last.reason } : { kind: "skipped" };
}
