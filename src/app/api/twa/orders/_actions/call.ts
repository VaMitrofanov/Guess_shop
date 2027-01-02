import { NextResponse, type NextRequest } from "next/server";
import type { AdminActor } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import { loadOrder, type CommandOrder } from "../../../../../../bots/shared/commands/command";

/** Запрос админки: кто нажал, что прислал и по какому заказу (`orderId` пуст, если заказ не нужен). */
export type ActionCall = { req: NextRequest; actor: AdminActor; body: Record<string, unknown>; orderId: string };
export type OrderAction = (call: ActionCall) => Promise<NextResponse>;

export const fail = (status: number, error: string, more: object = {}): NextResponse => NextResponse.json({ error, ...more }, { status });

export const textOf = (raw: unknown): string => String(raw ?? "").trim();
export const nickOf = (raw: unknown): string => textOf(raw).replace(/^@/, "");

/** Действие над одним заказом: заказ читается один раз, нет такого — ответ 404. */
export const withOrder = (run: (call: ActionCall & { order: CommandOrder }) => Promise<NextResponse>): OrderAction =>
  async (call) => {
    if (!call.orderId) return fail(400, "orderId required");
    const order = await loadOrder(prisma, call.orderId);
    return order ? run({ ...call, order }) : fail(404, "Order not found");
  };
