/* ─────────────────────────────────────────────────────────────────────────────
   🎟 Ссылка с кодом активации: отправить после закрытия доставки и убедиться, что она
   появилась в чате.
   ───────────────────────────────────────────────────────────────────────── */

import { generateWbActivationCode } from "../wb-activation-code";
import { wbGateMessage, wbSiblingPosition, WB_GATE_MESSAGE_LEAD, type WbOrderSibling } from "../wb-gate-link";
import { sendBuyerChatMessage } from "../wb-delivery-api";
import { decryptWbSecret } from "../wb-delivery-crypto";
import { GATE_NOT_ISSUED_ALERT_MS, canSendWbGate } from "../wb-delivery-policy";
import { notifyDbsGateNotIssued, notifyDbsGateUndelivered } from "../wb-delivery-admin-notify";
import { dbsRef, refreshDbsCard } from "../wb-dbs-thread";
import { resolveWbOrderChat } from "../wb-order-chat";
import { audit, type Db, GUIDE_ORIGIN, safeErrorCode } from "./core";

export const SIBLING_CODE_EVENT = "DELIVERY_CODE_FROM_SIBLING";

/** Есть ли у заказа код, пришедший из соседнего чата (для текста гейта). */
async function hasSiblingCode(db: Db, orderId: string): Promise<boolean> {
  const n = await db.wbMarketplaceEvent.count({
    where: { marketplaceOrderId: orderId, type: SIBLING_CODE_EVENT },
  }).catch(() => 0);
  return n > 0;
}

/** Гейт за закрытой доставкой — вторым проходом, а не только в момент захвата
 * кода.
 *
 * Закрытие может состояться позже прихода кода: WB лагает, оператор закрывает
 * заказ руками в кабинете, попытка проходит на четвёртой минуте. Во всех этих
 * случаях покупателю всё равно нужно выдать код, и раньше это делал человек.
 *
 * Окно — сутки: старый заказ, закрытый когда-то без гейта, не должен внезапно
 * получить выдачу от прохода, который включили сегодня. */
const CLOSED_GATE_WINDOW_MS = 24 * 60 * 60_000;

export async function dispatchGatesForClosedOrders(db: Db) {
  if (process.env.WB_DBS_AUTO_GATE !== "true") return;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;
  const closed = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      cancelledAt: null,
      wbCodeId: null,
      gateState: "NOT_ISSUED",
      denominationSnapshot: { not: null },
      completedAt: { gte: new Date(Date.now() - CLOSED_GATE_WINDOW_MS) },
    },
    select: { id: true, wbOrderId: true, completedAt: true },
    orderBy: { completedAt: "asc" },
    take: 25,
  });
  for (const order of closed) {
    await tryAutoGate(db, order.id, order.wbOrderId);
    await alertGateNotIssued(db, order);
  }
  await dispatchBasketOrphans(db);
}

/** Сколько назад ищем осиротевшие заказы корзин. Хватает на все три известных
 * (самый старый — 20.10.2026), а один и тот же заказ дважды не выдаётся. */
const BASKET_ORPHAN_WINDOW_MS = 45 * 24 * 60 * 60_000;

/**
 * Заказ корзины, закрытый без кода, потому что у него не было своего чата WB.
 *
 * Суточное окно `dispatchGatesForClosedOrders` бережёт старые заказы от
 * внезапной выдачи. Сирота корзины — другое дело: соседу код выдали, а этому
 * покупателю — нет, хотя он заплатил за оба (6078220950, 6107415702 —
 * октябрь 2026). Выдаём только если у соседа по покупке код уже есть: значит,
 * покупатель на связи в этом чате и ждёт.
 */
async function dispatchBasketOrphans(db: Db) {
  const orphans = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      cancelledAt: null,
      cancelRequestedAt: null,
      claimOpenedAt: null,
      wbCodeId: null,
      gateState: "NOT_ISSUED",
      denominationSnapshot: { not: null },
      orderUid: { not: null },
      completedAt: {
        gte: new Date(Date.now() - BASKET_ORPHAN_WINDOW_MS),
        lt: new Date(Date.now() - CLOSED_GATE_WINDOW_MS),
      },
    },
    select: { id: true, wbOrderId: true, orderUid: true },
    take: 10,
  });
  for (const order of orphans) {
    const servedSibling = await db.wbMarketplaceOrder.count({
      where: { orderUid: order.orderUid, id: { not: order.id }, wbCodeId: { not: null } },
    });
    if (servedSibling === 0) continue;
    await tryAutoGate(db, order.id, order.wbOrderId);
  }
}

/**
 * Доставка закрыта, деньги у нас, а кода у покупателя нет — и выдача сама не
 * справилась. До 12.11.2026 такой заказ молчал: три покупательницы корзин
 * (6078220950, 6107415702, 6254423598) остались без второго заказа, и никто из
 * админов об этом не узнал. Один громкий сигнал на заказ.
 */
