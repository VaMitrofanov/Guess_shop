import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { applyBonusDeltaTx } from "@/lib/bonus-ledger";
import { internalNoStore, readSignedJson } from "@/lib/codes/internal-auth";
import { processReviewClaim } from "../../../../../bots/shared/review-claim";
import { plainText } from "../../../../../bots/shared/screen-look";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 🎁 Сверка скрина отзыва с Wildberries для ВК-бота (29.11.2026, W34975Z).
 * У ВК-бота нет токена WB, поэтому сверяет Web: отзыв этого заказа ★4–5 с текстом
 * и фото — бонус начисляется здесь (тот же ключ `review-bonus:<код>`, что у
 * кнопки админа, — двойного начисления нет). Сообщение покупателю шлёт бот.
 */
export async function POST(req: NextRequest) {
  const signed = await readSignedJson(req);
  if (!signed.ok) return signed.response;
  const body = (signed.body ?? {}) as { orderId?: unknown; userId?: unknown };
  const orderId = typeof body.orderId === "string" ? body.orderId : "";
  const userId = typeof body.userId === "string" ? body.userId : "";
  if (!orderId || !userId) return NextResponse.json({ error: "orderId и userId обязательны" }, { status: 400, headers: internalNoStore });
  const [order, user] = await Promise.all([
    prisma.wbOrder.findUnique({ where: { id: orderId }, select: { status: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { id: true } }),
  ]);
  if (!order || !user) return NextResponse.json({ error: "заказ или покупатель не найден" }, { status: 404, headers: internalNoStore });
  if (order.status !== "COMPLETED") return NextResponse.json({ error: "заказ не выкуплен" }, { status: 409, headers: internalNoStore });
  const res = await processReviewClaim({ orderId, userId }, {
    db: prisma,
    applyBonusDeltaTx: (tx, input) => applyBonusDeltaTx(tx as never, input as never),
  });
  // ВК разметки не знает: слова отдаём без тегов.
  return NextResponse.json({ ok: true, ...res, buyerText: res.buyerText && plainText(res.buyerText) }, { headers: internalNoStore });
}
