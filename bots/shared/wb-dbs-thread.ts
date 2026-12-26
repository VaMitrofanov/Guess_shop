import crypto from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  GATE_NOT_ISSUED_ALERT_MS,
  wbDeliverySecretIsLive,
  wbGateDelivered,
  wbOrderAgeHours,
} from "./wb-delivery-policy";
import { isLoud } from "./admin-route";
import { autoReceiveHeld } from "./wb-auto-receive-signals";
import {
  pushDbsCard,
  renderDbsCard,
  type DbsCardState,
  type DbsRef,
} from "./wb-delivery-admin-notify";
import { mskTime } from "./notify-format";
import { orderCardRoots } from "./order-thread";
import { escapeHtml } from "./notify";
import { identityLinesFor } from "./buyer-identity";
import { codeCardName } from "./wb-question-templates";
import { exactName } from "./search-keys";

/**
 * Живая карточка DBS-заказа и нить вокруг неё.
 *
 * Живёт отдельно от `wb-delivery-sync` по одной причине: карточку читают и
 * дополняют все три приложения — воркер на TG, VK-бот и сайт, — а сам воркер
 * тянет за собой `wb-delivery-api` и `zod`, которых нет в образе VK-бота. Один
 * импорт «за компанию» уронил VK-бота в проде (`MODULE_NOT_FOUND: zod`,
 * 02.09.2026), потому что образы ботов собираются по своим `package.json`.
 *
 * Здесь только карточка: prisma, политика (без импортов) и отправка в Telegram.
 */

type Db = PrismaClient;

/** Код ошибки без стека и без чувствительных данных — в лог уходит он один. */
function safeErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code) return code;
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" && name ? name : "unknown";
}

/** Событие заказа. Локальная копия `audit` из воркера: тянуть весь воркер ради
 * одного upsert — ровно та связь, из-за которой этот модуль и появился. */
async function noteEvent(
  db: Db,
  marketplaceOrderId: string,
  type: string,
  idempotencyKey: string,
  payload: Record<string, string | number | boolean | null>,
  /** Переписать payload у уже записанного шага. Нужно там, где второй заход
   *  знает БОЛЬШЕ первого: вход покупателя пишется по коду и в первый раз мог
   *  прийти без имени, а карточка собирается только из событий. */
  overwrite = false,
) {
  await db.wbMarketplaceEvent.upsert({
    where: { idempotencyKey },
    create: { marketplaceOrderId, type, idempotencyKey, actor: "wb-thread", payload },
    update: overwrite ? { payload } : {},
  });
}

/** Ссылка на заказ для уведомления: ключи единой шапки плюс id живой карточки
 * у каждого админа — то, к чему сообщение пришивается ответом.
 *
 * Один маленький запрос на уведомление: уведомления редки (все тихие шаги
 * живут в самой карточке), а без id карточки ветка не собирается.
 * Не бросает никогда — сообщение о деньгах важнее своего оформления. */
const DBS_REF_SELECT = {
  wbOrderId: true,
  buyerName: true,
  denominationSnapshot: true,
  priceKopecks: true,
  finalPriceKopecks: true,
  adminCardMessages: true,
  wbCode: { select: { code: true } },
} as const;

/** `adminCardMessages` — свободный JSON, поэтому форма проверяется на входе. */
function cardMessagesOf(raw: unknown): Record<string, number> | null {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, number>
    : null;
}

export async function dbsRef(db: Db, orderId: string, fallbackWbOrderId: string): Promise<DbsRef> {
  try {
    const row = await db.wbMarketplaceOrder.findUnique({
      where: { id: orderId },
      select: DBS_REF_SELECT,
    });
    if (!row) return { wbOrderId: fallbackWbOrderId };
    const code = row.wbCode?.code ?? null;
    // Две карточки в двух темах: доставка — в «Ленте», «ждёт выкупа» — в «Сделать».
    const cards = { ...(code ? await orderCardRoots(db, code) : null), ...cardMessagesOf(row.adminCardMessages) };
    return {
      wbOrderId: row.wbOrderId,
      code,
      denomination: row.denominationSnapshot,
      priceKopecks: row.finalPriceKopecks ?? row.priceKopecks,
      buyerName: row.buyerName,
      cardMessages: Object.keys(cards).length > 0 ? cards : null,
    };
  } catch {
    return { wbOrderId: fallbackWbOrderId };
  }
}

