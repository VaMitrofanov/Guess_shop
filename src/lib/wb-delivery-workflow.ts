import "server-only";

import crypto from "node:crypto";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type {
  WbDeliveryActionResponse,
  WbDeliveryOrderDto,
  WbDeliveryOverview,
  WbDeliveryQueueSnapshot,
  WbGamepassPreview,
} from "@/types/wb-delivery";
import {
  assertBulkOrderSucceeded,
  confirmDbsOrder,
  deliverDbsOrder,
  fetchDbsStatuses,
  receiveDbsOrder,
  sendBuyerChatMessage,
  wbDeliveryApiReadiness,
  WbDeliveryApiError,
} from "../../bots/shared/wb-delivery-api";
import {
  decryptWbSecret,
  encryptWbSecret,
  redactWbChatText,
  wbDeliveryCryptoReady,
  wbSecretHmac,
} from "../../bots/shared/wb-delivery-crypto";
import {
  canCreateInternalOrder,
  canIssueWbGate,
  canRevokeGateCode,
  canReceiveWbOrder,
  canSendWbGate,
  WB_RECEIVE_MAX_ATTEMPTS,
  isWbBuyerUnserved,
  wbCancelledCodeAtRisk,
  wbDeliverySecretIsLive,
  wbFunnelStep,
  wbGateDelivered,
  wbDeliveryStage,
  wbMarketplaceTerminalFlags,
} from "../../bots/shared/wb-delivery-policy";
import { BuyoutError, parseGamepassId, resolveGamepass, type ResolvedGamepass } from "@/lib/roblox-buyout";
import { checkGamepassPrice } from "@/lib/purchase-guard";
import { parseGamepassRefs } from "@/lib/gamepass-id";
import { MAX_SPLIT_PARTS } from "@/lib/order-gamepass-split";
import { passPriceLabel } from "@/lib/gamepass-plan";
import { partsByPrice } from "../../bots/shared/gamepass-acceptance";
import { runWbDeliverySync } from "../../bots/shared/wb-delivery-sync";
import { dbsRef, refreshDbsCard } from "../../bots/shared/wb-dbs-thread";
import { revokeGateCode } from "../../bots/shared/wb-code-revocation";
import { generateWbActivationCode } from "../../bots/shared/wb-activation-code";
import { requestWbOrderCancel, resumeWbOrderCancel } from "../../bots/shared/wb-cancel-mode";
import { wbChatSafeText, wbCodeRequestMessage, wbGateMessage, wbGateShortUrl, wbSiblingPosition } from "../../bots/shared/wb-gate-link";
import { isServiceOwned, linkWbOrderToBuyer, resolveBuyerUser } from "../../bots/shared/wb-buyer-link";
import { notifyDbsBuyerUnlinked } from "../../bots/shared/wb-delivery-admin-notify";
import { WB_QUEUE_SECTIONS, WB_STAGE_LABEL, WB_TERMINAL_STAGES, WB_URGENT_STAGES } from "@/lib/wb-delivery-labels";
import { createDbsBuyoutOrder } from "../../bots/shared/dbs-buyout-order";
import { liveOrdersOnPasses, passUrl } from "../../bots/shared/flows/order-passes";

const db = prisma;
const GUIDE_ORIGIN = (process.env.NEXT_PUBLIC_APP_URL || "https://robloxbank.ru").replace(/\/$/, "");

/**
 * На той же витрине WB продаётся не только коридор робуксов.
 *
 * Артикул `800code` — это продажа самих кодов активации: покупателю не нужен ни
 * геймпасс, ни наш гейт, и выпустить гейт для него физически нельзя
 * (`canIssueWbGate` отказывает без номинала). Такие заказы закрывались на WB
 * как положено, но консоль всё равно поднимала их в «Нужна проверка» —
 * `isWbBuyerUnserved` видит закрытый заказ без выданного гейта и не знает, что
 * гейта здесь и не должно быть. Три вечных красных карточки, по которым нечего
 * делать, — и доверие к разделу заканчивается.
 *
 * Признак принадлежности к коридору — номинал из каталога `WbProductCost`
 * (`800code` в нём нет и не будет). Тот же предикат уже стоит в авто-гейте и
 * авто-отгрузке (`bots/shared/wb-delivery-sync.ts`), так что консоль наконец
 * смотрит на тот же набор заказов, что и воркеры. Строки в БД остаются: это
 * настоящие продажи, они нужны в учёте, просто не в этом разделе.
 */
const NON_CORRIDOR_EXCLUDED = { denominationSnapshot: { not: null } } as const;

/** The queue renders a dozen scalar fields per order. Loading the full chat and
 * audit trail for every row cost up to 150×160 joined rows on a poll that runs
 * every 20 seconds, so the list keeps only what it draws; the detail view asks
 * for the rest one order at a time. */
const listOrderInclude = Prisma.validator<Prisma.WbMarketplaceOrderInclude>()({
  wbCode: { select: { code: true, denomination: true, status: true } },
  deliverySecret: true,
  chats: { orderBy: { lastEventAt: "desc" }, take: 1 },
});

const detailOrderInclude = Prisma.validator<Prisma.WbMarketplaceOrderInclude>()({
  wbCode: { select: { code: true, denomination: true, status: true } },
  deliverySecret: true,
  chats: {
    orderBy: { lastEventAt: "desc" },
    take: 1,
    include: { events: { orderBy: { sentAt: "desc" }, take: 80 } },
  },
  events: { orderBy: { createdAt: "desc" }, take: 80 },
});

const actionOrderInclude = Prisma.validator<Prisma.WbMarketplaceOrderInclude>()({
  wbCode: true,
  deliverySecret: true,
  chats: { orderBy: { lastEventAt: "desc" }, take: 1 },
});

type InternalFulfillment = {
  status: string;
  platform: string | null;
  robloxUsername: string | null;
  /** `false` пока заказ висит на служебном аккаунте — покупатель не найден. */
  buyerLinked?: boolean;
  /** `@username`, `tg:123` или `vk:123` — то, чем оператор может воспользоваться. */
  buyerHandle?: string | null;
};

/** Ярлык покупателя для консоли: то, по чему оператор может его найти. */
function buyerHandle(user: { tgId: string | null; vkId: string | null; username: string | null; name: string | null } | null) {
  if (!user || isServiceOwned(user)) return null;
  if (user.username) return `@${user.username}`;
  if (user.tgId) return `tg:${user.tgId}`;
  if (user.vkId) return `vk:${user.vkId}`;
  return user.name;
}
type DetailOrder = Prisma.WbMarketplaceOrderGetPayload<{ include: typeof detailOrderInclude }>;
type DetailChat = DetailOrder["chats"][number];
/** One DTO builder serves both queries, so the parts only the detail view loads
 * are optional here and render as empty for a list row. */
type ListOrder =
  & Omit<DetailOrder, "chats" | "events">
  & {
    chats: Array<Omit<DetailChat, "events"> & { events?: DetailChat["events"] }>;
    events?: DetailOrder["events"];
    internalFulfillment: InternalFulfillment | null;
  };
type ActionOrder = Prisma.WbMarketplaceOrderGetPayload<{ include: typeof actionOrderInclude }>;

const WbDeliveryActionSchema = z.object({
  action: z.enum([
    "sync",
    "request_code",
    "remind_code",
    "save_delivery_code",
    "issue_gate",
    "send_gate",
    "mark_gate_sent",
    "mark_served_externally",
    "link_buyer",
    "send_message",
    "confirm",
    "deliver",
    "receive",
    "preview_gamepass",
    "create_internal_order",
    "revoke_gate",
    "request_cancel",
    "resume_cancel",
  ]),
  orderId: z.string().min(1).max(80).optional(),
  code: z.string().trim().regex(/^\d{5,7}$/).optional(),
  message: z.string().trim().min(1).max(1_000).optional(),
  /** Game pass links or bare ids for the manual buyout order; several — a set, in buyout order. */
  gamepass: z.string().trim().min(1).max(1_000).optional(),
  /** Overrides the pass owner when the buyer bought from someone else's pass. */
  robloxUsername: z.string().trim().max(60).optional(),
  /** `@username`, Telegram id or VK id of the real buyer, for `link_buyer`. */
  buyer: z.string().trim().min(1).max(80).optional(),
  /** Operator confirmed a price or duplicate warning and wants it anyway. */
  force: z.boolean().optional(),
  /** Ручной заказ без клиента: покупатель есть только в чате WB (13.12.2026). */
  noClient: z.boolean().optional(),
});


export class WbDeliveryWorkflowError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code = "INVALID_ACTION",
  ) {
    super(message);
  }
}

function flag(name: string) {
  return process.env[name] === "true";
}

function iso(value: Date | null | undefined) {
  return value ? value.toISOString() : null;
}

function liveSecret(secret: ActionOrder["deliverySecret"]) {
  return wbDeliverySecretIsLive(secret);
}

/** Короткая ссылка: её копируют в чат WB руками, а там `&` ломается (16.09). */
function gateUrl(code: string | null | undefined) {
  return code ? wbGateShortUrl(code, GUIDE_ORIGIN) : null;
}

function direction(sender: string): "buyer" | "seller" | "system" {
  if (/seller|supplier|manager|operator/i.test(sender)) return "seller";
  if (/system|worker/i.test(sender)) return "system";
  return "buyer";
}

/** Every disabled button must say why. Without this the console silently stops
 * responding and the operator cannot tell a policy gate from an outage. */
