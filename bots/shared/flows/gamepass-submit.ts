/* ─────────────────────────────────────────────────────────────────────────────
   Приём геймпасса по заказу WB — один сценарий на TG и ВК (волна 2, 14.12.2026).

   Было две копии по ~500 строк (`processGamepassSubmission` в TG и
   `handleGamepassLink` в ВК, 49 % общего текста), и они расходились:
   • ВК слал «⚠️ РУЧНАЯ ПРОВЕРКА» по ADMIN_IDS и TG_CHAT_ID мимо маршрутизации
     админов (`adminTargets`), TG — в тему «Сделать»;
   • ВК называл цену ВСЕГО заказа, когда Roblox недоступен, даже если пасс —
     часть набора;
   • про выполненный заказ ВК писал «уже создан и сейчас обрабатывается»
     (в TG это починили в CXH5GAP).

   Здесь — проверка пасса, одна транзакция «код → заказ → части», журнал
   перехода, ник и аудит. Ответы — экраны `gamepass-answers.ts`: TG рисует HTML
   и кнопки, ВК — тот же текст без тегов. Каналу остаются пузырь «⏳ Проверяем…»,
   реакции и то, что после приёма: подписки и карточка админам.

   Больше 1500 на руки одним пассом не принимаем (27.12.2026,
   `docs/decisions/2026-12-27-no-pass-over-1500.md`). Пассы набора присылают по
   одному: бот помнит присланные (`OwnedPass.sent`), и последний закрывает заказ
   без лишнего «подтвердите».
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient, User, WbOrder } from "@prisma/client";
import { sendAdminNotice } from "../admin-notice";
import { ROBLOX_NICK_RE } from "../admin";
import { acceptDirectSelection } from "../direct-plan";
import { passNotSoldDetail } from "../gamepass-acceptance";
import { gamepassAutocreateEnabled } from "../gamepass-autocreate-flag";
import {
  PASS_PRICE_TOLERANCE, expectedGamepassPrice, isAllowedPartAmount, needsSplit, needsSplitMessage, partAmountOf, passPricesFor, planFromOwned, sentSet,
  type OwnedPass, type PlanPart,
} from "../gamepass-plan";
import { guideUrlFor, planIsReady } from "../gamepass-quest";
import { clearGamepassFails, reportGamepassFail, type GamepassFailReason } from "../gamepass-stuck-notice";
import { isOrderHeld } from "../held-order-notice";
import { noteProbableNick } from "../nick";
import { escapeHtml } from "../notify";
import { orderRef, passRef } from "../notify-format";
import { orNullAfter } from "../or-null-after";
import { auditGamepassSubmitted, type OrderAuditClient } from "../order-audit";
import { recordOrderMove, type OrderMoveDb } from "../order-status";
import { sentPassesOf, type StoredQuestPlan } from "../quest-steps";
import { getGamepassDetails, getGamepassProductInfo } from "../roblox";
import { resolveWbOrderSource } from "../wb-order-source";
import type { BuyerStepClient } from "../buyer-step";
import {
  commitResultScreen, gamepassAcceptedScreen, notForSaleScreen, offlineAcceptedScreen, offlineRetryScreen, passNotFoundScreen, splitScreen, wrongPriceScreen,
} from "./gamepass-answers";
import { FLOW, urlButton, type FlowPlatform, type FlowScreen, type FlowVia } from "./screen";
import { exactCode } from "../search-keys";
import { nf } from "../screen-look";

export const passLink = (passId: string | number) => `https://www.roblox.com/game-pass/${passId}`;

// ── Транзакция: код → заказ → части ──────────────────────────────────────────

export type CommitResult =
  | { kind: "accepted"; order: WbOrder; replacedUrl: string | null }
  | { kind: "duplicate"; order: WbOrder }
  | { kind: "claimed" }
  | { kind: "changed" }
  | { kind: "bad_split"; message: string }
  | { kind: "exists"; completed: boolean }
  | { kind: "error"; error: unknown };

export interface CommitInput {
  platform: FlowPlatform;
  userId: string;
  wbCode: string;
  denomination: number;
  passId: string;
  parts: PlanPart[] | null;
  /** Владелец пасса по Roblox (проверка прошла) — ник заказа и покупателя. */
  creator: string | null;
  price: number | null;
}

