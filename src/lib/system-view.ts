/**
 * Экран «Система»: фоновые задачи и внешние сервисы. Подписи одни на TWA и `/admin`,
 * экраны только рисуют. Собирает данные `system-lists.ts`.
 */
import type { JobView } from "../../bots/shared/jobs-watch";
import type { ServiceView } from "../../bots/shared/service-stats";
import { fmtAge } from "./order-presentation";

export interface SystemLists {
  /** Вставшие и упавшие сверху, дальше — самые долгие. */
  jobs: JobView[];
  /** За сутки; `shaky` — сбоит каждый двадцатый запрос и чаще. */
  external: Array<ServiceView & { shaky: boolean }>;
}

/** Здоровых задач показываем столько, остальные — по кнопке. */
const HEALTHY_SHOWN = 5;

export const firstJobs = (jobs: JobView[]): JobView[] =>
  jobs.slice(0, jobs.filter((job) => job.state !== "ok").length + HEALTHY_SHOWN);

/** «40 мс», «0,4 с», «14 с», «3 мин». */
export function fmtMs(ms: number | null): string {
  if (ms === null) return "—";
  if (ms < 100) return `${ms} мс`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} мин`;
  return `${ms < 10_000 ? (ms / 1000).toFixed(1).replace(".", ",") : Math.round(ms / 1000)} с`;
}

export function jobNote(job: JobView): string {
  const age = job.lastOkAt ? fmtAge(job.lastOkAt) : null;
  if (job.state === "ok") return age ? `${age} назад` : "ещё не шла";
  const what = !age ? "ни разу не прошла" : job.state === "stuck" ? `стоит ${age}` : `сбой · прошла ${age} назад`;
  return [what, job.error].filter(Boolean).join(" · ");
}

export function serviceNote(row: ServiceView): string {
  const n = (value: number) => value.toLocaleString("ru-RU");
  return [
    `запросов ${n(row.calls)}`,
    row.failed ? `сбоев ${n(row.failed)}` : null,
    row.slow ? `дольше 3 с: ${n(row.slow)}` : null,
  ].filter(Boolean).join(" · ");
}
