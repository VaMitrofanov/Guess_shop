import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import { loadBuyerSnapshot } from "../../../../../bots/shared/buyer-snapshot";

/* ─────────────────────────────────────────────────────────────────────────────
   🧾 «У клиента сейчас» в карточке заказа TWA и в досье сайта (13.12.2026,
   холст «Ревью ботов», страница 3).

   GET ?code=XXXXXXX → снимок (`bots/shared/buyer-snapshot.ts`): шесть строк
   (ник, аккаунт, игра, пасс, ключ, связь) и строка для свёрнутого вида.
   Сам ключ не отдаётся никогда — только права «N/2».
   ───────────────────────────────────────────────────────────────────────── */

const CODE_RE = /^[A-Z0-9-]{5,16}$/;

export async function GET(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const code = (req.nextUrl.searchParams.get("code") ?? "").trim().toUpperCase();
  if (!CODE_RE.test(code)) return NextResponse.json({ error: "code required" }, { status: 400 });
  const snapshot = await loadBuyerSnapshot(prisma, { code });
  return NextResponse.json({ snapshot });
}