/** Подписи этапов для живой карточки. Берутся из аудита — он и так пишет
 * каждый шаг, так что второй источник правды заводить не нужно. */
const CARD_STEP: Record<string, string> = {
  ORDER_SYNCED: "заказ принят",
  DELIVERY_CODE_REQUESTED: "запрошен код доставки",
  DELIVERY_CODE_CAPTURED: "код получен",
  DELIVERY_CODE_REJECTED: "WB не принял код — просим новый",
  WB_CONFIRM_SUCCEEDED: "передан на сборку",
  WB_DELIVER_SUCCEEDED: "передан в доставку",
  WB_RECEIVE_SUCCEEDED: "доставка закрыта",
  AUTO_GATE_ISSUED_AND_SENT: "гейт отправлен",
  GATE_CODE_ISSUED: "гейт выпущен",
  GATE_LINK_SENT: "гейт отправлен",
  GATE_REMINDER_SENT: "напоминание покупателю",
  GATE_SERVED_EXTERNALLY: "выдан вне системы",
  INTERNAL_ORDER_CREATED: "выкуп открыт вручную",
  BUYER_LINKED: "покупатель привязан",
  BUYER_SIGNED_IN: "вошёл на сайт",
  WB_ORDER_CANCELLED: "отменён на WB",
  CANCEL_REQUESTED: "запрошена отмена",
  CANCEL_RESUMED: "отмена снята — продолжаем",
  CANCEL_CODE_HELD: "код для отмены получен",
};

/** Кто пришёл по гейту — из последнего события входа.
 *
 * Личность покупателя живёт в карточке, а не в отдельном сообщении: строки
 * «👤 Имя» и «🆔 VK ID» сами по себе не называют ни заказ, ни код, и рядом с
 * карточкой читались как чужие (скрин владельца по NGS22UR, 05.09.2026). */
function cardBuyerOf(events: { type: string; payload: unknown }[]): DbsCardState["buyer"] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.type !== "BUYER_SIGNED_IN") continue;
    const payload = (event.payload ?? {}) as { channel?: string; display?: string; url?: string; isNew?: boolean };
    if (!payload.display) return null;
    return {
      display: payload.display,
      url: typeof payload.url === "string" && payload.url ? payload.url : null,
      channel: payload.channel ?? "—",
      isNew: payload.isNew === true,
    };
  }
  return null;
}

/** Подпись этапа. У входа на сайт важен канал — «вошёл на сайт (VK)»: по нему
 * оператор понимает, в каком боте искать покупателя. */
function cardStepLabel(event: { type: string; payload: unknown }): string | null {
  const base = CARD_STEP[event.type];
  if (!base) return null;
  if (event.type !== "BUYER_SIGNED_IN") return base;
  const channel = (event.payload as { channel?: string } | null)?.channel;
  return channel ? `${base} (${channel})` : base;
}

/** Одна живая карточка на заказ (Э5-B).
 *
 * Состояние выводится из строки заказа, а не из того, кто её вызвал: карточка
 * не может разойтись с реальностью, даже если какой-то переход прошёл мимо
 * уведомления.
 *
 * Отдельные сообщения при этом никуда не делись — но только громкие.
 * Редактирование сообщения в Telegram **не даёт уведомления**, поэтому всё,
 * что требует человека, обязано приходить отдельным сообщением, а карточка
 * остаётся местом, где видно текущее состояние без листания. */
