import { NextRequest, NextResponse } from "next/server";
import { extractTwaUser } from "@/lib/twa-auth";
import { prisma } from "@/lib/prisma";
import { loadSystemLists } from "@/lib/system-lists";
import { amsBillingView, hostingBillingView, HOSTING_BILLING_STREAM, type HostingBillingState } from "../../../../../bots/shared/hosting-billing";
import { http } from "../../../../../bots/shared/http";

interface ServiceCheck {
  name: string;
  icon: string;
  ok: boolean;
  ms: number;
}

interface DbStats {
  sizeMB: number;
  orderCount: number;
  unusedCodes: number;
  activeConnections: number;
}

async function checkService(name: string, url: string, icon: string): Promise<ServiceCheck> {
  if (!url) return { name, icon, ok: false, ms: 0 };
  const start = Date.now();
  try {
    const res = await http(url, { timeoutMs: 5000 });
    const isOk = res.ok || (res.status === 404 && url.includes(":3000"));
    return { name, icon, ok: isOk, ms: Date.now() - start };
  } catch {
    return { name, icon, ok: false, ms: Date.now() - start };
  }
}

/**
 * Оплата серверов: прогноз отключения VDSina и последний оплаченный счёт за
 * Амстердам кладёт TG-бот (`bots/tg/admin/hub-system.ts`) в поток `hosting-billing`.
 */
async function fetchHosting() {
  const row = await prisma.wbSyncCursor.findUnique({ where: { stream: HOSTING_BILLING_STREAM }, select: { metadata: true } }).catch(() => null);
  const state = row?.metadata as HostingBillingState | null;
  const now = new Date();
  return [hostingBillingView(state, now), amsBillingView(state, now)].filter((provider) => provider !== null);
}

/** Своя база (с 26.11.2026 — Postgres на AMS, не Neon): размер и счётчики. */
async function fetchDbStats(): Promise<DbStats | null> {
  try {
    const result: any[] = await prisma.$queryRaw`
      SELECT
        pg_database_size(current_database()) AS size_bytes,
        (SELECT count(*) FROM "WbOrder" WHERE "isTest" = false) AS order_count,
        (SELECT count(*) FROM "WbCode" WHERE "isUsed" = false AND "isTest" = false) AS unused_codes,
        (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS active_connections
    `;
    const row = result[0];
    const sizeMB = Number(BigInt(row.size_bytes ?? 0)) / (1024 ** 2);
    return {
      sizeMB: Math.round(sizeMB * 10) / 10,
      orderCount: Number(BigInt(row.order_count ?? 0)),
      unusedCodes: Number(BigInt(row.unused_codes ?? 0)),
      activeConnections: Number(BigInt(row.active_connections ?? 0)),
    };
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  if (!await extractTwaUser(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const services: Promise<ServiceCheck>[] = [
    checkService("Web", process.env.MAIN_HEALTH_URL ?? "https://www.robloxbank.ru", "web"),
    checkService("Guide", process.env.GUIDE_HEALTH_URL ?? "https://www.robloxbank.ru/guide", "web"),
    // Health URLs come from env only — no hardcoded fallback (public repo).
    // Missing env → checkService returns ok:false/ms:0 ("нет данных").
    checkService("VK Bot", process.env.VK_BOT_HEALTH_URL ?? "", "bot"),
    checkService("TG Bot", process.env.TG_BOT_HEALTH_URL ?? "", "bot"),
  ];

  const [serviceResults, hosting, dbStats, lastOrder, lists] = await Promise.all([
    Promise.all(services),
    fetchHosting(),
    fetchDbStats(),
    prisma.wbOrder.findFirst({ orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    loadSystemLists().catch(() => ({ jobs: [], external: [] })),
  ]);

  const lastOrderAgo = lastOrder
    ? Math.floor((Date.now() - new Date(lastOrder.createdAt).getTime()) / 60_000)
    : null;

  return NextResponse.json({
    services: serviceResults,
    providers: hosting,
    db: dbStats,
    lastOrderMinAgo: lastOrderAgo,
    ...lists,
  });
}
