/**
 * VK Community Bot — entry point.
 *
 * Start:
 *   npm run bot:vk           # production
 *   npm run bot:dev:vk       # hot-reload with tsx watch
 *
 * Required env vars:
 *   VK_TOKEN     — VK community access token (Messages permission)
 *   VK_GROUP_ID  — numeric VK group / community ID
 *   DATABASE_URL — PostgreSQL connection string
 *   TG_TOKEN     — Telegram bot token (for cross-platform admin cards)
 *   ADMIN_IDS / TG_CHAT_ID — Telegram admin chat IDs
 *
 * Optional:
 *   VALIDATOR_KEY        — shared secret; starts the bridge server when set
 *   VALIDATOR_PORT       — bridge server port (default: 3000)
 *   VALIDATOR_SOURCE_URL — URL of the Singapore bridge; when set, Roblox calls
 *                          are routed through it instead of hitting Roblox directly.
 *
 * VK community setup:
 *   1. Enable "Messages" in community settings
 *   2. Create a community token with "messages" and "photos" permissions
 *   3. Set VK_TOKEN and VK_GROUP_ID in .env
 */

import "dotenv/config";
import { VK } from "vk-io";
import { handleMessage, handleOutboxMessage, handleVkGroupJoin, initVkHandlers } from "./handlers";
import { flushVkAi } from "./vk-ai";
import { backfillVkExamples } from "./vk-ai-learn";
import { notifyBotError } from "../shared/admin";
import { startBridgeServer } from "../shared/bridge";
import { startIndependentPaymentWorkerWatchdog } from "../shared/payment-worker-watchdog";
import { syncVkActor } from "../shared/user-profile-sync";
import { db } from "../shared/db";
import { VkDialogLabelSync, loadVkLabelSnapshots } from "../shared/vk-dialog-labels";
import { syncOrderPins } from "../shared/order-pin";
import { recordKeyOutcome, setKeyOutcomeSink } from "../shared/key-outcomes";
import { watchKeyRefusals } from "../shared/key-refusal-notice";
import { prismaCreatedUniverseStore, setCreatedUniverseStore } from "../shared/roblox";
import { restoreSteps, saveSteps } from "./session";

// 🔑 Учёт исходов ключа Roblox (15.11.2026): движок общий с сайтом, запись — здесь.
setKeyOutcomeSink((entry) => {
  // Третий одинаковый отказ подряд — увед «ключ не выходит» (13.12.2026).
  void recordKeyOutcome(db as never, { via: "vk-bot", ...entry })
    .then(() => watchKeyRefusals(db as never, { via: "vk-bot", ...entry }));
});
// Игра, созданная ключом, — в базе: если мост недоступен, ВК создаёт игру сам.
setCreatedUniverseStore(prismaCreatedUniverseStore(db as never));

// Шаги переживают выкат (Волна 2, 14.12.2026): ключ и просьба по ключу,
// ник и показанный план, шаг меню (прямой заказ, «Сменить ник»).
void restoreSteps(db as never).then(
  (r) => console.log(`[VK] шаги из базы: ключ ${r.steps}, просьб ${r.asks}, ник ${r.nicks}, план ${r.plans}, меню ${r.menu}`),
  (err: Error) => console.warn("[VK] шаги из базы не подняты — работаем на памяти:", err?.message ?? err),
);

console.log("🚀 DEPLOY_VERSION: 4.0 - LOYALTY_HARD_SYNC");

const token   = process.env.VK_TOKEN;
const groupId = process.env.VK_GROUP_ID ? parseInt(process.env.VK_GROUP_ID) : undefined;

if (!token)   throw new Error("[VK] VK_TOKEN is not set");
if (!groupId) throw new Error("[VK] VK_GROUP_ID is not set");

export const vk = new VK({ token, apiVersion: "5.131" });
initVkHandlers(vk);
startIndependentPaymentWorkerWatchdog();

// Register message_new handler
vk.updates.on("message_new", async (ctx) => {
  try {
    await handleMessage(ctx as any);
    if (!ctx.isOutbox && ctx.senderId > 0) void syncVkActor(ctx.senderId);
  } catch (err) {
    console.error("[VK] Unhandled error in message_new:", err);
    if (!ctx.isOutbox) {
      // Юзер получает «Произошла ошибка» → админы должны узнать сразу.
      // Текст сообщения — часть улики: без него ветку, на которой упало, не
      // воспроизвести (разбор 02.09.2026 встал ровно на этом).
      notifyBotError({
        platform: "VK",
        userId: ctx.senderId,
        err,
        input: (ctx as any)?.text ?? (ctx as any)?.messagePayload
          ? String((ctx as any)?.text ?? JSON.stringify((ctx as any)?.messagePayload))
          : null,
      }).catch(() => {});
      try {
        await ctx.reply("⚠️ Произошла ошибка. Попробуйте ещё раз или напишите нам: https://t.me/RobloxBank_PA");
      } catch {}
    }
  }
});

// message_reply — исходящие сообщения сообщества (живой менеджер из интерфейса VK
// или сам бот). Нужно для support-pause: менеджерское сообщение (admin_author_id)
// ставит паузу, «+бот» от менеджера возвращает бота. Без этой подписки outbox-ветка
// не получала событий вовсе (бот был подписан только на message_new).
vk.updates.on("message_reply", async (ctx) => {
  try {
    await handleOutboxMessage(ctx as any);
  } catch (err) {
    console.error("[VK] Unhandled error in message_reply:", err);
  }
});

