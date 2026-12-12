/* ─────────────────────────────────────────────────────────────────────────────
   Беседа админов: порядок, «руки проекта» и утренняя сводка (12.11.2026).

   1. Защита. Бот стал админом беседы и видит в ней ВСЕ сообщения, а обычные
      обработчики бота не различают личку и группу — ответили бы на сообщения
      админов как покупателям. Поэтому в группах дальше этого модуля ничего
      не проходит: только команды поддержки, кнопки карточек и ассистент.
   2. Ассистент. Обращение к боту (@RobloxBankBot …, ответ на его сообщение или
      любое сообщение в теме «🤖 Ассистент») → Claude Haiku 5.5 с инструментами
      ТОЛЬКО на чтение базы: заказ по коду, поиск, очередь, цифры, риски.
      Помнит разговор (30 мин, на админа в теме) и видит сообщение, на которое
      ответили, — bots/shared/assistant-memory.ts (26.11.2026).
   3. Порядок. `/support_setup` в беседе с включёнными темами создаёт темы
      «🆘 Поддержка», «🧪 Тест ИИ», «📊 Сводки», «🤖 Ассистент», закрепляет
      памятку и разводит карточки по темам.
   4. Сводка. Каждый день в 09:00 МСК — итоги вчера и что горит сейчас, в тему
      «📊 Сводки». По запросу — `/digest`.
   ───────────────────────────────────────────────────────────────────────── */

import { NOT_FOREIGN_REVIEW } from "../shared/buyout-gate";
import Anthropic from "@anthropic-ai/sdk";
import { recordUsage } from "./ai-usage";
import { aiCanSpend } from "./ai-budget";
import type { Telegraf } from "telegraf";
import { db } from "../shared/db";
import { ADMIN_IDS } from "../shared/admin";
import { flagsOf } from "../shared/order-flags";
import { profileText, recentBadReviewsWithBuyers, whoIs } from "../shared/buyer-identity";
import { PA_AI_MODEL, plain } from "../shared/pa-ai-support";
import { card, loadSettings, saveSettings, type PaTopic } from "./pa-ai";
import { saveIdea } from "./ideas-worker";
import { ADMIN_NOTIFY_STREAM, ADMIN_TOPICS, HOME_TOPIC_KEYS, TOPIC_HOME, loadAdminRoute, resetAdminRouteCache, saveTopicLook, type AdminTopic } from "../shared/admin-route";
import { pendingPaymentDetails, pendingRejectionReason, pendingReviewRejectReason } from "./session";

/* ── Беседа уведомлений (14.11.2026) ────────────────────────────────────────
   Отдельная от этой: здесь разговоры админов и ИИ-воркера, там — только
   уведомления по темам (bots/shared/admin-route.ts). Назначается командой
   /notify_setup в новой беседе-форуме; недостающие темы бот создаёт сам. */

async function saveNotifyRoute(patch: { chatId?: number; topics?: Record<string, number> }): Promise<void> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: ADMIN_NOTIFY_STREAM } }).catch(() => null);
  const meta = (row?.metadata ?? {}) as Record<string, unknown>;
  const chatChanged = patch.chatId !== undefined && String(patch.chatId) !== row?.cursor;
  const metadata = { ...meta, topics: patch.topics ?? (chatChanged ? {} : (meta.topics ?? {})) };
  const cursor = patch.chatId !== undefined ? String(patch.chatId) : row?.cursor ?? null;
  await db.wbSyncCursor.upsert({
    where: { stream: ADMIN_NOTIFY_STREAM },
    create: { stream: ADMIN_NOTIFY_STREAM, cursor, metadata: metadata as never },
    update: { cursor, metadata: metadata as never },
  });
  resetAdminRouteCache();
}

/** Создать недостающие темы беседы уведомлений — в порядке ADMIN_TOPICS (только темы-дома). */
export async function ensureNotifyTopics(telegram: Telegraf["telegram"]): Promise<string[]> {
  const cfg = await loadAdminRoute(true);
  if (!cfg.chatId) return [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chat = await telegram.getChat(cfg.chatId).catch(() => null) as any;
  if (!chat?.is_forum) return [];
  const topics: Record<string, number> = { ...(cfg.topics as Record<string, number>) };
  const created: string[] = [];
  for (const key of HOME_TOPIC_KEYS) {
    if (topics[key]) continue;
    const t = ADMIN_TOPICS[key];
    try {
      const icon = await topicIconId(telegram, t.icon);
      const made = await telegram.createForumTopic(cfg.chatId, t.title, { icon_color: t.color as never, ...(icon ? { icon_custom_emoji_id: icon } : {}) });
      topics[key] = made.message_thread_id;
      created.push(t.title);
      await telegram.sendMessage(cfg.chatId, t.hello, { message_thread_id: made.message_thread_id });
    } catch (error) {
      console.warn(`[notify] тема «${t.title}» не создалась:`, error instanceof Error ? error.message : error);
    }
  }
  if (created.length) {
    await saveNotifyRoute({ topics });
    console.log(`[notify] созданы темы: ${created.join(", ")}`);
  }
  return created;
}

/** id иконки темы по эмодзи — только из набора Telegram (getForumTopicIconStickers). */
let iconCache: Map<string, string> | null = null;
async function topicIconId(telegram: Telegraf["telegram"], emoji: string): Promise<string | undefined> {
  const norm = (e: string) => e.replace(/\uFE0F/g, "");
  if (!iconCache) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const list = await (telegram as any).callApi("getForumTopicIconStickers", {}).catch(() => []) as Array<{ emoji?: string; custom_emoji_id?: string }>;
    iconCache = new Map(list.filter((s) => s.emoji && s.custom_emoji_id).map((s) => [norm(s.emoji!), s.custom_emoji_id!]));
  }
  return iconCache.get(norm(emoji));
}

/**
 * Привести существующие темы обеих бесед к виду из кода: название без эмодзи
 * и иконка (14.11.2026 — у тем, созданных раньше, эмодзи задваивались). Раз за
 * запуск; «не изменилось» от Telegram — не ошибка.
 */
async function ensurePaTopics(telegram: Telegraf["telegram"]): Promise<void> {
  const s = await loadSettings(true);
  if (!s.chatId) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chat = await telegram.getChat(s.chatId).catch(() => null) as any;
  if (!chat?.is_forum) return;
  const topics = { ...s.topics };
  let created = false;
  for (const t of TOPICS) {
    if (topics[t.key]) continue;
    try {
      const icon = await topicIconId(telegram, t.icon);
      const made = await telegram.createForumTopic(s.chatId, t.name, { icon_color: t.color as never, ...(icon ? { icon_custom_emoji_id: icon } : {}) });
      topics[t.key] = made.message_thread_id;
      await telegram.sendMessage(s.chatId, t.hello, { message_thread_id: made.message_thread_id });
      created = true;
      console.log(`[pa-group] создана тема «${t.name}»`);
    } catch (error) {
      console.warn(`[pa-group] тема «${t.name}» не создалась:`, error instanceof Error ? error.message : error);
    }
  }
  if (created) await saveSettings({ topics });
}

