import "server-only";

import { prisma } from "@/lib/prisma";
import { TAB_SQL, type GamepassExportTab, loadGamepassExport } from "@/lib/order-queue";
import { logAdminTiming } from "@/lib/admin-performance";

type BuyoutCountRow = {
  BUYOUT: bigint;
  DIRECT: bigint;
  AVITO: bigint;
  WORK: bigint;
  ERROR: bigint;
  ATTENTION: bigint;
};

async function loadBuyoutCounts() {
  /* Те же правила, что у ленты (`TAB_SQL`). Своя копия до 20.10 не знала о
     заморозке: «К выкупу 41» здесь против «Выкупить 25» в рабочем месте. */
  const tabs = ["BUYOUT", "DIRECT", "WORK", "ERROR", "ATTENTION"] as const;
  const rows = await prisma.$queryRawUnsafe<BuyoutCountRow[]>(`
    SELECT ${tabs.map(tab => `COUNT(*) FILTER (WHERE ${TAB_SQL[tab]}) AS "${tab}"`).join(", ")}
    FROM "WbOrder"
    WHERE "isTest" = false
  `);
  const row = rows[0];
  return row
    ? Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]))
    : {};
}

/**
 * `rbx: "manual"` (по умолчанию) — в «К выкупу» только то, что RBXRUBY сам не выкупит:
 * закупщик берёт руками их, остальное автовыкуп закроет сам (30.11.2026). `"all"` — всё.
 */
export async function loadAdminBuyoutData(tab: GamepassExportTab, opts: { rbx?: "manual" | "all" } = {}) {
  const startedAt = performance.now();
  const [gamepassExport, counts] = await Promise.all([
    loadGamepassExport(tab).then(async (data) => {
      if (tab !== "BUYOUT" || opts.rbx === "all") return data;
      const { rbxrubySplit } = await import("@/lib/rbxruby-buyout");
      const split = await rbxrubySplit().catch(() => null);
      if (!split?.on) return data;
      const items = data.items.filter((item) => !(item.orderId in split.auto));
      return {
        ...data, items, total: items.length,
        totalRobux: items.reduce((sum, item) => sum + item.amount, 0),
        totalGrossRobux: items.reduce((sum, item) => sum + item.expectedPrice, 0),
        rbxHidden: data.items.length - items.length,
      };
    }),
    loadBuyoutCounts(),
  ]);

  logAdminTiming("buyout", startedAt, { tab, coldQueryBudget: 2 });
  return { export: gamepassExport, counts };
}