type TxError = Error & { isClaimed?: boolean; changed?: boolean; badSplit?: boolean; code?: string };

/**
 * Одна транзакция: занять код (кроме прямых `DIR-`), завести или перевести
 * заказ в «К выкупу», переписать набор частей. Упало — откатывается всё,
 * код остаётся свободным. Тот же пасс на заказе в очереди — повтор без
 * изменений (двойные карточки J2XVS0); другой пасс — замена с меткой 🔁.
 */
export async function commitGamepassOrder(db: PrismaClient, input: CommitInput): Promise<CommitResult> {
  const { userId, denomination, parts, creator } = input;
  const wbCode = exactCode(input.wbCode); // в заказ и в поиск — один и тот же вид
  const cleanLink = passLink(input.passId);
  const tag = `[${input.platform}]`;
  // Последний рубеж: сценарий такого не пришлёт, но правило держит и сама запись.
  if (parts ? parts.some((part) => !isAllowedPartAmount(part.amount, denomination)) : needsSplit(denomination)) {
    return { kind: "bad_split", message: needsSplitMessage(denomination) };
  }
  try {
    const tx = await db.$transaction(async (t) => {
      const changed = () => Object.assign(new Error("Order changed"), { changed: true });
      // У прямого заказа код синтетический (`DIR-…`), строки WbCode нет.
      if (!wbCode.startsWith("DIR-")) {
        const claimed = await t.wbCode.updateMany({
          where: {
            code: wbCode,
            OR: [
              { status: "RESERVED", userId: null },
              { status: "RESERVED", userId },
              { status: "AVAILABLE", userId: null },
              { status: "CLAIMED", isUsed: false, userId }, // предварительная активация
            ],
          },
          data: { userId, isUsed: true, status: "CLAIMED", usedAt: new Date() },
        });
        console.log(`${tag} $transaction: wbCode.updateMany count=${claimed.count} for code=${wbCode}`);
        if (claimed.count === 0) {
          // Код уже за этим покупателем (повтор после сбоя) — можно дальше.
          const existingCode = await t.wbCode.findFirst({ where: { code: wbCode } });
          if (existingCode?.status === "REVOKED") throw changed();
          if (!existingCode || existingCode.userId !== userId) {
            throw Object.assign(new Error("Code already claimed"), { isClaimed: true });
          }
          if (!existingCode.isUsed) {
            await t.wbCode.update({ where: { id: existingCode.id, userId, status: existingCode.status }, data: { isUsed: true, usedAt: new Date() } });
          }
        }
      }

      const existingOrder = await t.wbOrder.findUnique({ where: { wbCode } });
      if (!existingOrder && wbCode.startsWith("DIR-")) throw changed();
      if (existingOrder && (existingOrder.amount !== denomination ||
        (existingOrder.userId && existingOrder.userId !== userId) ||
        existingOrder.status === "AWAITING_PAYMENT" || existingOrder.status === "PAYMENT_PENDING" ||
        (existingOrder.isDirectOrder && !existingOrder.paidAt))) throw changed();
      let order: WbOrder;
      let replacedUrl: string | null = null;
      if (existingOrder) {
        // «Ждёт пасс»/«Отклонён» — первый пасс; «К выкупу»/«В работе» — человек
        // передумал до выкупа. Оба раза заказ снова «К выкупу», менеджер
        // перепроверит. Выполненный — единственный тупик.
        if (existingOrder.status === "COMPLETED") {
          throw Object.assign(new Error("Order already exists"), { code: "P2002" });
        }
        const isProcessing = existingOrder.status === "PENDING" || existingOrder.status === "IN_PROGRESS";
        if (isProcessing && existingOrder.gamepassUrl === cleanLink) {
          return { order: existingOrder, duplicate: true as const, replacedUrl: null, prevStatus: null };
        }
        if (isProcessing) replacedUrl = existingOrder.gamepassUrl;
        if (await t.wbOrderGamepass.count({ where: { orderId: existingOrder.id, purchasedAt: { not: null } } })) throw changed();
        order = await t.wbOrder.update({
          where: { id: existingOrder.id, status: existingOrder.status, updatedAt: existingOrder.updatedAt },
          data: {
            gamepassUrl: cleanLink,
            status: "PENDING",
            pendingAt: new Date(),
            rejectionReason: null,
            adminId: null,
            ...(creator ? { robloxUsername: creator } : {}),
          },
        });
      } else {
        order = await t.wbOrder.create({
          data: {
            amount: denomination,
            gamepassUrl: cleanLink,
            status: "PENDING",
            pendingAt: new Date(),
            platform: input.platform,
            userId,
            wbCode,
            orderSource: await resolveWbOrderSource(t as never, wbCode),
            ...(creator ? { robloxUsername: creator } : {}),
          },
        });
      }

      // Бонусный баланс не трогаем — он только для прямых заказов в боте.

      // Набор перезаписывается целиком; сумму частей сверяем ещё раз —
      // разошедшаяся сумма это не те робуксы, за которые заплатили.
      if (parts) {
        const sum = parts.reduce((acc, part) => acc + part.amount, 0);
        if (sum !== denomination) {
          throw Object.assign(new Error(`Разбивка не сходится: ${sum} ≠ ${denomination}`), { badSplit: true });
        }
        await t.wbOrderGamepass.deleteMany({ where: { orderId: order.id, purchasedAt: null } });
        if (await t.wbOrderGamepass.count({ where: { orderId: order.id } })) throw changed();
        await t.wbOrderGamepass.createMany({
          data: parts.map((part, index) => ({
            orderId: order.id,
            gamepassId: part.gamepassId,
            gamepassUrl: passLink(part.gamepassId),
            amount: part.amount,
            position: index,
          })),
        });
      } else if (existingOrder) {
        // Пасс заменили на ОДИН: прежний набор — чужая разбивка для менеджера.
        await t.wbOrderGamepass.deleteMany({ where: { orderId: order.id, purchasedAt: null } });
        if (await t.wbOrderGamepass.count({ where: { orderId: order.id } })) throw changed();
      }

      return { order, duplicate: false as const, replacedUrl, prevStatus: existingOrder?.status ?? null };
    });

    if (tx.duplicate) return { kind: "duplicate", order: tx.order };
    // Журнал перехода (13.12.2026): «Ждёт пасс»/«Отклонён» → «К выкупу» по пассу клиента.
    if (tx.prevStatus) {
      await recordOrderMove(db as unknown as OrderMoveDb, {
        orderId: tx.order.id, from: tx.prevStatus, to: "PENDING", actor: input.platform === "TG" ? "client:tg" : "client:vk",
        reason: tx.replacedUrl ? "клиент заменил геймпасс" : "клиент прислал геймпасс",
      });
    }
    if (creator) {
      await db.user.update({ where: { id: userId }, data: { robloxUsername: creator } }).catch(() => undefined);
    }
    // Аудит: что прислал покупатель и чей это пасс по Roblox. Робуксы уходят
    // создателю пасса — это та запись, которой не хватило в споре по CEALJKV.
    void auditGamepassSubmitted(db as unknown as OrderAuditClient, {
      gamepassId: String(input.passId),
      via: "link",
      wbCode,
      creatorName: creator,
      price: input.price,
    });
    return { kind: "accepted", order: tx.order, replacedUrl: tx.replacedUrl };
  } catch (err: unknown) {
    const e = err as TxError;
    if (e?.changed || e?.code === "P2025") return { kind: "changed" };
    if (e?.isClaimed) return { kind: "claimed" };
    if (e?.badSplit) {
      console.error(`${tag} Разбивка не сошлась:`, e.message);
      return { kind: "bad_split", message: e.message };
    }
    if (e?.code === "P2002") {
      // Синтетический P2002 — только для выполненного заказа; настоящий (гонка
      // create) — редкость. Уточняем, чтобы не врать «обрабатывается» (CXH5GAP).
      const dup = await db.wbOrder.findUnique({ where: { wbCode }, select: { status: true } }).catch(() => null);
      return { kind: "exists", completed: dup?.status === "COMPLETED" };
    }
    console.error(`${tag} Order create error:`, err);
    return { kind: "error", error: err };
  }
}