function blockedReason(order: ListOrder, chatReady: boolean, terminal: boolean, unserved: boolean): string | null {
  if (wbCancelledCodeAtRisk({ ...order, internalStatus: order.internalFulfillment?.status ?? null })) {
    return "Покупатель отменил заказ на WB и получил деньги обратно, но выпущенный код ещё не потрачен. Отклоните внутренний заказ во вкладке «Заказы», иначе робуксы уйдут бесплатно.";
  }
  if (unserved) {
    return "Заказ закрыт на WB, но покупатель так и не получил код гейта. Выпустите код и отправьте его в чат — деньги уже приняты.";
  }
  if (terminal) return null;
  if (!chatReady) return "Покупатель ещё не открыл чат по этому заказу — WB не даёт писать первым.";
  if (order.lastErrorCode === "DELIVERY_CODE_REJECTED") {
    return "WB отклонил код доставки покупателя. Покупателя попросили прислать код заново; гейт уйдёт сам, как только доставка закроется. Если код верный — закройте доставку вручную в кабинете WB.";
  }
  if (order.lastErrorCode) {
    return `Последнее действие завершилось с ошибкой ${order.lastErrorCode}. Синхронизируйте заказ и сверьте кабинет WB.`;
  }
  if (order.gateState === "ISSUED" && !canSendWbGate(order)) {
    return "Гейт выпущен, но покупателю не уйдёт, пока доставка не закрыта на WB: сообщение начинается словами «Заказ подтверждён». Закройте доставку кнопкой «Завершить».";
  }
  if (!order.isTest && !flag("WB_CHAT_SEND_ENABLED")) {
    return "Отправка сообщений в WB выключена флагом WB_CHAT_SEND_ENABLED — включите его в Coolify на Web и TG.";
  }
  if (!order.isTest && !flag("WB_DBS_MUTATIONS_ENABLED")) {
    return "Смена статусов WB выключена флагом WB_DBS_MUTATIONS_ENABLED — включите его в Coolify на Web и TG.";
  }
  if (!wbDeliveryCryptoReady()) return "Не настроен WB_DELIVERY_ENCRYPTION_KEY — код доставки негде хранить.";
  if (!order.denominationSnapshot) return "Для товара не найден номинал в каталоге — гейт выпустить нельзя.";
  return null;
}

/** The delivery code is a single-use, high-risk credential. It is the argument
 * to our own `receive` call, not something the queue needs, so it is decrypted
 * only for a single explicitly opened order — never for a list of 150 shipped
 * on a 20-second poll (docs/wb-dbs-delivery-plan.md §5, §11). */
function toDto(order: ListOrder, { revealSecret = false } = {}): WbDeliveryOrderDto {
  const secretIsLive = liveSecret(order.deliverySecret);
  const policyOrder = {
    ...order,
    hasLiveSecret: secretIsLive,
    // Same bound the worker uses: after three WB rejections closing stops being
    // offered automatically and becomes a job for the seller cabinet.
    secretFailedAttempts: order.deliverySecret?.failedAttempts ?? 0,
    internalStatus: order.internalFulfillment?.status ?? null,
    internalRobloxUsername: order.internalFulfillment?.robloxUsername ?? null,
  };
  const chat = order.chats?.[0] ?? null;
  const activationCode = order.wbCode?.code ?? null;
  const stage = wbDeliveryStage(policyOrder);
  const chatReady = Boolean(chat?.replySignEncrypted || order.isTest);
  const terminal = Boolean(order.completedAt || order.cancelledAt);
  const awaitingCode = !terminal && chatReady && !secretIsLive && !order.lastErrorCode;
  const alreadyAsked = order.chatState === "CODE_REQUESTED" || order.chatState === "REQUEST_SEND_UNKNOWN";
  // Closing the WB order settles the marketplace side; it does not end our
  // delivery. Gate issuance, gate delivery and plain support replies stay open
  // until the buyer actually holds a code — they are gated on cancellation, not
  // completion. Only the WB status mutations themselves stay strictly terminal.
  const unserved = isWbBuyerUnserved(policyOrder);
  const deliverable = !order.cancelledAt && chatReady && (!terminal || unserved);
  return {
    id: order.id,
    wbOrderId: order.wbOrderId,
    rid: order.rid,
    nmId: order.nmId,
    vendorCode: order.vendorCode,
    buyerName: order.buyerName,
    funnelStep: wbFunnelStep(policyOrder),
    denomination: order.denominationSnapshot,
    priceKopecks: order.priceKopecks,
    finalPriceKopecks: order.finalPriceKopecks,
    deliveryFrom: iso(order.deliveryFrom),
    deliveryTo: iso(order.deliveryTo),
    supplierStatus: order.supplierStatus,
    wbStatus: order.wbStatus,
    chatState: order.chatState,
    gateState: order.gateState,
    stage,
    lastErrorCode: order.lastErrorCode,
    firstSeenAt: order.firstSeenAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    completedAt: iso(order.completedAt),
    cancelledAt: iso(order.cancelledAt),
    cancelRequestedAt: iso(order.cancelRequestedAt),
    cancelRequestedBy: order.cancelRequestedBy ?? null,
    chatId: chat?.chatId ?? null,
    chatReady,
    deliveryCode: {
      present: Boolean(order.deliverySecret),
      valid: secretIsLive,
      value: revealSecret && secretIsLive && order.deliverySecret
        ? decryptWbSecret(order.deliverySecret.encryptedValue, "delivery-code")
        : null,
      receivedAt: iso(order.deliverySecret?.receivedAt),
      expiresAt: iso(order.deliverySecret?.expiresAt),
      consumedAt: iso(order.deliverySecret?.consumedAt),
    },
    activationCode,
    gateUrl: gateUrl(activationCode),
    fulfillment: order.internalFulfillment ?? null,
    unserved,
    blockedReason: blockedReason(order, chatReady, terminal, unserved),
    permissions: {
      requestCode: awaitingCode && !alreadyAsked,
      remindCode: awaitingCode && alreadyAsked,
      saveDeliveryCode: !terminal && chatReady && wbDeliveryCryptoReady(),
      issueGate: canIssueWbGate(policyOrder),
      // Кнопка гаснет, пока доставка не закрыта: правило одно и для воркера, и
      // для оператора — «Заказ подтверждён» подтверждает WB, а не мы.
      sendGate: deliverable && canSendWbGate(order) && order.gateState === "ISSUED" && Boolean(activationCode),
      markGateSent: !order.cancelledAt && ["ISSUED", "SENDING", "SEND_UNKNOWN"].includes(order.gateState) && Boolean(activationCode),
      // Escape hatch for orders settled before this system existed, or by
      // other means: closes the obligation without faking a minted code.
      markServedExternally: unserved,
      // Пока выкуп висит на служебном аккаунте, покупатель не получает ничего —
      // оператор должен иметь возможность привязать его в один клик (F3).
      linkBuyer: Boolean(activationCode) && order.internalFulfillment?.buyerLinked === false,
      // Game pass search does not always find the buyer's pass, so the operator
      // needs the same "create it by hand" door the ordinary WB queue has.
      createInternalOrder: canCreateInternalOrder({
        cancelledAt: order.cancelledAt,
        gateState: order.gateState,
        activationCode,
        internalStatus: order.internalFulfillment?.status ?? null,
      }),
      // Отмена вернула деньги, а код остался бы рабочим. Это единственный
      // способ закрыть такой заказ: до 12.09.2026 из «Нужна проверка» не вело
      // ни одно действие — все три отказывали отменённому заказу.
      revokeGate: canRevokeGateCode({
        cancelledAt: order.cancelledAt,
        gateState: order.gateState,
        internalStatus: order.internalFulfillment?.status ?? null,
      }),
      confirm: !terminal && !order.lastErrorCode && !/confirm|deliver|sold|receive/i.test(order.supplierStatus),
      deliver: !terminal && !order.lastErrorCode && /confirm/i.test(order.supplierStatus),
      receive: canReceiveWbOrder(policyOrder),
      // Support matters most exactly when an order has gone wrong, so replying
      // stays available for as long as WB keeps the chat open. `lastErrorCode`
      // used to be part of this and contradicted the whole point: a rejected
      // delivery code sets it, and «разобраться» with the buyer starts with
      // writing to them.
      sendMessage: !order.cancelledAt && chatReady,
      // Режим отмены: код доставки не закрывает доставку, а приходит оператору
      // на отказ. Включить можно, пока доставка не закрыта.
      requestCancel: !terminal && !order.cancelRequestedAt,
      resumeCancel: !order.cancelledAt && Boolean(order.cancelRequestedAt),
    },
    chat: (chat?.events ?? []).map((event) => ({
      id: event.id,
      sender: event.sender,
      text: event.textRedacted,
      containsDeliveryCode: event.containsDeliveryCode,
      sentAt: event.sentAt.toISOString(),
      direction: direction(event.sender),
      // Our own optimistic mirror: WB has not echoed this message back yet, so
      // the operator must not read it as confirmed delivery to the buyer.
      pending: event.wbEventId.startsWith("local:outbound:"),
    })),
    audit: (order.events ?? []).map((event) => ({
      id: event.id,
      type: event.type,
      actor: event.actor,
      createdAt: event.createdAt.toISOString(),
      payload: event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
        ? event.payload as Record<string, unknown>
        : {},
    })),
  };
}

/** Сколько заказов держит консоль. Окно нужно ради веса ответа (у каждой
 *  строки чат и аудит), а не ради смысла: всё, что за ним, достаётся поиском. */
const WB_DELIVERY_WINDOW = 150;

/** Поиск идёт по всей таблице, поэтому берёт немного и от самых свежих. */
const WB_DELIVERY_SEARCH_TAKE = 30;

