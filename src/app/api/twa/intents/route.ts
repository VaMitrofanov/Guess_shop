import { NextRequest, NextResponse } from "next/server";
import { asOrderAdmin, requireAdmin } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import { notifyIntentRejected } from "@/lib/twa-direct";
import { closeIntent } from "../../../../../bots/shared/commands/intent";
import { INTENT_TTL_MS } from "../../../../../bots/shared/order-direct";

/**
 * Заявки на прямые заказы в админке: список и «отклонить». Заявку меняет ядро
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
  });
}

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return fail(401, "Unauthorized");
  const by = asOrderAdmin(actor);
  const body: { action?: unknown; intentId?: unknown } | null = await req.json().catch(() => null);
  const intentId = typeof body?.intentId === "string" ? body.intentId : "";
  if (!body?.action || !intentId) return fail(400, "action и intentId обязательны");

  if (body.action !== "reject") return fail(400, "Unknown action");
  const closed = await closeIntent(prisma, { intentId, by });
  if (!closed.ok) return fail(closed.status, closed.error);
  return NextResponse.json({ ok: true, notified: await notifyIntentRejected(closed.intent.user, closed.intent.totalAmount) });
}