// ── Сценарий ────────────────────────────────────────────────────────────────

export interface AcceptedInfo {
  order: WbOrder;
  user: User;
  creator: string | null;
  price: number | null;
  isAgeRestricted: boolean;
  replacedUrl: string | null;
  held: string | null;
  parts: PlanPart[] | null;
  cleanLink: string;
}

export interface GamepassSubmitChannel {
  platform: FlowPlatform;
  via: FlowVia;
  /** tgId / vkUserId. */
  id: number;
  /** «⏳ Проверяем геймпасс…»; вернуть показ, который первый раз правит этот пузырь. */
  checking(): Promise<(screen: FlowScreen) => Promise<void>>;
  /** Последний разбор аккаунта: в нём и пассы, присланные раньше ссылкой. */
  quest(): StoredQuestPlan | undefined;
  rememberPlan(plan: StoredQuestPlan): void;
  /** Пасс годится частью: разобрать аккаунт владельца (шаг ника). Сам пасс уже в плане. */
  searchOwner(owner: string): Promise<void>;
  /** Покупатель для ленты «застрял на геймпассе» (HTML Telegram). */
  buyerHtml: string | (() => Promise<string | null>);
  /** Счётчики ошибок пасса в канале (TG). */
  onPassFail?(kind: "not_active" | "price"): void;
  /** Снять шаг заказа: принят, код чужой, заказ уже есть. */
  clearStep(): void;
  /** После приёма: реакция, подписки, карточка админам. */
  afterAccepted(info: AcceptedInfo): Promise<void>;
}