export async function refreshDbsCard(db: Db, orderId: string) {
  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: {
      wbCode: { select: { code: true } },
      deliverySecret: { select: { consumedAt: true, encryptedValue: true, expiresAt: true, receivedAt: true } },
      events: { orderBy: { createdAt: "asc" }, take: 40 },
    },
  });
  if (!order || order.isTest) return;

  // Заказ на выкуп — вторая половина жизни того же заказа. Карточка обрывалась
  // на «покупатель активирует код в боте», и всё, что дальше (ссылка, очередь,
  // выкуп), приходило отдельными сообщениями: одно дело выглядело как четыре.
  const buyout = order.wbCode?.code ? await buyoutStateOf(db, order.wbCode.code) : null;

  const hasLiveSecret = wbDeliverySecretIsLive(order.deliverySecret);
  const existing = cardMessagesOf(order.adminCardMessages);
  const headline = dbsCardHeadline(order, hasLiveSecret, order.deliverySecret?.receivedAt ?? null, buyout, autoReceiveHeld(order.events));
  // Карточку открываем, только когда нужен человек: штатный путь виден в пульте,
  // а «ждёт выкупа» — карточка в «Сделать» (`order-card-live.ts`), вторая рядом
  // с ней лишняя. Уже открытую ведём до финала.
  const inBuyoutQueue = headline.marker === "action" && !order.cancelRequestedAt;
  if (!Object.keys(existing ?? {}).length && (inBuyoutQueue || !isLoud(headline.marker))) return;
  // Шкала этапов (15.11.2026): первый непройденный — текущий.
  const passed = [
    order.chatState !== "WAITING_BUYER_CHAT",
    hasLiveSecret || Boolean(order.completedAt),
    wbGateDelivered(order.gateState),
    Boolean(buyout && (buyout.hasGamepass || ["PENDING", "IN_PROGRESS", "COMPLETED"].includes(buyout.status))),
    buyout?.status === "COMPLETED",
  ];
  const current = passed.indexOf(false);
  const steps = ["чат", "код", "гейт", "пасс", "выкуп"].map((label, index) => ({
    label,
    state: (passed[index] ? "done" : index === current ? "current" : "todo") as "done" | "current" | "todo",
  }));
  const state: DbsCardState = {
    steps,
    wbOrderId: order.wbOrderId,
    buyerName: order.buyerName,
    denomination: order.denominationSnapshot,
    priceKopecks: order.finalPriceKopecks ?? order.priceKopecks,
    activationCode: order.wbCode?.code ?? null,
    ...headline,
    buyer: cardBuyerOf(order.events),
    // Кто это у нас в TG/VK (12.11.2026): единый профиль покупателя WB ↔ боты.
    related: [
      ...(await relatedOrderLines(db, order).catch(() => [])),
      ...(await identityLinesFor(db, order.id)),
    ],
    timeline: [
      ...order.events
        .map((event) => ({ at: event.createdAt, label: cardStepLabel(event) }))
        .filter((row): row is { at: Date; label: string } => Boolean(row.label)),
      /* Шаги выкупа берутся из самого заказа, а не из отдельных событий:
         статус меняют пять разных путей (TWA, бот, воркер, сайт, скрипты), и
         каждый пришлось бы инструментировать — а расходиться они начали бы в
         первый же день. Выведенное состояние соврать не может. */
      ...(buyout?.pendingAt ? [{ at: buyout.pendingAt, label: "ссылка получена — в очереди на выкуп" }] : []),
      ...(buyout?.completedAt ? [{ at: buyout.completedAt, label: "выкуплен" }] : []),
    ]
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map((row) => `${mskTime(row.at)}  ${row.label}`)
      // Один и тот же шаг может записаться дважды (например, повторный запрос
      // кода) — в карточке это шум, а не информация.
      .filter((row, index, all) => all.indexOf(row) === index)
      .slice(-8),
  };

  // Один захваченный код вызывает refresh трижды за секунду — из auto-receive,
  // из auto-gate и из самого захвата. Два последних вызова видят то же самое
  // состояние, и пересылать по ним карточку незачем: если id сообщения по
  // какой-то причине не сохранился, каждый такой вызов превращается в дубль.
  const hash = dbsCardHash(renderDbsCard(state));
  if (order.adminCardHash === hash && existing && Object.keys(existing).length) return;

  const updated = await pushDbsCard(state, existing);
  await db.wbMarketplaceOrder.update({
    where: { id: orderId },
    data: { adminCardMessages: updated, adminCardHash: hash },
  }).catch(() => {});
}

/** Окно, в котором отдельная покупка с тем же именем — вероятно тот же человек. */
const SAME_BUYER_WINDOW_MS = 2 * 60 * 60_000;

