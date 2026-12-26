/* ─────────────────────────────────────────────────────────────────────────────
   💵 Дневной лимит ИИ и «деньги кончились / вернулись» (13.12.2026).

   Владелец 13.12: «закину деньги на баланс чуть позже, проверяй, включай
   (только не трать баланс весь, аккуратно сначала)». Поэтому:

   • Лимит в долларах на сутки МСК (`/ai_budget N`, по умолчанию $2; обычный
     день до 01.12 стоил $0.45–1.18). Дошли до лимита — до полуночи вопросы
     своими словами бот передаёт менеджерам, как при пустом балансе. На 75 % и
     на 100 % — по одному сообщению в «Нужно действие».
   • Пустой баланс Anthropic (`credit balance is too low`) запоминается в базе:
     одно сообщение на каждый такой случай, а не карточка на каждый вопрос.
   • Пока баланс пуст, раз в 20 минут — проба копеечным вызовом Haiku. Баланс
     пополнили — сообщение «ИИ снова отвечает», без участия людей.

   • Ключ API недействителен (401 `invalid x-api-key`, 12.12.2026: ключ
     отключили в консоли — ИИ молчал 14 часов, и никто не знал): одно сообщение
     с тем, что сделать. Новый ключ — в Coolify (TG_bot_AMS) и передеплой бота;
     первый удачный вызов после этого скажет «снова отвечает».

   Счётчики трат — `ai-usage.ts` (все вызовы модели пишут туда токены).
   Состояние — строка `WbSyncCursor(ai-budget)`: это настройка, не счётчик.
   ───────────────────────────────────────────────────────────────────────── */

import { db } from "../shared/db";
import { sendAdminNotice } from "../shared/admin-notice";
import type { AdminNotice } from "../shared/notify-format";
import { mskDay, spentTodayUsd } from "./ai-usage";

const STREAM = "ai-budget";
export const DEFAULT_AI_BUDGET_USD = 2;
const MAX_AI_BUDGET_USD = 50;

export interface AiBudgetState {
  budgetUsd: number;
  /** Баланс Anthropic пуст с этого момента (ISO); `null` — всё в порядке. */
  outAt: string | null;
  /** Anthropic не принимает ключ (401) с этого момента (ISO); `null` — ключ рабочий. */
  keyBadAt: string | null;
  /** Какие пороги дня уже объявлены: «2026-12-13:75». */
  alerted: string[];
}

let cache: { at: number; state: AiBudgetState } | null = null;

function parseState(meta: unknown): AiBudgetState {
  const m = (meta ?? {}) as Partial<AiBudgetState>;
  const budget = Number(m.budgetUsd);
  return {
    budgetUsd: Number.isFinite(budget) && budget > 0 ? Math.min(budget, MAX_AI_BUDGET_USD) : DEFAULT_AI_BUDGET_USD,
    outAt: typeof m.outAt === "string" ? m.outAt : null,
    keyBadAt: typeof m.keyBadAt === "string" ? m.keyBadAt : null,
    alerted: Array.isArray(m.alerted) ? m.alerted.filter((a): a is string => typeof a === "string").slice(-20) : [],
  };
}

export async function loadAiBudget(force = false): Promise<AiBudgetState> {
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.state;
  const row = await db.wbSyncCursor.findUnique({ where: { stream: STREAM } }).catch(() => null);
  cache = { at: Date.now(), state: parseState(row?.metadata) };
  return cache.state;
}

async function saveAiBudget(patch: Partial<AiBudgetState>): Promise<AiBudgetState> {
  const cur = await loadAiBudget(true);
  const next: AiBudgetState = { ...cur, ...patch };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const metadata = next as any;
  await db.wbSyncCursor.upsert({ where: { stream: STREAM }, create: { stream: STREAM, metadata }, update: { metadata } });
  cache = { at: Date.now(), state: next };
  return next;
}

/** Об ИИ-поддержке — в «Сделать»: пока он молчит, вопросы клиентов ложатся на менеджеров. */
const alert = (marker: AdminNotice["marker"], title: string, lines: string[]) =>
  sendAdminNotice({ marker, zone: "ПОДДЕРЖКА", title, lines }, { topic: "action", loud: true });

const usd = (n: number) => `$${n.toFixed(2)}`;

/**
 * Порог лимита, о котором пора сказать: 75 % — предупреждение, 100 % — стоп.
 * Чистая функция (тест `ai-budget`): одно сообщение на порог в сутки.
 */
export function budgetLevel(spent: number, budget: number): 0 | 75 | 100 {
  if (budget <= 0) return 100;
  if (spent >= budget) return 100;
  if (spent >= budget * 0.75) return 75;
  return 0;
}

/**
 * Можно ли сейчас звать модель. `false` — дневной лимит исчерпан: вызывающий
 * ведёт себя как при пустом балансе (передаёт человеку, пропускает разбор).
 */
export async function aiCanSpend(): Promise<boolean> {
  const state = await loadAiBudget();
  const spent = await spentTodayUsd().catch(() => 0);
  const level = budgetLevel(spent, state.budgetUsd);
  if (level === 0) return true;
  const mark = `${mskDay()}:${level}`;
  if (!state.alerted.includes(mark)) {
    await saveAiBudget({ alerted: [...state.alerted, mark] }).catch(() => undefined);
    void (level === 100
      ? alert("urgent", `лимит ИИ на сегодня исчерпан: ${usd(spent)} из ${usd(state.budgetUsd)}`, [
          `До полуночи МСК вопросы своими словами бот передаёт менеджерам. Поднять лимит: <code>/ai_budget ${Math.ceil(state.budgetUsd * 2)}</code>`,
        ])
      : alert("action", `ИИ за сегодня потратил ${usd(spent)} из ${usd(state.budgetUsd)}`, [
          "Дойдёт до лимита — до полуночи МСК вопросы уйдут менеджерам. Лимит: /ai_budget",
        ]));
  }
  return level !== 100;
}

