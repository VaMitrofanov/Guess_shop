/**
 * Процесс задач TG-бота (27.12.2026). Запускает его бот (`worker-process.ts`),
 * задачи — `worker-jobs.ts`. До этого 40 задач шли в самом боте: тяжёлый проход
 * держал и цикл событий, и три соединения с базой, а клиенты ждали ответа.
 *
 * Вернуть задачи в бота — `JOBS_IN_BOT=true`.
 */
import "dotenv/config";
import { Telegraf } from "telegraf";
import { db } from "../shared/db";
import { JobRunner, prismaJobStore } from "../shared/jobs";
import { recordKeyOutcomesIn } from "../shared/key-outcome-sink";
import { flushNoticeStats } from "../shared/notice-stats";
import { prismaCreatedUniverseStore, setCreatedUniverseStore } from "../shared/roblox";
import { flushServiceStats } from "../shared/service-stats";
import { onShutdown, settle } from "../shared/shutdown";
import { flushUsage } from "./ai-usage";
import { workerJobs } from "./worker-jobs";

const token = process.env.TG_TOKEN;
if (!token) throw new Error("[worker] TG_TOKEN is not set");

// Только отправка: сообщения клиентов слушает бот, второго слушателя Telegram не пустит (409).
const bot = new Telegraf(token);

recordKeyOutcomesIn(db, "tg-bot");
setCreatedUniverseStore(prismaCreatedUniverseStore(db as never));

const runner = new JobRunner(prismaJobStore(db), {
  host: "worker",
  // Зависший проход держит соединения и память — начинаем процесс начисто.
  onHang: (job) => stop(`зависла задача «${job.name}»`, 1),
});

const stop = onShutdown("worker", async () => {
  const left = await runner.stop(15_000);
  if (left.length) console.warn(`[worker] не закончили: ${left.join(", ")} — возьмёт следующий процесс`);
  await settle("счётчики", Promise.all([flushUsage(), flushNoticeStats(db as never), flushServiceStats()]), 2_000);
  await settle("база", db.$disconnect(), 1_000);
}, 20_000);

// Бот исчез, не попрощавшись: новый контейнер поднимет свои задачи, эти не нужны.
process.on("disconnect", () => stop("бот закрылся"));

runner.add(workerJobs(bot)).start();
