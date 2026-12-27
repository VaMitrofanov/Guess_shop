import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-access";
import { loadSystemLists } from "@/lib/system-lists";

const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest) {
  if (!await requireAdmin(req)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers: PRIVATE_HEADERS });
  }
  return NextResponse.json(await loadSystemLists(), { headers: PRIVATE_HEADERS });
}