/** Ошибка «на счёте Anthropic нет денег» (400 `credit balance is too low`). */
export function isCreditError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /credit balance|billing|insufficient/i.test(msg);
}

/** Ключ API не принят: 401 `invalid x-api-key` / `authentication_error`, 403 `permission_error`. */
export function isKeyError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return /invalid x-api-key|authentication_error|permission_error|^40[13]\b/i.test(msg);
}

/** Ключ отключён: запомнить и сказать один раз (повтор — не чаще раза в сутки). */
export async function noteKeyError(): Promise<void> {
  const state = await loadAiBudget(true).catch(() => null);
  if (!state) return;
  const reminder = state.keyBadAt && Date.now() - Date.parse(state.keyBadAt) > 24 * 3600_000 && !state.alerted.includes(`${mskDay()}:key`);
  if (state.keyBadAt && !reminder) return;
  await saveAiBudget({ keyBadAt: state.keyBadAt ?? new Date().toISOString(), alerted: [...state.alerted, `${mskDay()}:key`] }).catch(() => undefined);
  await alert("urgent", "ИИ-поддержка встала: Anthropic не принимает ключ API (401)", [
    "Ключ отключили или удалили в консоли. Пока так, вопросы своими словами бот передаёт менеджерам",
    "Что сделать: console.anthropic.com → API Keys → новый ключ → Coolify, TG_bot_AMS, переменная <code>ANTHROPIC_API_KEY</code> → передеплой бота",
  ]);
}

/** Любая ошибка вызова модели: пустой баланс или отключённый ключ — одно сообщение админам. */
export function noteAiError(error: unknown): void {
  if (isCreditError(error)) void noteCreditError();
  else if (isKeyError(error)) void noteKeyError();
}

/** Пустой баланс: запомнить и сказать один раз (повтор — не чаще раза в сутки). */
export async function noteCreditError(): Promise<void> {
  const state = await loadAiBudget(true).catch(() => null);
  if (!state) return;
  const reminder = state.outAt && Date.now() - Date.parse(state.outAt) > 24 * 3600_000 && !state.alerted.includes(`${mskDay()}:out`);
  if (state.outAt && !reminder) return;
  await saveAiBudget({ outAt: state.outAt ?? new Date().toISOString(), alerted: [...state.alerted, `${mskDay()}:out`] }).catch(() => undefined);
  await alert("urgent", "ИИ-поддержка встала: на счёте Anthropic нет денег", [
    "Пока так, вопросы своими словами бот сразу передаёт менеджерам. Пополнить: console.anthropic.com → Billing",
    "Баланс проверяю раз в 20 минут — как только пополните, напишу сюда сам",
  ]);
}

/** Удачный вызов модели: если баланс был пуст или ключ не работал — объявить, что ИИ снова отвечает. */
export async function noteAiOk(): Promise<void> {
  const state = await loadAiBudget().catch(() => null);
  if (!state?.outAt && !state?.keyBadAt) return;
  const what = state.outAt
    ? `баланс Anthropic пополнен (стоял пустым с ${state.outAt.slice(0, 10)})`
    : `ключ API снова принят (не работал с ${(state.keyBadAt ?? "").slice(0, 10)})`;
  await saveAiBudget({ outAt: null, keyBadAt: null }).catch(() => undefined);
  const spent = await spentTodayUsd().catch(() => 0);
  await alert("done", "ИИ-поддержка снова отвечает", [
    `Причина: ${what}`,
    `Лимит в сутки ${usd(state.budgetUsd)}, сегодня потрачено ${usd(spent)}. Поменять: /ai_budget N`,
  ]);
}

export async function setAiBudget(usdPerDay: number): Promise<AiBudgetState> {
  const v = Math.min(Math.max(usdPerDay, 0.1), MAX_AI_BUDGET_USD);
  // Новый лимит — пороги дня объявим заново, если до них ещё дойдёт.
  const day = mskDay();
  const state = await loadAiBudget(true);
  return saveAiBudget({ budgetUsd: Math.round(v * 100) / 100, alerted: state.alerted.filter((a) => !a.startsWith(`${day}:7`) && !a.startsWith(`${day}:1`)) });
}

/**
 * Проба баланса, пока он пуст: раз в 20 минут копеечный вызов (≈ $0.00001).
 * `probe` — сам вызов модели; бросает исключение, если Anthropic отказал.
 */
export function startAiMoneyProbe(probe: () => Promise<void>): void {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return;
  const tick = async () => {
    const state = await loadAiBudget(true).catch(() => null);
    if (!state?.outAt) return;
    try {
      await probe();
      await noteAiOk();
    } catch (error) {
      if (!isCreditError(error)) console.warn("[ai-budget] проба:", error instanceof Error ? error.message.slice(0, 160) : error);
    }
  };
  setTimeout(() => void tick(), 90_000);
  setInterval(() => void tick(), 20 * 60_000);
}