async function alertGateNotIssued(db: Db, order: { id: string; wbOrderId: string; completedAt: Date | null }) {
  if (!order.completedAt || Date.now() - order.completedAt.getTime() < GATE_NOT_ISSUED_ALERT_MS) return;
  const fresh = await db.wbMarketplaceOrder.findUnique({ where: { id: order.id }, select: { wbCodeId: true } });
  if (!fresh || fresh.wbCodeId) return;
  const key = `gate-not-issued:${order.id}`;
  const already = await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: key }, select: { id: true } });
  if (already) return;
  await audit(db, order.id, "GATE_NOT_ISSUED", key, {});
  notifyDbsGateNotIssued(await dbsRef(db, order.id, order.wbOrderId));
}

/** Эху гейта даётся три минуты: лента событий догоняет отправку за 3–10 с. */
const GATE_ECHO_GRACE_MS = 3 * 60_000;
/** Дальше трёх часов не смотрим: там уже работают напоминания по гейту. */
const GATE_ECHO_WINDOW_MS = 3 * 60 * 60_000;

/**
 * Дошёл ли гейт до покупателя — по эху в ленте чата WB, а не по ответу API.
 *
 * 27.09.2026 три выдачи из 34 получили HTTP 200 и `gateState=SENT`, а в ленте
 * WB сообщения не было: покупатель `5890328310` остался без кода и думал, что
 * всё в порядке, как и мы. Эхо своих сообщений WB присылает `sender=seller`
 * через 3–10 с, поэтому его отсутствие через три минуты — сигнал.
 *
 * Сюда же попадает гейт, чья отправка упала (`AUTO_GATE_SEND_FAILED`): такой
 * заказ застревал в `ISSUED`, и повтора не было никакого.
 *
 * Один повтор; если и он без эха — тревога админам, один раз. Дубль
 * сообщения покупателю дешевле, чем код, который так и не пришёл.
 * Зовётся только после успешного `chat-events`: без свежей ленты отсутствие
 * эха ничего не значит.
 */
export async function verifyGateDelivery(db: Db) {
  if (process.env.WB_DBS_AUTO_GATE !== "true") return;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;
  const now = Date.now();
  const candidates = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      cancelledAt: null,
      gateState: { in: ["SENT", "ISSUED"] },
      // Сирота корзины старше суток (12.11.2026) тоже должен получить повтор:
      // её первая отправка упала, а окно по закрытию давно прошло.
      OR: [
        { completedAt: { gte: new Date(now - CLOSED_GATE_WINDOW_MS) } },
        { gateSentAt: { gte: new Date(now - GATE_ECHO_WINDOW_MS) } },
        { gateState: "ISSUED", updatedAt: { gte: new Date(now - GATE_ECHO_WINDOW_MS) } },
      ],
      wbCode: { is: { status: "AVAILABLE" } },
    },
    include: {
      wbCode: true,
      chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 },
    },
    take: 50,
  });

  for (const order of candidates) {
    // С какого момента ждём эхо: для SENT — с отправки, для ISSUED — с
    // записанного провала. ISSUED без провала — это отправка прямо сейчас.
    let since: Date | null = order.gateState === "SENT" ? order.gateSentAt : null;
    if (order.gateState === "ISSUED") {
      const failed = await db.wbMarketplaceEvent.findUnique({
        where: { idempotencyKey: `auto-gate-fail:${order.id}` },
        select: { createdAt: true },
      });
      since = failed?.createdAt ?? null;
    }
    if (!since) continue;
    const age = now - since.getTime();
    if (age < GATE_ECHO_GRACE_MS || age > GATE_ECHO_WINDOW_MS) continue;

    // Гейт, ушедший в общий чат покупки, WB привязывает к заказу-хозяину
    // чата — эхо ищем и по самому чату.
    const chat = await resolveWbOrderChat(db, order);
    const echo = await db.wbBuyerChatEvent.findFirst({
      where: {
        OR: [
          { marketplaceOrderId: order.id },
          ...(chat?.shared ? [{ chatId: chat.chatId }] : []),
        ],
        sender: "seller",
        wbEventId: { not: { startsWith: "local:outbound:" } },
        textRedacted: { startsWith: WB_GATE_MESSAGE_LEAD },
        sentAt: { gte: new Date(since.getTime() - 60_000) },
      },
      select: { id: true },
    });
    if (echo) continue;

    const resendKey = `gate-resend:${order.id}`;
    const resent = await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: resendKey }, select: { id: true } });
    const code = order.wbCode?.code;

    if (!resent && chat?.replySignEncrypted && code) {
      // Сначала запись, потом отправка: второй цикл не должен слать ещё раз.
      await audit(db, order.id, "GATE_RESENT", resendKey, { reason: order.gateState === "SENT" ? "no_echo" : "send_failed" });
      try {
        await sendBuyerChatMessage(
          decryptWbSecret(chat.replySignEncrypted, "reply-sign"),
          wbGateMessage(code, order.denominationSnapshot, GUIDE_ORIGIN, await loadOrderSibling(db, order), {
            codeFromSibling: await hasSiblingCode(db, order.id),
            sharedChat: chat.shared,
            late: Boolean(order.completedAt && Date.now() - order.completedAt.getTime() > GATE_LATE_APOLOGY_MS),
          }),
        );
        await db.wbMarketplaceOrder.update({
          where: { id: order.id },
          data: { gateState: "SENT", lastErrorCode: null, gateSentAt: new Date() },
        });
        console.warn(`[WbDbsSync] гейт ${order.wbOrderId} без эха в чате WB — отправлен повторно`);
      } catch (e) {
        console.error(`[WbDbsSync] повтор гейта ${order.wbOrderId} не ушёл: ${safeErrorCode(e)}`);
      }
      continue;
    }

    const alertKey = `gate-undelivered:${order.id}`;
    const alerted = await db.wbMarketplaceEvent.findUnique({ where: { idempotencyKey: alertKey }, select: { id: true } });
    if (alerted) continue;
    await audit(db, order.id, "GATE_UNDELIVERED", alertKey, { code: code ?? null });
    notifyDbsGateUndelivered(await dbsRef(db, order.id, order.wbOrderId), code ?? null);
  }
}

