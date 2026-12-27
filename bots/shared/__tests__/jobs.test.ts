import { JobRunner, prismaJobStore, safeNote, type JobClaim, type JobFinish, type JobSpec, type JobStore } from "../jobs";

/** Хранилище в памяти с теми же правилами, что у базы: замок и «ещё рано». */
class MemoryStore implements JobStore {
  rows = new Map<string, { nextRunAt: number; leaseId: string | null; leaseUntil: number; host: string }>();
  finished: Array<JobFinish & { name: string }> = [];
  renewed = 0;
  released: string[] = [];
  retired: string[][] = [];
  failClaims = 0;

  async register(job: JobSpec, host: string) {
    if (!this.rows.has(job.name)) this.rows.set(job.name, { nextRunAt: 0, leaseId: null, leaseUntil: 0, host });
    return { avgMs: null };
  }
  async retire(_host: string, names: string[]) { this.retired.push(names); }
  async claim(name: string, lease: { id: string; host: string; now: Date; until: Date }): Promise<JobClaim> {
    if (this.failClaims > 0) { this.failClaims -= 1; throw new Error("база не отвечает"); }
    const row = this.rows.get(name);
    if (!row) return { taken: false, missing: true };
    const now = lease.now.getTime();
    if (row.leaseUntil >= now || row.nextRunAt > now) return { taken: false, waitMs: Math.max(row.leaseUntil, row.nextRunAt) - now };
    Object.assign(row, { leaseId: lease.id, leaseUntil: lease.until.getTime(), host: lease.host });
    return { taken: true };
  }
  async renew(name: string, leaseId: string, until: Date) {
    const row = this.rows.get(name);
    if (row?.leaseId === leaseId) { row.leaseUntil = until.getTime(); this.renewed += 1; }
  }
  async finish(name: string, leaseId: string, result: JobFinish) {
    const row = this.rows.get(name)!;
    if (row.leaseId === leaseId) Object.assign(row, { leaseId: null, leaseUntil: 0, nextRunAt: result.nextRunAt.getTime() });
    this.finished.push({ name, ...result });
  }
  async release(name: string, leaseId: string) {
    const row = this.rows.get(name)!;
    if (row.leaseId === leaseId) Object.assign(row, { leaseId: null, leaseUntil: 0, nextRunAt: 0 });
    this.released.push(name);
  }
}

const job = (over: Partial<JobSpec> = {}): JobSpec => ({
  name: "demo", title: "Проверка", everyMs: 60_000, firstMs: 1_000, run: async () => null, ...over,
});

