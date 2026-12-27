/**
 * Процесс задач рядом с ботом: запустить, поднять после падения, погасить при
 * остановке. Сами задачи — `worker.ts`.
 *
 * Отдельного приложения в Coolify нет намеренно: один контейнер, одна выкатка и
 * одна версия кода у бота и задач. Пока контейнер меняется, задачи стоят вместе с
 * ботом несколько секунд; расписание лежит в базе, поэтому ничего не пропадает.
 */
import { fork, type ChildProcess } from "node:child_process";
import { join } from "node:path";

const RESTART_MS = [2_000, 5_000, 15_000, 60_000];
/** Столько процесс должен прожить, чтобы прошлые падения забылись. */
const CALM_MS = 10 * 60_000;
/** Столько падений подряд — уже не случайность, зовём людей. */
const TROUBLE_EXITS = 3;

const forkWorker = (): ChildProcess => fork(join(__dirname, "worker.ts"), [], {
  env: { ...process.env, DB_POOL_MAX: process.env.WORKER_DB_POOL_MAX || "5" },
});

export class WorkerProcess {
  private child: ChildProcess | null = null;
  private exits: number[] = [];
  private retry: ReturnType<typeof setTimeout> | null = null;
  private stopping = false;

  constructor(
    /** Процесс падает раз за разом: сказать людям. Зовётся один раз на серию. */
    private readonly onTrouble: (exits: number, last: string) => void,
    private readonly spawn: () => ChildProcess = forkWorker,
  ) {}

  start(): void {
    const child = this.spawn();
    this.child = child;
    let ended = false;
    const end = (how: string) => {
      if (ended) return;
      ended = true;
      this.child = null;
      if (!this.stopping) this.restart(how);
    };
    child.once("exit", (code, signal) => end(signal ?? `код ${code}`));
    child.once("error", (error) => end(error.message));
  }

  private restart(how: string): void {
    const now = Date.now();
    this.exits = [...this.exits.filter((at) => now - at < CALM_MS), now];
    const delay = RESTART_MS[Math.min(this.exits.length, RESTART_MS.length) - 1];
    console.error(`[worker] процесс задач закрылся (${how}) — поднимем через ${delay / 1000} с`);
    if (this.exits.length === TROUBLE_EXITS) this.onTrouble(this.exits.length, how);
    this.retry = setTimeout(() => this.start(), delay);
  }

  /** Попросить закончить и подождать; не закрылся — закрыть силой. */
  async stop(graceMs: number): Promise<void> {
    this.stopping = true;
    if (this.retry) clearTimeout(this.retry);
    const child = this.child;
    if (!child) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    await Promise.race([gone, new Promise<void>((resolve) => { timer = setTimeout(resolve, graceMs); })]);
    clearTimeout(timer);
    if (this.child) child.kill("SIGKILL");
  }
}
