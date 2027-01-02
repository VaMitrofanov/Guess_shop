/* ─────────────────────────────────────────────────────────────────────────────
   Оплата серверов — увед, пока не поздно (13.12.2026). Их два: в Москве (VDSina,
   остаток спрашиваем по API) и в Амстердаме (счёт раз в месяц, сторожим дату).

   Владелец: «надо сделать увед». На сервере VDSina в РФ живут сайт и ВК-бот:
   кончатся деньги — сервер выключат, и всё ляжет. Публичный API VDSina сам
   отдаёт прогноз отключения: `GET /v1/account` → `data.forecast` — дата (МСК),
   до которой денег хватит на все услуги. Его и сторожим, а не считаем дни
   из баланса и «месячной цены» руками.

   • Токен постоянный, из кабинета: «Мой аккаунт» → «Пользователи» → блок
     «Токен для доступа через публичный API». Env `VDSINA_API_TOKEN` — только
     у TG-бота (AMS). Заголовок — `Authorization: <токен>`, без Bearer.
     Токен меняется вместе с паролем.
   • Вход по паролю (`POST /v1/auth`) на 13.12.2026 отвечает «Method
     deprecated» без токена, а старый вход панели (api2.vdsina.ru/login) с
     AMS — 403. Поэтому баланс в «Системе» давно не показывался.
   • Бот проверяет раз в несколько часов и кладёт прогноз в поток
     `hosting-billing` — экран «Система» в TWA читает его оттуда, и второй
     копии токена на сайте не нужно.
   • Осталось ≤ `VDSINA_ALERT_DAYS` (5) дней — раз в сутки (с 10:00 МСК) в
     «Сделать», со звуком. Не смогли спросить — раз в сутки тихо в «Систему».
   ───────────────────────────────────────────────────────────────────────── */

import type { NoticeOptions } from "./admin-notice";
import { http } from "./http";
import { goButton } from "./notice-buttons";
import type { AdminNotice } from "./notify-format";

export const VDSINA_API = "https://userapi.vdsina.ru";
export const HOSTING_BILLING_STREAM = "hosting-billing";
export const VDSINA_ALERT_DAYS_DEFAULT = 5;
/** Пополнить — в кабинете, раздел «Финансы». */
export const VDSINA_CABINET_URL = "https://cp.vdsina.ru";

export interface VdsinaForecast {
  /** Дата (МСК, YYYY-MM-DD), до которой хватит денег на все услуги; нет услуг — null. */
  forecast: string | null;
  /** Основной баланс, ₽ (операций по счёту не было — поля нет). */
  real: number | null;
  /** Бонусный баланс, ₽. */
  bonus: number | null;
}

export type VdsinaFailReason = "no_token" | "auth" | "network" | "bad_response";

export type VdsinaCheck =
  | { ok: true; data: VdsinaForecast }
  | { ok: false; reason: VdsinaFailReason };

type FetchLike = (url: string, init: { headers: Record<string, string>; timeoutMs?: number }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}/;

/** Спросить VDSina: прогноз отключения и баланс. Токена нет — `no_token`, без запроса. */
export async function fetchVdsinaForecast(
  token: string = process.env.VDSINA_API_TOKEN?.trim() ?? "",
  fetchImpl: FetchLike = http as unknown as FetchLike,
): Promise<VdsinaCheck> {
  if (!token) return { ok: false, reason: "no_token" };
  try {
    const get = (path: string) => fetchImpl(`${VDSINA_API}${path}`, {
      headers: { Authorization: token, Accept: "application/json" },
      timeoutMs: 15_000,
    });
    const [account, balance] = await Promise.all([get("/v1/account"), get("/v1/account.balance")]);
    if (account.status === 401 || account.status === 403) return { ok: false, reason: "auth" };
    const a = (await account.json().catch(() => null)) as { status?: string; data?: { forecast?: unknown } } | null;
    if (!account.ok || a?.status !== "ok" || !a.data) return { ok: false, reason: "bad_response" };
    const raw = a.data.forecast;
    if (raw != null && !(typeof raw === "string" && DAY_RE.test(raw))) return { ok: false, reason: "bad_response" };
    const b = balance.ok
      ? ((await balance.json().catch(() => null)) as { data?: { real?: unknown; bonus?: unknown } } | null)
      : null;
    return {
      ok: true,
      data: {
        forecast: typeof raw === "string" ? raw.slice(0, 10) : null,
        real: num(b?.data?.real),
        bonus: num(b?.data?.bonus),
      },
    };
  } catch {
    return { ok: false, reason: "network" };
  }
}

