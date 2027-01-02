/**
 * Фоновая задача живёт в списке (`worker-jobs.ts`, `bot-jobs.ts`, `vk/jobs.ts`), а
 * не в своём `setInterval`: иначе нет ни замка, ни журнала, ни сторожа.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { JobSpec } from "../jobs";

const ROOT = resolve(__dirname, "../../..");

process.env.WB_DBS_SYNC_ENABLED = "true";
process.env.WB_API_TOKEN = "t";
process.env.ANTHROPIC_API_KEY = "k";
process.env.PA_API_ID = "1";
process.env.PA_API_HASH = "h";
process.env.PA_SESSION = "s";
jest.mock("../db", () => ({ db: {} }));

/** Повторы, которые задачами не являются: это часть чужой работы внутри процесса. */
const OWN_INTERVAL: Record<string, string> = {
  "bots/shared/jobs.ts": "продление замка идущей задачи и сколько молчит база",
  "bots/shared/notice-stats.ts": "сброс счётчиков уведов из памяти процесса",
  "bots/shared/wb-sync/core.ts": "продление замка доставки WB",
  "bots/tg/bot.ts": "шаги клиентов из памяти бота в базу",
  "bots/tg/pa-key.ts": "«печатает…», пока создаём пасс",
  "bots/vk/polling-lease.ts": "продление права слушать ВК",
};

it("своих setInterval в ботах нет — только в списке причин", () => {
  const files = execFileSync("grep", ["-rlE", "\\bsetInterval\\(", "--include=*.ts", "--exclude-dir=node_modules", "--exclude-dir=__tests__", "bots"], { cwd: ROOT, encoding: "utf8" })
    .trim().split("\n").sort();
  expect(files).toEqual(Object.keys(OWN_INTERVAL).sort());
});

describe("список задач", () => {
  let worker: JobSpec[] = [], tg: JobSpec[] = [], vk: JobSpec[] = [], all: JobSpec[] = [];
  beforeAll(async () => {
    // После переменных окружения: часть списка от них зависит.
    worker = (await import("../../tg/worker-jobs")).workerJobs({} as never);
    tg = (await import("../../tg/bot-jobs")).botJobs({} as never);
    vk = (await import("../../vk/jobs")).vkJobs({ api: {} } as never, 1);
    all = [...worker, ...tg, ...vk];
  });

  it("имена не повторяются между процессами: по ним живут замок и расписание", () => {
    const names = all.map((job) => job.name);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    for (const name of names) expect(name).toMatch(/^[a-z][a-z0-9-]+$/);
  });

  it("в процесс задач уходит большинство, в боте остаётся то, чему нужна его память", () => {
    expect(tg.map((job) => job.name).sort()).toEqual([
      "fresh-keys", "giveaways", "handoff-pa", "handoff-tg", "ideas", "jobs-watch", "pa-desk", "pa-digest", "release-notes", "silent-weekly", "support-intake", "watch-list",
    ]);
    expect(worker.length).toBeGreaterThan(25);
    expect(vk.map((job) => job.name).sort()).toEqual(["handoff-vk", "order-pins-vk", "payment-watchdog", "vk-labels"]);
  });

  it("деньги и заказы — на месте и ходят часто", () => {
    const every = Object.fromEntries(all.map((job) => [job.name, job.everyMs]));
    expect(every).toMatchObject({ "payment-outbox": 15_000, "wb-delivery": 5_000, "pending-holds": 60_000, "rbxruby": 60_000, "codes-tick": 60_000 });
  });

  it("у каждой есть подпись для админки, и после старта ждать её недолго", () => {
    for (const job of all) {
      expect(job.title).toMatch(/[а-яё]/i);
      expect(job.firstMs).toBeLessThanOrEqual(10 * 60_000);
      // Предел прохода — не меньше самого прохода: иначе частая задача убивала бы процесс на ровном месте.
      expect(job.limitMs ?? 600_000).toBeGreaterThanOrEqual(600_000);
    }
  });
});
