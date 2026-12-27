/**
 * Telegram Bot — entry point.
 *
 * Start:
 *   npm run bot:tg           # production
 *   npm run bot:dev:tg       # hot-reload with tsx watch
 *
 * Required env vars:
 *   TG_TOKEN         — Telegram bot token
 *   DATABASE_URL     — PostgreSQL connection string
 *   ADMIN_IDS / TG_CHAT_ID — comma-separated Telegram admin chat IDs
 *
 * Optional:
 *   TG_CHANNEL_ID       — channel to gate subscription check
 *   VK_TOKEN            — community token for cross-platform VK notifications
 *   VALIDATOR_KEY       — shared secret; starts the bridge server when set
 *   VALIDATOR_PORT      — bridge server port (default: 3000)
 *   DISABLE_POLLING     — set to "true" to skip bot.launch() (bridge-only mode).
 *                         Use on the Russia instance to avoid a 409 Conflict when
 *                         Singapore is already polling the same bot token.
 *   VALIDATOR_SOURCE_URL — URL of the Singapore bridge; when set, Roblox calls
 *                          are routed through it instead of hitting Roblox directly.
 *   JOBS_IN_BOT         — "true": фоновые задачи в самом боте, без процесса `worker.ts`
 */

import "dotenv/config";
import { Telegraf } from "telegraf";
import { startBridgeServer } from "../shared/bridge";
import { tgScreenMarkup } from "../shared/client-screen";
import { db } from "../shared/db";
import { JobRunner, prismaJobStore } from "../shared/jobs";
import { recordKeyOutcomesIn } from "../shared/key-outcome-sink";
import { flushNoticeStats } from "../shared/notice-stats";
import { prismaCreatedUniverseStore, setCreatedUniverseStore } from "../shared/roblox";
import { botErrorScreen } from "../shared/flows/replies";
import { screenHtml } from "../shared/screen-look";
import { flushServiceStats } from "../shared/service-stats";
import { onShutdown, settle } from "../shared/shutdown";
import { restoreSteps, saveSteps, syncSteps } from "./session";

console.log("🚀 DEPLOY_VERSION: 4.0 - LOYALTY_HARD_SYNC");

import {
  registerStart,
  registerStatus,
  registerText,
  registerPhoto,
  registerCallbacks,
  registerAdmin,
  registerChatMember,
  setupBotProfile,
} from "./handlers";
import { setupMenuButton } from "./admin";
import { flushPaQuestions, registerPaBusiness } from "./pa-business";
import { flushTgAi } from "./tg-ai";
import { registerCodesShop } from "./codes-shop";
import { registerGiveaways } from "./giveaways";
import { flushUsage } from "./ai-usage";
import { botJobs } from "./bot-jobs";
import { workerJobs } from "./worker-jobs";
import { WorkerProcess } from "./worker-process";
import { notifyBotError } from "../shared/admin";
import { sendAdminNotice } from "../shared/admin-notice";
import { syncTelegramActor } from "../shared/user-profile-sync";

const token = process.env.TG_TOKEN;
if (!token) throw new Error("[TG] TG_TOKEN is not set");

export const bot = new Telegraf(token);

// Telegram supplies `ctx.from` on every private update. Sync at most once per
// actor per process/6h; profile persistence stays off the reply critical path.
bot.use(async (ctx, next) => {
  await next();
  if (ctx.from) void syncTelegramActor(ctx.from);
});

bot.catch((err: any, ctx: any) => {
  console.error("[TG] Unhandled error:", err);
  // Юзер получает «Произошла ошибка» → админы должны узнать сразу.
  const uid = ctx?.from?.id;
  // Текст сообщения (или payload нажатой кнопки) — часть улики: без него
  // ветку, на которой упало, не воспроизвести.
  const input = ctx?.message?.text ?? ctx?.callbackQuery?.data ?? null;
  if (uid) notifyBotError({ platform: "TG", userId: uid, err, input }).catch(() => {});
  const screen = botErrorScreen();
  void Promise.resolve(ctx?.reply?.(screenHtml(screen), { parse_mode: "HTML", ...tgScreenMarkup(screen) })).catch(() => {});
});

// Порядок важен: команды → кнопки → текст → фото.
// Сообщения аккаунта поддержки (Telegram Business) — до всех веток бота и мимо них.
registerPaBusiness(bot);
// 🎟 Коды и приглашения (15.11.2026) — до /start и текста: свои кнопки, /codes,
// /invite и `/start r_<код>`; остальное уходит дальше через next().
registerCodesShop(bot);
// 🎁 Розыгрыши кода в канале (15.11.2026): /giveaway в личке бота, кнопка «Участвовать» в канале.
registerGiveaways(bot);
registerStart(bot);
registerStatus(bot);
registerAdmin(bot);
registerCallbacks(bot);
registerText(bot);
registerPhoto(bot);
registerChatMember(bot); // must be after other handlers; fires when user joins TG_CHANNEL_ID

// Игра, созданная ключом, — в базе (12.12.2026): мост создаёт игры здесь, и
// перезапуск между «создали игру» и «создали пасс» не должен давать вторую.
setCreatedUniverseStore(prismaCreatedUniverseStore(db as never));
recordKeyOutcomesIn(db, "tg-bot");

