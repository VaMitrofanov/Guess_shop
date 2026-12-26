/* ─────────────────────────────────────────────────────────────────────────────
   ⏰ Напоминания в чат Wildberries: неоткрытый код и «робуксы в Pending».
   ───────────────────────────────────────────────────────────────────────── */

import { wbGateReminderMessage } from "../wb-gate-link";
import { sendBuyerChatMessage } from "../wb-delivery-api";
import { decryptWbSecret } from "../wb-delivery-crypto";
import { notifyBuyerViaWbChat, pendingCheckinHourOk, wbChatPendingCheckinMessage } from "../wb-chat-notify";
import { resolveWbOrderChat } from "../wb-order-chat";
import { audit, type Db, GUIDE_ORIGIN, safeErrorCode, type WbDeliverySyncResult } from "./core";
import { loadOrderSibling } from "./gates";

/** Э7: when a buyer who received a gate link still has not opened it. Two
 * nudges, then the order is the operator's problem rather than the bot's. */
/* Напоминания по невскрытому гейту.
 *
 * Третье добавлено 12.09.2026. До него их было два — три часа и сутки, — и
 * дальше заказ замолкал навсегда: 11 оплаченных заказов на 6900 R$ лежали в
 * консоли как «покупатель идёт по воронке», хотя идти было некому. Оба возврата
 * (`XKFFJUU`, `BJUM4MN`) пришли именно из этого хвоста, и оба с текстом «не
 * знаю, как создать геймпасс» — то есть человек не ушёл, а застрял.
 *
 * Неделя, а не трое суток: раньше седьмого дня писать не о чем — те же слова
 * уже сказаны дважды. */
const GATE_REMINDERS = [
  { level: 1, afterMs: 3 * 60 * 60_000 },
  { level: 2, afterMs: 24 * 60 * 60_000 },
  { level: 3, afterMs: 7 * 24 * 60 * 60_000 },
] as const;

/** Дальше седьмого дня третье напоминание уже не отправляем: писать человеку
 * через месяц «ваш заказ ждёт» — это не забота, а неожиданность. Порог сделан
 * явным, чтобы владелец мог его сдвинуть одним числом. */
const GATE_REMINDER_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
/** Сообщений за проход (раз в 10 минут). */
const GATE_REMINDERS_PER_RUN = 20;

/**
 * ⏳ Одно сообщение «робуксы у Roblox в Pending» в чат WB — через 20–72 ч
 * после выкупа, днём по Москве. Не пишем: отменённым, тестовым, тем, кто уже
 * ответил про робуксы (`ROBUX_SURVEY_*`), и тем, кому «заказ выполнен» и так
 * ушёл в чат WB (TG/ВК не приняли). Отметка — событие `PENDING_CHECKIN` с
 * исходом: одна попытка на заказ, даже если WB не принял.
 */
const PENDING_CHECKIN_FROM_MS = 20 * 3600_000;
const PENDING_CHECKIN_TO_MS = 72 * 3600_000;
const PENDING_CHECKIN_PER_RUN = 15;

