import { NextResponse } from "next/server";
import { holdByCode, normalizeHoldCode, releaseByCode } from "@/lib/order-hold";
import { prisma } from "@/lib/prisma";
import { rbxrubyBusyMessage } from "@/lib/rbxruby-buyout";
import { FLAG_META, ackFlags } from "../../../../../../bots/shared/order-flags";
import { fail, type ActionCall, type OrderAction } from "./call";

/** Заморозка держится за код: его выдают покупателю раньше, чем бот создаёт заказ (84CR7UZ). */
async function codeOf({ body, orderId }: ActionCall): Promise<string | null> {
  const wbCode = normalizeHoldCode(body.wbCode);
  if (wbCode || !orderId) return wbCode;
  return (await prisma.wbOrder.findUnique({ where: { id: orderId }, select: { wbCode: true } }))?.wbCode ?? null;
}

const hold: OrderAction = async (call) => {
  const wbCode = await codeOf(call);
  if (!wbCode) return fail(400, "Нужен код заказа");
  const by = call.actor.displayName;
  const held = await holdByCode(prisma, { wbCode, reason: String(call.body.reason ?? ""), actor: by });
  if (!held.ok) return fail(400, held.error ?? "Не удалось заморозить");
  /* Заморозка останавливает и RBXRUBY: заказ, который он уже выкупает, отменяем у площадки.
     Если отмену он не принимает, говорим админу прямо, а не делаем вид, что выкуп остановлен. */
  let message: string | undefined;
  const target = await prisma.wbOrder.findFirst({ where: { wbCode }, select: { id: true } });
  if (target && await rbxrubyBusyMessage(target.id)) {
    const { cancelAtRbxruby } = await import("@/lib/rbxruby-buyout");
    const c = await cancelAtRbxruby(target.id, `заморозка · ${by}`, { exclude: false });
    message = c.ok ? "RBXRUBY: выкуп отменён" : `⚠️ RBXRUBY выкуп не отменился: ${c.message}`;
  }
  return NextResponse.json({ ok: true, wbCode, awaitingOrder: held.awaitingOrder ?? false, ...(message ? { message } : {}) });
};

const unhold: OrderAction = async (call) => {
  const wbCode = await codeOf(call);
  if (!wbCode) return fail(400, "Нужен код заказа");
  const released = await releaseByCode(prisma, { wbCode, actor: call.actor.displayName, manual: true });
  return released.ok
    ? NextResponse.json({ ok: true, wbCode, awaitingOrder: released.awaitingOrder ?? false })
    : fail(400, released.error ?? "Не удалось разморозить");
};

/** «✓ Договорились»: пометка остаётся в истории с автором и временем. Вид не указан — гасим все. */
const ackFlag: OrderAction = async ({ body, orderId, actor }) => {
  if (!orderId) return fail(400, "Нужен orderId");
  const kind = typeof body.kind === "string" && Object.hasOwn(FLAG_META, body.kind) ? body.kind as keyof typeof FLAG_META : null;
  const res = await ackFlags(prisma, { orderId, actor: actor.displayName, kind });
  if (!res.ok) return fail(404, res.error ?? "Заказ не найден");
  const fresh = await prisma.wbOrder.findUnique({ where: { id: orderId }, select: { flags: true, flaggedAt: true } });
  return NextResponse.json({ ok: true, acked: res.acked, flags: fresh?.flags ?? null, flaggedAt: fresh?.flaggedAt ?? null });
};

export const HOLD_ACTIONS: Record<string, OrderAction> = { hold, unhold, "ack-flag": ackFlag };