// «Фичи и баги» — запись и разбор в ./ideas-worker (27.11.2026).

/**
 * Подсказки команд в беседе админов (14.11.2026) — только то, что там работает.
 * В беседе уведомлений подсказок нет: там не пишут.
 */
const ADMIN_GROUP_COMMANDS = [
  { command: "who", description: "Досье: код, номер WB, ник Roblox, @username или имя" },
  { command: "reviews", description: "Последние плохие отзывы WB с покупателями" },
  { command: "support_mode", description: "Режим ИИ-поддержки: on, dry или off" },
  { command: "ai_rule", description: "Добавить правило для ИИ (действует сразу)" },
  { command: "ai_rules", description: "Правила ИИ: список и удаление" },
  { command: "ai_stats", description: "ИИ по площадкам TG/ВК/WB: /ai_stats 1, 7 или 30" },
  { command: "digest", description: "Сводка сейчас (работает после переезда)" },
];

async function setGroupCommands(telegram: Telegraf["telegram"]): Promise<void> {
  const s = await loadSettings(true);
  if (!s.chatId) return;
  await telegram.setMyCommands(ADMIN_GROUP_COMMANDS, { scope: { type: "chat", chat_id: s.chatId } })
    .catch((e: unknown) => console.warn("[pa-group] команды беседы:", e instanceof Error ? e.message : e));
}

async function syncTopicLooks(telegram: Telegraf["telegram"]): Promise<void> {
  const route = await loadAdminRoute(true);
  const fix = async (chatId: number | string, thread: number | undefined, name: string, emoji: string) => {
    if (!thread) return;
    // Тему правили руками в Telegram — это решение человека, не перетираем.
    if (route.looks[`${chatId}#${thread}`]) return;
    const icon = await topicIconId(telegram, emoji);
    await telegram.editForumTopic(chatId, thread, { name, ...(icon ? { icon_custom_emoji_id: icon } : {}) })
      .catch((e: unknown) => { if (!/NOT_MODIFIED/i.test(String(e))) console.warn(`[topics] «${name}»:`, e instanceof Error ? e.message : e); });
  };
  const s = await loadSettings(true);
  if (s.chatId) for (const t of TOPICS) await fix(s.chatId, s.topics[t.key], t.name, t.icon);
  if (route.chatId) for (const key of HOME_TOPIC_KEYS) await fix(route.chatId, route.topics[key], ADMIN_TOPICS[key].title, ADMIN_TOPICS[key].icon);
}

/** Ссылка на тему форума: t.me/c/<id без -100>/<тема>. */
function topicLink(chatId: number | string, thread: number): string {
  return `https://t.me/c/${String(chatId).replace(/^-100/, "")}/${thread}`;
}

/** Темы «WB трахат», которые закрылись 30.11.2026, и куда всё переехало. */
const PA_RETIRED: Array<{ key: PaTopic; to: "notify-action" | "digest" }> = [
  { key: "support", to: "notify-action" },
  { key: "test", to: "digest" },
  { key: "updates", to: "digest" },
];

/**
 * Переезд тем (30.11.2026, владелец: «Уведы» 9 → 5, «WB трахат» 6 → 3). Один
 * раз на тему: в старую — «переехало в …» со ссылкой и закрыть, в новую —
 * «теперь здесь же …». Сделанное помнится в `admin-notify.metadata.retiredTopics`
 * (`<чат>#<тема>`), так что рестарт ничего не повторит. Сообщения истории
 * остаются читаемыми.
 */
async function retireTopics(telegram: Telegraf["telegram"]): Promise<void> {
  const route = await loadAdminRoute(true);
  const s = await loadSettings(true);
  type Job = { chatId: number | string; thread: number; oldName: string; homeChat: number | string; homeThread: number; homeName: string };
  const jobs: Job[] = [];
  if (route.chatId) {
    for (const [key, home] of Object.entries(TOPIC_HOME) as Array<[AdminTopic, AdminTopic]>) {
      const thread = route.topics[key];
      const homeThread = route.topics[home];
      if (thread && homeThread && thread !== homeThread) {
        jobs.push({ chatId: route.chatId, thread, oldName: route.looks[`${route.chatId}#${thread}`]?.name ?? ADMIN_TOPICS[key].title, homeChat: route.chatId, homeThread, homeName: ADMIN_TOPICS[home].title });
      }
    }
  }
  if (s.chatId) {
    for (const r of PA_RETIRED) {
      const thread = s.topics[r.key];
      const home = r.to === "digest"
        ? (s.topics.digest ? { chat: s.chatId, thread: s.topics.digest, name: "Сводки и апдейты" } : null)
        : (route.chatId && route.topics.action ? { chat: route.chatId, thread: route.topics.action, name: ADMIN_TOPICS.action.title } : null);
      const oldName = { support: "Поддержка", test: "ИИ — журнал", updates: "Апдейты" }[r.key as "support" | "test" | "updates"];
      if (thread && home) jobs.push({ chatId: s.chatId, thread, oldName, homeChat: home.chat, homeThread: home.thread, homeName: home.name });
    }
  }
  if (!jobs.length) return;
  const row = await db.wbSyncCursor.findUnique({ where: { stream: ADMIN_NOTIFY_STREAM } }).catch(() => null);
  const meta = (row?.metadata ?? {}) as Record<string, unknown>;
  const done = new Set(Array.isArray(meta.retiredTopics) ? (meta.retiredTopics as unknown[]).map(String) : []);
  const fresh = jobs.filter((j) => !done.has(`${j.chatId}#${j.thread}`));
  if (!fresh.length) return;
  for (const j of fresh) {
    const where = String(j.homeChat) === String(j.chatId) ? `«${j.homeName}»` : `«${j.homeName}» беседы уведов`;
    try {
      await telegram.sendMessage(j.chatId, `📦 Тема закрыта: всё, что приходило сюда, теперь в ${where} — ${topicLink(j.homeChat, j.homeThread)}`, { message_thread_id: j.thread, link_preview_options: { is_disabled: true } });
      await telegram.sendMessage(j.homeChat, `↪️ Сюда переехала тема «${j.oldName}».`, { message_thread_id: j.homeThread, disable_notification: true });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (telegram as any).callApi("closeForumTopic", { chat_id: j.chatId, message_thread_id: j.thread }).catch((e: unknown) => {
        if (!/TOPIC_NOT_MODIFIED|TOPIC_CLOSED/i.test(String(e))) throw e;
      });
      done.add(`${j.chatId}#${j.thread}`);
      console.log(`[topics] «${j.oldName}» закрыта → ${where}`);
    } catch (e) {
      console.warn(`[topics] «${j.oldName}» не закрылась:`, e instanceof Error ? e.message : e);
    }
  }
  const latest = await db.wbSyncCursor.findUnique({ where: { stream: ADMIN_NOTIFY_STREAM } }).catch(() => null);
  const metadata = { ...((latest?.metadata ?? {}) as Record<string, unknown>), retiredTopics: [...done] };
  await db.wbSyncCursor.update({ where: { stream: ADMIN_NOTIFY_STREAM }, data: { metadata: metadata as never } }).catch((e: unknown) =>
    console.warn("[topics] переезд не запомнился:", e instanceof Error ? e.message : e));
  resetAdminRouteCache();
}

