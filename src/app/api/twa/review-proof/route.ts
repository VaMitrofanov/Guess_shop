import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-access";
import { prisma } from "@/lib/prisma";
import { loadReviewProofs, reviewProofBuyerText } from "../../../../../bots/shared/review-proof";

/* ─────────────────────────────────────────────────────────────────────────────
   🔎 Пруф плохого отзыва по заказу (01.12.2026): чем доказать покупателю,
   что отзыв его. Считает гейт выкупа в боте и кладёт в `WbSyncCursor`
   (`review-proof`) — здесь только чтение, в WB не ходим.

   GET ?code=XXXXXXX → { proof, buyerText } или { proof: null }.
   ───────────────────────────────────────────────────────────────────────── */

export async function GET(req: NextRequest) {
  const actor = await requireAdmin(req);
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const code = (req.nextUrl.searchParams.get("code") ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{5,12}$/.test(code)) return NextResponse.json({ error: "code required" }, { status: 400 });
  const proof = (await loadReviewProofs(prisma, [code])).get(code) ?? null;
  return NextResponse.json({ proof, buyerText: proof ? reviewProofBuyerText(proof) : null });
}