/** Вторая половина жизни заказа — выкуп — живёт в `WbOrder`, и связь идёт через
 *  код гейта. Достраиваем её одним запросом на всю пачку. */
/**
 * Чат покупки вместо своего (12.11.2026). WB бывает заводит ОДИН чат на всю
 * корзину: у второго заказа своего чата нет, и консоль говорила «покупатель ещё
 * не открыл чат», хотя он открыт и ждёт. Подставляем самый свежий чат соседа
 * по `orderUid` — тот же человек; запись зеркала идёт в этот чат с id нашего
 * заказа. Зеркало воркера — `bots/shared/wb-order-chat.ts`.
 */
async function withBasketChats<T extends {
  id: string;
  orderUid: string | null;
  isTest: boolean;
  chats: Array<{ replySignEncrypted: string | null }>;
}>(orders: T[], opts: { events?: boolean } = {}): Promise<T[]> {
  const orphanUids = [...new Set(orders
    .filter((o) => o.orderUid && !o.chats.some((c) => c.replySignEncrypted))
    .map((o) => o.orderUid as string))];
  if (orphanUids.length === 0) return orders;
  const chats = await db.wbBuyerChat.findMany({
    where: { replySignEncrypted: { not: null }, marketplaceOrder: { is: { orderUid: { in: orphanUids } } } },
    orderBy: { lastEventAt: { sort: "desc", nulls: "last" } },
    include: {
      marketplaceOrder: { select: { orderUid: true, isTest: true } },
      ...(opts.events ? { events: { orderBy: { sentAt: "desc" as const }, take: 80 } } : {}),
    },
  }).catch(() => []);
  const byUid = new Map<string, (typeof chats)[number]>();
  for (const chat of chats) {
    const uid = chat.marketplaceOrder?.orderUid;
    if (uid && !byUid.has(uid)) byUid.set(uid, chat);
  }
  return orders.map((order) => {
    if (!order.orderUid || order.chats.some((c) => c.replySignEncrypted)) return order;
    const chat = byUid.get(order.orderUid);
    if (!chat || chat.marketplaceOrder?.isTest !== order.isTest) return order;
    const { marketplaceOrder: _owner, ...rest } = chat;
    void _owner;
    return { ...order, chats: [rest as unknown as T["chats"][number]] };
  });
}

/** Чат пришёл из соседнего заказа той же покупки (см. `withBasketChats`). */
function chatIsShared(order: { id: string; chats: Array<{ marketplaceOrderId?: string | null }> }): boolean {
  const owner = order.chats[0]?.marketplaceOrderId;
  return Boolean(owner && owner !== order.id);
}

async function withFulfillment<T extends { wbCode: { code: string } | null }>(orders: T[]) {
  const codes = orders.flatMap((order) => order.wbCode?.code ? [order.wbCode.code] : []);
  const fulfillmentRows = codes.length
    ? await db.wbOrder.findMany({
      where: { wbCode: { in: codes } },
      select: {
        wbCode: true,
        status: true,
        platform: true,
        robloxUsername: true,
        // Кто на самом деле стоит за заказом. Служебный `admin` означает, что
        // покупатель нам неизвестен и уведомления ему не дойдут (F3).
        user: { select: { tgId: true, vkId: true, username: true, name: true } },
      },
    })
    : [];
  const fulfillment = new Map<string, InternalFulfillment>(fulfillmentRows.map((row) => [row.wbCode, {
    status: row.status,
    platform: row.platform,
    robloxUsername: row.robloxUsername,
    buyerLinked: !isServiceOwned(row.user),
    buyerHandle: buyerHandle(row.user),
  }]));
  return orders.map((order) => ({
    ...order,
    internalFulfillment: order.wbCode?.code ? fulfillment.get(order.wbCode.code) ?? null : null,
  }));
}

/**
 * Поиск по всей таблице DBS — не по загруженному окну.
 *
 * 08.09.2026 (разбор 49ANALQ): консоль фильтровала те самые 150 строк, что
 * пришли в обзор, а окно сортировалось «сначала самые СТАРЫЕ закрытые». Всё,
 * что закрылось за последнюю неделю, из него выпадало — 60 заказов. Поиск в
 * ленте заказов такую строку находил и вёл сюда, а здесь она превращалась в
 * «Ничего не найдено»: вместе с ней становились недоступны чат WB, код
 * получения и аудит.
 *
 * Отменённые заказы обзор прячет намеренно (деньги вернулись, делать нечего) —
 * но искать их надо: разговор с покупателем по отменённому заказу случается
 * чаще, чем по любому другому.
 */
export async function searchWbDeliveryOrders(rawQuery: string): Promise<WbDeliveryOrderDto[]> {
  const needle = rawQuery.trim();
  if (needle.length < 2) return [];
  const digits = needle.replace(/\D/g, "");
  // Ник Roblox живёт на заказе выкупа: разворачиваем его в коды гейта.
  const nickCodes = needle.length >= 3
    ? await db.wbOrder.findMany({
      where: { robloxUsername: { contains: needle, mode: "insensitive" } },
      select: { wbCode: true },
      take: 50,
    }).then((rows) => rows.map((row) => row.wbCode)).catch(() => [])
    : [];

  const orders = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      ...NON_CORRIDOR_EXCLUDED,
      OR: [
        ...(digits.length >= 3 ? [{ wbOrderId: { contains: digits } }] : []),
        { buyerName: { contains: needle, mode: "insensitive" as const } },
        { wbCode: { code: { contains: needle.toUpperCase() } } },
        // Артикул и номинал искали и раньше, фильтром по окну; при переезде на
        // сервер терять ключи нельзя — иначе «поиск стал хуже, но по-другому».
        { vendorCode: { contains: needle } },
        ...(/^\d{3,5}$/.test(needle) ? [{ denominationSnapshot: Number(needle) }] : []),
        ...(nickCodes.length ? [{ wbCode: { code: { in: nickCodes } } }] : []),
      ],
    },
    orderBy: [{ completedAt: { sort: "desc", nulls: "first" } }, { updatedAt: "desc" }],
    take: WB_DELIVERY_SEARCH_TAKE,
    include: { ...listOrderInclude },
  });
  return (await withFulfillment(await withBasketChats(orders))).map((order) => toDto(order));
}

async function loadOrders() {
  const orders = await db.wbMarketplaceOrder.findMany({
    // Synthetic rows bypass both live flags and the WB chat entirely, so they
    // prove nothing about the real flow while sitting next to real money.
    //
    // A buyer's own cancellation is dead weight: the money went back and there
    // is nothing to do. The exception is a cancellation that still carries a
    // minted code — that one is money at risk and is kept, then surfaced as
    // `attention` by `wbCancelledCodeAtRisk`.
    where: {
      isTest: false,
      ...NON_CORRIDOR_EXCLUDED,
      OR: [
        { cancelledAt: null },
        { cancelledAt: { not: null }, gateState: { in: ["ISSUED", "SENDING", "SENT", "SEND_UNKNOWN"] } },
      ],
    },
    /* Открытая работа идёт первой (NULL в `completedAt`), а закрытая — от самых
       СВЕЖИХ. С `asc` окно держало самые старые закрытые заказы и выбрасывало
       всё, что закрылось за последнюю неделю: 60 строк на 08.09.2026, включая
       вчерашние. Ровно на этом «Готово» показывало август, а сегодняшний заказ
       не открывался ниоткуда. */
    orderBy: [{ completedAt: { sort: "desc", nulls: "first" } }, { updatedAt: "desc" }],
    take: WB_DELIVERY_WINDOW,
    include: {
      ...listOrderInclude,
    },
  });
  return withFulfillment(await withBasketChats(orders));
}

export async function loadWbDeliveryOverview(): Promise<WbDeliveryOverview> {
  const [orders, heartbeat, workerCursor] = await Promise.all([
    loadOrders(),
    db.serviceHeartbeat.findUnique({ where: { serviceKey: "wb-dbs-sync" } }),
    db.wbSyncCursor.findUnique({ where: { stream: "wb-dbs-worker" } }),
  ]);
  const dtos: WbDeliveryOrderDto[] = orders.map((order) => toDto(order));
  const api = wbDeliveryApiReadiness();
  return {
    generatedAt: new Date().toISOString(),
    environment: {
      syncEnabled: flag("WB_DBS_SYNC_ENABLED"),
      chatSendEnabled: flag("WB_CHAT_SEND_ENABLED"),
      mutationsEnabled: flag("WB_DBS_MUTATIONS_ENABLED"),
      cryptoReady: wbDeliveryCryptoReady(),
      marketplaceApiReady: api.marketplace,
      chatApiReady: api.chat,
      scopedMarketplaceToken: api.scopedMarketplace,
      scopedChatToken: api.scopedChat,
      workerStatus: heartbeat?.status ?? "NOT_STARTED",
      workerLastSeenAt: iso(heartbeat?.lastSeenAt),
      workerError: workerCursor?.lastErrorCode ?? null,
    },
    // Every counter is derived from `stage`, the same axis the console filters
    // on. Mixing in raw timestamps is what made the hero number and the tab of
    // the same name show different orders.
    metrics: {
      active: dtos.filter((order) => !WB_TERMINAL_STAGES.includes(order.stage)).length,
      urgent: dtos.filter((order) => WB_URGENT_STAGES.includes(order.stage)).length,
      attention: dtos.filter((order) => order.stage === "attention").length,
      waitingCode: dtos.filter((order) => order.stage === "waiting_code").length,
      codeReceived: dtos.filter((order) => order.stage === "code_received").length,
      readyReceive: dtos.filter((order) => order.stage === "ready_receive").length,
      inBot: dtos.filter((order) => order.stage === "in_bot").length,
      completed: dtos.filter((order) => order.stage === "complete").length,
    },
    orders: dtos,
  };
}

