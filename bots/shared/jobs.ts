/* ─────────────────────────────────────────────────────────────────────────────
   ⏱ Фоновые задачи: имя, расписание, замок в базе и журнал запусков.

   До 27.12.2026 каждая задача заводила свои `setTimeout` и `setInterval` прямо в
   боте. Встала одна — это было видно только по последствиям, а каждая выкатка
   сбивала все расписания сразу. Теперь задача — одна запись (`JobSpec`), а
   запускает её общий исполнитель:

   • расписание лежит в базе (`BackgroundJob.nextRunAt`): перезапуск не гоняет
     часовые задачи заново и не откладывает их на час;
   • замок в базе: во время выкатки живут старый и новый процесс, но одну задачу
     они разом не возьмут;
   • итог каждого прохода — в базе: когда шла, сколько длилась, на чём упала.
     Проходы, о которых есть что сказать, — в журнале `BackgroundJobRun`;
   • проход дольше `limitMs` считаем зависшим: пишем ошибку и не ждём его;
   • по сигналу остановки новых проходов нет, начатые доводим до конца (`stop`).

   Новая задача — запись в `bots/tg/worker-jobs.ts` (процесс задач),
   `bots/tg/bot-jobs.ts` (если ей нужна память бота) или `bots/vk/jobs.ts`.
   Свой `setInterval` в ботах не заводим: сторожит тест `jobs-registry.test.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export interface JobContext {
  /** Процесс останавливают: закончить начатое и выйти из цикла. */
  signal: AbortSignal;
}

export interface JobSpec {
  /** Имя в базе: латиницей и навсегда — по нему живут расписание и замок. */
  name: string;
  /** Как задача называется в админке. */
  title: string;
  everyMs: number;
  /** Через сколько после старта процесса задача просится в первый раз: не всем разом. */
  firstMs: number;
  /** Дольше проход не идёт — значит, завис. */
  limitMs?: number;
  /** Проход. Строка — что сделано (в журнал и лог); ничего — делать было нечего. */
  run(ctx: JobContext): Promise<string | null | undefined | void>;
}

export interface JobFinish {
  startedAt: Date;
  finishedAt: Date;
  durationMs: number;
  avgMs: number;
  ok: boolean;
  /** Что сделано или на чём упала. */
  note: string | null;
  nextRunAt: Date;
  /** Записать проход в журнал запусков. */
  journal: boolean;
}

export type JobClaim = { taken: true } | { taken: false; waitMs: number } | { taken: false; missing: true };

/** Где лежат расписание, замки и журнал. В проде — база, в тестах — память. */
export interface JobStore {
  /** Завести строку задачи или обновить её подпись и расписание. */
  register(job: JobSpec, host: string): Promise<{ avgMs: number | null }>;
  /** Убрать строки задач, которых у этого процесса больше нет. */
  retire(host: string, names: string[]): Promise<void>;
  claim(name: string, lease: { id: string; host: string; now: Date; until: Date }): Promise<JobClaim>;
  renew(name: string, leaseId: string, until: Date): Promise<void>;
  finish(name: string, leaseId: string, result: JobFinish): Promise<void>;
  /** Проход оборван остановкой: отпустить замок, задачу сразу возьмёт другой процесс. */
  release(name: string, leaseId: string): Promise<void>;
}

const MINUTE = 60_000;
const LEASE_MS = 60_000;
const RENEW_MS = 20_000;
export const DEFAULT_LIMIT_MS = 10 * MINUTE;
/** База не ответила на просьбу о замке — спросим снова через столько. */
const RETRY_MS = 30_000;
/** Проход дольше — в журнал, даже если рассказать нечего. */
const SLOW_MS = 15_000;
/** Одну и ту же ошибку подряд пишем в журнал не чаще. */
const SAME_ERROR_MS = 30 * MINUTE;
const NOTE_MAX = 300;

