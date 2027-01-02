/* ─────────────────────────────────────────────────────────────────────────────
   🔔 Напоминания покупателю «создайте геймпасс» — расписание в одном месте
   (14.12.2026, карточка с кольцами: голубое кольцо «бот сам напомнит через …»).

   Бот пишет тому, кто ввёл код и не прислал пасс: через 3 ч, 24 ч, 72 ч и —
   с 12.09.2026 — на седьмые сутки (`bots/tg/crons.ts`). Раньше расписание жило
   только в кроне, и карточка не могла сказать админу, будет ли ещё касание и
   когда. Теперь крон и карточка читают одну таблицу.

   Ночью (22:00–9:00 МСК) бот молчит — напоминание, которому пора ночью, уходит
   утром в 9:00 (`quiet-hours.ts`). Карточка показывает то же время.
   ───────────────────────────────────────────────────────────────────────── */

import { isBuyerQuietHourMsk } from "./quiet-hours";

/** `sent` — сколько уже отправлено; `hoursThreshold` — возраст заказа для следующего. */
export const AWAITING_SCHEDULE: ReadonlyArray<{ sent: number; hoursThreshold: number }> = [
  { sent: 0, hoursThreshold: 3 },
  { sent: 1, hoursThreshold: 24 },
  { sent: 2, hoursThreshold: 72 },
  { sent: 3, hoursThreshold: 7 * 24 },
];

/** Старше — не догоняем: «ваш заказ ждёт» через месяц — неожиданность, а не забота. */
export const AWAITING_MAX_AGE_DAYS = 30;

/** Крон напоминаний проходит раз в столько часов (`bots/tg/crons.ts`). */
export const AWAITING_CRON_EVERY_H = 2;

/**
 * Кому напоминание пора — условие выборки крона (14.12.2026). До этого крон брал
 * 10 старейших ждущих вообще: ждущие седьмых суток и недоставляемые занимали всю
 * пачку, и свежие заказы не получали даже первого напоминания (на 14.12 — 18
 * заказов, которым пора, 15 из них в пачку не попадали никогда).
 */
export function dueReminderFilters(now: number): Array<{ remindersSent: number; createdAt: { lte: Date } }> {
  return AWAITING_SCHEDULE.map((s) => ({ remindersSent: s.sent, createdAt: { lte: new Date(now - s.hoursThreshold * 3_600_000) } }));
}

const HOUR = 3_600_000;
const MSK = 3 * HOUR;

/** Ближайшие 9:00 МСК после `ms` — когда кончаются тихие часы. */
export function quietHoursEnd(ms: number): number {
  const msk = new Date(ms + MSK);
  const nine = Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate(), 9) - MSK;
  return nine > ms ? nine : nine + 24 * HOUR;
}

export interface NextReminder {
  /** Когда бот напишет (уже со сдвигом за тихие часы). */
  dueAt: Date;
  /** С какого момента идёт отсчёт: прошлое напоминание по расписанию или код. */
  startAt: Date;
  /** Какое по счёту: 1…4. */
  level: number;
  total: number;
  /** Пора было ночью — уйдёт в 9:00. */
  morning: boolean;
}

/**
 * Следующее напоминание по заказу или `null`, если бот больше не напишет сам:
 * пасс уже есть, заказ заморожен, все четыре отправлены, заказ старше месяца
 * или писать покупателю некуда (нет TG, ВК и чата WB).
 */
export function nextBuyerReminder(order: {
  status: string;
  createdAt: Date | string;
  remindersSent?: number | null;
  heldAt?: Date | string | null;
  reachable: boolean;
}, now: number = Date.now()): NextReminder | null {
  if (order.status !== "AWAITING_GAMEPASS" || order.heldAt || !order.reachable) return null;
  const sent = Math.max(0, order.remindersSent ?? 0);
  const step = AWAITING_SCHEDULE.find((s) => s.sent === sent);
  if (!step) return null;
  const created = new Date(order.createdAt).getTime();
  if (now - created > AWAITING_MAX_AGE_DAYS * 24 * HOUR) return null;
  const prev = AWAITING_SCHEDULE.find((s) => s.sent === sent - 1);
  let due = created + step.hoursThreshold * HOUR;
  // Срок прошёл, а напоминания нет — крон заберёт на ближайшем проходе.
  if (due < now) due = now;
  const morning = isBuyerQuietHourMsk(due);
  if (morning) due = quietHoursEnd(due);
  if (due > created + AWAITING_MAX_AGE_DAYS * 24 * HOUR) return null;
  return {
    dueAt: new Date(due),
    startAt: new Date(created + (prev ? prev.hoursThreshold * HOUR : 0)),
    level: sent + 1,
    total: AWAITING_SCHEDULE.length,
    morning,
  };
}