/** Ждёт ли бот от этого админа текст после нажатия кнопки (причина отказа и т.п.). */
const awaitsAdminText = (id: number): boolean =>
  pendingRejectionReason.has(id) || pendingReviewRejectReason.has(id) || pendingPaymentDetails.has(id);

/** Ответы бота остаются в теме, где нажали кнопку или написали. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function keepInThread(ctx: any, thread: number | undefined): void {
  if (!thread) return;
  for (const m of ["reply", "replyWithHTML", "replyWithPhoto", "replyWithDocument"]) {
    const orig = ctx[m]?.bind(ctx);
    if (orig) ctx[m] = (a: unknown, extra: Record<string, unknown> = {}) => orig(a, { message_thread_id: thread, ...extra });
  }
}
import { twaOrderRows } from "./twa-order-link";
import { expectedGamepassPrice } from "../shared/gamepass-plan";
import { actorText, describeEvent, mskText, notesByTime } from "../shared/order-history-text";
import { formatAiStats, loadAiModes, loadAiStats } from "../shared/support-ai-log";
import { memoryKey, recallTurns, rememberExchange, replyContext, withReplyContext, type AssistantTurn } from "../shared/assistant-memory";
import { PROFILE_STREAM, loadPaResponseStats } from "./pa-desk-worker";
import { formatResponseStats } from "./pa-response-stats";
import { formatSilentSummary, loadSilentSummary, mskWeekKey, silentWeeklyDue } from "../shared/silent-orders";

const isAdmin = (id: number | undefined) => id !== undefined && ADMIN_IDS.map(String).includes(String(id));
const MSK = 3 * 3600_000;
const DAY = 86_400_000;
const STATUS_RU: Record<string, string> = {
  PAYMENT_PENDING: "ждёт оплату", AWAITING_GAMEPASS: "ждём пасс", PENDING: "к выкупу",
  IN_PROGRESS: "выкупается", COMPLETED: "выкуплен", REJECTED: "отменён", ERROR: "ошибка выкупа",
};

let client: Anthropic | null = null;
const anthropic = () => (client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY!.trim(), maxRetries: 1, timeout: 60_000 }));

/** Начало суток по Москве (UTC-время), со сдвигом в днях. */
function mskDayStart(offsetDays = 0, now = Date.now()): Date {
  const msk = now + MSK;
  return new Date(msk - (msk % DAY) - MSK + offsetDays * DAY);
}

// ── Инструменты ассистента (только чтение) ───────────────────────────────────

async function orderInfo(code: string) {
  const wbCode = code.trim().toUpperCase();
  const o = await db.wbOrder.findUnique({
    where: { wbCode },
    select: {
      wbCode: true, amount: true, status: true, createdAt: true, completedAt: true, heldAt: true, heldReason: true,
      robloxUsername: true, gamepassUrl: true, isDirectOrder: true, flags: true, rejectionReason: true,
      id: true, userId: true, gamepassId: true, adminNote: true, pendingAt: true, purchaserUsername: true,
      rebuyAt: true, rebuyReason: true, rebuyBy: true, priorityAt: true, priorityBy: true, isFavorite: true,
      manualReleaseAt: true, manualReleaseBy: true, orderSource: true,
      user: { select: { name: true, username: true, tgId: true, vkId: true } },
    },
  });
  const dbs = await db.wbMarketplaceOrder.findFirst({
    where: { wbCode: { code: wbCode } },
    select: { wbOrderId: true, buyerName: true, nmId: true, createdAt: true, completedAt: true, cancelledAt: true, claimOpenedAt: true, claimReason: true },
  });
  if (!o && !dbs) return { found: false };
  const risks = await db.riskEvent.findMany({
    where: { wbCode, ...NOT_FOREIGN_REVIEW }, orderBy: { occurredAt: "desc" }, take: 5,
    select: { kind: true, stars: true, text: true, occurredAt: true, resolvedAt: true },
  });
  const [events, related] = o ? await Promise.all([
    db.orderEvent.findMany({
      where: { orderId: o.id }, orderBy: { createdAt: "asc" }, take: 40,
      select: { type: true, createdAt: true, payload: true },
    }),
    db.wbOrder.findMany({
      where: {
        id: { not: o.id },
        OR: [
          ...(o.gamepassId ? [{ gamepassId: o.gamepassId }] : []),
          ...(o.robloxUsername ? [{ robloxUsername: { equals: o.robloxUsername, mode: "insensitive" as const } }] : []),
          { userId: o.userId },
        ],
      },
      orderBy: { createdAt: "desc" }, take: 6,
      select: { wbCode: true, amount: true, status: true, createdAt: true, robloxUsername: true, gamepassId: true },
    }),
  ]) : [[], []];
  return {
    found: true,
    // История заказа — главное для ответа «что с ним было»: правки пасса и ника,
    // перевыкуп, заморозки/разморозки, ручные пометки админов (adminNote) и журнал.
    history: o && {
      // По времени, старые сверху: последняя пометка — последнее слово.
      notes: notesByTime(o.adminNote).slice(-20).map((l) => l.slice(0, 300)),
      // Журнал уже человеческим языком и по МСК (order-history-text.ts): сырой
      // JSON модель расшифровывала наугад.
      events: events.flatMap((e) => {
        const what = describeEvent(e.type, e.payload, STATUS_RU);
        return what ? [`${mskText(e.createdAt)} — ${what}`] : [];
      }),
      rebuy: o.rebuyAt ? { at: mskText(o.rebuyAt), by: actorText(o.rebuyBy), reason: o.rebuyReason } : null,
      priority: o.priorityAt ? { at: mskText(o.priorityAt), by: actorText(o.priorityBy) } : null,
      favorite: o.isFavorite,
      manualRelease: o.manualReleaseAt ? { at: mskText(o.manualReleaseAt), by: actorText(o.manualReleaseBy) } : null,
      boughtByAccount: o.purchaserUsername,
    },
    related: related.map((r) => ({ code: r.wbCode, robux: r.amount, status: STATUS_RU[r.status] ?? r.status, created: mskText(r.createdAt), nick: r.robloxUsername, samePass: Boolean(o?.gamepassId && r.gamepassId === o.gamepassId) })),
    order: o && {
      code: o.wbCode, robux: o.amount, expectedPassPrice: expectedGamepassPrice(o.amount), status: STATUS_RU[o.status] ?? o.status, source: o.orderSource, created: mskText(o.createdAt), waitingSince: mskText(o.pendingAt), bought: mskText(o.completedAt),
      frozen: o.heldAt ? o.heldReason ?? "да" : null, nick: o.robloxUsername, pass: o.gamepassUrl, direct: o.isDirectOrder,
      flags: flagsOf(o).filter((f) => !f.ackAt).map((f) => `${f.kind}${f.detail ? `: ${f.detail}` : ""}`),
      rejection: o.rejectionReason,
      buyer: o.user ? { name: o.user.name, tg: o.user.username, channel: o.user.tgId ? "TG" : o.user.vkId ? "VK" : "сайт" } : null,
    },
    wb: dbs && {
      wbOrderId: dbs.wbOrderId, buyerName: dbs.buyerName, created: mskText(dbs.createdAt),
      deliveryClosed: mskText(dbs.completedAt), cancelled: mskText(dbs.cancelledAt), claim: dbs.claimOpenedAt ? dbs.claimReason ?? "есть" : null,
    },
    risks,
  };
}