export interface GamepassSubmitInput {
  wbCode: string;
  denomination: number;
  passId: string;
  /** Заказ закрывается набором (2000 = 1500 + 500): цена головного — цена ЕГО части. */
  parts?: PlanPart[];
}

type Show = (screen: FlowScreen) => Promise<void>;
type PassInfo = NonNullable<Awaited<ReturnType<typeof getGamepassDetails>>>;

/** Пасс (или набор) прошёл проверку — что записывать в заказ. */
interface CheckedPass {
  /** Головной пасс: он стоит в ссылке заказа. */
  passId: string;
  parts: PlanPart[] | null;
  /** Владелец по Roblox; `null` — Roblox не отвечал. */
  creator: string | null;
  price: number | null;
}

const guideRow = (wbCode: string) => [urlButton("📖 Инструкция", guideUrlFor(wbCode))];

/** Региональную цену спрашиваем не дольше: с хоста ВК Roblox временами висит. */
const PRODUCT_INFO_TIMEOUT_MS = 8_000;

/**
 * Заказ больше 1500, а набор уже принят или заказ выполнен: просить «создайте
 * ещё один» не о чем. Только для своего заказа — чужой код отсечёт транзакция.
 */
async function settledOrder(db: PrismaClient, ch: GamepassSubmitChannel, input: GamepassSubmitInput): Promise<Exclude<CommitResult, { kind: "accepted" }> | null> {
  const order = await db.wbOrder.findUnique({
    where: { wbCode: exactCode(input.wbCode) },
    include: { splitGamepasses: { select: { gamepassId: true } }, user: { select: { tgId: true, vkId: true } } },
  });
  if (!order || (ch.platform === "TG" ? order.user.tgId : order.user.vkId) !== String(ch.id)) return null;
  if (order.status === "COMPLETED") return { kind: "exists", completed: true };
  const inQueue = order.status === "PENDING" || order.status === "IN_PROGRESS";
  const onOrder = order.gamepassUrl === passLink(input.passId) || order.splitGamepasses.some((part) => part.gamepassId === input.passId);
  return inQueue && onOrder ? { kind: "duplicate", order } : null;
}

