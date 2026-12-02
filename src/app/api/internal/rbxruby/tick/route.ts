import { NextRequest, NextResponse, after } from "next/server";
import { runRbxrubyTick } from "@/lib/rbxruby-buyout";
import { syncRbxrubySheet } from "@/lib/rbxruby-sheet";
import { internalNoStore, readSignedJson } from "@/lib/codes/internal-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Раз в минуту от TG-бота: автовыкуп через RBXRUBY (режим — env RBXRUBY_MODE). */
export async function POST(req: NextRequest) {
  const signed = await readSignedJson(req);
  if (!signed.ok) return signed.response;
  const report = await runRbxrubyTick();
  // 📒 Выкупы — в Google Таблицу (не чаще раза в 3 мин, в фоне: тик не ждёт).
  after(() => syncRbxrubySheet().then(() => undefined).catch((e) => console.warn("[rbxruby-sheet]", e)));
  return NextResponse.json({ ok: true, ...report }, { headers: internalNoStore });
}