/** Порог «срок вот-вот»: столько же, сколько окно авто-закрытия доставки. */
const WB_DUE_SOON_MS = 4 * 3600_000;

/** Сколько заказов дорожка называет по имени. Больше — это уже очередь. */
const WB_NAMED_LIMIT = 3;

/** Ключ пульса синка DBS: числа дорожки — снимок именно этого воркера. */
const WB_DBS_SYNC_SERVICE = "wb-dbs-sync";

/** Сколько раз в сутки можно попросить у покупателя код получения (О7). */
const WB_CODE_ASK_DAILY_LIMIT = 3;

/**
 * Лёгкий срез очереди DBS для главной.
 *
 * Отдельная функция, а не `loadWbDeliveryOverview()`: тот тянет 150 заказов с
 * чатами и аудитом ради списка, а главной нужны только числа. Но этап считает
 * тот же `wbDeliveryStage` — счётчик на главной и очередь, которую он
 * открывает, обязаны говорить об одном и том же (ровно тем и болел прежний
 * сырой SQL в `api/twa/dashboard`: он читал `chatState`/`gateState` напрямую и
 * не знал ни про живой секрет, ни про внутренний заказ).
 */
export async function loadWbDeliveryQueueSnapshot(): Promise<WbDeliveryQueueSnapshot> {
  /* Пульс синка и «сколько это обычно занимает» ни от чего в этой функции не
     зависят — они спрашиваются здесь только потому, что показываются рядом.
     Запускаем их сразу, а ждём в самом конце: до 04.09.2026 они стояли пятой
     волной запросов подряд, и с базой в Сингапуре (210 мс за round-trip) это
     была лишняя пятая часть секунды на КАЖДОМ открытии «Обзора». */
  const sideDataPromise = Promise.all([
    db.serviceHeartbeat.findUnique({
      where: { serviceKey: WB_DBS_SYNC_SERVICE },
      select: { status: true, lastSeenAt: true },
    }).catch(() => null),
    // Ориентир «сколько это обычно занимает»: без него «висит 2 дня» не с чем
    // сравнить. Считается по закрытым за сутки, средним, а не медианой —
    // заказов единицы, и медиана на пяти строках ничего не уточняет.
    db.$queryRaw<Array<{ n: number; avg: number | null }>>`
      SELECT COUNT(*)::int AS n,
             AVG(EXTRACT(EPOCH FROM ("completedAt" - COALESCE("wbCreatedAt", "firstSeenAt"))) / 60) AS avg
        FROM "WbMarketplaceOrder"
       WHERE "isTest" = false AND "completedAt" > NOW() - INTERVAL '24 hours'
    `.catch(() => []),
  ]);

  const orders = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      ...NON_CORRIDOR_EXCLUDED,
      OR: [
        { cancelledAt: null },
        { cancelledAt: { not: null }, gateState: { in: ["ISSUED", "SENDING", "SENT", "SEND_UNKNOWN"] } },
      ],
    },
    select: {
      id: true,
      wbOrderId: true,
      buyerName: true,
      deliveryTo: true,
      denominationSnapshot: true,
      gateSentAt: true,
      gateReminderLevel: true,
      completedAt: true, cancelledAt: true, lastErrorCode: true,
      chatState: true, gateState: true, supplierStatus: true, wbStatus: true,
      wbCreatedAt: true, firstSeenAt: true,
      wbCode: { select: { code: true } },
      deliverySecret: { select: { consumedAt: true, encryptedValue: true, expiresAt: true, failedAttempts: true } },
    },
    take: 300,
  });

  const codes = orders.flatMap((order) => order.wbCode?.code ? [order.wbCode.code] : []);
  const internal = codes.length
    ? new Map((await db.wbOrder.findMany({
      where: { wbCode: { in: codes } },
      select: { wbCode: true, status: true, robloxUsername: true },
    })).map((row) => [row.wbCode, row]))
    : new Map();

  // Возраст считаем от времени заказа у WB: `firstSeenAt` — это когда его
  // заметил наш воркер, и после простоя воркера старый заказ выглядел бы
  // новорождённым (та же причина, по которой на нём не строят авто-закрытие).
  const open = orders
    .map((order) => {
      const row = order.wbCode?.code ? internal.get(order.wbCode.code) : null;
      const policyOrder = {
        ...order,
        hasLiveSecret: wbDeliverySecretIsLive(order.deliverySecret),
        secretFailedAttempts: order.deliverySecret?.failedAttempts ?? 0,
        internalStatus: row?.status ?? null,
        internalRobloxUsername: row?.robloxUsername ?? null,
      };
      return {
        id: order.id,
        wbOrderId: order.wbOrderId,
        buyerName: order.buyerName,
        deliveryTo: order.deliveryTo,
        gateSentAt: order.gateSentAt,
        gateReminderLevel: order.gateReminderLevel,
        chatState: order.chatState,
        stage: wbDeliveryStage(policyOrder),
        // Где покупатель внутри НАШЕЙ воронки после ухода гейта. Одно число
        // «в боте» скрывало три разных состояния — и одно из них не процесс,
        // а потери: код ушёл и не открыт.
        funnelStep: wbFunnelStep(policyOrder),
        // Закрыта ли доставка — вопрос к WB, а не к нашей воронке. Заказ «в
        // нашем боте» доставку не держит: гейт до её закрытия не уходит.
        closedAtWb: wbMarketplaceTerminalFlags(order.supplierStatus, order.wbStatus).completed,
        since: order.wbCreatedAt ?? order.firstSeenAt,
      };
    })
    .filter((row) => !WB_TERMINAL_STAGES.includes(row.stage));

  const oldestOf = (rows: { since: Date }[]) => rows.length
    ? iso(rows.reduce((min, row) => (row.since < min.since ? row : min)).since)
    : null;

  const unclosed = open.filter((row) => !row.closedAtWb);
  const needsUs = open.filter((row) => (WB_URGENT_STAGES as readonly string[]).includes(row.stage));

  const now = Date.now();
  /* Срок WB — обещание покупателю, а не наш возраст заказа. Просрочка считается
     только по НЕЗАКРЫТЫМ: у закрытой доставки срок уже неважен. */
  const withDue = unclosed.filter((row) => row.deliveryTo);
  const overdue = withDue.filter((row) => row.deliveryTo!.getTime() < now);
  const dueSoon = withDue.filter(
    (row) => row.deliveryTo!.getTime() >= now && row.deliveryTo!.getTime() - now <= WB_DUE_SOON_MS,
  );
  const nextDue = withDue
    .filter((row) => row.deliveryTo!.getTime() >= now)
    .sort((a, b) => a.deliveryTo!.getTime() - b.deliveryTo!.getTime())[0] ?? null;

  /* Поимённо — то, где ход не за ботом: сначала наш ход, потом просроченные,
     потом остальные незакрытые. Три строки, потому что это дорожка на главной,
     а не очередь: очередь живёт в консоли доставки. */
  const namedPool = [...open]
    .filter((row) => !row.closedAtWb || (WB_URGENT_STAGES as readonly string[]).includes(row.stage))
    .sort((a, b) => {
      const urgentA = (WB_URGENT_STAGES as readonly string[]).includes(a.stage) ? 0 : 1;
      const urgentB = (WB_URGENT_STAGES as readonly string[]).includes(b.stage) ? 0 : 1;
      if (urgentA !== urgentB) return urgentA - urgentB;
      const dueA = a.deliveryTo?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const dueB = b.deliveryTo?.getTime() ?? Number.MAX_SAFE_INTEGER;
      if (dueA !== dueB) return dueA - dueB;
      return a.since.getTime() - b.since.getTime();
    })
    .slice(0, WB_NAMED_LIMIT);

  // Сколько раз просили код получения — из аудита заказа. Запрос один на всю
  // тройку: у дорожки не может быть N+1 по каждой строке.
  const askCounts = namedPool.length
    ? await db.wbMarketplaceEvent.groupBy({
      by: ["marketplaceOrderId"],
      where: {
        marketplaceOrderId: { in: namedPool.map((row) => row.id) },
        type: { in: ["DELIVERY_CODE_REQUESTED", "DELIVERY_CODE_RECHECK_ASKED"] },
      },
      _count: { _all: true },
      _max: { createdAt: true },
    })
    : [];
  const askByOrder = new Map(askCounts.map((row) => [row.marketplaceOrderId, row]));

  const notActivated = open.filter(
    (row) => row.funnelStep === "not_activated" && row.gateSentAt != null,
  );

  const [syncBeat, closedToday] = await sideDataPromise;

  const closedRow = closedToday[0] ?? { n: 0, avg: null };

  return {
    open: open.length,
    unclosed: unclosed.length,
    unclosedOldestAt: oldestOf(unclosed),
    needsUs: needsUs.length,
    needsUsOldestAt: oldestOf(needsUs),
    inBot: open.filter((row) => row.stage === "in_bot" || row.stage === "link_sent").length,
    sections: WB_QUEUE_SECTIONS.map((section) => {
      const rows = open.filter((row) => (section.stages as readonly string[]).includes(row.stage));
      return { id: section.id, title: section.title, count: rows.length, oldestAt: oldestOf(rows) };
    }),
    stages: (Object.keys(WB_STAGE_LABEL) as (keyof typeof WB_STAGE_LABEL)[])
      .map((stage) => {
        const rows = open.filter((row) => row.stage === stage);
        return { stage, label: WB_STAGE_LABEL[stage], count: rows.length, oldestAt: oldestOf(rows) };
      })
      .filter((row) => row.count > 0),

    overdue: overdue.length,
    dueSoon: dueSoon.length,
    nextDueAt: iso(nextDue?.deliveryTo ?? null),

    named: namedPool.map((row) => {
      const ask = askByOrder.get(row.id);
      return {
        id: row.id,
        wbOrderId: row.wbOrderId,
        buyerName: row.buyerName,
        stage: row.stage,
        stageLabel: WB_STAGE_LABEL[row.stage],
        since: row.since.toISOString(),
        deliveryTo: iso(row.deliveryTo),
        asked: ask?._count._all ?? 0,
        lastAskAt: iso(ask?._max.createdAt ?? null),
        // Правило то же, что в DTO: напомнить можно, когда код ждём и уже
        // просили. Первый запрос — это `request_code`, он живёт в консоли.
        canRemind: row.stage === "waiting_code" && (ask?._count._all ?? 0) > 0,
      };
    }),

    funnel: {
      instruction: open.filter((row) => row.funnelStep === "instruction").length,
      nickGiven: open.filter((row) => row.funnelStep === "nick_given").length,
      readyBuyout: open.filter((row) => row.funnelStep === "ready_buyout" || row.funnelStep === "buying").length,
      notActivated: notActivated.length,
      notActivatedOldestAt: notActivated.length
        ? iso(notActivated.reduce((min, row) => (row.gateSentAt! < min.gateSentAt! ? row : min)).gateSentAt)
        : null,
      notActivatedNudged: notActivated.filter((row) => row.gateReminderLevel >= 2).length,
    },

    sync: syncBeat
      ? {
        status: syncBeat.status,
        ageSeconds: Math.max(0, Math.floor((now - syncBeat.lastSeenAt.getTime()) / 1000)),
      }
      : null,

    closedToday: {
      count: Number(closedRow.n ?? 0),
      avgMinutes: closedRow.avg == null ? null : Math.round(Number(closedRow.avg)),
    },
  };
}