/** Сегодня по Москве, YYYY-MM-DD (даты API VDSina — Europe/Moscow, UTC+3 без перевода часов). */
export function moscowDay(now: Date): string {
  return new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);
}

/** Час по Москве (0–23). */
export function moscowHour(now: Date): number {
  return new Date(now.getTime() + 3 * 3_600_000).getUTCHours();
}

/** Сколько дней от сегодняшнего (МСК) до даты прогноза: сегодня — 0, вчера — −1. */
export function daysUntilForecast(forecast: string, now: Date): number {
  const today = Date.parse(`${moscowDay(now)}T00:00:00Z`);
  const day = Date.parse(`${forecast.slice(0, 10)}T00:00:00Z`);
  return Math.round((day - today) / 86_400_000);
}

/** Что лежит в потоке `hosting-billing` (метаданные курсора). */
export interface HostingBillingState {
  /** Последний удачный ответ VDSina. */
  vdsina?: VdsinaForecast & { checkedAt: string };
  /** Последняя неудача: причина и когда. */
  lastError?: { reason: VdsinaFailReason; at: string };
  /** День (МСК), когда уже звали оплатить, — раз в сутки. */
  lastAlertDay?: string;
  /** День (МСК), когда уже сказали «не смог проверить», — раз в сутки. */
  lastFailDay?: string;
  /** Срок последнего оплаченного счёта за сервер в Амстердаме, YYYY-MM-DD. */
  amsPaid?: string;
  /** День (МСК), когда уже напоминали об этом счёте, — раз в сутки. */
  amsAlertDay?: string;
}

const fmtDay = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const rub = (n: number) => `${Math.round(n).toLocaleString("ru-RU")} ₽`;

function whenText(days: number, forecast: string): string {
  if (days < 0) return `прогноз отключения был ${fmtDay(forecast)} — сервер может быть уже выключен`;
  if (days === 0) return "денег хватает только на сегодня";
  if (days === 1) return `денег хватит до завтра (${fmtDay(forecast)})`;
  return `денег хватит до ${fmtDay(forecast)} — осталось ${days} дн.`;
}

/** Увед «пора пополнить». */
export function vdsinaPayNotice(data: VdsinaForecast, days: number): AdminNotice {
  return {
    marker: days <= 1 ? "urgent" : "action",
    zone: "СИСТЕМА",
    title: "пополнить хостинг РФ (VDSina)",
    lines: [
      `💳 <b>${whenText(days, data.forecast ?? "")}</b>`,
      data.real != null && `Баланс: ${rub(data.real)}${data.bonus ? ` (+ бонусы ${rub(data.bonus)})` : ""}`,
      "На этом сервере сайт и ВК-бот: кончатся деньги — VDSina его выключит",
    ],
  };
}

const FAIL_TEXT: Record<Exclude<VdsinaFailReason, "no_token">, string> = {
  auth: "VDSina не принял токен — он меняется вместе с паролем. Новый: кабинет → «Мой аккаунт» → «Пользователи» → «Токен для доступа через публичный API».",
  network: "VDSina не ответил — проверю позже.",
  bad_response: "VDSina ответил непонятно — проверю позже.",
};

/** Увед «не смог проверить оплату» (тихо, в «Систему»). */
export function vdsinaFailNotice(reason: Exclude<VdsinaFailReason, "no_token">): AdminNotice {
  return { marker: "waiting", zone: "СИСТЕМА", title: "оплату хостинга РФ проверить не вышло", lines: [FAIL_TEXT[reason]] };
}

export interface HostingAlert {
  kind: "pay" | "fail";
  notice: AdminNotice;
  opts: NoticeOptions;
}

/**
 * Решить, что сказать после проверки. Чистая функция: состояние — из потока,
 * дедуп по дню МСК. Ночью не зовём: первый увед — с 10:00 МСК.
 */
export function hostingAlertPlan(
  check: VdsinaCheck,
  state: HostingBillingState,
  now: Date,
  thresholdDays: number = VDSINA_ALERT_DAYS_DEFAULT,
): HostingAlert | null {
  const today = moscowDay(now);
  if (moscowHour(now) < 10) return null;
  if (!check.ok) {
    if (check.reason === "no_token" || state.lastFailDay === today) return null;
    return { kind: "fail", notice: vdsinaFailNotice(check.reason), opts: {} };
  }
  if (!check.data.forecast || state.lastAlertDay === today) return null;
  const days = daysUntilForecast(check.data.forecast, now);
  if (days > thresholdDays) return null;
  return {
    kind: "pay",
    notice: vdsinaPayNotice(check.data, days),
    opts: { topic: "action", rows: [[{ text: "💳 Открыть кабинет VDSina", url: VDSINA_CABINET_URL }]] },
  };
}