/** Сколько наших карточек в одной покупке и какая из них эта.
 *
 * `orderUid` общий у всех заказов одной корзины WB (`rid` = `<uid>.0.<n>`), так
 * что группировка не гадает по имени, времени и сумме. Без `orderUid` (старые
 * или неполные записи) считаем заказ одиночным — молчание лучше, чем «заказ 1
 * из 1». */
export async function loadOrderSibling(
  db: Db,
  order: { wbOrderId: string; orderUid: string | null },
): Promise<WbOrderSibling | null> {
  if (!order.orderUid) return null;
  try {
    const siblings = await db.wbMarketplaceOrder.findMany({
      where: { orderUid: order.orderUid },
      select: { wbOrderId: true },
    });
    return wbSiblingPosition(order.wbOrderId, siblings);
  } catch {
    return null; // подсказка необязательна — она не должна ронять выдачу кода
  }
}

/** Закрытая доставка без ссылки дольше часа — это уже наша задержка. */
const GATE_LATE_APOLOGY_MS = 60 * 60_000;

export async function tryAutoGate(
  db: Db,
  orderId: string,
  wbOrderId: string,
) {
  if (process.env.WB_DBS_AUTO_GATE !== "true") return;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;

  const order = await db.wbMarketplaceOrder.findUnique({
    where: { id: orderId },
    include: {
      wbCode: true,
      chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 },
    },
  });
  if (!order) return;
  // Порядок, а не гонка: сначала WB принимает код и доставка закрывается, и
  // только потом покупатель получает свой код. Иначе случайный набор цифр в
  // чате открывает выдачу — 20.08 покупателю ушло «Заказ подтверждён» на код,
  // который WB отклонил секундой раньше. Закрытие подождёт своего цикла:
  // `dispatchGatesForClosedOrders` вернётся сюда, как только оно случится.
  if (!canSendWbGate(order)) return;
  if (order.wbCode) return;
  if (!order.denominationSnapshot) return;

  // Своего чата у заказа корзины может не быть: WB бывает заводит один чат на
  // всю покупку. Тогда ссылка идёт в чат соседа (12.11.2026, 6254423598).
  const chat = await resolveWbOrderChat(db, order);
  if (!chat) return;

  let activationCode: string | null = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = generateWbActivationCode();
    try {
      const created = await db.wbCode.create({
        data: {
          code: candidate,
          denomination: order.denominationSnapshot,
          isTest: order.isTest,
          batch: `DBS-AUTO-${new Date().toISOString().slice(0, 7)}`,
        },
      });
      activationCode = created.code;
      await db.wbMarketplaceOrder.update({
        where: { id: orderId },
        data: { wbCodeId: created.id, gateState: "ISSUED" },
      });
      break;
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e;
    }
  }
  if (!activationCode) return;

  try {
    const replySign = decryptWbSecret(chat.replySignEncrypted, "reply-sign");
    if (!order.isTest) {
      await sendBuyerChatMessage(
        replySign,
        wbGateMessage(activationCode, order.denominationSnapshot, GUIDE_ORIGIN, await loadOrderSibling(db, order), {
          codeFromSibling: await hasSiblingCode(db, orderId),
          sharedChat: chat.shared,
          late: Boolean(order.completedAt && Date.now() - order.completedAt.getTime() > GATE_LATE_APOLOGY_MS),
        }),
      );
    }
    await db.wbMarketplaceOrder.update({
      where: { id: orderId },
      data: { gateState: "SENT", lastErrorCode: null, gateSentAt: new Date() },
    });
    await audit(db, orderId, "AUTO_GATE_ISSUED_AND_SENT", `auto-gate:${orderId}:${activationCode}`, {
      activationCode,
      isTest: order.isTest,
      ...(chat.shared ? { viaSiblingChat: chat.chatId } : {}),
    });
    await refreshDbsCard(db, orderId).catch(() => {});
  } catch (e) {
    console.error(`[WbDbsSync] auto-gate send failed for ${wbOrderId}:`, e);
    await audit(db, orderId, "AUTO_GATE_SEND_FAILED", `auto-gate-fail:${orderId}`, {
      error: String(e),
    }).catch(() => {});
  }
}