/**
 * Пасс закрывает часть заказа (1500 из 2000, 500 из 1000). Складываем его с
 * присланными раньше: сошлось — это готовый набор. Не хватает — запоминаем и
 * смотрим, что ещё выставлено на аккаунте владельца (11.12.2026): план скажет,
 * чего не хватает. `null` — ответ уже показан.
 */
async function collectPart(ch: GamepassSubmitChannel, input: GamepassSubmitInput, info: PassInfo, amount: number, show: Show): Promise<PlanPart[] | null> {
  const { wbCode, denomination, passId } = input;
  const price = Math.round(Number(info.price));
  const owner = (info.creatorName ?? "").trim();
  const covers = `✅ Этот геймпасс закрывает <b>${nf(amount)} R$</b> из ${nf(denomination)}.`;
  if (!ROBLOX_NICK_RE.test(owner)) {
    await show({
      text: `${covers}\n\nПришлите свой <b>ник в Roblox</b> — посмотрим, что ещё выставлено, и скажем, чего не хватает.`,
      rows: [[{ id: FLOW.findGp, label: "🔎 Ввести ник", tone: "positive" }], guideRow(wbCode)],
    });
    return null;
  }
  const pass: OwnedPass = { gamepassId: passId, name: info.name || `Пасс ${price}`, price, isForSale: true, sent: true };
  const sent = [pass, ...sentPassesOf(ch.quest(), input, owner).filter((known) => known.gamepassId !== passId)];
  const parts = sentSet(denomination, sent);
  if (parts) return parts;

  // Запоминаем до поиска: Roblox может не ответить, а второй пасс придёт следующим сообщением.
  ch.rememberPlan({ wbCode, denomination, nick: owner, plan: planFromOwned(denomination, sent), owned: sent, gamesVisibility: null });
  await show({ text: `${covers} Смотрим, что ещё есть на аккаунте <b>${escapeHtml(owner)}</b>…` });
  await ch.searchOwner(owner);
  return null;
}

/**
 * Можно ли предложить «🔑 Сделайте за меня» прямо под ошибкой: ключ включён, и
 * владелец пасса известен. Разбор аккаунта запоминаем — кнопка ключа работает по нему.
 */
function offerKey(ch: GamepassSubmitChannel, input: GamepassSubmitInput, info: PassInfo): boolean {
  const { wbCode, denomination } = input;
  const owner = (info.creatorName ?? "").trim();
  if (!gamepassAutocreateEnabled() || !ROBLOX_NICK_RE.test(owner)) return false;
  const quest = ch.quest();
  const known = quest?.wbCode === wbCode && quest.denomination === denomination && quest.nick.toLowerCase() === owner.toLowerCase();
  if (!known || planIsReady(quest.plan)) {
    ch.rememberPlan({ wbCode, denomination, nick: owner, plan: planFromOwned(denomination, []), owned: [], gamesVisibility: null });
  }
  return true;
}

