/**
 * 🛠 Системный монитор: оплата двух серверов и размер базы, раз в 30 минут.
 *
 * 13.12.2026: Hetzner убран (токен отозван, 401 каждые 30 минут), старый вход в
 * панель VDSina (403 с AMS) заменён публичным API с постоянным токеном —
 * прогноз отключения и увед «пора пополнить» (`bots/shared/hosting-billing.ts`).
 * Проверка «Neon» стала проверкой размера своей базы: Neon больше не наш.
 */

import type { Telegraf } from "telegraf";
import { ADMIN_IDS } from "../../shared/admin";
import { db } from "../../shared/db";
import { sendAdminNotice } from "../../shared/admin-notice";
import { updateCursorJson, type CursorJsonDb } from "../../shared/cursor-json";
import {
  amsAlertPlan,
  fetchVdsinaForecast,
  hostingAlertPlan,
  moscowDay,
  nextHostingState,
  HOST_PAID_CB,
  HOSTING_BILLING_STREAM,
  VDSINA_ALERT_DAYS_DEFAULT,
  type HostingBillingState,
} from "../../shared/hosting-billing";
import { appendToNotice } from "../notice-edit";

const loadBilling = async (): Promise<HostingBillingState> =>
  ((await db.wbSyncCursor.findUnique({ where: { stream: HOSTING_BILLING_STREAM }, select: { metadata: true } }))?.metadata ?? {}) as HostingBillingState;

type StoredBilling = HostingBillingState & Record<string, unknown>;
const saveBilling = (change: (cur: HostingBillingState) => HostingBillingState) =>
  updateCursorJson<StoredBilling>(db as unknown as CursorJsonDb, HOSTING_BILLING_STREAM, (cur) => change(cur) as StoredBilling);

// ── Сервер в Амстердаме: счёт раз в месяц ────────────────────────────────────

async function runAmsBillingCheck(now = new Date()): Promise<void> {
  const alert = amsAlertPlan(await loadBilling(), now);
  // Увед не ушёл — день не помечаем: попробуем через полчаса.
  if (alert && await sendAdminNotice(alert.notice, alert.opts) > 0) await saveBilling((cur) => ({ ...cur, amsAlertDay: moscowDay(now) }));
}

/** «✅ Оплачено» под напоминанием о счёте: до следующего месяца молчим. */
export function registerHostingActions(bot: Telegraf): void {
  bot.action(HOST_PAID_CB, async (ctx) => {
    if (!ADMIN_IDS.map(String).includes(String(ctx.from.id))) return ctx.answerCbQuery("Только для админов").catch(() => undefined);
    const due = ctx.match[1];
    await saveBilling((cur) => ({ ...cur, amsPaid: cur.amsPaid && cur.amsPaid > due ? cur.amsPaid : due }));
    await appendToNotice(ctx, `✅ Оплачено · ${ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name}`, { reply_markup: { inline_keyboard: [] } });
    return ctx.answerCbQuery("Записали. Напомним через месяц").catch(() => undefined);
  });
}

// ── Хостинг РФ: прогноз отключения VDSina ───────────────────────────────────
// Env: VDSINA_API_TOKEN (постоянный токен из кабинета), VDSINA_ALERT_DAYS (5).

/** Спрашиваем VDSina не чаще раза в 3 часа: прогноз меняется только с оплатой. */
const VDSINA_EVERY_MS = 3 * 3_600_000;
let _vdsinaCheckedAt = 0;

async function runHostingBillingCheck(now = new Date()): Promise<void> {
  if (!process.env.VDSINA_API_TOKEN?.trim()) return;
  if (now.getTime() - _vdsinaCheckedAt < VDSINA_EVERY_MS) return;
  _vdsinaCheckedAt = now.getTime();

  const check = await fetchVdsinaForecast();
  const state = await loadBilling();
  const threshold = Number(process.env.VDSINA_ALERT_DAYS) || VDSINA_ALERT_DAYS_DEFAULT;
  const alert = hostingAlertPlan(check, state, now, threshold);

  let sent = false;
  if (alert) {
    sent = await sendAdminNotice(alert.notice, alert.opts) > 0;
  }
  // Увед не ушёл — день не помечаем: попробуем на следующей проверке.
  await saveBilling((cur) => nextHostingState(cur, check, sent ? alert : null, now));
  console.log(`[hosting-billing] VDSina: ${check.ok ? `прогноз ${check.data.forecast ?? "—"}` : check.reason}${alert ? `, увед ${alert.kind}${sent ? "" : " НЕ ушёл"}` : ""}`);
}

// ── Размер базы ──────────────────────────────────────────────────────────────
// Env: DB_SIZE_ALERT_MB (по умолчанию 10 240 — 10 ГБ; диск AMS — 99 ГБ).

let _dbSizeAlertAt = 0;

async function runDbSizeCheck(): Promise<void> {
  const rows = await db.$queryRaw<Array<{ size_bytes: bigint }>>`SELECT pg_database_size(current_database()) AS size_bytes`;
  const sizeMB = Number(rows[0]?.size_bytes ?? 0) / (1024 ** 2);
  const limitMB = Number(process.env.DB_SIZE_ALERT_MB) || 10_240;
  if (sizeMB <= limitMB || Date.now() - _dbSizeAlertAt < 24 * 3_600_000) return;
  _dbSizeAlertAt = Date.now();
  await sendAdminNotice({
    marker: "action",
    zone: "СИСТЕМА",
    title: `база выросла до ${(sizeMB / 1024).toFixed(1)} ГБ`,
    lines: [`Порог — ${(limitMB / 1024).toFixed(1)} ГБ: проверить, что разрослось, пока есть место на диске`],
  });
}

/** Проверки независимы: упала одна — остальные всё равно идут. */
export async function runServerCheck(): Promise<void> {
  const failed = (await Promise.allSettled([runHostingBillingCheck(), runAmsBillingCheck(), runDbSizeCheck()])).find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}