// group_join — бесшовный гейт подписки (PLAN +5.D): юзер вступил в сообщество
// сам, без кнопки «Я вступил» — продолжаем его флоу сразу.
vk.updates.on("group_join" as any, async (ctx: any) => {
  try {
    const uid = ctx.userId ?? ctx.user_id ?? ctx?.wrapped?.user_id;
    if (typeof uid === "number" && uid > 0) await handleVkGroupJoin(uid);
  } catch (err) {
    console.error("[VK] Unhandled error in group_join:", err);
  }
});

// ── Bridge server ────────────────────────────────────────────────────────────
// Start when VALIDATOR_KEY is set.
/* Метки диалогов в «Сообщениях» сообщества: кто ждёт робуксы, кто пропал без
   пасса, кто в поддержке (bots/shared/vk-dialog-labels.ts). Выключатель —
   VK_DIALOG_LABELS=off. */
if (process.env.VK_DIALOG_LABELS !== "off") {
  const labels = new VkDialogLabelSync(
    { call: (method, params) => vk.api.call(method, params) },
    groupId,
  );
  const tick = async () => {
    try {
      const { dialogs, bound, unbound, notes } = await labels.run((vkIds) => loadVkLabelSnapshots(db, vkIds));
      if (bound || unbound || notes) console.log(`[vk-labels] диалогов ${dialogs}: +${bound} / −${unbound}, комментариев ${notes}`);
    } catch (err) {
      console.error("[vk-labels] tick:", err);
    }
  };
  setTimeout(() => { void tick(); setInterval(() => void tick(), 2 * 60 * 1000); }, 30_000);
}

/* Живой закреп заказа (bots/shared/order-pin.ts): правим карточку на месте;
   если ВК не даёт править (старое сообщение) — новая карточка и закреп её.
   Писать человеку нельзя (901 и т. п.) — стадию двигаем, не бьёмся вечно. */
{
  const pinTick = () => syncOrderPins(db, "VK", async (pin, text) => {
    const peer_id = Number(pin.chatId);
    if (pin.cmid) {
      try {
        await vk.api.call("messages.edit", { peer_id, conversation_message_id: pin.cmid, message: text, group_id: groupId, keep_forward_messages: 1 });
        return {};
      } catch { /* ниже — новая карточка */ }
    }
    try {
      const sent = (await vk.api.call("messages.send", { peer_ids: String(peer_id), random_id: Math.floor(Math.random() * 2 ** 31), message: text })) as Array<{ conversation_message_id?: number }>;
      const cmid = sent?.[0]?.conversation_message_id;
      if (cmid) await vk.api.call("messages.pin", { peer_id, conversation_message_id: cmid }).catch(() => undefined);
      return { cmid };
    } catch (err) {
      const code = (err as { code?: number })?.code;
      if (code === 901 || code === 900 || code === 902 || code === 7) {
        console.warn(`[order-pin] VK ${pin.code}: писать нельзя (${code})`);
        return {};
      }
      throw err;
    }
  })
    .then((n) => { if (n) console.log(`[order-pin] VK обновлено закрепов: ${n}`); })
    .catch((e) => console.error("[order-pin] VK tick:", e));
  setTimeout(() => { void pinTick(); setInterval(() => void pinTick(), 2 * 60 * 1000); }, 60_000);
}

if (process.env.VALIDATOR_KEY) {
  startBridgeServer();
} else {
  console.log(
    "[VK] VALIDATOR_KEY not set — bridge server not started. " +
    "Add VALIDATOR_KEY in Coolify to enable the validation bridge."
  );
}

// ── Start long polling ───────────────────────────────────────────────────────
// Явно фиксируем события Bots Long Poll (идемпотентно): на проде
// getLongPollSettings показывал is_enabled=false при живом message_new — не
// полагаемся на магию. message_reply нужен support-pause (пауза от живого
// менеджера, «+бот»), group_join — бесшовному гейту подписки (PLAN +5.D).
// vk-io сам настройки НЕ включает (только groups.getLongPollServer).
vk.api.groups
  .setLongPollSettings({
    group_id: groupId,
    enabled: true,
    api_version: "5.131",
    message_new: true,
    message_reply: true,
    group_join: true,
  })
  .then(() => console.log("[VK] LongPoll settings ensured (message_new, message_reply, group_join)"))
  .catch((err: any) =>
    console.warn("[VK] setLongPollSettings failed (нужны manage-права токена):", err?.message ?? err)
  );

vk.updates
  .startPolling()
  .then(() => {
    console.log(`[VK] Bot started ✅ (group ${groupId})`);
    // 🧠 История ответов менеджеров → примеры для ИИ (однократно, в фоне; 28.11.2026).
    setTimeout(() => { void backfillVkExamples(vk.api); }, 120_000);
  })
  .catch((err: Error) => {
    console.error("[VK] Failed to start:", err);
    process.exit(1);
  });

// Перед остановкой — шаги клиентов в базу (не дольше 3 с), потом стоп. Вопросы,
// на которые ИИ ещё не ответил, после рестарта пропадут — отвечаем сейчас.
function stop(): void {
  console.log("[VK] Stopping…");
  void flushVkAi();
  void saveSteps().finally(() => vk.updates.stop());
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
