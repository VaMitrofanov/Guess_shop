/**
 * Сторож фоновых задач (`jobs.ts`). Задача долго не заканчивалась удачно — один
 * увед в беседу админов, снова пошла — второй. Несколько сразу — одним сообщением:
 * обычно это одна причина.
 *
 * Идёт в самом боте, а не в процессе задач: упал тот процесс — сказать есть кому.
 * Упал и бот — скажет ВК-бот по отметке очереди оплат (`payment-worker-watchdog.ts`).
 */
import type { PrismaClient } from "@prisma/client";
import type { sendAdminNotice } from "./admin-notice";
import { humanAge } from "./buyer-menu";
import { escapeHtml } from "./notify";
import type { AdminNotice } from "./notify-format";

/** Три пропущенных прохода, но не меньше получаса: выкатка и короткий сбой сети — не повод будить. */
export const stuckAfterMs = (everyMs: number): number => Math.max(3 * everyMs, 30 * 60_000);

interface JobRow {
  name: string;
  title: string;
  everyMs: number;
  createdAt: Date;
  lastOkAt: Date | null;
  lastError: string | null;
  alertedAt: Date | null;
}

export const isStuck = (row: Pick<JobRow, "everyMs" | "lastOkAt" | "createdAt">, now: Date): boolean =>
  now.getTime() - (row.lastOkAt ?? row.createdAt).getTime() > stuckAfterMs(row.everyMs);

/** Строка экрана «Система». */
export interface JobView {
  name: string;
  title: string;
  /** `stuck` — давно не заканчивалась удачно, `failed` — упал последний проход. */
  state: "stuck" | "failed" | "ok";
  avgMs: number | null;
  lastOkAt: string | null;
  error: string | null;
}

/** Сначала вставшие и упавшие, дальше — от самых долгих. */
export function jobsView(rows: Array<Omit<JobRow, "alertedAt"> & { avgDurationMs: number | null }>, now: Date): JobView[] {
  const order = { stuck: 0, failed: 1, ok: 2 };
  return rows.map((row): JobView => ({
    name: row.name,
    title: row.title,
    state: isStuck(row, now) ? "stuck" : row.lastError ? "failed" : "ok",
    avgMs: row.avgDurationMs,
    lastOkAt: row.lastOkAt?.toISOString() ?? null,
    error: row.lastError,
  })).sort((a, b) => order[a.state] - order[b.state] || (b.avgMs ?? 0) - (a.avgMs ?? 0));
}

export function stuckNotice(rows: JobRow[], now: Date): AdminNotice {
  return {
    marker: "urgent",
    zone: "СИСТЕМА",
    title: rows.length === 1 ? `стоит фоновая задача «${rows[0].title}»` : `стоят фоновые задачи: ${rows.length}`,
    lines: rows.slice(0, 10).map((row) => [
      rows.length > 1 ? `<b>${escapeHtml(row.title)}</b>` : null,
      row.lastOkAt ? `последний удачный проход — ${humanAge(row.lastOkAt, now)}` : "удачных проходов ещё не было",
      row.lastError ? `<i>${escapeHtml(row.lastError)}</i>` : null,
    ].filter(Boolean).join(" · ")),
    next: "если за час не оживёт — перезапустить TG-бота в Coolify; подробности: админка → «Система»",
  };
}

export async function watchJobs(
  db: Pick<PrismaClient, "backgroundJob">,
  send: typeof sendAdminNotice,
  now = new Date(),
): Promise<string | null> {
  const rows: JobRow[] = await db.backgroundJob.findMany({
    select: { name: true, title: true, everyMs: true, createdAt: true, lastOkAt: true, lastError: true, alertedAt: true },
    orderBy: { name: "asc" },
  });
  const names = (list: JobRow[]) => ({ name: { in: list.map((row) => row.name) } });
  const stuck = rows.filter((row) => isStuck(row, now) && !row.alertedAt);
  // Не дошло никому — не отмечаем, повторим через пять минут.
  if (stuck.length && await send(stuckNotice(stuck, now)) > 0) {
    await db.backgroundJob.updateMany({ where: names(stuck), data: { alertedAt: now } });
  }
  const back = rows.filter((row) => row.alertedAt && !isStuck(row, now));
  if (back.length) {
    await db.backgroundJob.updateMany({ where: names(back), data: { alertedAt: null } });
    await send({ marker: "done", zone: "СИСТЕМА", title: "фоновые задачи снова идут", lines: [back.map((row) => `«${escapeHtml(row.title)}»`).join(", ")] });
  }
  const said = [["встали", stuck], ["ожили", back]] as const;
  return said.filter(([, list]) => list.length).map(([what, list]) => `${what}: ${list.map((row) => row.name).join(", ")}`).join("; ") || null;
}
