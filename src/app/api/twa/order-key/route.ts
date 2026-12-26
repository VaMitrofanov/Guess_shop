import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import { buildOrderKeyView, type OrderKeyRow } from "../../../../../bots/shared/order-key-view";
import { ORDER_AUDIT_TYPE } from "../../../../../bots/shared/order-audit";
import { revealRobloxApiKey } from "../../../../../bots/shared/roblox-api-key-store";
import { introspectApiKey, keyScopeList } from "../../../../../bots/shared/key-introspect";

/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Блок «Ключ» в карточке заказа TWA (13.12.2026, холст пути клиента, этап 8).

   GET  ?code=XXXXXXX            → вид блока (`buildOrderKeyView`), без самого ключа.
   POST { code, action: "reveal" }  → сам ключ (ключ не секрет — решение владельца 12.12).
   POST { code, action: "recheck" } → спросить Roblox о правах заново и сохранить их.
   ───────────────────────────────────────────────────────────────────────── */

const CODE_RE = /^[A-Z0-9-]{5,16}$/;

const KEY_SELECT = {
  id: true, robloxUsername: true, state: true, lastResult: true, scopes: true,
  introspectedAt: true, origin: true, lastUsedAt: true, createdAt: true, createdPasses: true, lastOrderId: true,
} as const;

async function loadOrder(code: string) {
  return prisma.wbOrder.findFirst({
    where: { wbCode: code },
    orderBy: { createdAt: "desc" },
    select: { id: true, userId: true, robloxUsername: true },
  });
}

/** Ключ заказа: применявшийся на этом заказе → ключ клиента под ник заказа → любой под ник. */
async function loadOrderKey(order: { id: string; userId: string | null; robloxUsername: string | null }): Promise<OrderKeyRow | null> {
  const byOrder = await prisma.robloxApiKey.findFirst({ where: { lastOrderId: order.id }, orderBy: { lastUsedAt: "desc" }, select: KEY_SELECT });
  if (byOrder) return byOrder;
  const nick = order.robloxUsername?.trim().toLowerCase();
  if (!nick) return null;
  if (order.userId) {
    const own = await prisma.robloxApiKey.findFirst({ where: { userId: order.userId, robloxUsername: nick }, orderBy: { lastUsedAt: "desc" }, select: KEY_SELECT });
    if (own) return own;
  }
  return prisma.robloxApiKey.findFirst({ where: { robloxUsername: nick }, orderBy: { lastUsedAt: "desc" }, select: KEY_SELECT });
}

export async function GET(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const code = (req.nextUrl.searchParams.get("code") ?? "").trim().toUpperCase();
  if (!CODE_RE.test(code)) return NextResponse.json({ error: "code required" }, { status: 400 });
  const order = await loadOrder(code);
  if (!order) return NextResponse.json({ view: null });
  const [key, outcomes, events] = await Promise.all([
    loadOrderKey(order),
    prisma.robloxKeyOutcome.findMany({ where: { code }, orderBy: { createdAt: "desc" }, take: 20, select: { via: true, result: true, nick: true, createdAt: true } }),
    prisma.orderEvent.findMany({ where: { orderId: order.id, type: ORDER_AUDIT_TYPE.GAMEPASS_AUTOCREATED }, orderBy: { createdAt: "asc" }, select: { payload: true, createdAt: true } }),
  ]);
  const created = events.map((e) => {
    const p = (e.payload ?? {}) as { gamepassId?: unknown; price?: unknown; universeId?: unknown; via?: unknown };
    return {
      gamepassId: String(p.gamepassId ?? ""),
      price: typeof p.price === "number" ? p.price : null,
      universeId: p.universeId ? String(p.universeId) : null,
      via: typeof p.via === "string" ? p.via : null,
      at: e.createdAt,
    };
  }).filter((c) => c.gamepassId);
  return NextResponse.json({ view: buildOrderKeyView({ orderNick: order.robloxUsername, key, outcomes, created }) });
}

export async function POST(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { code?: string; action?: string };
  const code = String(body.code ?? "").trim().toUpperCase();
  if (!CODE_RE.test(code)) return NextResponse.json({ error: "code required" }, { status: 400 });
  const order = await loadOrder(code);
  const key = order ? await loadOrderKey(order) : null;
  if (!key) return NextResponse.json({ error: "Ключа по заказу нет" }, { status: 404 });
  const value = await revealRobloxApiKey(prisma, key.id);
  if (!value) return NextResponse.json({ error: "Ключ не расшифровался" }, { status: 500 });

  if (body.action === "reveal") {
    console.log(`[order-key] ключ заказа ${code} показан админу ${actor.userId ?? "?"}`);
    return NextResponse.json({ key: value });
  }
  if (body.action === "recheck") {
    const intro = await introspectApiKey(value);
    const scopes = keyScopeList(intro);
    if (!scopes) return NextResponse.json({ error: intro.status === "network" ? "Roblox не ответил — попробуйте ещё раз" : "Roblox не принял ключ", status: intro.status }, { status: 502 });
    await prisma.robloxApiKey.update({ where: { id: key.id }, data: { scopes, introspectedAt: new Date() } });
    return NextResponse.json({ ok: true, scopes, status: intro.status });
  }
  return NextResponse.json({ error: "unknown action" }, { status: 400 });
}