/** Строки «связанные заказы» для живой карточки (см. `DbsCardState.related`). */
async function relatedOrderLines(
  db: Db,
  order: { id: string; wbOrderId: string; orderUid: string | null; buyerName: string | null; isTest: boolean; wbCreatedAt: Date | null; firstSeenAt: Date },
): Promise<string[]> {
  const label = (o: { wbOrderId: string; denominationSnapshot: number | null; wbCode: { code: string } | null }) =>
    [o.wbCode?.code ?? `WB ${o.wbOrderId}`, o.denominationSnapshot ? `${o.denominationSnapshot} R$` : null].filter(Boolean).join(" ");
  const lines: string[] = [];
  const select = { id: true, wbOrderId: true, denominationSnapshot: true, wbCode: { select: { code: true } } } as const;
  if (order.orderUid) {
    const basket = await db.wbMarketplaceOrder.findMany({
      where: { orderUid: order.orderUid, isTest: order.isTest },
      select,
    });
    if (basket.length > 1) {
      const sorted = [...basket].sort((a, b) => a.wbOrderId.length - b.wbOrderId.length || a.wbOrderId.localeCompare(b.wbOrderId));
      const index = sorted.findIndex((o) => o.id === order.id) + 1;
      const others = sorted.filter((o) => o.id !== order.id).map(label);
      lines.push(`🧺 заказ ${index} из ${sorted.length} одной покупки · ещё: ${others.join(", ")}`);
    }
  }
  const at = order.wbCreatedAt ?? order.firstSeenAt;
  if (order.buyerName) {
    const near = await db.wbMarketplaceOrder.findMany({
      where: {
        isTest: order.isTest,
        id: { not: order.id },
        buyerNameLower: exactName(order.buyerName),
        denominationSnapshot: { not: null },
        ...(order.orderUid ? { NOT: { orderUid: order.orderUid } } : {}),
        wbCreatedAt: { gte: new Date(at.getTime() - SAME_BUYER_WINDOW_MS), lte: new Date(at.getTime() + SAME_BUYER_WINDOW_MS) },
      },
      select,
      take: 3,
    });
    if (near.length) {
      lines.push(`👥 возможно, тот же покупатель (то же имя, отдельная покупка рядом по времени): ${near.map(label).join(", ")}`);
    }
  }
  return lines;
}

/**
 * Покупатель дошёл по гейт-ссылке до сайта и вошёл.
 *
 * Раньше на это уходила отдельная карточка «📦 ЗАКАЗ …» — третье сообщение об
 * одном и том же заказе, да ещё и единственное, которое не знало номера WB
 * (скрин владельца, 01.09.2026). Для DBS-заказа это не задача, а шаг воронки,
 * и место ему — в таймлайне живой карточки.
 *
 * Ключ идемпотентности один на заказ: повторные входы таймлайн не засоряют.
 * Возвращает true, если заказ действительно DBS и шаг записан, — тогда
 * отдельную карточку слать не нужно.
 */
export async function noteDbsBuyerSignedIn(
  db: Db,
  activationCode: string,
  channel: string,
  buyer?: { display?: string | null; url?: string | null; isNew?: boolean },
): Promise<boolean> {
  try {
    const order = await db.wbMarketplaceOrder.findFirst({
      where: { wbCode: { code: activationCode } },
      select: { id: true, isTest: true },
    });
    if (!order || order.isTest) return false;
    await noteEvent(db, order.id, "BUYER_SIGNED_IN", `buyer-signed-in:${order.id}`, {
      channel,
      // Имя и ссылка кладутся в событие, потому что карточка собирается ТОЛЬКО
      // из событий: второго источника правды у неё нет и заводить его нельзя.
      display: buyer?.display ?? null,
      url: buyer?.url ?? null,
      isNew: buyer?.isNew ?? false,
    }, Boolean(buyer?.display));
    await refreshDbsCard(db, order.id);
    return true;
  } catch (error) {
    console.error("[WbDbsSync] buyer sign-in note failed:", safeErrorCode(error));
    return false;
  }
}

/** Состояние выкупа по коду гейта. Отдельный запрос: связь между доставкой и
 *  выкупом идёт через код (`WbMarketplaceOrder.wbCode` → `WbOrder.wbCode`),
 *  отношения в схеме между ними нет. Никогда не бросает: карточка доставки
 *  обязана собраться и тогда, когда выкупа ещё нет. */
type BuyoutState = {
  status: string;
  heldAt: Date | null;
  heldReason: string | null;
  buyoutErrorCode?: string | null;
  rejectionReason?: string | null;
  hasGamepass: boolean;
  pendingAt: Date | null;
  completedAt: Date | null;
};

