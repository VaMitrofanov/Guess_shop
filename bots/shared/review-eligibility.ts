/**
 * П1 (отзывы-v2): единая проверка права на бонус за отзыв (TG + VK).
 *
 * Заказы юзера ищутся не только по WbOrder.userId, но и по кодам, которые он
 * активировал (WbCode.userId → WbOrder.wbCode): при кросс-платформенной
 * активации заказ может висеть на другом User-ряду, и поиск только по userId
 * давал ложное «нет выполненных заказов».
 *
 * Вместо одного catch-all ответа — три исхода: eligible (принимаем скрин),
 * already_granted (бонус уже на балансе — подсказываем, как потратить),
 * active_order (заказ ещё в работе — скрин после выкупа), none.
 */

import type { WbOrderStatus } from "@prisma/client";
import { db } from "./db";

import { reviewEarlyScreen, reviewHadBonusScreen } from "./flows/review";
import type { FlowScreen } from "./flows/screen";
export { REVIEW_BONUS_AMOUNT } from "./review-bonus-const";
export const REVIEW_BONUS_EXPIRY_DAYS = 30;

export const REVIEW_BONUS_FAQ = {
  key: "bonus",
  label: "🎁 Как использовать бонус?",
  answer: `Если бонус уже на балансе, его можно использовать при прямой покупке в боте или на robloxbank.ru в течение ${REVIEW_BONUS_EXPIRY_DAYS} дней после начисления. К заказу на Wildberries он не добавляется.`,
};

const ACTIVE_ORDER_STATUSES: WbOrderStatus[] = [
  "AWAITING_PAYMENT",
  "PAYMENT_PENDING",
  "AWAITING_GAMEPASS",
  "PENDING",
  "IN_PROGRESS",
];

type ReviewEligibility =
  | { kind: "eligible"; orderId: string }
  | { kind: "already_granted"; grantedAt: Date | null; expiresAt: Date | null; balance: number }
  | { kind: "active_order"; status: string; wbCode: string }
  | { kind: "none" };

export async function resolveReviewEligibility(user: {
  id: string;
  balance?: number | null;
  reviewBonusGrantedAt?: Date | string | null;
}): Promise<ReviewEligibility> {
  const codes = await db.wbCode.findMany({
    where: { userId: user.id },
    select: { code: true },
  });
  const orderWhere = {
    OR: [
      { userId: user.id },
      ...(codes.length ? [{ wbCode: { in: codes.map((c: any) => c.code as string) } }] : []),
    ],
  };

  const completed = await db.wbOrder.findMany({
    where: { ...orderWhere, status: "COMPLETED" },
    orderBy: { updatedAt: "desc" },
    select: { id: true, wbCode: true },
  });

  const grantedAt = user.reviewBonusGrantedAt ? new Date(user.reviewBonusGrantedAt) : null;

  for (const order of completed) {
    const isDirect = (order.wbCode as string).startsWith("DIR-");
    if (isDirect) {
      // DIR-заказы без WbCode-ряда — гейт по user.reviewBonusGrantedAt.
      if (!grantedAt) return { kind: "eligible", orderId: order.id as string };
    } else {
      const linked = await db.wbCode.findFirst({
        where: { code: order.wbCode, reviewBonusClaimed: false },
        select: { code: true },
      });
      if (linked) return { kind: "eligible", orderId: order.id as string };
    }
  }

  if (completed.length > 0) {
    return {
      kind: "already_granted",
      grantedAt,
      expiresAt: grantedAt
        ? new Date(grantedAt.getTime() + REVIEW_BONUS_EXPIRY_DAYS * 86_400_000)
        : null,
      balance: user.balance ?? 0,
    };
  }

  const active = await db.wbOrder.findFirst({
    where: { ...orderWhere, status: { in: ACTIVE_ORDER_STATUSES } },
    orderBy: { createdAt: "desc" },
    select: { status: true, wbCode: true },
  });
  if (active) {
    return { kind: "active_order", status: active.status as string, wbCode: active.wbCode as string };
  }

  return { kind: "none" };
}

/** Ответ там, где бонус не начислить: заказ ещё в работе или бонус уже был. `none` каждый шаг отвечает сам. */
export const reviewIneligibleScreen = (elig: Extract<ReviewEligibility, { kind: "already_granted" | "active_order" }>): FlowScreen =>
  elig.kind === "active_order" ? reviewEarlyScreen() : reviewHadBonusScreen(elig);
