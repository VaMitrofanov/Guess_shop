import "server-only";

import { NextRequest, NextResponse, after } from "next/server";
import { requireAdmin } from "@/lib/admin-access";
import {
  cancelAtRbxruby,
  invalidateRbxrubyBoard,
  rbxrubyBoard,
  rbxrubyMode,
  rbxrubyOverview,
  reorderRaised,
  rbxrubyStates,
  rbxrubyTimeline,
  rbxrubyPlan,
  runRbxrubyTick,
  sendManyToRbxruby,
  saveRbxrubySettings,
  sendToRbxrubyNow,
  setRbxrubyExcluded,
  setRbxrubyMode,
} from "@/lib/rbxruby-buyout";

/**
 * RBXRUBY в админке — один обработчик на сайт (`/api/admin/rbxruby`) и TWA
 * (`/api/twa/rbxruby`).
 *   GET               — плашка: режим, баланс, сток, сутки/неделя, следующие;
 *   GET ?view=board   — то же + раздел «Автовыкуп»: ноют, выгодный курс, очередь, деньги;
 *   GET ?orderId=…    — карточка заказа: состояние + хроника;
 *   POST {action}     — mode (on/dry/off) | send | send-many (+rate) | reorder | cancel | exclude | include.
 *
 * «Поднять» (⚡ «Первым») — это `set-priority` в `/api/admin/orders`, тот же для всей
 * экосистемы; здесь только порядок уже поднятых (`reorder`).
 */
const noStore = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const orderId = req.nextUrl.searchParams.get("orderId");
  if (orderId) {
    const [states, timeline, mode] = await Promise.all([rbxrubyStates([orderId]), rbxrubyTimeline(orderId), rbxrubyMode()]);
    const state = states[orderId] ?? null;
    return NextResponse.json({ state, timeline, idle: mode === "off" && state?.state !== "open" }, { headers: noStore });
  }
  if (req.nextUrl.searchParams.get("view") === "board") {
    // `fresh=1` — сразу после действия (в т.ч. «Поднять» в роуте заказов): мимо кэша.
    const fresh = req.nextUrl.searchParams.get("fresh") === "1";
    const [overview, board] = await Promise.all([rbxrubyOverview(), rbxrubyBoard({ fresh })]);
    return NextResponse.json({ ...overview, board }, { headers: noStore });
  }
  return NextResponse.json(await rbxrubyOverview(), { headers: noStore });
}

export async function POST(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { action?: string; orderId?: string; mode?: string };
  const by = actor.displayName || "админ";
  // Любое действие меняет раздел — следующий GET считает его заново.
  invalidateRbxrubyBoard();
  switch (body.action) {
    case "mode": {
      if (body.mode !== "on" && body.mode !== "dry" && body.mode !== "off") return NextResponse.json({ error: "bad mode" }, { status: 400 });
      await setRbxrubyMode(body.mode, by);
      // «Включить» — проход сразу, а не через минуту до тика бота.
      if (body.mode === "on") after(() => runRbxrubyTick().then(() => undefined).catch(() => undefined));
      return NextResponse.json({ ok: true, overview: await rbxrubyOverview() });
    }
    case "plan": {
      const ids = Array.isArray((body as { orderIds?: unknown }).orderIds) ? ((body as { orderIds: unknown[] }).orderIds.map(String)) : [];
      const rate = Number((body as { rate?: unknown }).rate) || undefined;
      return NextResponse.json(await rbxrubyPlan(ids, rate), { headers: noStore });
    }
    case "send-many": {
      const ids = Array.isArray((body as { orderIds?: unknown }).orderIds) ? ((body as { orderIds: unknown[] }).orderIds.map(String)) : [];
      if (!ids.length) return NextResponse.json({ error: "orderIds required" }, { status: 400 });
      const rate = Number((body as { rate?: unknown }).rate) || undefined;
      const r = await sendManyToRbxruby(ids, by, { rate });
      invalidateRbxrubyBoard();
      const sent = r.results.filter((x) => x.ok).length;
      return NextResponse.json({ ok: sent > 0, sent, ...r }, { status: r.error ? 409 : 200 });
    }
    case "reorder": {
      const ids = Array.isArray((body as { orderIds?: unknown }).orderIds) ? ((body as { orderIds: unknown[] }).orderIds.map(String)) : [];
      if (!ids.length) return NextResponse.json({ error: "orderIds required" }, { status: 400 });
      const moved = await reorderRaised(ids);
      return NextResponse.json({ ok: moved > 0, moved });
    }
    case "settings": {
      const s = await saveRbxrubySettings((body as { settings?: Record<string, unknown> }).settings ?? {}, by);
      return NextResponse.json({ ok: true, settings: s, overview: await rbxrubyOverview() });
    }
    case "send":
    case "cancel":
    case "exclude":
    case "include": {
      if (!body.orderId) return NextResponse.json({ error: "orderId required" }, { status: 400 });
      const r = body.action === "send" ? await sendToRbxrubyNow(body.orderId, by)
        : body.action === "cancel" ? await cancelAtRbxruby(body.orderId, by)
        : (await setRbxrubyExcluded(body.orderId, body.action === "exclude", by), { ok: true, message: body.action === "exclude" ? "не отдаём в RBXRUBY" : "снова можно в RBXRUBY" });
      invalidateRbxrubyBoard();
      return NextResponse.json(r, { status: r.ok ? 200 : 409 });
    }
    default:
      return NextResponse.json({ error: "unknown action" }, { status: 400 });
  }
}