async function buyoutStateOf(db: Db, code: string): Promise<BuyoutState | null> {
  try {
    const row = await db.wbOrder.findUnique({
      where: { wbCode: code },
      select: {
        status: true, heldAt: true, heldReason: true, gamepassUrl: true,
        buyoutErrorCode: true, rejectionReason: true,
        pendingAt: true, completedAt: true,
        splitGamepasses: { select: { id: true }, take: 1 },
      },
    });
    if (!row) return null;
    return {
      status: row.status,
      heldAt: row.heldAt,
      heldReason: row.heldReason,
      buyoutErrorCode: row.buyoutErrorCode,
      rejectionReason: row.rejectionReason,
      hasGamepass: Boolean(row.gamepassUrl) || row.splitGamepasses.length > 0,
      pendingAt: row.pendingAt,
      completedAt: row.completedAt,
    };
  } catch {
    return null;
  }
}

/** Обновить карточку по коду гейта — вход для отправителей, которые знают код,
 *  но не знают id заказа доставки (карточки выкупа на сайте и в ботах). */
export async function refreshDbsCardByCode(db: Db, code: string | null | undefined) {
  if (!code) return;
  try {
    const order = await db.wbMarketplaceOrder.findFirst({
      where: { wbCode: { code } },
      select: { id: true },
    });
    if (order) await refreshDbsCard(db, order.id);
  } catch (error) {
    console.error("[WbDbsSync] card refresh by code failed:", safeErrorCode(error));
  }
}

/** Короткий отпечаток текста карточки. Не крипто — только «изменилось или нет». */
function dbsCardHash(text: string): string {
  return crypto.createHash("sha256").update(text).digest("base64url").slice(0, 22);
}

/** Заголовок карточки: маркер, что произошло и что дальше. Порядок проверок
 * повторяет `wbDeliveryStage`, чтобы карточка и консоль никогда не расходились
 * в оценке одного и того же заказа. */
function dbsCardHeadline(
  order: {
    cancelledAt: Date | null;
    completedAt: Date | null;
    cancelRequestedAt?: Date | null;
    cancelRequestedBy?: string | null;
    lastErrorCode: string | null;
    gateState: string;
    chatState: string;
    supplierStatus: string;
    denominationSnapshot: number | null;
    nmId?: number | null;
    vendorCode?: string | null;
    wbCreatedAt: Date | null;
    firstSeenAt: Date;
  },
  hasLiveSecret: boolean,
  codeReceivedAt: Date | null,
  buyout?: BuyoutState | null,
  /** Воркер придержал доставку для человека (`AUTO_RECEIVE_HELD`, 21.11.2026). */
  held = false,
): Pick<DbsCardState, "marker" | "title" | "next"> {
  if (order.cancelledAt) {
    return { marker: "cancelled", title: "отменён на WB", next: "деньги вернулись покупателю" };
  }
  // Режим отмены важнее любой другой строки: пока он стоит, код доставки не
  // закрывает доставку, и оператор должен видеть, чего ждёт заказ.
  if (order.cancelRequestedAt && !order.completedAt) {
    const who = "отмена заказа";
    return hasLiveSecret
      ? { marker: "urgent", title: `${who} — код получен`, next: "отклонить заказ в кабинете WB кодом из консоли DBS" }
      : { marker: "action", title: who, next: "ждём от покупателя код доставки — придёт сюда, доставку бот не закроет" };
  }
  if (!order.denominationSnapshot) {
    // Карточки кодов ведут руками: номинала у них нет намеренно, а о покупателе,
    // которому не ответили, зовёт `wb-manual-chat-alert.ts`.
    const codes = codeCardName(order);
    if (codes) return { marker: "progress", title: `${codes} — ведём вручную`, next: null };
    return { marker: "urgent", title: "номинал не найден", next: "добавить товар в каталог — иначе гейт не выпустить" };
  }
  // Отказ по коду — не «ошибка синхронизации»: у неё другой ответ, и оператору
  // важно видеть, что покупателя уже попросили прислать код заново.
  if (order.lastErrorCode === "DELIVERY_CODE_REJECTED") {
    return {
      marker: "urgent",
      title: "WB не принял код доставки",
      next: "просим у покупателя новый код — гейт придержан до закрытия доставки",
    };
  }
  if (order.lastErrorCode) {
    return { marker: "urgent", title: `ошибка ${order.lastErrorCode}`, next: "сверить кабинет WB и синхронизировать заказ" };
  }
  if (wbGateDelivered(order.gateState) && order.completedAt) {
    /* Доставка закрыта — дальше карточку ведёт сам заказ на выкуп. Пока этой
       ветки не было, карточка навсегда застывала на «покупатель активирует
       код в боте», даже когда заказ уже был выкуплен. */
    if (buyout) return buyoutHeadline(buyout);
    return { marker: "done", title: "доставка закрыта, гейт отправлен", next: "покупатель активирует код в боте" };
  }
  if (wbGateDelivered(order.gateState)) {
    return { marker: "progress", title: "гейт отправлен", next: "закрываю доставку на WB" };
  }
  if (order.completedAt) {
    // Код уходит следующим шагом, через секунду. До 26.12.2026 эта секунда была
    // 🔴 — и карточка заводилась почти каждому штатному заказу.
    if (Date.now() - order.completedAt.getTime() < GATE_NOT_ISSUED_ALERT_MS) {
      return { marker: "progress", title: "доставка закрыта", next: "отправляю гейт" };
    }
    return { marker: "urgent", title: "закрыт на WB, но гейт не выдан", next: "<b>выпустить и отправить код</b> — деньги уже приняты" };
  }
  if (hasLiveSecret) {
    // Заказ старше окна: бот держит доставку намеренно, и карточка обязана
    // говорить это прямо — иначе оператор ждёт закрытия, которого не будет.
    if (codeReceivedAt && held) {
      return {
        marker: "urgent",
        title: "код получен, доставка НЕ закрыта",
        next: `<b>решать вручную</b>: заказу ${wbOrderAgeHours(order, codeReceivedAt)} ч, есть заявка или просьба об отмене — закрыть доставку в кабинете WB или отклонить`,
      };
    }
    return { marker: "progress", title: "код получен", next: "закрываю доставку на WB — гейт уйдёт сразу после этого" };
  }
  if (order.chatState === "CODE_REQUESTED" || order.chatState === "REQUEST_SEND_UNKNOWN") {
    return { marker: "waiting", title: "ждём код доставки", next: "покупатель пришлёт 5–6 цифр в чат WB" };
  }
  if (order.chatState === "READY") {
    return { marker: "waiting", title: "чат открыт", next: "автозапрос кода доставки" };
  }
  return { marker: "progress", title: "заказ принят", next: "ждём, когда покупатель откроет чат WB" };
}