export async function sendPendingCheckins(db: Db, now = new Date()) {
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;
  if (!pendingCheckinHourOk(now)) return;
  const orders = await db.wbOrder.findMany({
    where: {
      status: "COMPLETED",
      isTest: false,
      completedAt: { gte: new Date(now.getTime() - PENDING_CHECKIN_TO_MS), lte: new Date(now.getTime() - PENDING_CHECKIN_FROM_MS) },
    },
    select: { id: true, wbCode: true, amount: true, robloxUsername: true, adminNote: true },
    orderBy: { completedAt: "asc" },
    take: 300,
  });
  if (orders.length === 0) return;
  const mps = await db.wbMarketplaceOrder.findMany({
    where: { wbCode: { code: { in: orders.map((o) => o.wbCode) } }, isTest: false, cancelledAt: null },
    select: { id: true, wbCode: { select: { code: true } } },
  });
  const mpByCode = new Map(mps.flatMap((m) => (m.wbCode?.code ? [[m.wbCode.code, m.id] as const] : [])));
  const keys = mps.map((m) => `pending-checkin:${m.id}`);
  const [done, answered] = await Promise.all([
    db.wbMarketplaceEvent.findMany({ where: { idempotencyKey: { in: keys } }, select: { idempotencyKey: true } }),
    db.orderEvent.findMany({
      where: { orderId: { in: orders.map((o) => o.id) }, type: { startsWith: "ROBUX_SURVEY_" } },
      select: { orderId: true },
    }),
  ]);
  const doneKeys = new Set(done.map((d: { idempotencyKey: string }) => d.idempotencyKey));
  const answeredIds = new Set(answered.map((a: { orderId: string }) => a.orderId));

  let sent = 0;
  for (const o of orders) {
    if (sent >= PENDING_CHECKIN_PER_RUN) break;
    const mpId = mpByCode.get(o.wbCode);
    if (!mpId || doneKeys.has(`pending-checkin:${mpId}`) || answeredIds.has(o.id)) continue;
    // «Заказ выполнен» уже ушёл в чат WB (TG/ВК не приняли) — там всё это сказано.
    if ((o.adminNote ?? "").includes("чат WB: о выкупе сказали там")) continue;
    const res = await notifyBuyerViaWbChat(db, o.wbCode, wbChatPendingCheckinMessage(o.amount, o.robloxUsername ?? null));
    await audit(db, mpId, "PENDING_CHECKIN", `pending-checkin:${mpId}`, {
      sent: res.sent,
      reason: res.sent ? null : res.reason,
    }).catch(() => {});
    if (res.sent) {
      sent += 1;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  }
  if (sent) console.log(`[WbDbsSync] «робуксы в Pending» в чат WB: ${sent}`);
}

/** Э7: a gate link nobody opened is a paid order we never delivered.
 *
 * Five of the first thirty-six codes were never opened — 14 % of paid orders
 * sitting silent, with no nudge of any kind. Two reminders, three hours and a
 * day out, then it stops and the order belongs to a person. */
export async function remindUnopenedGates(db: Db, out: WbDeliverySyncResult) {
  if (process.env.WB_DBS_GATE_REMINDERS !== "true") return;
  if (process.env.WB_CHAT_SEND_ENABLED !== "true") return;

  /* ❄️ Замороженный код — это заказ, который мы решили НЕ выполнять (фрод,
     одна звезда, спор). «Ваши 1000 R$ ждут получения» такому человеку — не
     напоминание, а обещание того, чего не будет. Убираем их в самом запросе: раньше
     отсеивали после выборки двадцати, и замороженные занимали места живых. */
  const held = await db.orderHold.findMany({ where: { releasedAt: null }, select: { wbCode: true } });
  const now = Date.now();
  const candidates = await db.wbMarketplaceOrder.findMany({
    where: {
      isTest: false,
      cancelledAt: null,
      // Человек уже просит деньги назад — «ваши 500 R$ ждут получения» в этот
      // момент не напоминание, а спор. `XKFFJUU`: заявка открыта 10.09, бот
      // напомнил и 10-го, и 11-го, потому что статус заказа у WB оставался
      // `receive/sold` и про возврат не знал ничего.
      claimOpenedAt: null,
      gateState: "SENT",
      gateSentAt: { gte: new Date(now - GATE_REMINDER_MAX_AGE_MS) },
      // Только те, кому пора: ждущие своего срока мест не занимают.
      OR: GATE_REMINDERS.map((r) => ({ gateReminderLevel: r.level - 1, gateSentAt: { lt: new Date(now - r.afterMs) } })),
      wbCode: { code: { notIn: held.map((hold) => hold.wbCode) } },
    },
    select: {
      id: true,
      wbOrderId: true,
      orderUid: true,
      isTest: true,
      gateSentAt: true,
      gateReminderLevel: true,
      denominationSnapshot: true,
      wbCode: { select: { code: true } },
      chats: { orderBy: { lastEventAt: "desc" as const }, take: 1 },
    },
    orderBy: { gateSentAt: "asc" },
    take: 200,
  });

  let sent = 0;
  for (const order of candidates) {
    if (sent >= GATE_REMINDERS_PER_RUN) break;
    const activationCode = order.wbCode?.code;
    if (!activationCode || !order.gateSentAt) continue;
    // Опоздавших не будим: заказ, который покупатель уже открыл, из выборки
    // убирает наличие внутреннего заказа по этому коду.
    const internal = await db.wbOrder.findUnique({ where: { wbCode: activationCode }, select: { id: true } });
    if (internal) {
      await db.wbMarketplaceOrder.update({
        where: { id: order.id },
        data: { gateReminderLevel: GATE_REMINDERS[GATE_REMINDERS.length - 1].level },
      });
      continue;
    }
    const age = now - order.gateSentAt.getTime();
    const due = GATE_REMINDERS.filter((r) => age >= r.afterMs && r.level > order.gateReminderLevel).at(-1);
    if (!due) continue;
    const chat = await resolveWbOrderChat(db, order);
    if (!chat) continue;

    // Claim the level before sending: a duplicate nudge is worse than a missing
    // one, and the same CAS rule already guards the auto-reply.
    const claimed = await db.wbMarketplaceOrder.updateMany({
      where: { id: order.id, gateReminderLevel: order.gateReminderLevel },
      data: { gateReminderLevel: due.level },
    });
    if (claimed.count !== 1) continue;
    sent += 1;

    try {
      await sendBuyerChatMessage(
        decryptWbSecret(chat.replySignEncrypted, "reply-sign"),
        wbGateReminderMessage(
          activationCode,
          order.denominationSnapshot,
          due.level,
          GUIDE_ORIGIN,
          await loadOrderSibling(db, order),
        ),
      );
      await audit(db, order.id, "GATE_REMINDER_SENT", `gate-reminder:${order.id}:${due.level}`, {
        level: due.level,
      });
      out.gateReminders += 1;
      /* 15.11.2026: увед «покупатель не открыл свой код» снят (владелец: «нам
         не ебали голову»). Админ мог только написать то же, что уже пишут
         напоминания, — третье уходит само через неделю. */
    } catch (error) {
      console.error(`[WbDbsSync] gate reminder failed for ${order.wbOrderId}:`, safeErrorCode(error));
    }
  }
}