async function findOrders(query: string) {
  const q = query.trim().replace(/^@/, "");
  if (q.length < 2) return [];
  const rows = await db.wbOrder.findMany({
    where: {
      OR: [
        { robloxUsername: { contains: q, mode: "insensitive" } },
        { wbCode: { contains: q.toUpperCase() } },
        { user: { username: { equals: q, mode: "insensitive" } } },
        { user: { name: { contains: q, mode: "insensitive" } } },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { wbCode: true, amount: true, status: true, createdAt: true, robloxUsername: true, heldAt: true, heldReason: true, user: { select: { name: true } } },
  });
  const dbs = await db.wbMarketplaceOrder.findMany({
    where: { OR: [{ buyerName: { equals: q, mode: "insensitive" } }, { wbOrderId: q }] },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { wbOrderId: true, buyerName: true, createdAt: true, cancelledAt: true, wbCode: { select: { code: true } } },
  });
  return {
    orders: rows.map((r) => ({ code: r.wbCode, robux: r.amount, status: r.heldAt ? `заморожен: ${r.heldReason ?? "причина не указана"}` : STATUS_RU[r.status] ?? r.status, created: r.createdAt, nick: r.robloxUsername, buyer: r.user?.name })),
    wbByBuyerName: dbs.map((d) => ({ wbOrderId: d.wbOrderId, buyer: d.buyerName, code: d.wbCode?.code ?? null, created: d.createdAt, cancelled: Boolean(d.cancelledAt) })),
  };
}

async function queueOverview() {
  const now = Date.now();
  const active = await db.wbOrder.groupBy({
    by: ["status"],
    where: { status: { in: ["PAYMENT_PENDING", "AWAITING_GAMEPASS", "PENDING", "IN_PROGRESS", "ERROR"] }, isTest: false },
    _count: true,
  });
  const held = await db.wbOrder.count({ where: { heldAt: { not: null }, status: { notIn: ["COMPLETED", "REJECTED"] }, isTest: false } });
  // Свежие застрявшие (2–30 дней) — их ещё можно спасти; старше — счётчиком.
  const stuckWhere = { status: "AWAITING_GAMEPASS" as const, heldAt: null, isTest: false };
  const [stuck, stuckRecentCount, stuckOld] = await Promise.all([
    db.wbOrder.findMany({
      where: { ...stuckWhere, createdAt: { lt: new Date(now - 2 * DAY), gte: new Date(now - 30 * DAY) } },
      orderBy: { createdAt: "desc" }, take: 10,
      select: { wbCode: true, amount: true, createdAt: true },
    }),
    db.wbOrder.count({ where: { ...stuckWhere, createdAt: { lt: new Date(now - 2 * DAY), gte: new Date(now - 30 * DAY) } } }),
    db.wbOrder.count({ where: { ...stuckWhere, createdAt: { lt: new Date(now - 30 * DAY) } } }),
  ]);
  const oldestPending = await db.wbOrder.findFirst({
    where: { status: "PENDING", heldAt: null, isTest: false }, orderBy: { createdAt: "asc" },
    select: { wbCode: true, amount: true, createdAt: true },
  });
  return {
    byStatus: Object.fromEntries(active.map((a) => [STATUS_RU[a.status] ?? a.status, a._count])),
    frozen: held,
    waitingPass2to30Days: { count: stuckRecentCount, freshest: stuck.map((s) => ({ code: s.wbCode, robux: s.amount, days: Math.floor((now - s.createdAt.getTime()) / DAY) })) },
    waitingPassOver30DaysCount: stuckOld,
    oldestInQueue: oldestPending && { code: oldestPending.wbCode, robux: oldestPending.amount, hours: Math.floor((now - oldestPending.createdAt.getTime()) / 3600_000) },
  };
}

async function stats(days: number) {
  const from = days <= 1 ? mskDayStart(0) : new Date(Date.now() - days * DAY);
  const [created, done, rejected, dbs] = await Promise.all([
    db.wbOrder.aggregate({ where: { createdAt: { gte: from }, isTest: false }, _count: true, _sum: { amount: true } }),
    db.wbOrder.aggregate({ where: { completedAt: { gte: from }, status: "COMPLETED", isTest: false }, _count: true, _sum: { amount: true } }),
    db.wbOrder.count({ where: { updatedAt: { gte: from }, status: "REJECTED", isTest: false } }),
    db.wbMarketplaceOrder.count({ where: { createdAt: { gte: from }, isTest: false } }),
  ]);
  return {
    period: days <= 1 ? "сегодня (МСК)" : `последние ${days} дн.`,
    ordersCreated: created._count, robuxOrdered: created._sum.amount ?? 0,
    bought: done._count, robuxBought: done._sum.amount ?? 0,
    rejected, wbDbsOrders: dbs,
  };
}

async function openRisks() {
  const rows = await db.riskEvent.findMany({
    where: { resolvedAt: null }, orderBy: { occurredAt: "desc" }, take: 15,
    select: { kind: true, wbCode: true, buyerName: true, amount: true, stars: true, text: true, occurredAt: true },
  });
  return rows.map((r) => ({ ...r, text: r.text?.slice(0, 200) ?? null }));
}

const TOOLS: Anthropic.Tool[] = [
  { name: "who_is", description: "КТО ЭТО: единый профиль покупателя по чему угодно — код заказа, номер заказа WB, ник Roblox, @username Telegram, имя на WB или в боте. Возвращает его Telegram/ВК, все заказы (WB и прямые), имена на WB, ники Roblox, отзывы/заявки/жалобы на WB. Связь WB↔наш клиент помечена: точно / вероятно / тёзки.", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false }, strict: true },
  { name: "order_info", description: "Вся карточка заказа С ИСТОРИЕЙ (правки, перевыкуп, заморозки, пометки админов, журнал, связанные заказы). Всё о заказе по коду (7 символов, например ZT8BW8D, или DIR-...): статус, ник, пасс, заморозка, пометки, данные Wildberries, события рисков.", input_schema: { type: "object", properties: { code: { type: "string" } }, required: ["code"], additionalProperties: false }, strict: true },
  { name: "find_orders", description: "Поиск заказов по нику Roblox, имени покупателя, @username Telegram, части кода или номеру заказа WB. До 10 свежих.", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false }, strict: true },
  { name: "queue_overview", description: "Что сейчас в работе: заказы по статусам, сколько заморожено, кто ждёт пасс 2–30 дней (самые свежие коды) и сколько висит дольше 30 дней, самый старый в очереди на выкуп.", input_schema: { type: "object", properties: {}, required: [], additionalProperties: false }, strict: true },
  { name: "stats", description: "Цифры за период: заказы, робуксы заказано/выкуплено, отмены, заказы DBS с WB. days=1 — сегодня по Москве.", input_schema: { type: "object", properties: { days: { type: "integer", enum: [1, 7, 30] } }, required: ["days"], additionalProperties: false }, strict: true },
  { name: "open_risks", description: "Открытые записи раздела «Риски»: плохие отзывы, возвраты, продажи без кода, жалобы в вопросах WB.", input_schema: { type: "object", properties: {}, required: [], additionalProperties: false }, strict: true },
];