/** Новое состояние потока после проверки и (если был) уведа. */
export function nextHostingState(
  state: HostingBillingState,
  check: VdsinaCheck,
  alert: HostingAlert | null,
  now: Date,
): HostingBillingState {
  const next: HostingBillingState = { ...state };
  if (check.ok) {
    next.vdsina = { ...check.data, checkedAt: now.toISOString() };
    delete next.lastError;
  } else if (check.reason !== "no_token") {
    next.lastError = { reason: check.reason, at: now.toISOString() };
  }
  if (alert?.kind === "pay") next.lastAlertDay = moscowDay(now);
  if (alert?.kind === "fail") next.lastFailDay = moscowDay(now);
  return next;
}

/* ── Сервер в Амстердаме: база и бот Telegram ─────────────────────────────────
   Счёт приходит раз в месяц, остатка узнать неоткуда — сторожим дату. 27.12.2026
   счёт просрочили на день: сервер отключили, и магазин встал на два часа. */

/** Напоминаем с этого дня до срока — раз в сутки, пока не нажмут «✅ Оплачено». */
const AMS_REMIND_DAYS = 5;
/** Сервер куплен 26.11.2026, счёт за декабрь оплачен 27.12 — отсчёт отсюда. */
const AMS_PAID_FIRST = "2026-12-26";

/** Тот же день следующего месяца (26-е есть в любом). */
function nextMonth(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString().slice(0, 10);
}

/** Срок ближайшего неоплаченного счёта. */
export function amsDue(state: HostingBillingState | null | undefined, now: Date): string {
  let due = nextMonth(state?.amsPaid ?? AMS_PAID_FIRST);
  // Срок прошёл полторы недели назад, а бот работает — счёт оплатили, просто не нажали кнопку.
  while (daysUntilForecast(due, now) < -10) due = nextMonth(due);
  return due;
}

export const HOST_PAID_CB = /^host:paid:(\d{4}-\d{2}-\d{2})$/;

/** Пора ли напомнить о счёте: раз в сутки с 10:00 МСК. */
export function amsAlertPlan(state: HostingBillingState, now: Date): HostingAlert | null {
  if (moscowHour(now) < 10 || state.amsAlertDay === moscowDay(now)) return null;
  const due = amsDue(state, now);
  const days = daysUntilForecast(due, now);
  if (days > AMS_REMIND_DAYS) return null;
  const when = days < 0 ? `срок был ${fmtDay(due)}` : days === 0 ? "срок сегодня" : days === 1 ? `срок завтра, ${fmtDay(due)}` : `срок ${fmtDay(due)}, осталось ${days} дн.`;
  return {
    kind: "pay",
    notice: {
      marker: days <= 1 ? "urgent" : "action",
      zone: "СИСТЕМА",
      title: "оплатить сервер в Амстердаме",
      lines: [`💳 <b>${when}</b>`, "Там база и бот Telegram. 27 декабря счёт просрочили на день — сервер отключили, и магазин стоял два часа"],
    },
    opts: { topic: "action", rows: [[goButton({ text: "✅ Оплачено", callback_data: `host:paid:${due}` })]] },
  };
}

/** Для экрана «Система»: к какому дню платить за Амстердам. */
export const amsBillingView = (state: HostingBillingState | null | undefined, now: Date) => {
  const forecast = amsDue(state, now);
  return { provider: "ams" as const, forecast, daysLeft: daysUntilForecast(forecast, now) };
};

/** Для экрана «Система»: баланс и сколько дней осталось — из последнего ответа. */
export function hostingBillingView(
  state: HostingBillingState | null | undefined,
  now: Date,
): { provider: "vdsina"; balance?: number; currency: "₽"; daysLeft?: number; forecast?: string; checkedAt?: string; error?: string } | null {
  if (!state?.vdsina && !state?.lastError) return null;
  const v = state.vdsina;
  return {
    provider: "vdsina",
    currency: "₽",
    ...(v?.real != null ? { balance: v.real } : {}),
    ...(v?.forecast ? { forecast: v.forecast, daysLeft: daysUntilForecast(v.forecast, now) } : {}),
    ...(v ? { checkedAt: v.checkedAt } : {}),
    ...(state.lastError ? { error: state.lastError.reason } : {}),
  };
}