/** Заголовок карточки во второй половине жизни заказа — после активации кода.
 *  Порядок веток тот же, что у `primaryActionFor` в админке: сначала то, что
 *  выключает заказ из работы, потом то, что требует человека. */
function buyoutHeadline(buyout: BuyoutState): Pick<DbsCardState, "marker" | "title" | "next"> {
  if (buyout.heldAt) {
    return {
      marker: "urgent",
      title: "заморожен — не выкупать",
      next: buyout.heldReason ? `причина: ${escapeHtml(buyout.heldReason)}` : "разморозить в админке, если причина снята",
    };
  }
  switch (buyout.status) {
    case "AWAITING_GAMEPASS":
      return { marker: "waiting", title: "код активирован — ждём геймпасс", next: "покупатель присылает ссылку — бот напомнит трижды" };
    case "PENDING":
    case "IN_PROGRESS":
      return { marker: "action", title: "в очереди на выкуп", next: "выкупить в TWA" };
    case "COMPLETED": {
      /* Робуксы после выкупа лежат у Roblox в Pending, и срок решает он (с
         26.10.2026 мы его не называем — Roblox держит дольше 7 дней). */
      if (!buyout.completedAt) return { marker: "done", title: "выкуплен", next: "ждём отзыв" };
      return { marker: "done", title: "выкуплен", next: "робуксы в Pending у Roblox — ждём отзыв" };
    }
    case "ERROR":
      return { marker: "urgent", title: "ошибка выкупа", next: buyout.buyoutErrorCode ? `код ошибки ${buyout.buyoutErrorCode} — разобрать во вкладке «Заказы»` : "разобрать во вкладке «Заказы»" };
    case "REJECTED":
      // У ⚫ строку «что дальше» формат не показывает — причина идёт в заголовок.
      return {
        marker: "cancelled",
        title: buyout.rejectionReason && buyout.rejectionReason !== "не указана"
          ? `заказ отменён: ${escapeHtml(buyout.rejectionReason.slice(0, 90))}`
          : "заказ отменён",
        next: "деньги за карту остаются у WB — сверить с покупателем",
      };
    default:
      return { marker: "progress", title: "код активирован", next: "покупатель проходит инструкцию" };
  }
}