async function runTool(name: string, input: Record<string, unknown>) {
  switch (name) {
    case "who_is": return whoIs(db, String(input.query ?? ""));
    case "order_info": return orderInfo(String(input.code ?? ""));
    case "find_orders": return findOrders(String(input.query ?? ""));
    case "queue_overview": return queueOverview();
    case "stats": return stats(Number(input.days ?? 1));
    case "open_risks": return openRisks();
    default: return { error: "нет такого инструмента" };
  }
}

const ASSISTANT_SYSTEM = `Ты — ассистент команды магазина RobloxBank (робуксы через геймпассы, продажи на Wildberries и в Telegram/VK-ботах). Тебе пишут админы в рабочей беседе. Отвечай по-русски, коротко и по делу, как коллега: цифры, коды заказов, что делать. Суммы заказов (robux) — в робуксах, пиши «R$», не рубли. Данные бери ТОЛЬКО из инструментов (они читают нашу базу); если данных нет — так и скажи, не выдумывай. Ты ничего не меняешь в заказах — только смотришь и подсказываешь; если просят действие (выкупить, разморозить, вернуть деньги), объясни, где это сделать в админке (TWA/сайт), и дай нужные данные. Время в данных — UTC, админам называй по Москве (UTC+3). Про заказ отвечай как человек, который в курсе: сначала то, чем он НЕ обычный (перевыкуп, смена пасса или ника, заморозки и кто снял, приоритет, обращения покупателя, связанные заказы на тот же пасс/ник) — коротко историей по датам, 2–5 строк, из history и related; потом текущий статус и что делать дальше. Обычный заказ без истории — одной строкой. Пометки в квадратных скобках ([EDIT], [ПЕРЕВЫКУП], [ЗАМОРОЗКА]…) — это журнал админов, пересказывай их своими словами, а не цитатой. Точность важнее гладкости: говори только то, что прямо есть в данных; не додумывай смысл событий, причины и намерения покупателя — если из данных не ясно, так и скажи «неясно». Кто что сделал — строго как в данных (поле «сделал», «от Имя» / «· Имя» в пометках; Demid, Roblox и др. — имена админов). «Claude» в данных — это ИИ-помощник, а НЕ тот, кто тебя спрашивает: никогда не пиши «ты/вы сделали» про действия из журнала. Время в полях и в history.events order_info уже по МСК — не пересчитывай; время ВНУТРИ текста пометок (notes) бывает и в UTC, и в МСК — не сравнивай его с events до часов и не делай из этого выводов. Не называй количества и подробности, которых нет в данных («два скриншота», «несколько раз»). Подпись сценария обращения — не цитата покупателя: цитируй только «его текст». history.notes и history.events идут по времени, старые сверху: если поздняя запись противоречит ранней, верна поздняя — раннюю называй устаревшей, а не противоречием. Цена пасса в R$ всегда больше номинала заказа: Roblox забирает 30 %, поэтому пасс стоит expectedPassPrice (1000 → 1429, 800 → 1143, 500 → 715) — это норма, не расхождение; «списано 1429» при заказе на 1000 тоже норма. Это переписка: «этот заказ», «он», «а пасс?» — про то, о чём шла речь выше или в сообщении, на которое ответили; переспрашивай, только если по разговору правда не понять. Без markdown-разметки (звёздочки, решётки) — обычный текст и эмодзи по делу.`;