/** Roblox ответил про пасс: продаётся ли, та ли цена, весь заказ это или часть. `null` — ответ уже показан. */
async function checkPass(db: PrismaClient, ch: GamepassSubmitChannel, input: GamepassSubmitInput, given: PlanPart[] | null, info: PassInfo, show: Show): Promise<CheckedPass | null> {
  const { wbCode, denomination, passId } = input;
  // Больше 1500 на руки — только набор: «цены всего заказа» здесь не бывает.
  const wantsSet = !given && needsSplit(denomination);
  // Набор: цена головного пасса сверяется с номиналом ЕГО части — так же
  // считает и сайт (`/api/wb-code/select-gamepass`).
  const expectedPrice = given ? given[0].price : expectedGamepassPrice(denomination);

  // Ник из Roblox — сразу в заметку заказа, даже если проверка ниже не пройдёт.
  if (info.creatorName) void noteProbableNick({ nick: info.creatorName, source: "gp-validation", wbCode });

  // 17.11.2026: ошибка пасса — строка в ленту заказа, на третьей попытке —
  // «застрял на геймпассе» админам (`gamepass-stuck-notice.ts`).
  const stuckKey = `${ch.platform === "TG" ? "tg" : "vk"}:${ch.id}:${wbCode}`;
  const reportFail = (reason: GamepassFailReason, detail: string) => {
    void reportGamepassFail(db as unknown as BuyerStepClient, {
      via: ch.via, userKey: stuckKey, wbCode, denomination, buyerHtml: ch.buyerHtml, fail: { reason, detail, passId },
    });
  };

  if (!info.isActive) {
    ch.onPassFail?.("not_active");
    // Roblox не ответил, что пасс снят, — только не подтвердил продажу: удалён,
    // не в каталоге или игра закрыта. Закрытая игра выкупу не мешает (11.12.2026).
    const unsure = Boolean(info.isNotInCatalog || info.isGamePrivate);
    reportFail(info.isNotInCatalog ? "pass_not_in_catalog" : info.isGamePrivate ? "pass_private" : "pass_not_for_sale", passNotSoldDetail(info));
    await show(notForSaleScreen({ wbCode, denomination, expected: expectedPrice, wantsSet, unsure }));
    return null;
  }

  if (!wantsSet && Math.abs(info.price - expectedPrice) <= PASS_PRICE_TOLERANCE) {
    clearGamepassFails(stuckKey);
    return { passId, parts: given, creator: info.creatorName ?? null, price: info.price };
  }

  // Цена не «ровно на весь заказ»: либо часть набора, либо её подменил Managed
  // pricing. Его называем, только когда product-info ПОДТВЕРДИЛ (18.10.2026).
  const prodInfo = await orNullAfter(PRODUCT_INFO_TIMEOUT_MS, getGamepassProductInfo(passId));
  const isManaged = prodInfo?.isManagedPricing ?? false;
  const amount = given || isManaged ? null : partAmountOf(Math.round(info.price), denomination);
  if (amount !== null) {
    const parts = await collectPart(ch, input, info, amount, show);
    if (!parts) return null;
    clearGamepassFails(stuckKey);
    return { passId: parts[0].gamepassId, parts, creator: info.creatorName ?? null, price: null };
  }

  ch.onPassFail?.("price");
  const wanted = wantsSet ? passPricesFor(denomination).join(" + ") : expectedPrice;
  reportFail("pass_price", isManaged ? `Managed pricing ${prodInfo?.priceInRobux} вместо ${wanted}` : `цена ${info.price} вместо ${wanted}`);
  if (wantsSet && !isManaged) {
    await show(splitScreen({ wbCode, orderAmount: denomination, byKey: offerKey(ch, input, info) }));
    return null;
  }
  // Managed pricing у части набора: цену человек, скорее всего, поставил верную — её и просим вернуть.
  const basePrice = prodInfo?.userBasePriceInRobux ?? null;
  const needed = !wantsSet ? expectedPrice
    : basePrice !== null && partAmountOf(basePrice, denomination) !== null ? basePrice : passPricesFor(denomination)[0];
  await show(wrongPriceScreen({
    wbCode, expected: needed, actual: info.price, owner: info.creatorName, managed: isManaged, basePrice, part: Boolean(given) || wantsSet,
    byKey: offerKey(ch, input, info),
  }));
  return null;
}

/**
 * Roblox недоступен. Один пасс на весь заказ или разобранный набор — принимаем
 * без проверки, цену сверит менеджер. Заказ больше 1500 одним пассом так не
 * принять: непонятно, часть это или пасс на всю сумму, — просим прислать ещё раз.
 */