/** Адреса с токенами попадают в тексты сетевых ошибок — в базу и лог их не пускаем. */
export function safeNote(text: string): string {
  return text
    .replace(/bot\d{5,}:[\w-]{20,}/g, "bot***")
    .replace(/([?&](?:access_token|token|key|secret)=)[^&\s"']+/gi, "$1***")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NOTE_MAX);
}

/** Итог прохода из счётчиков: «кодов 2, отмен 1». Все нули — делать было нечего. */
export function tally(counts: Record<string, number>): string | null {
  return Object.entries(counts).filter(([, n]) => n > 0).map(([what, n]) => `${what} ${n}`).join(", ") || null;
}

const errorText = (error: unknown) => safeNote(error instanceof Error ? error.message || error.name : String(error)) || "ошибка без текста";

export interface JobRunnerOptions {
  /** Имя процесса: `worker`, `tg`, `vk`. */
  host: string;
  now?: () => number;
  /** Проход завис. Рабочий процесс после этого перезапускается начисто. */
  onHang?: (job: JobSpec) => void;
  /** Раз в полминуты: сколько молчит база. Без неё задачи не идут, и сказать об этом больше некому (`outage-alarm.ts`). */
  onStore?: (silentMs: number) => void;
}

interface Active {
  leaseId: string | null;
  abort: AbortController;
  done: Promise<void>;
}

export class JobRunner {
  private readonly jobs = new Map<string, JobSpec>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly active = new Map<string, Active>();
  /** Обычная длительность и последняя записанная ошибка каждой задачи. */
  private readonly stats = new Map<string, { avgMs: number | null; journaled: { error: string; at: number } | null }>();
  private stopping = false;
  /** Когда база ответила в последний раз. */
  private storeOkAt: number;
  private storeWatch: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => number;

  constructor(private readonly store: JobStore, private readonly opts: JobRunnerOptions) {
    this.now = opts.now ?? Date.now;
    this.storeOkAt = this.now();
  }

  add(jobs: JobSpec[]): this {
    for (const job of jobs) {
      if (this.jobs.has(job.name)) throw new Error(`[jobs] задача «${job.name}» уже есть`);
      this.jobs.set(job.name, job);
    }
    return this;
  }

  start(): void {
    const names = [...this.jobs.keys()];
    void this.store.retire(this.opts.host, names).catch((error) => console.warn("[jobs] старые строки не убраны:", errorText(error)));
    for (const job of this.jobs.values()) this.schedule(job, job.firstMs);
    const { onStore } = this.opts;
    if (onStore) this.storeWatch = setInterval(() => onStore(this.now() - this.storeOkAt), RETRY_MS);
    console.log(`[jobs] ${this.opts.host}: задач ${names.length} — ${names.join(", ")}`);
  }

  /**
   * Новых проходов не берём, начатым даём `graceMs`. Не успели — замок отпускаем:
   * задачу подхватит следующий процесс. Возвращает имена незаконченных.
   */
  async stop(graceMs: number): Promise<string[]> {
    this.stopping = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    clearInterval(this.storeWatch);
    const waiting = [...this.active.values()];
    for (const run of waiting) run.abort.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(waiting.map((run) => run.done)),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, graceMs); }),
    ]);
    clearTimeout(timer);
    const left = [...this.active.entries()];
    await Promise.all(left.map(([name, run]) => (run.leaseId ? this.store.release(name, run.leaseId).catch(() => undefined) : undefined)));
    return left.map(([name]) => name);
  }

  private schedule(job: JobSpec, delayMs: number): void {
    if (this.stopping) return;
    clearTimeout(this.timers.get(job.name));
    this.timers.set(job.name, setTimeout(() => {
      const abort = new AbortController();
      const run: Active = { leaseId: null, abort, done: Promise.resolve() };
      run.done = this.tick(job, run)
        .catch((error) => {
          console.warn(`[jobs] ${job.name}: замок не спросили —`, errorText(error));
          return Math.min(RETRY_MS, job.everyMs);
        })
        .then((next) => {
          this.active.delete(job.name);
          this.schedule(job, next);
        });
      this.active.set(job.name, run);
    }, Math.max(0, delayMs)));
  }

  /** Попросить замок и пройти. Возвращает, через сколько прийти снова. */
  private async tick(job: JobSpec, run: Active): Promise<number> {
    if (!this.stats.has(job.name)) await this.register(job);
    const leaseId = randomUUID();
    const now = this.now();
    const claim = await this.store.claim(job.name, { id: leaseId, host: this.opts.host, now: new Date(now), until: new Date(now + LEASE_MS) });
    this.storeOkAt = this.now();
    if (!claim.taken) {
      if ("missing" in claim) {
        await this.register(job);
        return 1_000;
      }
      // Задачу ведёт другой процесс или ей ещё рано — придём, когда освободится.
      return Math.min(Math.max(claim.waitMs, 1_000), job.everyMs);
    }
    run.leaseId = leaseId;
    if (this.stopping) {
      await this.store.release(job.name, leaseId);
      return job.everyMs;
    }
    return this.execute(job, run, leaseId);
  }

  private async register(job: JobSpec): Promise<void> {
    const known = await this.store.register(job, this.opts.host);
    this.stats.set(job.name, { ...known, journaled: null });
  }

  private async execute(job: JobSpec, run: Active, leaseId: string): Promise<number> {
    const startedAt = this.now();
    const limitMs = job.limitMs ?? DEFAULT_LIMIT_MS;
    const renew = setInterval(() => {
      void this.store.renew(job.name, leaseId, new Date(this.now() + LEASE_MS)).catch(() => undefined);
    }, RENEW_MS);
    let limit: ReturnType<typeof setTimeout> | undefined;
    const work = Promise.resolve().then(() => job.run({ signal: run.abort.signal })).then(
      (note) => ({ ok: true as const, note: note ? safeNote(note) : null }),
      (error: unknown) => ({ ok: false as const, note: errorText(error), error }),
    );
    const outcome = await Promise.race([
      work,
      new Promise<null>((resolve) => { limit = setTimeout(() => resolve(null), limitMs); }),
    ]);
    clearTimeout(limit);
    clearInterval(renew);

    const hung = outcome === null;
    if (hung) run.abort.abort();
    const ok = outcome?.ok ?? false;
    const note = outcome ? outcome.note : `идёт дольше ${Math.round(limitMs / MINUTE)} мин — считаем, что зависла`;
    const finishedAt = this.now();
    const durationMs = finishedAt - startedAt;
    const stats = this.stats.get(job.name)!;
    // Одну и ту же поломку — в лог и журнал раз в полчаса, а не на каждом проходе.
    const repeated = !ok && note === stats.journaled?.error && finishedAt - stats.journaled.at < SAME_ERROR_MS;
    const journal = !repeated && (!ok || Boolean(note) || durationMs >= SLOW_MS);
    if (ok && note) console.log(`[jobs] ${job.name}: ${note}`);
    if (!ok && !repeated) {
      console.error(`[jobs] ${job.name}:`, outcome && "error" in outcome ? outcome.error : note);
      stats.journaled = { error: note ?? "", at: finishedAt };
    }
    stats.avgMs = stats.avgMs === null ? durationMs : Math.round(stats.avgMs * 0.9 + durationMs * 0.1);

    const next = Math.max(job.everyMs - durationMs, Math.min(1_000, job.everyMs));
    await this.store.finish(job.name, leaseId, {
      startedAt: new Date(startedAt), finishedAt: new Date(finishedAt), durationMs, avgMs: stats.avgMs, ok, note,
      nextRunAt: new Date(finishedAt + next), journal,
    }).catch((error) => console.warn(`[jobs] ${job.name}: итог не записан —`, errorText(error)));
    if (hung) this.opts.onHang?.(job);
    return next;
  }
}