export async function askAssistant(question: string, history: AssistantTurn[] = []): Promise<string> {
  const messages: Anthropic.MessageParam[] = [
    ...history.map((t) => ({ role: t.role, content: t.text })),
    { role: "user", content: question },
  ];
  if (!(await aiCanSpend().catch(() => true))) return "💵 Дневной лимит ИИ исчерпан — отвечу завтра или после /ai_budget N.";
  for (let step = 0; step < 6; step++) {
    const res = await anthropic().messages.create({
      model: PA_AI_MODEL,
      max_tokens: 3000,
      system: [{ type: "text", text: ASSISTANT_SYSTEM, cache_control: { type: "ephemeral" } }],
      tools: TOOLS,
      messages,
      output_config: { effort: "medium" },
    });
    recordUsage(PA_AI_MODEL, res.usage.input_tokens, res.usage.output_tokens, res.usage.cache_read_input_tokens ?? 0, res.usage.cache_creation_input_tokens ?? 0);
    if (res.stop_reason === "tool_use") {
      messages.push({ role: "assistant", content: res.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const block of res.content) {
        if (block.type !== "tool_use") continue;
        try {
          const out = await runTool(block.name, block.input as Record<string, unknown>);
          results.push({ type: "tool_result", tool_use_id: block.id, content: JSON.stringify(out).slice(0, 12_000) });
        } catch (error) {
          results.push({ type: "tool_result", tool_use_id: block.id, is_error: true, content: error instanceof Error ? error.message : "ошибка" });
        }
      }
      messages.push({ role: "user", content: results });
      continue;
    }
    if (res.stop_reason === "refusal") return "Не могу ответить на это.";
    const text = plain(res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("\n"));
    return text || "Пустой ответ — переформулируйте вопрос.";
  }
  return "Слишком долго ищу — уточните вопрос (например, код заказа).";
}

// ── Утренняя сводка ──────────────────────────────────────────────────────────

async function digestData() {
  const y0 = mskDayStart(-1);
  const y1 = mskDayStart(0);
  const [created, bought, rejected, dbsNew, risksNew, risksOpen, queue, silent] = await Promise.all([
    db.wbOrder.aggregate({ where: { createdAt: { gte: y0, lt: y1 }, isTest: false }, _count: true, _sum: { amount: true } }),
    db.wbOrder.aggregate({ where: { completedAt: { gte: y0, lt: y1 }, status: "COMPLETED", isTest: false }, _count: true, _sum: { amount: true } }),
    db.wbOrder.count({ where: { updatedAt: { gte: y0, lt: y1 }, status: "REJECTED", isTest: false } }),
    db.wbMarketplaceOrder.count({ where: { createdAt: { gte: y0, lt: y1 }, isTest: false } }),
    db.riskEvent.groupBy({ by: ["kind"], where: { createdAt: { gte: y0, lt: y1 } }, _count: true }),
    db.riskEvent.count({ where: { resolvedAt: null } }),
    queueOverview(),
    loadSilentSummary(db),
  ]);
  return {
    yesterday: {
      ordersCreated: created._count, robuxOrdered: created._sum.amount ?? 0,
      bought: bought._count, robuxBought: bought._sum.amount ?? 0,
      rejected, wbDbsOrders: dbsNew,
      newRisks: Object.fromEntries(risksNew.map((r) => [r.kind, r._count])),
    },
    now: { ...queue, openRisks: risksOpen, silent: { count: silent.count, robux: silent.robux, overMonth: silent.buckets.over30 } },
  };
}

const DIGEST_SYSTEM = `Ты пишешь утреннюю сводку для команды магазина RobloxBank в Telegram. По данным (JSON) напиши 6–12 коротких строк по-русски: сначала итоги вчера (заказы, сколько робуксов выкуплено, заказы с WB), потом «что горит сейчас» — очередь, кто ждёт пасс больше 2 дней (коды), заморозки, открытые риски с расшифровкой (BAD_REVIEW — плохие отзывы, REFUND_OPEN — WB вернул деньги, не выкупать, SALE_NO_CODE — оплачен, код не выдан, SALE_UNMATCHED — продажа без заказа, REFUND_AFTER_DELIVERY — возврат после выкупа, REVIEW_FIXED — отзыв исправлен, REVIEW_DELETED — плохой отзыв удалён, CLAIM_OPENED — заявка на возврат, BUYER_QUESTION — вопрос на WB, BUYER_HELP и BUYER_CANCEL — обращения покупателей в чатах). Ждущих пасс больше 30 дней называй одним числом — это старые брошенные заказы. silent — «Молчат»: бот отправил все 3 напоминания, ответа нет; одной строкой (сколько, R$, сколько дольше месяца), без тревоги — это нормально. В конце одна строка «на что посмотреть первым». Только факты из данных, без воды, эмодзи по делу, без markdown-звёздочек.`;

export async function buildDigest(): Promise<string> {
  const data = await digestData();
  try {
    if (!(await aiCanSpend().catch(() => true))) throw new Error("дневной лимит ИИ исчерпан");
    const res = await anthropic().messages.create({
      model: PA_AI_MODEL,
      max_tokens: 1500,
      system: DIGEST_SYSTEM,
      messages: [{ role: "user", content: JSON.stringify(data) }],
      output_config: { effort: "low" },
    });
    recordUsage(PA_AI_MODEL, res.usage.input_tokens, res.usage.output_tokens, res.usage.cache_read_input_tokens ?? 0, res.usage.cache_creation_input_tokens ?? 0);
    const text = plain(res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("\n"));
    if (text) return text;
  } catch (error) {
    console.warn(`[pa-group] сводка без ИИ: ${error instanceof Error ? error.message : error}`);
  }
  const y = data.yesterday;
  return `📊 Вчера: заказов ${y.ordersCreated}, выкуплено ${y.bought} (${y.robuxBought} R$), с WB ${y.wbDbsOrders}.\nСейчас: заморожено ${data.now.frozen}, ждут пасс 2–30 дн.: ${data.now.waitingPass2to30Days.count}, открытых рисков ${data.now.openRisks}.`;
}

/** Раз в 10 минут: после 09:00 МСК, если сегодня ещё не слали, — сводка. */
export function startPaDigest(bot: Telegraf) {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return;
  const tick = async () => {
    const s = await loadSettings(true);
    if (!s.chatId || s.mode === "off") return;
    const msk = new Date(Date.now() + MSK);
    const today = msk.toISOString().slice(0, 10);
    if (msk.getUTCHours() < 9 || s.digestDay === today) return;
    await saveSettings({ digestDay: today });
    const text = await buildDigest();
    // Время ответа поддержки — готовой строкой, не через модель (13.11.2026).
    const yKey = new Date(mskDayStart(-1).getTime() + MSK).toISOString().slice(0, 10);
    const resp = await loadPaResponseStats().catch(() => null);
    const respBlock = resp?.day === yKey ? `\n\n${escape(formatResponseStats(resp, "@RobloxBank_PA"))}` : "";
    // ИИ-поддержка по площадкам за вчера — готовым блоком, не через модель (26.11.2026).
    const aiStats = await aiStatsBlock(mskDayStart(-1), mskDayStart(0), "ИИ-поддержка вчера").catch(() => "");
    // 💵 Сколько ИИ стоил вчера (28.11.2026).
    const { usageLine } = await import("./ai-usage");
    const cost = await usageLine(yKey).catch(() => "");
    const aiBlock = [aiStats, cost ? escape(cost) : ""].filter(Boolean).join("\n");
    await card(bot, `☀️ <b>Сводка за ${new Date(mskDayStart(-1).getTime() + MSK).toISOString().slice(5, 10).split("-").reverse().join(".")}</b>\n\n${escape(text)}${respBlock}${aiBlock ? `\n\n${aiBlock}` : ""}`, undefined, "digest");
  };
  setTimeout(() => void tick().catch((e) => console.error("[pa-group] сводка:", e)), 180_000);
  setInterval(() => void tick().catch((e) => console.error("[pa-group] сводка:", e)), 10 * 60_000);
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Блок «ИИ-поддержка» по площадкам (TG / ВК / WB) за [since, until). */
async function aiStatsBlock(since: Date, until: Date, title: string): Promise<string> {
  const [{ stats, wbTotalChats }, modes] = await Promise.all([loadAiStats(db, since, until), loadAiModes(db)]);
  return formatAiStats(stats, modes, { title, wbTotalChats });
}

const SILENT_STREAM = "silent-weekly";

/** «Молчат» раз в неделю (пн после 10:00 МСК). Без ИИ — работает и без ключа Anthropic. */
export function startSilentWeekly(bot: Telegraf) {
  const tick = async () => {
    const row = await db.wbSyncCursor.findUnique({ where: { stream: SILENT_STREAM } }).catch(() => null);
    if (!silentWeeklyDue(row?.cursor)) return;
    const week = mskWeekKey();
    await db.wbSyncCursor.upsert({
      where: { stream: SILENT_STREAM },
      create: { stream: SILENT_STREAM, cursor: week },
      update: { cursor: week },
    });
    await card(bot, formatSilentSummary(await loadSilentSummary(db)), undefined, "digest");
  };
  setTimeout(() => void tick().catch((e) => console.error("[silent] сводка:", e)), 200_000);
  setInterval(() => void tick().catch((e) => console.error("[silent] сводка:", e)), 15 * 60_000);
}

// ── Регистрация ──────────────────────────────────────────────────────────────

const TOPICS: Array<{ key: PaTopic; name: string; icon: string; color: number; hello: string }> = [
  // 30.11.2026: «Поддержка» → «Сделать» беседы уведов, «ИИ — журнал» и
  // «Апдейты» → сюда, в «Сводки и апдейты» (retireTopics закрывает старые).
  { key: "digest", name: "Сводки и апдейты", icon: "📈", color: 0x6fb9f0, hello: "Каждое утро в 09:00 МСК — итоги вчера (и ИИ-поддержка одной строкой) и что горит сейчас; разбор судьи ИИ; крупные апдейты с кнопками «Опубликовать в канал и ВК». По запросу — /digest." },
  { key: "ideas", name: "Фичи и баги", icon: "💡", color: 0xffd67e, hello: "Пишите сюда фичи, баги и идеи — одним сообщением на штуку, можно со скриншотом. Бот ставит 👀 — записал, и через минуту отвечает карточкой задачи #N. Уточнение — ответом на своё сообщение или карточку." },
  { key: "assistant", name: "Ассистент", icon: "🤖", color: 0x8eee98, hello: "Спрашивайте здесь обычным текстом — отвечу по базе: «что с ZT8BW8D», «кто ждёт пасс больше 2 дней», «сколько выкупили вчера», «найди заказы Анны», «открытые риски». Я только смотрю — ничего не меняю. В других темах зовите через @RobloxBankBot." },
];

export function registerPaGroup(bot: Telegraf): void {
  setTimeout(() => {
    void ensureNotifyTopics(bot.telegram)
      .then(() => ensurePaTopics(bot.telegram))
      .then(() => syncTopicLooks(bot.telegram))
      .then(() => retireTopics(bot.telegram))
      .then(() => setGroupCommands(bot.telegram))
      .catch(() => undefined);
  }, 15_000);

  bot.command("notify_setup", async (ctx) => {
    if (!isAdmin(ctx.from?.id) || !ctx.chat || ctx.chat.type === "private") return;
    const s = await loadSettings();
    if (s.chatId === ctx.chat.id) {
      await ctx.reply("Это беседа админов и ИИ-воркера — для уведомлений нужна отдельная беседа. Создайте новую, включите «Темы», добавьте меня админом и напишите /notify_setup там.");
      return;
    }
    await saveNotifyRoute({ chatId: ctx.chat.id });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chat = await ctx.telegram.getChat(ctx.chat.id).catch(() => null) as any;
    if (!chat?.is_forum) {
      await ctx.reply("Беседа назначена для уведомлений ✅\n\nВключите «Темы» (настройки беседы → Topics) и снова напишите /notify_setup — бот создаст темы. Пока тем нет, уведомления идут в личку, как раньше.");
      return;
    }
    const created = await ensureNotifyTopics(ctx.telegram);
    await ctx.telegram.setChatDescription(ctx.chat.id, "Уведомления RobloxBank по темам: Особые заказы · Прямые заказы · Нужно действие · К выкупу · Отзывы и вопросы · Лента заказов (тихо) · Система.").catch(() => undefined);
    await ctx.reply(
      `✅ Уведомления теперь приходят сюда.${created.length ? `\nСоздал темы: ${created.join(", ")}.` : ""}\n\n` +
      "Закрепите «Особые заказы» и «Прямые заказы» (долгое нажатие на тему → «Закрепить»), чтобы они всегда были сверху. Звук «Лента заказов» можно выключить.",
    );
  });

  bot.command("support_setup", async (ctx) => {
    if (!isAdmin(ctx.from?.id) || !ctx.chat || ctx.chat.type === "private") return;
    await saveSettings({ chatId: ctx.chat.id });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const chat = await ctx.telegram.getChat(ctx.chat.id).catch(() => null) as any;
    if (!chat?.is_forum) {
      await ctx.reply("Беседа назначена чатом поддержки ✅\n\nЧтобы навести порядок по темам: настройки беседы → «Темы» (Topics) → включить, потом снова /support_setup. Бот создаст темы «📈 Сводки и апдейты», «💡 Фичи и баги», «🤖 Ассистент». Обращения, где нужен человек, идут в «Сделать» беседы уведов.");
      return;
    }
    const s = await loadSettings(true);
    const topics = { ...s.topics };
    for (const t of TOPICS) {
      if (topics[t.key]) continue;
      try {
        const icon = await topicIconId(ctx.telegram, t.icon);
        const created = await ctx.telegram.createForumTopic(ctx.chat.id, t.name, { icon_color: t.color as never, ...(icon ? { icon_custom_emoji_id: icon } : {}) });
        topics[t.key] = created.message_thread_id;
        await ctx.telegram.sendMessage(ctx.chat.id, t.hello, { message_thread_id: created.message_thread_id });
      } catch (error) {
        await ctx.reply(`Тема «${t.name}» не создалась: ${error instanceof Error ? error.message : error}. Проверьте, что у бота есть право «Управление темами».`);
      }
    }
    await saveSettings({ topics });
    await ctx.telegram.setChatDescription(ctx.chat.id, "Команда RobloxBank. 🆘 Поддержка — обращения, где нужен человек · 🧪 Тест ИИ · 📊 Сводки — каждое утро · 🤖 Ассистент — вопросы по базе.").catch(() => undefined);
    await ctx.reply(`✅ Готово. Темы: ${TOPICS.map((t) => t.name).join(", ")}. Режим ИИ-поддержки: ${s.mode}.`);
  });

  // Без ИИ: работают всегда, где бы ни жил сервер.
  bot.command("reviews", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const n = Math.min(20, Math.max(1, Number((ctx.message?.text ?? "").split(/\s+/)[1]) || 8));
    const list = await recentBadReviewsWithBuyers(db, n);
    if (list.length === 0) return void ctx.reply("Плохих отзывов не найдено.");
    const blocks = list.map((r) => [
      `${"★".repeat(r.stars ?? 0)}${"☆".repeat(5 - (r.stars ?? 0))} ${r.at.toISOString().slice(0, 10)} · на WB: ${r.wbName ?? "?"}${r.open ? "" : " · разобран"}`,
      `📦 ${r.code ?? "—"}${r.wbOrderId ? ` · WB #${r.wbOrderId}` : ""}`,
      ...r.who,
      r.text ? `💬 «${r.text.slice(0, 160)}»` : null,
    ].filter(Boolean).join("\n"));
    for (let i = 0; i < blocks.length; i += 5) {
      await ctx.reply(`Плохие отзывы WB и кто это у нас:\n\n${blocks.slice(i, i + 5).join("\n\n")}`.slice(0, 4000), { link_preview_options: { is_disabled: true } });
    }
  });

  bot.command("who", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const query = (ctx.message?.text ?? "").split(/\s+/).slice(1).join(" ").trim();
    if (!query) return void ctx.reply("Кого искать? /who КОД | номер WB | ник Roblox | @username | имя");
    const res = await whoIs(db, query);
    if (res.found.length === 0 && res.notes.length === 0) return void ctx.reply(`По «${query}» никого не нашёл.`);
    const text = [...res.notes, ...res.found.map(profileText), res.more ? `…и ещё ${res.more}` : null].filter(Boolean).join("\n\n");
    const twa = await twaOrderRows(ctx.botInfo?.username, text);
    await ctx.reply(text.slice(0, 4000), {
      link_preview_options: { is_disabled: true },
      ...(twa.length ? { reply_markup: { inline_keyboard: twa } } : {}),
    });
  });

  // Время ответа поддержки за вчера и что настроено в профиле @RobloxBank_PA (13.11.2026).
  bot.command("support_stats", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const st = await loadPaResponseStats();
    await ctx.reply(st ? formatResponseStats(st, `за ${st.day.slice(8, 10)}.${st.day.slice(5, 7)}`) : "Ещё не посчитано: считается раз в сутки, после полуночи МСК.");
  });

  bot.command("support_profile", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const row = await db.wbSyncCursor.findUnique({ where: { stream: PROFILE_STREAM } }).catch(() => null);
    const lines = (row?.metadata as { lines?: string[] } | null)?.lines;
    await ctx.reply(lines?.length
      ? `Профиль @RobloxBank_PA (проверен ${row!.lastSuccessAt?.toISOString().slice(0, 16).replace("T", " ")} UTC):\n• ${lines.join("\n• ")}`
      : "Профиль ещё не проверялся: проверка идёт при старте бота.");
  });

  bot.command("silent", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    await ctx.reply(formatSilentSummary(await loadSilentSummary(db)), { parse_mode: "HTML" });
  });

  // ИИ-поддержка по площадкам: /ai_stats [1|7|30] — сегодня по МСК / неделя / месяц.
  bot.command("ai_stats", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const arg = Number((ctx.message?.text ?? "").split(/\s+/)[1]);
    const days = [1, 7, 30].includes(arg) ? arg : 7;
    const since = days === 1 ? mskDayStart(0) : new Date(Date.now() - days * 86_400_000);
    const title = days === 1 ? "ИИ-поддержка сегодня" : `ИИ-поддержка за ${days} дн.`;
    await ctx.reply(await aiStatsBlock(since, new Date(), title), { parse_mode: "HTML" });
  });

  bot.command("digest", async (ctx) => {
    if (!isAdmin(ctx.from?.id) || !process.env.ANTHROPIC_API_KEY?.trim()) return;
    await ctx.sendChatAction("typing").catch(() => undefined);
    const text = await buildDigest();
    await ctx.reply(text);
  });

  // Всё прочее из групп — сюда и дальше не пускаем (см. шапку: защита).
  bot.use(async (ctx, next) => {
    const chatType = ctx.chat?.type;
    if (!chatType || chatType === "private" || chatType === "channel") return next();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const u = ctx.update as any;
    if (u.chat_member || u.my_chat_member) return next();
    // Тему переименовали или сменили иконку руками — запомнить, чтобы бот при
    // старте не вернул вид из кода (15.11.2026). Свои правки бота не считаем.
    const edited = u.message?.forum_topic_edited;
    if (edited && u.message.message_thread_id && !ctx.from?.is_bot) {
      const patch: { name?: string; iconId?: string } = {};
      if (typeof edited.name === "string") patch.name = edited.name;
      if (typeof edited.icon_custom_emoji_id === "string") patch.iconId = edited.icon_custom_emoji_id;
      await saveTopicLook(db, ctx.chat!.id, u.message.message_thread_id, patch)
        .then(() => console.log(`[topics] тему ${ctx.chat!.id}#${u.message.message_thread_id} поправили руками:`, JSON.stringify(patch)))
        .catch((e: unknown) => console.warn("[topics] правка темы не сохранилась:", e instanceof Error ? e.message : e));
      return;
    }
    // 14.11.2026: беседа уведомлений. Кнопки карточек («Выкупить», «ВЫКУПЛЕНО»,
    // «Реквизиты») работают отсюда; если после кнопки бот ждёт от админа текст
    // (причину, реквизиты), этот текст тоже пропускаем. Только админы и только
    // наша беседа; ответы бота остаются в той же теме.
    if (isAdmin(ctx.from?.id)) {
      const route = await loadAdminRoute();
      if (route.chatId && String(ctx.chat!.id) === route.chatId) {
        if (u.callback_query) {
          keepInThread(ctx, u.callback_query.message?.message_thread_id);
          return next();
        }
        if (u.message?.text && awaitsAdminText(ctx.from!.id)) {
          keepInThread(ctx, u.message.message_thread_id);
          return next();
        }
        return;
      }
    }
    const msg = u.message;
    if (msg && !ctx.from?.is_bot) {
      const st = await loadSettings();
      if (st.chatId && ctx.chat!.id === st.chatId && st.topics.ideas && msg.message_thread_id === st.topics.ideas) {
        await saveIdea(ctx, msg).catch((e) => console.warn("[ideas]", e instanceof Error ? e.message : e));
        return;
      }
    }
    if (!msg?.text || !isAdmin(ctx.from?.id) || !process.env.ANTHROPIC_API_KEY?.trim()) return;
    const s = await loadSettings();
    if (!s.chatId || ctx.chat!.id !== s.chatId) return;
    const me = ctx.botInfo?.username ?? "RobloxBankBot";
    const mentioned = msg.text.includes(`@${me}`);
    const replyToBot = msg.reply_to_message?.from?.id === ctx.botInfo?.id && !msg.reply_to_message?.forum_topic_created;
    const inAssistant = Boolean(s.topics.assistant) && msg.message_thread_id === s.topics.assistant;
    if (!mentioned && !replyToBot && !inAssistant) return;
    if (msg.text.startsWith("/")) return;
    const asked = msg.text.replace(new RegExp(`@${me}`, "g"), "").trim();
    if (!asked) return;
    // Память разговора (на админа в теме) + сообщение, на которое он ответил.
    const key = memoryKey(ctx.chat!.id, msg.message_thread_id, ctx.from!.id);
    const history = recallTurns(key);
    const replied = replyContext(msg.reply_to_message, (msg as { quote?: { text?: string } }).quote, history.filter((t) => t.role === "assistant").map((t) => t.text));
    const question = withReplyContext(asked, replied);
    await ctx.sendChatAction("typing", { message_thread_id: msg.message_thread_id }).catch(() => undefined);
    try {
      const answer = await askAssistant(question, history);
      rememberExchange(key, question, answer);
      const twa = await twaOrderRows(ctx.botInfo?.username, answer);
      await ctx.reply(answer.slice(0, 4000), {
        reply_parameters: { message_id: msg.message_id },
        ...(twa.length ? { reply_markup: { inline_keyboard: twa } } : {}),
      });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      const blocked = /403|forbidden|not allowed/i.test(text);
      await ctx.reply(blocked
        ? "ИИ недоступен: Anthropic не принимает запросы с нашего сервера (регион). Пока работают команды без ИИ: /who КОД|ник|имя, /reviews, /digest."
        : `Не получилось: ${text.slice(0, 200)}`, { reply_parameters: { message_id: msg.message_id } });
    }
  });
}
