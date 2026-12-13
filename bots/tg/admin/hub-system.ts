/**
 * 🛠 Системный монитор TG-бота: журнал в памяти и фоновые проверки.
 *
 * 13.12.2026: Hetzner убран (токен отозван, 401 каждые 30 минут), старый вход в
 * панель VDSina (403 с AMS) заменён публичным API с постоянным токеном —
 * прогноз отключения и увед «пора пополнить» (`bots/shared/hosting-billing.ts`).
 * Проверка «Neon» стала проверкой размера своей базы: Neon больше не наш.
 */

import { db } from "../../shared/db";
import { tgSend } from "../../shared/notify";
import { adminTargets } from "../../shared/admin-route";
import { updateCursorJson, type CursorJsonDb } from "../../shared/cursor-json";
import {
  fetchVdsinaForecast,
  hostingAlertPlan,
  nextHostingState,
  HOSTING_BILLING_STREAM,
  VDSINA_ALERT_DAYS_DEFAULT,
  type HostingBillingState,
} from "../../shared/hosting-billing";

// ── Service config from env ──────────────────────────────────────────────────


// ── Health check ─────────────────────────────────────────────────────────────

// ── Ring buffer for logs (max 50 lines) ──────────────────────────────────────

const LOG_BUFFER_SIZE = 50;
const logBuffer: string[] = [];
const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;

function addToBuffer(level: string, args: unknown[]): void {
  const time = new Date().toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const msg = args.map(a => typeof a === "string" ? a : JSON.stringify(a)).join(" ");
  const line = `[${time}] ${level} ${msg}`;
  logBuffer.push(line);
  if (logBuffer.length > LOG_BUFFER_SIZE) logBuffer.shift();
}

/** Call once at bot startup to intercept console output. */
export function initLogCapture(): void {
  console.log = (...args: unknown[]) => { addToBuffer("INFO", args); originalLog.apply(console, args); };
  console.error = (...args: unknown[]) => { addToBuffer("ERR ", args); originalError.apply(console, args); };
  console.warn = (...args: unknown[]) => { addToBuffer("WARN", args); originalWarn.apply(console, args); };
}

// ── Main widget ──────────────────────────────────────────────────────────────

// ── Logs view ────────────────────────────────────────────────────────────────

// ── Restart stub ─────────────────────────────────────────────────────────────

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
  const row = await db.wbSyncCursor.findUnique({ where: { stream: HOSTING_BILLING_STREAM }, select: { metadata: true } });
  const state = (row?.metadata ?? {}) as HostingBillingState;
  const threshold = Number(process.env.VDSINA_ALERT_DAYS) || VDSINA_ALERT_DAYS_DEFAULT;
  const alert = hostingAlertPlan(check, state, now, threshold);

  let sent = false;
  if (alert) {
    const targets = await adminTargets(alert.topic, { loud: alert.kind === "pay" });
    const results = await Promise.allSettled(targets.map((t) => tgSend(t.chatId, alert.text, t.extra)));
    sent = results.some((r) => r.status === "fulfilled");
  }
  // Увед не ушёл — день не помечаем: попробуем на следующей проверке.
  await updateCursorJson<HostingBillingState & Record<string, unknown>>(db as unknown as CursorJsonDb, HOSTING_BILLING_STREAM, (cur) =>
    nextHostingState(cur, check, sent ? alert : null, now) as HostingBillingState & Record<string, unknown>,
  );
  console.log(`[hosting-billing] VDSina: ${check.ok ? `прогноз ${check.data.forecast ?? "—"}` : check.reason}${alert ? `, увед ${alert.kind}${sent ? "" : " НЕ ушёл"}` : ""}`);
}

// ── Размер базы ──────────────────────────────────────────────────────────────
// Env: DB_SIZE_ALERT_MB (по умолчанию 10 240 — 10 ГБ; диск AMS — 99 ГБ).

let _dbSizeAlertAt = 0;

async function runDbSizeCheck(): Promise<string | null> {
  const rows = await db.$queryRaw<Array<{ size_bytes: bigint }>>`SELECT pg_database_size(current_database()) AS size_bytes`;
  const sizeMB = Number(rows[0]?.size_bytes ?? 0) / (1024 ** 2);
  const limitMB = Number(process.env.DB_SIZE_ALERT_MB) || 10_240;
  if (sizeMB <= limitMB || Date.now() - _dbSizeAlertAt < 24 * 3_600_000) return null;
  _dbSizeAlertAt = Date.now();
  return `🐘 База: 💾 размер <b>${(sizeMB / 1024).toFixed(2)} ГБ</b> — больше порога ${(limitMB / 1024).toFixed(1)} ГБ`;
}

// ── Фоновый монитор ──────────────────────────────────────────────────────────

async function runServerCheck(): Promise<void> {
  await runHostingBillingCheck().catch((e) => console.error("[hosting-billing]", e instanceof Error ? e.message : e));

  const alert = await runDbSizeCheck().catch(() => null);
  if (alert) {
    const text = `🚨 <b>СЕРВЕРНЫЙ АЛЕРТ</b>\n━━━━━━━━━━━━━━━━\n${alert}`;
    const targets = await adminTargets("system", { loud: true });
    await Promise.allSettled(targets.map((t) => tgSend(t.chatId, text, t.extra)));
  }
}

/** Запустить фоновый монитор. Один раз при старте бота. */
export function startServerMonitor(): void {
  // Первая проверка через минуту после старта, дальше — каждые 30 минут.
  setTimeout(() => {
    runServerCheck().catch((e) => console.error("[server-monitor]", e));
    setInterval(() => runServerCheck().catch((e) => console.error("[server-monitor]", e)), 30 * 60_000);
  }, 60_000);
}