beforeEach(() => {
  jest.useFakeTimers();
  for (const method of ["log", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

describe("исполнитель фоновых задач", () => {
  it("идёт по расписанию: первый раз после старта, дальше раз в период", async () => {
    const store = new MemoryStore();
    const run = jest.fn(async () => null);
    new JobRunner(store, { host: "tg" }).add([job({ run })]).start();
    await jest.advanceTimersByTimeAsync(999);
    expect(run).toHaveBeenCalledTimes(0);
    await jest.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("перезапуск не гоняет часовую задачу заново и не откладывает её ещё на час", async () => {
    const store = new MemoryStore();
    const run = jest.fn(async () => null);
    const hourly = job({ everyMs: 3_600_000, run });
    const first = new JobRunner(store, { host: "tg" }).add([hourly]);
    first.start();
    await jest.advanceTimersByTimeAsync(1_000);
    await first.stop(1_000);
    await jest.advanceTimersByTimeAsync(20 * 60_000);

    new JobRunner(store, { host: "tg" }).add([hourly]).start();
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(run).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(36 * 60_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("два процесса не берут одну задачу разом", async () => {
    const store = new MemoryStore();
    let inside = 0;
    let most = 0;
    const run = jest.fn(async () => {
      inside += 1; most = Math.max(most, inside);
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      inside -= 1;
    });
    new JobRunner(store, { host: "old" }).add([job({ run, everyMs: 10_000 })]).start();
    new JobRunner(store, { host: "new" }).add([job({ run, everyMs: 10_000 })]).start();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(most).toBe(1);
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(10);
  });

  it("долгий проход держит замок продлением", async () => {
    const store = new MemoryStore();
    const run = async () => { await new Promise((resolve) => setTimeout(resolve, 150_000)); };
    new JobRunner(store, { host: "tg" }).add([job({ run })]).start();
    await jest.advanceTimersByTimeAsync(152_000);
    expect(store.renewed).toBeGreaterThanOrEqual(5);
    expect(store.finished).toHaveLength(1);
    // Шёл долго — в журнал, даже если рассказать нечего.
    expect(store.finished[0]).toMatchObject({ ok: true, note: null, journal: true });
  });

  it("ошибку пишет в журнал один раз, а не на каждом проходе", async () => {
    const store = new MemoryStore();
    const run = async () => { throw new Error("Wildberries: 500"); };
    new JobRunner(store, { host: "tg" }).add([job({ run, everyMs: 5_000 })]).start();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(store.finished.length).toBeGreaterThan(5);
    expect(store.finished.every((f) => !f.ok && f.note === "Wildberries: 500")).toBe(true);
    expect(store.finished.filter((f) => f.journal)).toHaveLength(1);
  });

  it("сбой через раз тоже не засоряет журнал", async () => {
    const store = new MemoryStore();
    let n = 0;
    const run = async () => { n += 1; if (n % 2) throw new Error("таймаут"); };
    new JobRunner(store, { host: "tg" }).add([job({ run, everyMs: 5_000 })]).start();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(store.finished.filter((f) => !f.ok).length).toBeGreaterThan(3);
    expect(store.finished.filter((f) => f.journal)).toHaveLength(1);
  });

  it("итог прохода — в журнал, пустой быстрый проход — нет", async () => {
    const store = new MemoryStore();
    const notes = ["закрыто 2", null];
    new JobRunner(store, { host: "tg" }).add([job({ run: async () => notes.shift() })]).start();
    await jest.advanceTimersByTimeAsync(62_000);
    expect(store.finished.map((f) => [f.note, f.journal])).toEqual([["закрыто 2", true], [null, false]]);
  });

  it("зависший проход не ждёт вечно: ошибка, сигнал и следующий проход по расписанию", async () => {
    const store = new MemoryStore();
    const signals: AbortSignal[] = [];
    const onHang = jest.fn();
    const run = jest.fn((ctx: { signal: AbortSignal }) => { signals.push(ctx.signal); return new Promise<void>(() => undefined); });
    new JobRunner(store, { host: "worker", onHang }).add([job({ run, limitMs: 120_000 })]).start();
    await jest.advanceTimersByTimeAsync(121_000);
    expect(store.finished[0]).toMatchObject({ ok: false, note: "идёт дольше 2 мин — считаем, что зависла" });
    expect(signals[0].aborted).toBe(true);
    expect(onHang).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("база не ответила — просит замок снова, а не бросает задачу", async () => {
    const store = new MemoryStore();
    store.failClaims = 2;
    const run = jest.fn(async () => null);
    new JobRunner(store, { host: "tg" }).add([job({ run })]).start();
    await jest.advanceTimersByTimeAsync(61_001);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("строку задачи удалили — заводит заново", async () => {
    const store = new MemoryStore();
    const run = jest.fn(async () => null);
    new JobRunner(store, { host: "tg" }).add([job({ run })]).start();
    await jest.advanceTimersByTimeAsync(1_000);
    store.rows.clear();
    await jest.advanceTimersByTimeAsync(62_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("остановка: начатое доводит до конца, нового не берёт", async () => {
    const store = new MemoryStore();
    let finished = false;
    const slow = jest.fn(async () => { await new Promise((resolve) => setTimeout(resolve, 3_000)); finished = true; });
    const other = jest.fn(async () => null);
    const runner = new JobRunner(store, { host: "tg" }).add([job({ run: slow }), job({ name: "other", firstMs: 2_000, run: other })]);
    runner.start();
    await jest.advanceTimersByTimeAsync(1_500);
    const stopped = runner.stop(20_000);
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(stopped).resolves.toEqual([]);
    expect(finished).toBe(true);
    expect(other).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(300_000);
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it("не успело закончиться — замок отпущен, задачу сразу берёт следующий процесс", async () => {
    const store = new MemoryStore();
    const endless = () => new Promise<void>(() => undefined);
    const runner = new JobRunner(store, { host: "old" }).add([job({ run: endless, everyMs: 3_600_000 })]);
    runner.start();
    await jest.advanceTimersByTimeAsync(1_500);
    const stopped = runner.stop(10_000);
    await jest.advanceTimersByTimeAsync(10_000);
    await expect(stopped).resolves.toEqual(["demo"]);
    expect(store.released).toEqual(["demo"]);

    const run = jest.fn(async () => null);
    new JobRunner(store, { host: "new" }).add([job({ run, everyMs: 3_600_000 })]).start();
    await jest.advanceTimersByTimeAsync(1_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("две задачи с одним именем не заводятся", () => {
    expect(() => new JobRunner(new MemoryStore(), { host: "tg" }).add([job(), job()])).toThrow("уже есть");
  });
});

describe("тексты итогов", () => {
  it("токены из сетевых ошибок не попадают ни в базу, ни в лог", () => {
    expect(safeNote("request to https://api.telegram.org/bot123456789:AAEabcdefghijklmnopqrstuvwxyz12345/sendMessage failed"))
      .toBe("request to https://api.telegram.org/bot***/sendMessage failed");
    expect(safeNote("https://api.vk.com/method/x?v=5.131&access_token=vk1.a.secret_part")).toBe("https://api.vk.com/method/x?v=5.131&access_token=***");
  });
});

describe("хранилище в базе", () => {
  const backgroundJob = {
    findUnique: jest.fn(), upsert: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn(),
  };
  const backgroundJobRun = { create: jest.fn() };
  const store = prismaJobStore({ backgroundJob, backgroundJobRun } as never);
  beforeEach(() => { jest.resetAllMocks(); });

  it("сменилось расписание в коде — прежний срок сбрасывается", async () => {
    backgroundJob.findUnique.mockResolvedValue({ everyMs: 3_600_000 });
    backgroundJob.upsert.mockResolvedValue({ avgDurationMs: 40 });
    await store.register(job({ everyMs: 60_000 }), "tg");
    expect(backgroundJob.upsert.mock.calls[0][0].update).toEqual({ title: "Проверка", everyMs: 60_000, nextRunAt: null });

    backgroundJob.findUnique.mockResolvedValue({ everyMs: 60_000 });
    await store.register(job({ everyMs: 60_000 }), "tg");
    expect(backgroundJob.upsert.mock.calls[1][0].update).toEqual({ title: "Проверка", everyMs: 60_000 });
  });

  it("замок занят — говорит, сколько ждать", async () => {
    const now = new Date("2026-12-27T10:00:00Z");
    backgroundJob.updateMany.mockResolvedValue({ count: 0 });
    backgroundJob.findUnique.mockResolvedValue({ nextRunAt: new Date(+now + 5_000), leaseUntil: new Date(+now + 40_000) });
    await expect(store.claim("demo", { id: "a", host: "tg", now, until: now })).resolves.toEqual({ taken: false, waitMs: 40_000 });
    backgroundJob.findUnique.mockResolvedValue(null);
    await expect(store.claim("demo", { id: "a", host: "tg", now, until: now })).resolves.toEqual({ taken: false, missing: true });
  });

  it("удачный проход стирает ошибку, но прошлый итог без нового не затирает", async () => {
    backgroundJob.updateMany.mockResolvedValue({ count: 1 });
    const at = new Date();
    await store.finish("demo", "a", { startedAt: at, finishedAt: at, durationMs: 5, avgMs: 5, ok: true, note: null, nextRunAt: at, journal: false });
    const { data } = backgroundJob.updateMany.mock.calls[0][0];
    expect(data).toMatchObject({ lastError: null, failsInRow: 0, leaseId: null });
    expect(data).not.toHaveProperty("lastNote");
    expect(backgroundJobRun.create).not.toHaveBeenCalled();
  });
});