export async function loadWbDeliveryOrder(orderId: string): Promise<WbDeliveryOrderDto | null> {
  const own = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: {
      ...detailOrderInclude,
    },
  });
  if (!own) return null;
  const [order] = await withBasketChats([own], { events: true });
  const fulfillment = order.wbCode?.code
    ? await db.wbOrder.findUnique({
      where: { wbCode: order.wbCode.code },
      select: {
        status: true,
        platform: true,
        robloxUsername: true,
        user: { select: { tgId: true, vkId: true, username: true, name: true } },
      },
    })
    : null;
  // One order, opened deliberately by a named admin: this is the only place the
  // operator can read the delivery code, which they need when WB rejects our
  // own `receive` and the order has to be closed by hand in the seller cabinet.
  return toDto({
    ...order,
    internalFulfillment: fulfillment
      ? {
        status: fulfillment.status,
        platform: fulfillment.platform,
        robloxUsername: fulfillment.robloxUsername,
        buyerLinked: !isServiceOwned(fulfillment.user),
        buyerHandle: buyerHandle(fulfillment.user),
      }
      : null,
  }, { revealSecret: true });
}

async function getOrder(orderId: string | undefined) {
  if (!orderId) throw new WbDeliveryWorkflowError("Не выбран заказ", 400, "ORDER_REQUIRED");
  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: {
      ...actionOrderInclude,
    },
  });
  if (!order) throw new WbDeliveryWorkflowError("Заказ не найден", 404, "ORDER_NOT_FOUND");
  return (await withBasketChats([order]))[0];
}

/** Зеркало `loadOrderSibling` воркера: в одной покупке WB бывает несколько наших
 * карточек, и покупателю про это надо сказать в самом гейте — иначе второй заказ
 * читается как «уже оформлен» (кейс 21.08). `orderUid` общий у всей корзины. */
async function orderSiblingFor(order: { wbOrderId: string; orderUid: string | null }) {
  if (!order.orderUid) return null;
  try {
    const siblings = await db.wbMarketplaceOrder.findMany({
      where: { orderUid: order.orderUid },
      select: { wbOrderId: true },
    });
    return wbSiblingPosition(order.wbOrderId, siblings);
  } catch {
    return null;
  }
}

async function audit(orderId: string, type: string, actor: string, payload: Record<string, unknown> = {}) {
  await db.wbMarketplaceEvent.create({
    data: {
      marketplaceOrderId: orderId,
      type,
      idempotencyKey: `${type}:${orderId}:${crypto.randomUUID()}`,
      actor,
      payload: payload as Prisma.InputJsonObject,
    },
  });
}

function requireCrypto() {
  if (!wbDeliveryCryptoReady()) {
    throw new WbDeliveryWorkflowError("Шифрование кода доставки не настроено", 503, "CRYPTO_NOT_READY");
  }
}

function requireLiveFlag(name: "WB_CHAT_SEND_ENABLED" | "WB_DBS_MUTATIONS_ENABLED", order: ActionOrder) {
  if (!order.isTest && !flag(name)) {
    throw new WbDeliveryWorkflowError(
      name === "WB_CHAT_SEND_ENABLED"
        ? "Отправка сообщений WB пока выключена"
        : "Изменение статусов WB пока выключено",
      409,
      `${name}_OFF`,
    );
  }
}

async function appendDemoChat(order: ActionOrder, sender: "buyer" | "seller" | "system", text: string, containsCode = false) {
  const chat = order.chats?.[0];
  if (!chat) throw new WbDeliveryWorkflowError("Чат заказа ещё не найден", 409, "CHAT_NOT_READY");
  const sentAt = new Date();
  await db.wbBuyerChatEvent.create({
    data: {
      wbEventId: `demo:${crypto.randomUUID()}`,
      chatId: chat.chatId,
      marketplaceOrderId: order.id,
      eventType: "message",
      sender,
      textRedacted: redactWbChatText(text),
      containsDeliveryCode: containsCode,
      sentAt,
      attachmentsMeta: {},
    },
  });
  await db.wbBuyerChat.update({ where: { chatId: chat.chatId }, data: { lastEventAt: sentAt } });
}

async function appendOutboundMirror(order: ActionOrder, text: string) {
  const chat = order.chats?.[0];
  if (!chat) return;
  const sentAt = new Date();
  const textRedacted = redactWbChatText(text);
  const providerEcho = await db.wbBuyerChatEvent.findFirst({
    where: {
      chatId: chat.chatId,
      wbEventId: { not: { startsWith: "local:outbound:" } },
      textRedacted,
      sentAt: { gte: new Date(sentAt.getTime() - 2 * 60_000) },
    },
    select: { id: true },
  });
  if (!providerEcho) {
    await db.wbBuyerChatEvent.create({
      data: {
        wbEventId: `local:outbound:${crypto.randomUUID()}`,
        chatId: chat.chatId,
        marketplaceOrderId: order.id,
        eventType: "message",
        sender: "seller",
        textRedacted,
        sentAt,
        attachmentsMeta: { pendingProviderEcho: true },
      },
    });
  }
  await db.wbBuyerChat.update({ where: { chatId: chat.chatId }, data: { lastEventAt: sentAt } });
}

async function replySignFor(order: ActionOrder) {
  const chat = order.chats?.[0];
  if (!chat?.replySignEncrypted) {
    throw new WbDeliveryWorkflowError("Чат покупателя ещё не готов для ответа", 409, "CHAT_NOT_READY");
  }
  requireCrypto();
  return decryptWbSecret(chat.replySignEncrypted, "reply-sign");
}

async function sendText(order: ActionOrder, rawText: string, actor: string, kind: "request" | "gate" | "message") {
  requireLiveFlag("WB_CHAT_SEND_ENABLED", order);
  // Тот же вид текста, что уйдёт в WB: иначе зеркало не сойдётся с эхом WB.
  const text = wbChatSafeText(rawText);
  if (order.isTest) {
    await appendDemoChat(order, "seller", text);
    return;
  }
  try {
    await sendBuyerChatMessage(await replySignFor(order), text);
  } catch (error) {
    const unknown = error instanceof WbDeliveryApiError && error.outcomeUnknown;
    await db.wbMarketplaceOrder.update({
      where: { id: order.id },
      data: {
        lastErrorCode: unknown ? `${kind.toUpperCase()}_SEND_OUTCOME_UNKNOWN` : `${kind.toUpperCase()}_SEND_FAILED`,
        ...(kind === "request" && unknown ? { chatState: "REQUEST_SEND_UNKNOWN" } : {}),
        ...(kind === "gate" && unknown ? { gateState: "SEND_UNKNOWN" } : {}),
      },
    });
    await audit(order.id, "CHAT_SEND_FAILED", actor, { kind, outcomeUnknown: unknown });
    throw new WbDeliveryWorkflowError(
      unknown ? "WB не подтвердил отправку. Сначала проверьте чат, не повторяйте вслепую." : "WB отклонил отправку сообщения",
      502,
      unknown ? "SEND_OUTCOME_UNKNOWN" : "SEND_FAILED",
    );
  }
  await appendOutboundMirror(order, text).catch(async () => {
    await audit(order.id, "CHAT_MIRROR_FAILED", actor, { kind }).catch(() => {});
  });
}


async function createUniqueCode(tx: Prisma.TransactionClient, denomination: number, isTest: boolean) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = generateWbActivationCode();
    try {
      return await tx.wbCode.create({
        data: {
          code,
          denomination,
          isTest,
          batch: `DBS-${new Date().toISOString().slice(0, 7)}`,
        },
      });
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002") throw error;
    }
  }
  throw new WbDeliveryWorkflowError("Не удалось выпустить уникальный код", 503, "CODE_EXHAUSTED");
}

