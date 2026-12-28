import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { notifyCodeAdmins } from "@/lib/codes/admin-notify";
import { isNightMsk } from "../../../bots/shared/quiet-hours";
import { spanRu } from "../../../bots/shared/span";

/**
 * ⏳ Оплаченный код ждёт выдачи — напоминаем, пока не выдали (27.12.2026).
 *
 * Код выдаёт человек, а сигнал был один, в момент оплаты: в декабре 8 кодов из
 * 18 ждали больше пяти часов, один — 39,5 часа. С открыткой хуже: её обещали к
 * дате, и праздник ждать не станет.
 *
 * Отсчёт — от минуты, когда человек начинает ждать: для своего кода это
 * оплата, для открытки — назначенный час. Поэтому об открытке напоминаем и
 * заранее. Ночью (23–9 МСК) молчим: первый сигнал об оплате и так громкий.
 */
const HOUR = 3600_000;
/** Часы от начала ожидания; отрицательные — до назначенного часа открытки. Дальше — раз в сутки. */
const STEPS_H = [-24, -6, -1, 0, 1, 3, 8];

/** Последняя наступившая ступень — или `null`, если напоминать рано. */
export function waitingStep(order: { paidAt: Date; giftSendAt: Date | null }, now: Date): number | null {
  const start = Math.max(+order.paidAt, order.giftSendAt ? +order.giftSendAt : 0);
  const waited = (+now - start) / HOUR;
  const days = Math.floor(waited / 24);
  if (days >= 1) return days * 24;
  const step = STEPS_H.filter((hour) => hour <= waited).at(-1);
  if (step === undefined) return null;
  // Час до даты и раньше — только для открытки. Оплатили только что — первый сигнал уже ушёл.
  return start + step * HOUR > +order.paidAt ? step : null;
}

const day = (date: Date) => date.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

/** Кто ждёт и сколько — заголовком карточки. */
export function waitingTitle(order: { paidAt: Date; giftSendAt: Date | null }, now: Date): string {
  if (!order.giftSendAt || +order.giftSendAt < +order.paidAt) return `покупатель ждёт ${spanRu(+now - +order.paidAt)}`;
  const left = +order.giftSendAt - +now;
  return left > 0
    ? `открытка — ${day(order.giftSendAt)}, осталось ${spanRu(left)}, а кода нет`
    : `открытку ждали ${day(order.giftSendAt)}, а кода нет`;
}

export async function remindWaitingCodes(now = new Date()): Promise<number> {
  if (isNightMsk(now)) return 0;
  const orders = await prisma.codeOrder.findMany({
    where: { status: "PAID", refundedAt: null, paidAt: { not: null } },
    orderBy: { paidAt: "asc" },
    select: { id: true, publicId: true, denomination: true, finalAmountKopecks: true, paidAt: true, giftSendAt: true },
    take: 50,
  });
  let sent = 0;
  for (const order of orders) {
    const at = { paidAt: order.paidAt as Date, giftSendAt: order.giftSendAt };
    const step = waitingStep(at, now);
    if (step === null) continue;
    // Сначала отметка: ключ ступени уникален, второй тик её не повторит.
    const claimed = await prisma.codeOrderEvent
      .create({ data: { orderId: order.id, type: "ADMIN_WAIT_REMINDER", idempotencyKey: `code-wait:${order.id}:${step}`, payload: {} } })
      .catch((error) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
        throw error;
      });
    if (!claimed) continue;
    await notifyCodeAdmins({
      marker: "action",
      title: waitingTitle(at, now),
      orderPublicId: order.publicId,
      denomination: order.denomination,
      amountKopecks: order.finalAmountKopecks,
      next: "нажмите «🎟 Выдать код» и пришлите код ответом",
      issueButton: true,
      again: true,
    });
    sent += 1;
  }
  return sent;
}
