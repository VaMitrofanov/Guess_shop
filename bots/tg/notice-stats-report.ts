import { ADMIN_IDS } from "../shared/admin";
import { BUYOUT_QUEUE_STATUSES } from "../shared/order-status";
import { quality, qualitySelect } from "../shared/support-quality";
import { rollbackSupport, startDailySupport } from "./support-daily";
import type { Telegraf } from "telegraf";
import { db } from "../shared/db";
import { HOME_TOPIC_KEYS, adminTargets, adminTopicName, loadAdminRoute } from "../shared/admin-route";
import { formatAdminNotice } from "../shared/notify-format";
import { escapeHtml, tgSend } from "../shared/notify";
import { NOTICE_STATS_STREAM, flushNoticeStats, mskDay, type NoticeDay } from "../shared/notice-stats";
import { ratingDayLine } from "../shared/pa-rating";

/* ─────────────────────────────────────────────────────────────────────────────
   📊 Сводка «сколько уведов ушло вчера» — в 09:00 МСК в тему «Система»
   (16.11.2026). Считает `bots/shared/notice-stats.ts`. Курсор дня — поле
   `reportedDay` в той же строке `WbSyncCursor` `admin-notice-stats`.
   Выключатель — `NOTICE_STATS_REPORT=off`.
   ───────────────────────────────────────────────────────────────────────── */

const HOUR_MSK = 9;
/** Сколько видов уведов назвать: дальше — единичные. */
const TOP_KINDS = 5;

export function noticeStatsText(
  day: string,
  d: NoticeDay,
  names: Array<{ key: string; name: string }>,
  dmKeys: string[],
  extra: Array<string | null> = [],
): string {
  const rows = names
    .map(({ key, name }) => ({ name, n: d.sent[key] ?? 0 }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n);
  const dm = dmKeys.reduce((sum, key) => sum + (d.sent[key] ?? 0), 0);
  const total = rows.reduce((sum, r) => sum + r.n, 0);
  const kinds = Object.entries(d.kinds ?? {}).sort((a, b) => b[1] - a[1]).slice(0, TOP_KINDS);
  return formatAdminNotice({
    marker: "progress",
    zone: "СИСТЕМА",
    title: `уведы за ${day} · ${total}`,
    lines: [
      rows.length ? rows.map((r) => `${r.name} — <b>${r.n}</b>`).join(" · ") : "В беседу ничего не ушло.",
      kinds.length ? `Чаще всего: ${kinds.map(([kind, n]) => `${escapeHtml(kind)} — <b>${n}</b>`).join(" · ")}` : null,
      dm ? `Копии в личку — ${dm}` : null,
      d.merged || d.resurfaced
        ? `💬 Склейка: ${d.merged} сообщ. покупателей легли правкой в открытый увед${d.resurfaced ? `, ${d.resurfaced} уведов поднято заново` : ""}`
        : null,
      ...extra,
    ],
  });
}

async function tick(): Promise<void> {
  if ((process.env.NOTICE_STATS_REPORT ?? "").trim().toLowerCase() === "off") return;
  const now = new Date();
  if (new Date(now.getTime() + 3 * 3600_000).getUTCHours() !== HOUR_MSK) return;
  await flushNoticeStats(db as never).catch(() => undefined);
  const yesterday = mskDay(new Date(now.getTime() - 86_400_000));
  const row = await db.wbSyncCursor.findUnique({ where: { stream: NOTICE_STATS_STREAM } });
  const meta = (row?.metadata ?? {}) as { days?: Record<string, NoticeDay>; reportedDay?: string };
  if (meta.reportedDay === yesterday) return;
  // Сначала курсор — второй процесс/рестарт в тот же час не пришлёт дубль.
  await db.wbSyncCursor.upsert({
    where: { stream: NOTICE_STATS_STREAM },
    create: { stream: NOTICE_STATS_STREAM, metadata: { ...meta, reportedDay: yesterday } as never },
    update: { metadata: { ...meta, reportedDay: yesterday } as never },
  });
  const d = meta.days?.[yesterday];
  if (!d) return;

  const cfg = await loadAdminRoute();
  // Старые темы переехали в темы-дома (30.11.2026) — считаем по дому.
  const names = await Promise.all(HOME_TOPIC_KEYS.map(async (topic) => ({
    key: `${cfg.chatId}#${cfg.topics[topic]}`,
    name: await adminTopicName(topic),
  })));
  const label = new Date(`${yesterday}T12:00:00Z`).toLocaleDateString("ru-RU", { day: "numeric", month: "long", timeZone: "UTC" });
  // ⭐ Оценки поддержки за вчера — только здесь, без отдельных уведов (17.11.2026).
  const rating = await ratingDayLine(db, yesterday).catch(() => null);
  const from = new Date(yesterday + "T00:00:00+03:00");
  const period = { gte: from, lt: new Date(+from + 86400000) };
  const summary = await Promise.all([
    db.aiSupportLog.findMany({ where: { mode: "on", createdAt: period }, orderBy: { createdAt: "asc" }, select: qualitySelect }),
    db.wbOrder.count({ where: { isTest: false, status: "COMPLETED", completedAt: period } }),
    db.wbOrder.count({ where: { isTest: false, heldAt: null, status: { in: BUYOUT_QUEUE_STATUSES } } }),
  ]).then(([rows, completed, queue]) => {
    const q = quality(rows);
    return `Выкуплено <b>${completed}</b> · сейчас в очереди <b>${queue}</b>\nИИ без передачи <b>${q.self}/${q.chats}</b> · со специалистом ${q.chats - q.self} · повторных передач ${q.duplicate}`;
  }).catch(() => null);
  const text = noticeStatsText(label, d, names, cfg.dmIds, [summary, rating]);
  for (const t of await adminTargets("system", { loud: false })) {
    await tgSend(t.chatId, text, { parse_mode: "HTML", ...t.extra }).catch(() => undefined);
  }
}

export function registerNoticeStatsReport(bot: Telegraf): void {
  if (process.env.NODE_ENV === "test") return;
  startDailySupport();
  bot.command("ai_rollback", async ctx => {
    if (!ADMIN_IDS.includes(String(ctx.from?.id))) return;
    const day = ctx.message.text.trim().split(/\s+/)[1];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? "")) return ctx.reply("/ai_rollback ГГГГ-ММ-ДД");
    const count = await rollbackSupport(day);
    return ctx.reply(`Исключено автоматических примеров за ${day} — ${count}`);
  });
  setInterval(() => { void tick().catch((e) => console.warn("[notice-stats]", (e as Error)?.message ?? e)); }, 10 * 60_000);
}
