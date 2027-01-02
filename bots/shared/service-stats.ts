/* ─────────────────────────────────────────────────────────────────────────────
   📶 Как отвечают внешние сервисы: сколько запросов, сбоев и сколько ждали.

   Считает `http.ts`. Числа копятся в памяти процесса и раз в минуту дописываются
   в `ServiceCallStat` (час × сервис): сайт и боты складывают в одни строки.
   Показывает экран «Система» в админке, хранится 30 дней (`retention.ts`).
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { adminRouteDb } from "./admin-route";

const HOUR_MS = 3_600_000;
const FLUSH_MS = 60_000;
/** Ждали дольше — запрос медленный. */
export const SLOW_CALL_MS = 3_000;

const SERVICES: ReadonlyArray<[RegExp, string]> = [
  [/(^|\.)telegram\.org$/, "Telegram"],
  [/(^|\.)(vk\.com|vk\.ru|userapi\.com)$/, "ВКонтакте"],
  [/(^|\.)wildberries\.ru$/, "Wildberries"],
  [/(^|\.)(roblox|rbxcdn)\.com$/, "Roblox"],
  [/(^|\.)roproxy\.com$/, "RoProxy"],
  [/(^|\.)rbxruby\.io$/, "RBXRUBY"],
  [/(^|\.)(tinkoff|tbank)\.ru$/, "Т-Банк"],
  [/(^|\.)googleapis\.com$/, "Google Таблицы"],
  [/(^|\.)vdsina\.(com|ru)$/, "VDSina"],
];

/** Имя сервиса по адресу. Мост называем тем, к кому он ходит. */
export function serviceOf(url: string | URL): string {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return "Другое";
  }
  if (target.pathname.endsWith("/tg-proxy")) return "Telegram через мост";
  if (target.pathname.endsWith("/support-ai")) return "ИИ";
  const bridge = process.env.VALIDATOR_SOURCE_URL?.trim();
  if (bridge && target.href.startsWith(bridge)) return "Roblox через мост";
  if (target.pathname.startsWith("/api/internal/")) return "Наш сайт";
  return SERVICES.find(([host]) => host.test(target.hostname))?.[1] ?? "Другое";
}

interface Counts { calls: number; failed: number; slow: number; totalMs: number; maxMs: number }

let pending = new Map<string, Counts>();
let flushedAt = Date.now();

/** Запрос закончился: сколько ждали и ответил ли сервис. */
export function countCall(service: string, ms: number, ok: boolean, now = Date.now()): void {
  const key = `${Math.floor(now / HOUR_MS)}:${service}`;
  const c = pending.get(key) ?? { calls: 0, failed: 0, slow: 0, totalMs: 0, maxMs: 0 };
  c.calls += 1;
  c.failed += ok ? 0 : 1;
  c.slow += ms >= SLOW_CALL_MS ? 1 : 0;
  c.totalMs += ms;
  c.maxMs = Math.max(c.maxMs, ms);
  pending.set(key, c);
  if (now - flushedAt >= FLUSH_MS) {
    flushedAt = now;
    void flushServiceStats();
  }
}

/** Строка экрана «Система»: как сервис отвечал за сутки. */
export interface ServiceView { service: string; calls: number; failed: number; slow: number; avgMs: number; maxMs: number }

/** С заметной долей сбоев — выше, дальше по числу запросов. */
export async function serviceStatsView(db: Pick<PrismaClient, "serviceCallStat">, now = new Date()): Promise<ServiceView[]> {
  const rows = await db.serviceCallStat.groupBy({
    by: ["service"],
    where: { hour: { gte: new Date(now.getTime() - 24 * HOUR_MS) } },
    _sum: { calls: true, failed: true, slow: true, totalMs: true },
    _max: { maxMs: true },
  });
  return rows.map((row): ServiceView => {
    const calls = row._sum.calls ?? 0;
    return {
      service: row.service, calls, failed: row._sum.failed ?? 0, slow: row._sum.slow ?? 0,
      avgMs: calls ? Math.round((row._sum.totalMs ?? 0) / calls) : 0, maxMs: row._max.maxMs ?? 0,
    };
  }).sort((a, b) => Number(isShaky(b)) - Number(isShaky(a)) || b.calls - a.calls);
}

/** Сбоит заметно: каждый двадцатый запрос и чаще. */
export const isShaky = (row: Pick<ServiceView, "calls" | "failed">): boolean => row.failed > 0 && row.failed * 20 >= row.calls;

type StatsDb = Pick<PrismaClient, "$executeRaw">;

/** Дописать накопленное в базу. Не вышло — числа ждут следующего раза. */
export async function flushServiceStats(db = adminRouteDb() as StatsDb | null): Promise<void> {
  if (!db || pending.size === 0) return;
  const batch = pending;
  pending = new Map();
  for (const [key, c] of batch) {
    const [hour, service] = [new Date(Number(key.slice(0, key.indexOf(":"))) * HOUR_MS), key.slice(key.indexOf(":") + 1)];
    try {
      await db.$executeRaw`
        INSERT INTO "ServiceCallStat" ("hour", "service", "calls", "failed", "slow", "totalMs", "maxMs")
        VALUES (${hour}, ${service}, ${c.calls}, ${c.failed}, ${c.slow}, ${c.totalMs}, ${c.maxMs})
        ON CONFLICT ("hour", "service") DO UPDATE SET
          "calls" = "ServiceCallStat"."calls" + EXCLUDED."calls",
          "failed" = "ServiceCallStat"."failed" + EXCLUDED."failed",
          "slow" = "ServiceCallStat"."slow" + EXCLUDED."slow",
          "totalMs" = "ServiceCallStat"."totalMs" + EXCLUDED."totalMs",
          "maxMs" = GREATEST("ServiceCallStat"."maxMs", EXCLUDED."maxMs")`;
    } catch (error) {
      const late = pending.get(key);
      pending.set(key, late ? {
        calls: late.calls + c.calls, failed: late.failed + c.failed, slow: late.slow + c.slow,
        totalMs: late.totalMs + c.totalMs, maxMs: Math.max(late.maxMs, c.maxMs),
      } : c);
      console.warn("[service-stats] не записано:", error instanceof Error ? error.message : error);
    }
  }
}
