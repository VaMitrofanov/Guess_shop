import { NextRequest, NextResponse } from "next/server";
import { extractTwaUser } from "@/lib/twa-auth";
import { getAdvertDataForPeriod, getRealizData } from "@/lib/wb-api";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import { http } from "../../../../../bots/shared/http";

const PriceSchema = z.object({
  data: z.object({
    listGoods: z.array(z.object({
      nmID:       z.number(),
      vendorCode: z.string(),
      sizes: z.array(z.object({
        price:           z.number(),
        discountedPrice: z.number(),
        discount:        z.number().optional().default(0),
      })).min(1),
    })).optional().default([]),
  }),
});

export async function GET(req: NextRequest) {
  if (!await extractTwaUser(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // 1. DB-only data (always fast, never fails)
  const [settings, productCosts] = await Promise.all([
    prisma.wbSettings.findFirst() as Promise<any>,
    prisma.wbProductCost.findMany() as Promise<any[]>,
  ]);

  const kursRb    = settings?.kursRb    ?? 4;
  const kursUsd   = settings?.kursUsd   ?? 75;
  const fixedCost = settings?.fixedCost ?? 87.5;

  // 2. WB API data — fetch in parallel, each falls back to 0 if unavailable
  const token = (process.env.WB_API_TOKEN ?? "").trim().replace(/^["'`]|["'`]$/g, "").trim();

  // CPO = incremental spend since last attributed order (not a rolling average)
  const fromDate = settings?.lastAdAttributedAt
    ? (settings.lastAdAttributedAt as Date).toISOString().split("T")[0]
    : new Date(Date.now() - 30 * 864e5).toISOString().split("T")[0];

  const today = new Date().toISOString().split("T")[0];
  const [advertResult, realizResult, pricesResult, commResult, boxResult] = await Promise.allSettled([
    getAdvertDataForPeriod(fromDate),
    getRealizData(4),
    token
      ? http("https://discounts-prices-api.wildberries.ru/api/v2/list/goods/filter?limit=100&offset=0", {
          cache: "no-store",
          headers: { Authorization: token },
        }).then(r => r.ok ? r.json() : null).catch(() => null)
      : Promise.resolve(null),
    token
      ? http("https://common-api.wildberries.ru/api/v1/tariffs/commission?locale=ru", {
          cache: "no-store", headers: { Authorization: token },
        }).then(r => r.ok ? r.json() : null).catch(() => null)
      : Promise.resolve(null),
    token
      ? http(`https://common-api.wildberries.ru/api/v1/tariffs/box?date=${today}`, {
          cache: "no-store", headers: { Authorization: token },
        }).then(r => r.ok ? r.json() : null).catch(() => null)
      : Promise.resolve(null),
  ]);

  const advertData = advertResult.status === "fulfilled" ? advertResult.value : null;
  const cpo              = advertData?.spend ?? 0;
  const advertisedNmIds  = advertData?.advertisedNmIds ?? [];
  const spendByNmId      = advertData?.spendByNmId ?? {};
  const lastAdAttributedAt = settings?.lastAdAttributedAt ?? null;
  const realiz = realizResult.status === "fulfilled" ? realizResult.value : null;
  const storagePerUnitGlobal = realiz && realiz.salesCount > 0 && realiz.totalStorage > 0
    ? Math.round((realiz.totalStorage / realiz.salesCount) * 10) / 10
    : 0;
  const logPerUnitGlobal = realiz && realiz.salesCount > 0 && realiz.totalLogistics > 0
    ? Math.round(realiz.totalLogistics / realiz.salesCount)
    : 0;
  const retPctGlobal = realiz && realiz.salesCount > 0
    ? Math.round((realiz.returnCount / realiz.salesCount) * 100)
    : 0;
  const penaltyPerUnit = realiz && realiz.salesCount > 0 && realiz.totalPenalties > 0
    ? Math.round((realiz.totalPenalties / realiz.salesCount) * 10) / 10
    : 0;

  const storageByArticle: Record<string, number> = {};
  const logByArticle:     Record<string, number> = {};
  const retByArticle:     Record<string, number> = {};
  const penaltyByArticle: Record<string, number> = {};
  const commByArticle:    Record<string, number> = {};
  if (realiz) {
    for (const a of realiz.byArticle) {
      if (a.storagePerUnit > 0) storageByArticle[a.article] = a.storagePerUnit;
      if (a.logPerUnit > 0)     logByArticle[a.article]     = a.logPerUnit;
      if (a.retPct > 0)         retByArticle[a.article]     = a.retPct;
      if (a.penaltyPerUnit > 0) penaltyByArticle[a.article] = a.penaltyPerUnit;
      if (a.commPct > 0)        commByArticle[a.article]    = a.commPct;
    }
  }

  // Parse prices
  const products: { nmID: number; article: string; price: number; discountedPrice: number; discount: number }[] = [];
  if (pricesResult.status === "fulfilled" && pricesResult.value) {
    try {
      const raw = PriceSchema.parse(pricesResult.value);
      for (const g of raw.data.listGoods) {
        products.push({
          nmID:           g.nmID,
          article:        g.vendorCode,
          price:          g.sizes[0].price,
          discountedPrice: g.sizes[0].discountedPrice,
          discount:       g.sizes[0].discount,
        });
      }
    } catch { /* ignore parse errors, products stays empty */ }
  }

  // Live WB tariffs — used as a forecast fallback for products without sales history.
  // Our cards are all in subjectID 532 ("Диски с играми"); use the marketplace (FBS) rate.
  let defaultCommissionPct: number | null = null;
  let defaultLogistics:     number | null = null;
  const commData = commResult.status === "fulfilled" ? commResult.value : null;
  if (commData?.report && Array.isArray(commData.report)) {
    const row = commData.report.find((r: any) => r.subjectID === 532);
    if (row && typeof row.kgvpMarketplace === "number") defaultCommissionPct = row.kgvpMarketplace / 100;
  }
  const boxData = boxResult.status === "fulfilled" ? boxResult.value : null;
  const warehouseList = boxData?.response?.data?.warehouseList;
  if (Array.isArray(warehouseList)) {
    const digital = warehouseList.find((w: any) => /цифров/i.test(w.warehouseName ?? ""));
    const base = digital?.boxDeliveryBase;
    if (typeof base === "string" && base !== "-") {
      const n = parseFloat(base.replace(/\s/g, "").replace(",", "."));
      if (!isNaN(n)) defaultLogistics = n;
    }
  }

  // Build per-product cost map (article → commission/taxRate/denomination)
  const costByArticle = new Map<string, { commission: number; taxRate: number; denomination: number | null }>();
  for (const c of productCosts) {
    // try to match by nmID → article from products
    const prod = products.find(p => p.nmID === c.nmID);
    const article = prod?.article ?? c.vendorCode ?? String(c.nmID);
    costByArticle.set(article, {
      commission:  c.wbCommission  ?? 0.245,
      taxRate:     c.taxRate       ?? 0.07,
      denomination: c.denomination ?? null,
    });
  }

  return NextResponse.json({
    kursRb,
    kursUsd,
    fixedCost,
    cpo,
    advertisedNmIds,
    spendByNmId,
    storagePerUnit: storagePerUnitGlobal,
    storageByArticle,
    logPerUnit: logPerUnitGlobal,
    logByArticle,
    retPct: retPctGlobal,
    retByArticle,
    penaltyPerUnit,
    penaltyByArticle,
    commByArticle,
    defaultCommissionPct,
    defaultLogistics,
    products,
    costByArticle: Object.fromEntries(costByArticle),
    lastAdAttributedAt,
    adFromDate: fromDate,
  });
}