async function checkOffline(ch: GamepassSubmitChannel, input: GamepassSubmitInput, given: PlanPart[] | null, show: Show): Promise<CheckedPass | null> {
  const { wbCode, denomination, passId } = input;
  if (!given && needsSplit(denomination)) {
    await show(offlineRetryScreen(wbCode, denomination));
    return null;
  }
  const expectedPrice = given ? given[0].price : expectedGamepassPrice(denomination);
  console.warn(`[${ch.platform}] Roblox API unreachable — accepting passId=${passId} without validation. Admin must verify price manually.`);
  await show(offlineAcceptedScreen(expectedPrice));
  void sendAdminNotice({
    marker: "action",
    zone: "WB",
    title: "пасс принят без проверки цены",
    lines: [
      orderRef({ code: wbCode, denomination }, [ch.platform === "TG" ? "TG" : "ВК"]),
      `${passRef(passId)} · должен стоить <b>${expectedPrice} R$</b> · Roblox не отвечал`,
    ],
  }, { code: wbCode, rows: [[{ text: `📋 ${passId}`, copy_text: { text: passId } }]] });
  return { passId, parts: given, creator: null, price: null };
}

/**
 * Проверка пасса в Roblox → транзакция → ответ. Возвращается на каждой ветке;
 * клиенту — один экран (первый правит пузырь «Проверяем»).
 */
export async function submitGamepass(db: PrismaClient, ch: GamepassSubmitChannel, input: GamepassSubmitInput): Promise<void> {
  const { wbCode, denomination } = input;
  const given = input.parts && input.parts.length > 1 ? input.parts : null;
  const show = await ch.checking();

  if (!given && needsSplit(denomination)) {
    const settled = await settledOrder(db, ch, input);
    if (settled) {
      ch.clearStep();
      await show(commitResultScreen(settled));
      return;
    }
  }

  const info = await getGamepassDetails(input.passId);
  if (!info) {
    // Roblox ответил, но пасса нет — сам человек это не исправит: помощь сразу.
    await show(passNotFoundScreen());
    return;
  }

  const checked = info.validationSkipped
    ? await checkOffline(ch, input, given, show)
    : await checkPass(db, ch, input, given, info, show);
  if (!checked) return;
  const { passId, parts, creator, price } = checked;

  // Набор: выше проверен один пасс. Остальные части — тем же правилом, что у
  // гейта ВБ на сайте: в продаже, цена = номиналу части, все пассы одного
  // владельца (робуксы уходят владельцу КАЖДОГО пасса).
  if (parts) {
    const setCheck = await acceptDirectSelection({ totalAmount: denomination, gamepassId: passId, parts, nick: creator ?? "" });
    if (!setCheck.ok) {
      await show({
        text: `⚠️ ${escapeHtml(setCheck.message)}`,
        rows: [[{ id: FLOW.findGpRetry, label: "🔎 Проверить заново", tone: "positive" }], guideRow(wbCode)],
      });
      return;
    }
  }

  const user = await db.user.findUnique({ where: ch.platform === "TG" ? { tgId: String(ch.id) } : { vkId: String(ch.id) } });
  if (!user) {
    ch.clearStep();
    await show({
      text: "😕 <b>Что-то пошло не так</b>\n\nНапишите нам — разберёмся вместе.",
      support: { label: "💬 Написать нам", reason: "session_err", hurdle: true },
    });
    return;
  }

  const result = await commitGamepassOrder(db, {
    platform: ch.platform, userId: user.id, wbCode, denomination, passId, parts, creator, price,
  });
  if (result.kind !== "accepted") {
    if (result.kind === "changed" || result.kind === "claimed" || result.kind === "exists" || result.kind === "duplicate") ch.clearStep();
    await show(commitResultScreen(result));
    return;
  }
  ch.clearStep();

  // Заказ заморожен: пасс принят, но «просто ждите выкуп» обещать нельзя.
  const held = isOrderHeld(result.order) ? (result.order.heldReason ?? "заморожен") : null;
  await show(gamepassAcceptedScreen({ wbCode, amount: denomination, creator, parts: parts?.length ?? 1, held }));
  await ch.afterAccepted({
    order: result.order,
    user,
    creator,
    price,
    isAgeRestricted: info.isAgeRestricted ?? false,
    replacedUrl: result.replacedUrl,
    held,
    parts,
    cleanLink: passLink(passId),
  });
}
