/**
 * Путь клиента на сайте (13.12.2026, холст пути клиента — этапы 3 и 10):
 * чистые правила для билета на странице кода и кольца Pending в ЛК. Без JSX —
 * их проверяют тесты (`client-path-site.test.ts`).
 */

/** Пять долек — те же шаги, что в TWA и в боте. */
export const JOURNEY_STEPS = ["Код", "Аккаунт", "Пасс", "Выкуп", "Робуксы"] as const;
export type JourneyStepState = "done" | "current" | "todo";

/** Код пройден; аккаунт — текущий, после «Да, это он» — пройден, текущий — пасс. */
export function journeySteps(accountDone: boolean): JourneyStepState[] {
  return ["done", accountDone ? "done" : "current", accountDone ? "current" : "todo", "todo", "todo"];
}

/** Кольцо Pending показываем месяц после выкупа (срок клиенту не называем). */
export const PENDING_CARD_DAYS = 30;

/** Полных дней с выкупа (0 — сегодня). */
export function daysSince(at: Date, now: number = Date.now()): number {
  return Math.max(0, Math.floor((now - at.getTime()) / 86_400_000));
}

/** Последний заказ, выкупленный за `PENDING_CARD_DAYS` дней, — для кольца Pending. */
export function latestPendingOrder<T extends { status: string; completedAt: Date | null }>(orders: readonly T[], now: number = Date.now()): T | null {
  return orders.find((o) => o.status === "COMPLETED" && o.completedAt && now - o.completedAt.getTime() < PENDING_CARD_DAYS * 86_400_000) ?? null;
}
