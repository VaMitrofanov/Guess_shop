import { NextRequest, NextResponse } from "next/server";
import { asOrderAdmin, requireAdmin } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import { getSbpQrBuffer, notifyIntentRejected, sendPaymentDetailsToUser, sendSbpQrToUser } from "@/lib/twa-direct";
import { closeIntent, orderFromIntent } from "../../../../../bots/shared/commands/intent";
import type { Refusal } from "../../../../../bots/shared/commands/command";
import { INTENT_TTL_MS } from "../../../../../bots/shared/order-direct";

/**
 * Заявки на прямые заказы в админке: список и три ответа менеджера. Заявку меняет ядро
 * (`bots/shared/commands/intent.ts`), здесь права, проверка запроса и письмо клиенту.
 */

async function expireStale(): Promise<void> {
  await prisma.directIntent.updateMany({
    where: { status: "PENDING", createdAt: { lt: new Date(Date.now() - INTENT_TTL_MS) } },
    data: { status: "EXPIRED" },
  }).catch(() => {});
}

export async function GET(req: NextRequest) {
  if (!await requireAdmin(req)) return fail(401, "Unauthorized");

  await expireStale();
  const intents = await prisma.directIntent.findMany({
    where: { status: "PENDING" },
    orderBy: { createdAt: "asc" },
    include: { user: { select: { id: true, tgId: true, vkId: true, name: true, username: true } } },
  });

  // «Повторный клиент» — как в TG-карточке заявки: число прошлых заказов юзера.
  const userIds = [...new Set(intents.map((i: any) => i.userId as string))];
  const prevRows = userIds.length > 0
    ? await prisma.wbOrder.groupBy({
        by: ["userId"],
        where: { userId: { in: userIds }, isTest: false, status: { notIn: ["AWAITING_GAMEPASS"] } },
        _count: { _all: true },
      })
    : [];
  const prevByUser = new Map<string, number>(prevRows.map((r: any) => [r.userId, r._count._all]));

  const qrConfigured = !!(await getSbpQrBuffer());

  return NextResponse.json({
    intents: intents.map((i: any) => ({
      id: i.id,
      amount: i.amount,
      bonus: i.bonus,
      totalAmount: i.totalAmount,
      rublePrice: i.rublePrice,
      robloxUsername: i.robloxUsername,
      gamepassId: i.gamepassId,
      gamepassUrl: i.gamepassUrl,
      /** Набор пассов, когда заявка закрывается несколькими (как коридор ВБ). */
      parts: Array.isArray(i.parts) ? i.parts : null,
      platform: i.platform,
      createdAt: i.createdAt,
      prevOrders: prevByUser.get(i.userId) ?? 0,
      user: i.user,
    })),
    qrConfigured,
  });
}

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });
const refused = (r: Refusal) => fail(r.status, r.error);

export async function POST(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return fail(401, "Unauthorized");
  const by = asOrderAdmin(actor);
  const body: { action?: unknown; intentId?: unknown; details?: unknown } | null = await req.json().catch(() => null);
  const intentId = typeof body?.intentId === "string" ? body.intentId : "";
  if (!body?.action || !intentId) return fail(400, "action и intentId обязательны");

  if (body.action === "reject") {
    const closed = await closeIntent(prisma, { intentId, by });
    if (!closed.ok) return refused(closed);
    return NextResponse.json({ ok: true, notified: await notifyIntentRejected(closed.intent.user, closed.intent.totalAmount) });
  }

  // Чего отправить нельзя, выясняем до того, как заявка станет заказом.
  const qr = body.action === "send-qr";
  if (!qr && body.action !== "send-details") return fail(400, "Unknown action");
  const details = qr ? "СБП QR" : String(body.details ?? "").trim().slice(0, 2000);
  if (!details) return fail(400, "Текст реквизитов обязателен");
  if (qr && !(await getSbpQrBuffer())) return fail(400, "QR для перевода не настроен");

  const made = await orderFromIntent(prisma, { intentId, by, paymentDetails: details });
  if (!made.ok) return refused(made);
  const { intent, order } = made;
  const notified = qr
    ? await sendSbpQrToUser(intent.user, intent.totalAmount, intent.rublePrice)
    : await sendPaymentDetailsToUser(intent.user, intent.totalAmount, details);
  if (!notified) console.warn("[twa-intents] сообщение не дошло:", order.wbCode);
  return NextResponse.json({ ok: true, code: order.wbCode, orderId: order.id, notified });
}
