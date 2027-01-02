/** Фоновые задачи и внешние сервисы для экрана «Система» — одно чтение на TWA и `/admin`. */
import { prisma } from "@/lib/prisma";
import type { SystemLists } from "@/lib/system-view";
import { jobsView } from "../../bots/shared/jobs-watch";
import { isShaky, serviceStatsView } from "../../bots/shared/service-stats";

export async function loadSystemLists(now = new Date()): Promise<SystemLists> {
  const [jobs, external] = await Promise.all([
    prisma.backgroundJob.findMany({
      select: { name: true, title: true, everyMs: true, createdAt: true, lastOkAt: true, lastError: true, avgDurationMs: true },
    }),
    serviceStatsView(prisma, now),
  ]);
  return { jobs: jobsView(jobs, now), external: external.map((row) => ({ ...row, shaky: isShaky(row) })) };
}