async function saveDeliveryCode(order: ActionOrder, code: string, actor: string, source: "manual" | "demo") {
  requireCrypto();
  if (order.completedAt || order.cancelledAt) {
    throw new WbDeliveryWorkflowError("Заказ уже закрыт", 409, "ORDER_TERMINAL");
  }
  const now = new Date();
  await db.$transaction([
    db.wbDeliverySecret.upsert({
      where: { marketplaceOrderId: order.id },
      create: {
        marketplaceOrderId: order.id,
        encryptedValue: encryptWbSecret(code, "delivery-code"),
        codeHmac: wbSecretHmac(code, "delivery-code"),
        receivedAt: now,
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1_000),
      },
      update: {
        encryptedValue: encryptWbSecret(code, "delivery-code"),
        codeHmac: wbSecretHmac(code, "delivery-code"),
        receivedAt: now,
        expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1_000),
        consumedAt: null,
        failedAttempts: 0,
      },
    }),
    db.wbMarketplaceOrder.update({
      where: { id: order.id },
      data: { chatState: "CODE_RECEIVED", lastErrorCode: null },
    }),
  ]);
  if (source === "demo") await appendDemoChat(order, "buyer", code, true);
  await audit(order.id, "DELIVERY_CODE_CAPTURED", actor, { source, receivedAt: now.toISOString() });
}

/** Everything the console needs to show before an operator commits to opening a
 * buyout order by hand: who owns the passes, what Roblox charges for them, and
 * what this denomination is supposed to cost. Заказ больше 1500 R$ на руки одним
 * пассом не закрыть (27.12.2026): в поле вписывают весь набор. */
async function previewGamepass(order: ActionOrder, raw: string): Promise<WbGamepassPreview> {
  const denomination = order.denominationSnapshot;
  const listed = parseGamepassRefs(raw);
  const single = listed.length ? null : parseGamepassId(raw);
  const ids = single ? [single] : listed;
  if (!ids.length) throw new WbDeliveryWorkflowError("Не разобрали геймпасс: нужна ссылка или ID", 400, "GAMEPASS_UNRESOLVED");
  if (ids.length > MAX_SPLIT_PARTS) throw new WbDeliveryWorkflowError(`Максимум ${MAX_SPLIT_PARTS} геймпассов на заказ`, 400, "GAMEPASS_UNRESOLVED");

  const known = new Map<string, ResolvedGamepass>();
  await Promise.all([...new Set(ids)].map(async (id) => {
    try {
      known.set(id, await resolveGamepass(id));
    } catch (error) {
      throw new WbDeliveryWorkflowError(
        `Геймпасс ${id}: ${error instanceof BuyoutError ? error.message : "не удалось прочитать"}`,
        400,
        "GAMEPASS_UNRESOLVED",
      );
    }
  }));
  const busy = await liveOrdersOnPasses(db, [...known.keys()]);

  const passes = ids.map((id) => known.get(id)!);
  // Цена продавца, а не покупателя: региональная скидка не меняет номинал части.
  const shape = denomination
    ? partsByPrice(denomination, passes.map((pass) => ({ gamepassId: String(pass.gamepassId), price: pass.basePriceInRobux || pass.price })))
    : null;
  const mixedOwners = new Set(passes.map((pass) => String(pass.sellerId || pass.sellerName))).size > 1;
  return {
    passes: passes.map((pass, index) => ({
      gamepassId: String(pass.gamepassId),
      name: pass.name,
      price: pass.price,
      isForSale: pass.isForSale,
      amount: shape?.ok ? shape.parts[index].amount : null,
      duplicate: busy.get(String(pass.gamepassId)) ?? null,
    })),
    robloxUsername: passes[0].sellerName,
    denomination,
    need: denomination ? passPriceLabel(denomination) : null,
    priceOk: Boolean(shape?.ok) && (passes.length > 1 || checkGamepassPrice(denomination!, passes[0].price, passes[0].basePriceInRobux).ok),
    refusal: shape && !shape.ok
      ? shape.message
      : mixedOwners
        ? "Геймпассы разных аккаунтов: робуксы придут владельцу каждого пасса. Нужны пассы одного аккаунта."
        : null,
  };
}

/** Opens the ordinary buyout order for a DBS sale by hand.
 *
 * The buyer normally does this themselves by activating the gate code in the
 * bot; when game pass search cannot find their pass, the operator has to. The
 * result is deliberately an ordinary `WbOrder` keyed on the same gate code —
 * `orderSource: WB_DBS` is the only difference — so it lands in the same buyout
 * queue, guards and accounting as every other order rather than in a parallel
 * flow that has to be maintained twice. */
async function createInternalOrder(
  order: ActionOrder,
  actor: string,
  input: { gamepass: string; robloxUsername?: string; force?: boolean; buyer?: string; noClient?: boolean },
): Promise<WbDeliveryActionResponse> {
  const activationCode = order.wbCode?.code ?? null;
  /* 13.12.2026 (владелец): клиента выбираем сразу при создании. Код не
     активирован — без выбранного покупателя заказ ложился на служебную учётку,
     и бот у клиента «не видел заказ». Нет ни TG, ни ВК — это решение оператора
     («только чат WB»), а не молчаливое умолчание. */
  let buyerUserId: string | null = order.wbCode?.userId ?? null;
  if (!buyerUserId) {
    if (input.buyer?.trim()) {
      const user = await resolveBuyerUser(db, input.buyer);
      if (!user) {
        throw new WbDeliveryWorkflowError(
          `Покупатель «${input.buyer}» не найден. Он должен хотя бы раз написать боту — тогда у него появится аккаунт.`,
          404,
          "BUYER_NOT_FOUND",
        );
      }
      buyerUserId = user.id;
    } else if (!input.noClient) {
      throw new WbDeliveryWorkflowError(
        "Укажите покупателя (@username, Telegram ID или ссылку VK) — иначе заказ ляжет на служебную учётку. Нет ни TG, ни ВК — отметьте «Только чат WB».",
        400,
        "BUYER_REQUIRED",
      );
    }
  }
  const existing = activationCode
    ? await db.wbOrder.findUnique({ where: { wbCode: activationCode }, select: { status: true } })
    : null;
  if (!canCreateInternalOrder({
    cancelledAt: order.cancelledAt,
    gateState: order.gateState,
    activationCode,
    internalStatus: existing?.status ?? null,
  })) {
    throw new WbDeliveryWorkflowError(
      order.cancelledAt
        ? "Заказ отменён на WB — выкуп по нему открывать нельзя"
        : existing
          ? `По коду ${activationCode} уже есть заказ (${existing.status})`
          : "Сначала выпустите и отправьте покупателю код гейта — заказ на выкуп привязывается к нему",
      409,
      "CREATE_PRECONDITION",
    );
  }
  const denomination = order.denominationSnapshot;
  if (!denomination) {
    throw new WbDeliveryWorkflowError("Для товара не настроен номинал — сумма заказа неизвестна", 409, "MISSING_DENOMINATION");
  }

  const preview = await previewGamepass(order, input.gamepass);
  // Правило 1500 и сумму набора принудительно не обходим: такой заказ не выкупить.
  if (preview.refusal) throw new WbDeliveryWorkflowError(preview.refusal, 409, "GAMEPASS_REFUSED");
  const { passes } = preview;
  const offSale = passes.find((pass) => !pass.isForSale);
  if (offSale && !input.force) {
    throw new WbDeliveryWorkflowError(`Геймпасс ${offSale.gamepassId} снят с продажи — выкупить его нельзя`, 409, "GAMEPASS_NOT_FOR_SALE");
  }
  if (!preview.priceOk && !input.force) {
    throw new WbDeliveryWorkflowError(
      `Цена геймпасса ${passes[0].price} R$ не сходится с номиналом ${denomination} R$ (${preview.need}). Проверьте пасс или подтвердите создание принудительно.`,
      409,
      "PRICE_MISMATCH",
    );
  }
  const taken = passes.find((pass) => pass.duplicate);
  if (taken?.duplicate && !input.force) {
    throw new WbDeliveryWorkflowError(
      `На геймпасс ${taken.gamepassId} уже есть активный заказ ${taken.duplicate.wbCode} (${taken.duplicate.status})`,
      409,
      "GAMEPASS_DUPLICATE",
    );
  }
  const parts = passes.map((pass) => ({ gamepassId: pass.gamepassId, amount: pass.amount ?? denomination }));
  const passIds = parts.map((part) => part.gamepassId).join(" + ");

  const nick = (input.robloxUsername || preview.robloxUsername || "").trim().replace(/^@/, "") || null;
  const stamp = new Date().toISOString().slice(0, 10);
  const mark = `[DBS MANUAL ${stamp} от ${actor}] заказ WB #${order.wbOrderId}, ${parts.length > 1 ? `набор ${parts.map((part) => part.amount).join(" + ")}` : "геймпасс"} добавлен вручную из раздела DBS`;

  // Та же запись, что у бота, который создаёт заказ из пасса в чате WB (31.10.2026).
  const created = await createDbsBuyoutOrder(db, {
    activationCode: activationCode!,
    wbCodeId: order.wbCodeId!,
    wbCodeUserId: buyerUserId,
    denomination,
    saleAmountKopecks: order.finalPriceKopecks ?? order.priceKopecks ?? null,
    gamepassId: parts[0].gamepassId,
    gamepassUrl: passUrl(parts[0].gamepassId),
    parts,
    nick,
    adminNote: mark,
  });

  await audit(order.id, "INTERNAL_ORDER_CREATED", actor, {
    activationCode,
    gamepassId: passIds,
    robloxUsername: nick,
    denomination,
    livePrice: passes.map((pass) => pass.price).join(" + "),
    forced: Boolean(input.force),
  });
  // Пока код не активирован, `wbCode.userId` пуст, и заказ уезжает на
  // служебный аккаунт. Раньше это происходило молча — и покупатель просто
  // переставал получать что-либо (F3). Теперь об этом говорят вслух.
  if (!buyerUserId) {
    notifyDbsBuyerUnlinked(await dbsRef(db, order.id, order.wbOrderId));
  }
  return {
    ok: true,
    message: `Заказ на выкуп ${activationCode} создан: ${nick ?? "без ника"} · ${denomination} R$ · ${parts.length > 1 ? "геймпассы" : "геймпасс"} ${passIds}`,
    orderId: order.id,
    internalOrderId: created.id,
  };
}