type JobDb = Pick<PrismaClient, "backgroundJob" | "backgroundJobRun">;

export function prismaJobStore(db: JobDb): JobStore {
  return {
    async register(job, host) {
      const known = await db.backgroundJob.findUnique({ where: { name: job.name }, select: { everyMs: true } });
      const row = await db.backgroundJob.upsert({
        where: { name: job.name },
        create: { name: job.name, title: job.title, host, everyMs: job.everyMs },
        // Расписание в коде поменяли — прежнее «когда идти» больше не верно.
        update: { title: job.title, everyMs: job.everyMs, ...(known && known.everyMs !== job.everyMs ? { nextRunAt: null } : {}) },
        select: { avgDurationMs: true },
      });
      return { avgMs: row.avgDurationMs };
    },
    async retire(host, names) {
      await db.backgroundJob.deleteMany({ where: { host, name: { notIn: names } } });
    },
    async claim(name, lease) {
      const { count } = await db.backgroundJob.updateMany({
        where: {
          name,
          AND: [
            { OR: [{ leaseUntil: null }, { leaseUntil: { lt: lease.now } }] },
            { OR: [{ nextRunAt: null }, { nextRunAt: { lte: lease.now } }] },
          ],
        },
        data: { leaseId: lease.id, leaseUntil: lease.until, lastStartedAt: lease.now, host: lease.host },
      });
      if (count === 1) return { taken: true };
      const row = await db.backgroundJob.findUnique({ where: { name }, select: { nextRunAt: true, leaseUntil: true } });
      if (!row) return { taken: false, missing: true };
      const freeAt = Math.max(row.nextRunAt?.getTime() ?? 0, row.leaseUntil?.getTime() ?? 0);
      return { taken: false, waitMs: Math.max(0, freeAt - lease.now.getTime()) };
    },
    async renew(name, leaseId, until) {
      await db.backgroundJob.updateMany({ where: { name, leaseId }, data: { leaseUntil: until } });
    },
    async finish(name, leaseId, r) {
      await db.backgroundJob.updateMany({
        where: { name, leaseId },
        data: {
          leaseId: null, leaseUntil: null, nextRunAt: r.nextRunAt, lastFinishedAt: r.finishedAt,
          lastDurationMs: r.durationMs, avgDurationMs: r.avgMs, runs: { increment: 1 },
          ...(r.ok
            ? { lastOkAt: r.finishedAt, lastError: null, failsInRow: 0, ...(r.note ? { lastNote: r.note } : {}) }
            : { lastError: r.note, failsInRow: { increment: 1 } }),
        },
      });
      if (r.journal) {
        await db.backgroundJobRun.create({ data: { name, startedAt: r.startedAt, durationMs: r.durationMs, ok: r.ok, note: r.note } });
      }
    },
    async release(name, leaseId) {
      await db.backgroundJob.updateMany({ where: { name, leaseId }, data: { leaseId: null, leaseUntil: null, nextRunAt: null } });
    },
  };
}