// ── Bridge server ────────────────────────────────────────────────────────────
// Always start when VALIDATOR_KEY is set — works as provider (Singapore) or as
// a passthrough-free backup (Russia with DISABLE_POLLING).
const bridge = process.env.VALIDATOR_KEY ? startBridgeServer() : null;
if (!bridge) {
  console.log(
    "[TG] VALIDATOR_KEY not set — bridge server not started. " +
    "Add VALIDATOR_KEY in Coolify to enable the validation bridge."
  );
}

// ── Фоновые задачи ───────────────────────────────────────────────────────────
// Нужна память бота — здесь (`bot-jobs.ts`), остальные — в своём процессе (`worker.ts`).
const jobs = new JobRunner(prismaJobStore(db), { host: "tg" });
let worker: WorkerProcess | null = null;

function startJobs(): void {
  jobs.add(botJobs(bot));
  if (process.env.JOBS_IN_BOT === "true") {
    jobs.add(workerJobs(bot));
  } else {
    worker = new WorkerProcess((exits, last) => {
      void sendAdminNotice({
        marker: "urgent", zone: "СИСТЕМА", title: "процесс фоновых задач падает",
        lines: [`Закрылся ${exits} раза за 10 минут (${last}). Бот отвечает, а оплаты, чаты WB и напоминания ждут`],
        next: "посмотреть лог TG-бота в Coolify",
      }).catch(() => undefined);
    });
    worker.start();
  }
  jobs.start();
}

// ── Запуск ───────────────────────────────────────────────────────────────────
/** Опрос Telegram: закончится, когда бота остановят и он ответит на уже взятое. */
let polling: Promise<unknown> = Promise.resolve();

async function start(): Promise<void> {
  if (process.env.DISABLE_POLLING === "true") {
    // Bridge-only mode: another instance is already handling Telegram updates.
    // Running bot.launch() here would cause a 409 Conflict (two instances polling).
    console.log("[TG] DISABLE_POLLING=true — bot.launch() skipped. This instance serves as a validation bridge only.");
    return;
  }
  // Шаги квеста переживают выкат (Волна 2, 14.12.2026): ключ и просьба по ключу,
  // ник и показанный план. Сначала они, потом сообщения: ответ «на шаге» иначе уйдёт мимо.
  await settle("шаги из базы", restoreSteps(db as never).then((r) => {
    console.log(`[TG] шаги из базы: ключ ${r.steps}, просьб ${r.asks}, ник ${r.nicks}, план ${r.plans}, меню ${r.menu}`);
  }), 10_000);
  // Мастер прямого заказа правит шаг «на месте» — дописываем такие правки в базу.
  setInterval(() => { syncSteps(); }, 5_000).unref();

  polling = bot.launch({
    allowedUpdates: [
      "message", "callback_query", "my_chat_member", "chat_member",
      // Аккаунт поддержки @RobloxBank_PA через Telegram Business (12.11.2026).
      "business_connection", "business_message",
    ] as never,
  }).catch((err: Error) => {
    console.error("[TG] Failed to start:", err);
    process.exit(1);
  });
  // Set Menu Button (left of input) for each admin — opens TWA dashboard directly
  setupMenuButton(bot).catch((err: Error) => console.error("[TG] setChatMenuButton failed:", err));
  // Public profile (description + command menu) — once, on the polling instance.
  setupBotProfile(bot).catch((err: Error) => console.error("[TG] setupBotProfile failed:", err));
  startJobs();
  console.log("[TG] Bot started ✅ (polling)");
  const adminIds = process.env.ADMIN_IDS ?? process.env.TG_CHAT_ID ?? "";
  if (!adminIds.trim()) {
    console.error(
      "[TG] *** SECURITY: ADMIN_IDS (and TG_CHAT_ID) are not set. " +
      "Any Telegram user can trigger admin callbacks on order cards. " +
      "Set ADMIN_IDS in Coolify env vars immediately. ***"
    );
  } else {
    console.log(`[TG] Admin IDs: ${adminIds}`);
  }
}
void start();

// ── Остановка ────────────────────────────────────────────────────────────────
onShutdown("TG", async () => {
  // Новых сообщений не берём: Telegram отдаст их следующему контейнеру.
  try { bot.stop(); } catch { /* опрос ещё не начался */ }
  // Вопросы, на которые ИИ ждал продолжения, после рестарта пропадут — отвечаем сейчас.
  const answers = settle("ответы ИИ", Promise.all([flushPaQuestions(), flushTgAi()]), 15_000);
  const background = settle("фоновые задачи", Promise.all([jobs.stop(15_000), worker?.stop(20_000)]), 21_000);
  await settle("сообщения в работе", polling, 15_000);
  await saveSteps();
  await answers;
  await saveSteps();
  await settle("счётчики", Promise.all([flushUsage(), flushNoticeStats(db as never), flushServiceStats()]), 2_000);
  await background;
  bridge?.close();
  await settle("база", db.$disconnect(), 1_000);
});