async function mutateStatus(
  order: ActionOrder,
  actor: string,
  action: "confirm" | "deliver" | "receive",
): Promise<WbDeliveryActionResponse> {
  requireLiveFlag("WB_DBS_MUTATIONS_ENABLED", order);
  if (order.completedAt || order.cancelledAt) throw new WbDeliveryWorkflowError("Заказ уже закрыт", 409, "ORDER_TERMINAL");
  if (action === "deliver" && !/confirm/i.test(order.supplierStatus)) {
    throw new WbDeliveryWorkflowError("Сначала подтвердите сборку заказа", 409, "CONFIRM_REQUIRED");
  }
  if (action === "receive" && !canReceiveWbOrder({
    ...order,
    hasLiveSecret: liveSecret(order.deliverySecret),
    secretFailedAttempts: order.deliverySecret?.failedAttempts ?? 0,
  })) {
    throw new WbDeliveryWorkflowError(
      (order.deliverySecret?.failedAttempts ?? 0) >= WB_RECEIVE_MAX_ATTEMPTS
        ? `WB отклонил этот код ${WB_RECEIVE_MAX_ATTEMPTS} раз за 6 часов — запросите у покупателя новый код или закройте доставку вручную в кабинете WB`
        : "Для завершения нужны статус «в доставке» и действующий код доставки",
      409,
      "RECEIVE_PRECONDITION",
    );
  }

  try {
    if (!order.isTest) {
      if (action === "confirm") assertBulkOrderSucceeded(await confirmDbsOrder(order.wbOrderId), order.wbOrderId);
      if (action === "deliver") assertBulkOrderSucceeded(await deliverDbsOrder(order.wbOrderId), order.wbOrderId);
      if (action === "receive") {
        if (!order.deliverySecret) throw new WbDeliveryWorkflowError("Код доставки не найден", 409, "DELIVERY_CODE_MISSING");
        const fresh = await fetchDbsStatuses([order.wbOrderId]);
        const status = fresh.orders.find((row) => row.orderId === order.wbOrderId);
        if (!status || !/deliver/i.test(status.supplierStatus ?? "")) {
          throw new WbDeliveryWorkflowError("WB ещё не показывает заказ в статусе доставки", 409, "WB_STATUS_NOT_DELIVER");
        }
        const code = decryptWbSecret(order.deliverySecret.encryptedValue, "delivery-code");
        assertBulkOrderSucceeded(await receiveDbsOrder(order.wbOrderId, code), order.wbOrderId);
      }
    }
  } catch (error) {
    if (error instanceof WbDeliveryWorkflowError) throw error;
    const unknown = error instanceof WbDeliveryApiError && error.outcomeUnknown;
    const errorCode = unknown ? `${action.toUpperCase()}_OUTCOME_UNKNOWN` : `${action.toUpperCase()}_FAILED`;
    await db.wbMarketplaceOrder.update({ where: { id: order.id }, data: { lastErrorCode: errorCode } });
    if (action === "receive" && order.deliverySecret) {
      await db.wbDeliverySecret.update({
        where: { marketplaceOrderId: order.id },
        data: { failedAttempts: { increment: 1 } },
      }).catch(() => {});
    }
    await audit(order.id, "WB_STATUS_MUTATION_FAILED", actor, { action, outcomeUnknown: unknown });
    throw new WbDeliveryWorkflowError(
      unknown ? "WB не подтвердил результат. Выполните синхронизацию перед повтором." : "WB отклонил изменение статуса",
      502,
      errorCode,
    );
  }

  const now = new Date();
  const data = action === "confirm"
    ? { supplierStatus: "confirm", lastErrorCode: null }
    : action === "deliver"
      ? { supplierStatus: "deliver", lastErrorCode: null }
      : { supplierStatus: "receive", wbStatus: "sold", completedAt: now, lastErrorCode: null };
  await db.$transaction(async (tx) => {
    await tx.wbMarketplaceOrder.update({ where: { id: order.id }, data });
    if (action === "receive") {
      await tx.wbDeliverySecret.update({
        where: { marketplaceOrderId: order.id },
        data: { encryptedValue: "PURGED", consumedAt: now },
      });
    }
  });
  await audit(order.id, `WB_${action.toUpperCase()}_SUCCEEDED`, actor, { isTest: order.isTest });
  return {
    ok: true,
    message: action === "confirm" ? "Сборка подтверждена" : action === "deliver" ? "Заказ переведён в доставку" : "Заказ завершён, секрет удалён",
    orderId: order.id,
  };
}

/** Перевешивает заказ со служебного аккаунта на настоящего покупателя.
 *
 * Нужно, пока покупатель не пришёл по своему коду сам: выкуп, открытый
 * оператором вручную, иначе висит на `Admin` и человек не получает ни
 * уведомлений, ни «Мой заказ» (F3). Оператор вставляет `@username`, Telegram id
 * или ссылку VK — то, что у него под рукой. */
async function linkBuyer(order: ActionOrder, actor: string, raw: string): Promise<WbDeliveryActionResponse> {
  const activationCode = order.wbCode?.code;
  if (!activationCode) {
    throw new WbDeliveryWorkflowError("Гейт по этому заказу ещё не выпущен — привязывать нечего", 409, "GATE_NOT_ISSUED");
  }
  if (!raw.trim()) {
    throw new WbDeliveryWorkflowError("Укажите @username, Telegram ID или ссылку VK покупателя", 400, "BUYER_REQUIRED");
  }
  const user = await resolveBuyerUser(db, raw);
  if (!user) {
    throw new WbDeliveryWorkflowError(
      `Пользователь «${raw}» не найден. Он должен хотя бы раз написать боту — только тогда у него появляется аккаунт.`,
      404,
      "BUYER_NOT_FOUND",
    );
  }
  const result = await linkWbOrderToBuyer(db, activationCode, user.id, actor);
  if (!result.ok) {
    throw new WbDeliveryWorkflowError(
      result.reason === "owned_by_other"
        ? "Этот заказ уже принадлежит другому покупателю — перепривязка отклонена"
        : result.reason === "user_not_found"
          ? "Пользователь не найден"
          : "Заказ по этому коду не найден",
      409,
      result.reason.toUpperCase(),
    );
  }
  if (result.alreadyLinked) {
    return { ok: true, message: `Заказ уже привязан к ${result.display}`, orderId: order.id };
  }
  await audit(order.id, "BUYER_LINKED", actor, { activationCode, userId: result.userId });
  return {
    ok: true,
    message: `Покупатель ${result.display} привязан к заказу ${activationCode} — теперь он получает уведомления`,
    orderId: order.id,
  };
}

export async function performWbDeliveryAction(
  actor: string,
  rawInput: unknown,
): Promise<WbDeliveryActionResponse> {
  const parsed = WbDeliveryActionSchema.safeParse(rawInput);
  if (!parsed.success) throw new WbDeliveryWorkflowError("Некорректные параметры действия", 400, "VALIDATION_ERROR");
  const input = parsed.data;
  if (input.action === "sync") {
    const sync = await runWbDeliverySync(prisma, { force: true });
    // Цикл больше не «всё или ничего»: WB — это два независимых сервиса, и
    // упавший чат не отменяет работу с заказами. Поэтому ошибка здесь означает
    // «часть шагов не прошла», а не «ничего не сделано».
    if (sync.errorCode) {
      throw new WbDeliveryWorkflowError(
        `Синхронизация прошла частично: ${sync.errorCode}. Остальные шаги выполнены — проверьте, отвечает ли WB.`,
        502,
        sync.errorCode,
      );
    }
    return { ok: true, message: "Данные WB синхронизированы", sync };
  }

  const order = await getOrder(input.orderId);
  if (input.action === "request_code" || input.action === "remind_code") {
    /* Потолок напоминаний — решение О7 от 03.09.2026.
       Кнопка «Напомнить» появилась на главной, а оттуда её жмут между делом и
       по нескольку раз: покупатель молчит, и «спросить ещё раз» кажется
       бесплатным. Для нас — да, для него это чужие сообщения в чате WB, за
       которые ставят одну звезду. Три обращения в сутки на заказ — это уже
       настойчиво; четвёртое отказываем текстом, а не молча. */
    const asked24h = await db.wbMarketplaceEvent.count({
      where: {
        marketplaceOrderId: order.id,
        type: { in: ["DELIVERY_CODE_REQUESTED", "DELIVERY_CODE_RECHECK_ASKED"] },
        createdAt: { gte: new Date(Date.now() - 86_400_000) },
      },
    });
    if (asked24h >= WB_CODE_ASK_DAILY_LIMIT) {
      throw new WbDeliveryWorkflowError(
        `Код уже просили ${asked24h} ${asked24h === 1 ? "раз" : "раза"} за сутки — больше нельзя. `
        + "Покупателю пишет ещё и сам WB; если он молчит сутки, заказ разбирают вручную, а не ещё одним сообщением.",
        429,
        "ASK_LIMIT_REACHED",
      );
    }
    await sendText(order, wbCodeRequestMessage(), actor, "request");
    await db.wbMarketplaceOrder.update({
      where: { id: order.id },
      data: { chatState: "CODE_REQUESTED", lastErrorCode: null },
    });
    await audit(order.id, "DELIVERY_CODE_REQUESTED", actor, {
      isTest: order.isTest,
      repeat: input.action === "remind_code",
    });
    return {
      ok: true,
      message: input.action === "remind_code"
        ? `Напомнили про код · ${asked24h + 1} из ${WB_CODE_ASK_DAILY_LIMIT} за сутки`
        : "Инструкция с запросом кода отправлена",
      orderId: order.id,
    };
  }
  if (input.action === "save_delivery_code") {
    if (!input.code) throw new WbDeliveryWorkflowError("Введите 6-значный код", 400, "CODE_REQUIRED");
    await saveDeliveryCode(order, input.code, actor, "manual");
    return { ok: true, message: "Код доставки сохранён и скрыт", orderId: order.id };
  }
  if (input.action === "link_buyer") {
    return linkBuyer(order, actor, input.buyer ?? "");
  }
  if (input.action === "issue_gate") {
    if (!canIssueWbGate({ ...order, hasLiveSecret: liveSecret(order.deliverySecret) })) {
      throw new WbDeliveryWorkflowError("Гейт можно выпустить после получения действующего кода доставки", 409, "ISSUE_PRECONDITION");
    }
    const denomination = order.denominationSnapshot;
    if (!denomination) throw new WbDeliveryWorkflowError("Для товара не настроен номинал", 409, "MISSING_DENOMINATION");
    const issued = await db.$transaction(async (tx) => {
      const locked = await tx.wbMarketplaceOrder.findUnique({ where: { id: order.id }, include: { wbCode: true } });
      if (!locked) throw new WbDeliveryWorkflowError("Заказ не найден", 404, "ORDER_NOT_FOUND");
      if (locked.wbCode) return locked.wbCode;
      const claimed = await tx.wbMarketplaceOrder.updateMany({
        where: { id: order.id, wbCodeId: null, gateState: "NOT_ISSUED" },
        data: { gateState: "ISSUED" },
      });
      if (claimed.count !== 1) throw new WbDeliveryWorkflowError("Код уже выпускается другим оператором", 409, "ISSUE_CONFLICT");
      const code = await createUniqueCode(tx, denomination, order.isTest);
      await tx.wbMarketplaceOrder.update({ where: { id: order.id }, data: { wbCodeId: code.id } });
      return code;
    });
    await audit(order.id, "GATE_CODE_ISSUED", actor, { denomination: issued.denomination, isTest: order.isTest });
    return { ok: true, message: `Гейт ${issued.code} выпущен`, orderId: order.id };
  }
  if (input.action === "send_gate") {
    if (!order.wbCode || order.gateState !== "ISSUED") {
      throw new WbDeliveryWorkflowError("Сначала выпустите уникальный код гейта", 409, "GATE_NOT_ISSUED");
    }
    // То же правило, что и у воркера: сообщение покупателю начинается словами
    // «Заказ подтверждён», а подтверждает заказ не наша кнопка, а WB. Пока
    // доставка не закрыта, отправлять его нельзя ни автоматом, ни руками.
    if (!canSendWbGate(order)) {
      throw new WbDeliveryWorkflowError(
        "Сначала закройте доставку на WB — «Завершить» здесь или в кабинете WB. Покупателю нельзя писать «заказ подтверждён», пока WB не принял код доставки.",
        409,
        "DELIVERY_NOT_CLOSED",
      );
    }
    const claimed = await db.wbMarketplaceOrder.updateMany({
      where: { id: order.id, gateState: "ISSUED" },
      data: { gateState: "SENDING", lastErrorCode: null },
    });
    if (claimed.count !== 1) {
      throw new WbDeliveryWorkflowError("Отправка уже выполняется другим оператором", 409, "GATE_SEND_CONFLICT");
    }
    await audit(order.id, "GATE_SEND_STARTED", actor, { isTest: order.isTest });
    await sendText(
      order,
      wbGateMessage(order.wbCode.code, order.denominationSnapshot, GUIDE_ORIGIN, await orderSiblingFor(order), {
        sharedChat: chatIsShared(order),
      }),
      actor,
      "gate",
    );
    await db.wbMarketplaceOrder.update({
      where: { id: order.id },
      data: { gateState: "SENT", lastErrorCode: null, gateSentAt: new Date() },
    });
    await audit(order.id, "GATE_LINK_SENT", actor, { isTest: order.isTest });
    return { ok: true, message: "Ссылка и код отправлены покупателю", orderId: order.id };
  }
  if (input.action === "mark_served_externally") {
    if (wbGateDelivered(order.gateState)) {
      throw new WbDeliveryWorkflowError("По заказу уже отмечена выдача", 409, "ALREADY_DELIVERED");
    }
    if (order.cancelledAt) throw new WbDeliveryWorkflowError("Заказ отменён", 409, "ORDER_CANCELLED");
    await db.wbMarketplaceOrder.update({
      where: { id: order.id },
      data: { gateState: "SERVED_EXTERNALLY", lastErrorCode: null },
    });
    await audit(order.id, "GATE_SERVED_EXTERNALLY", actor, { isTest: order.isTest });
    return { ok: true, message: "Заказ закрыт как выданный вне системы", orderId: order.id };
  }
  if (input.action === "mark_gate_sent") {
    if (!order.wbCode || !["ISSUED", "SENDING", "SEND_UNKNOWN"].includes(order.gateState)) {
      throw new WbDeliveryWorkflowError("Сначала выпустите уникальный код гейта", 409, "GATE_NOT_ISSUED");
    }
    await db.wbMarketplaceOrder.update({
      where: { id: order.id },
      data: { gateState: "SENT", lastErrorCode: null, gateSentAt: new Date() },
    });
    await audit(order.id, "GATE_MANUALLY_MARKED_SENT", actor, { isTest: order.isTest });
    return { ok: true, message: "Ручная отправка зафиксирована в аудите", orderId: order.id };
  }
  if (input.action === "preview_gamepass") {
    if (!input.gamepass) throw new WbDeliveryWorkflowError("Укажите ссылку или ID геймпасса", 400, "GAMEPASS_REQUIRED");
    return { ok: true, message: "Проверили в Roblox", orderId: order.id, preview: await previewGamepass(order, input.gamepass) };
  }
  if (input.action === "create_internal_order") {
    if (!input.gamepass) throw new WbDeliveryWorkflowError("Укажите ссылку или ID геймпасса", 400, "GAMEPASS_REQUIRED");
    return createInternalOrder(order, actor, {
      gamepass: input.gamepass,
      robloxUsername: input.robloxUsername,
      force: input.force,
      buyer: input.buyer,
      noClient: input.noClient,
    });
  }
  if (input.action === "revoke_gate") {
    /* Единственный выход из «Нужна проверка» для отменённого заказа. До
       12.09.2026 его не было вовсе: снятие требовало закрытого внутреннего
       заказа, то есть код сначала нужно было дать активировать. */
    const result = await revokeGateCode(db, {
      marketplaceOrderId: order.id,
      wbOrderId: order.wbOrderId,
      actor,
    });
    if (!result.ok) throw new WbDeliveryWorkflowError(result.error, 409, "REVOKE_REFUSED");
    await audit(order.id, "GATE_REVOKED", actor, { activationCode: result.code, isTest: order.isTest });
    await refreshDbsCard(db, order.id).catch(() => {});
    return { ok: true, message: `Код ${result.code} аннулирован — предъявить его больше нельзя`, orderId: order.id };
  }
  if (input.action === "request_cancel") {
    const result = await requestWbOrderCancel(db, { orderId: order.id, actor });
    if (!result.ok) throw new WbDeliveryWorkflowError(result.error, 409, result.code);
    return {
      ok: true,
      message: result.already
        ? "Заказ уже в режиме отмены"
        : result.hasCode
          ? "Режим отмены включён — код доставки уже у нас, он пришёл в Telegram; отклоните заказ в кабинете WB"
          : result.askedBuyer
            ? "Режим отмены включён — покупателя попросили прислать код доставки"
            : "Режим отмены включён, но сообщение покупателю не ушло — попросите код вручную",
      orderId: order.id,
    };
  }
  if (input.action === "resume_cancel") {
    const result = await resumeWbOrderCancel(db, { orderId: order.id, actor });
    if (!result.ok) throw new WbDeliveryWorkflowError(result.error, 409, result.code);
    return { ok: true, message: "Отмена снята — заказ идёт обычным путём", orderId: order.id };
  }
  if (input.action === "send_message") {
    if (!input.message) throw new WbDeliveryWorkflowError("Введите сообщение", 400, "MESSAGE_REQUIRED");
    // Ключ API в чат WB с 29.11.2026 отправлять можно (владелец: не секрет).
    await sendText(order, input.message, actor, "message");
    await audit(order.id, "CHAT_MESSAGE_SENT", actor, { length: input.message.length, isTest: order.isTest });
    return { ok: true, message: "Сообщение отправлено", orderId: order.id };
  }
  return mutateStatus(order, actor, input.action);
}
