/* ─────────────────────────────────────────────────────────────────────────────
   🔗 Как сделан ключ: по нашей ссылке или вручную (25.12.2026, владелец:
   «добавь в увед по аналогии с ключом — сделал ли он его по ссылке»).

   Roblox способа не сообщает: у ключа со ссылки (`KEY_FORM_URL`) и у ключа,
   правильно сделанного руками, ответ introspect одинаков — сверено на 16 ключах
   25.12.2026. Поэтому судим по тому, что видим сами:

     • прав не ровно два наших → вручную: форма ставит их сама и лишних не даёт;
     • права наши, но последними человек открывал шаги руками → вручную;
     • права наши, шагов руками не открывал → по ссылке.

   Решаем один раз, когда ключ пришёл впервые (`RobloxApiKey.origin`): права
   потом правят, и ключ, сделанный руками, выглядел бы «по ссылке». Ключи до
   выхода ссылки не подписываем — выбора у людей не было.

   Чистый модуль: базу читает `roblox-api-key-store.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import { factsFromList, keyComplete, KEY_SCOPES } from "./key-scopes";

export type KeyOrigin = "link" | "manual";

/** Ссылка с готовыми правами в проде (TG раньше остальных, 17:37 МСК). */
export const KEY_LINK_SINCE = new Date("2026-12-25T14:37:00Z");

/** Шаги ключа на сайте — событие заказа `KEY_STEP_VIEWED` (`/api/wb-code/opened`). */
export const KEY_STEP_VIEWED_EVENT = "KEY_STEP_VIEWED";
/** Нажал кнопку формы или скопировал ссылку на неё. */
export const KEY_FORM_STAGE = "key-form";
const MANUAL_STAGE = /^key-[1-5]$/;

/** Последним из «открыл форму» и «листал шаги руками» было второе. `stages` — свежие первыми. */
export function manualStepsLast(stages: readonly string[]): boolean {
  const last = stages.find((stage) => stage === KEY_FORM_STAGE || MANUAL_STAGE.test(stage));
  return last !== undefined && last !== KEY_FORM_STAGE;
}

export function keyOriginOf(input: {
  /** Права по introspect; `null` — Roblox не ответил, судить не по чему. */
  scopes: readonly string[] | null | undefined;
  /** Когда ключ пришёл к нам впервые. */
  createdAt: Date;
  /** Шаги ключа, которые человек открывал на сайте, свежие первыми. */
  stages?: readonly string[];
}): KeyOrigin | null {
  if (input.createdAt < KEY_LINK_SINCE || !input.scopes) return null;
  const onlyOurs = keyComplete(factsFromList(input.scopes)) && input.scopes.length === KEY_SCOPES.length;
  return onlyOurs && !manualStepsLast(input.stages ?? []) ? "link" : "manual";
}

/** Способ сохранённого ключа: записанный, а у пришедших до этого поля — по правам. */
export function storedKeyOrigin(key: {
  origin?: string | null;
  scopes: readonly string[];
  introspectedAt: Date | null;
  createdAt: Date;
}): KeyOrigin | null {
  if (key.origin === "link" || key.origin === "manual") return key.origin;
  return keyOriginOf({ scopes: key.introspectedAt ? key.scopes : null, createdAt: key.createdAt });
}

/** «по ссылке» / «вручную»; `null` — не знаем и не пишем. */
export const keyOriginWords = (origin: KeyOrigin | null | undefined): string | null =>
  origin === "link" ? "по ссылке" : origin === "manual" ? "вручную" : null;

/** Строки `/key_stats`: сколько ключей пришло каждым способом и по скольким сделан геймпасс. */
export function keyOriginStats(rows: ReadonlyArray<{ origin: string | null; createdPasses: number }>): string[] {
  return ([["link", "🔗 По ссылке"], ["manual", "✍️ Вручную"]] as const).flatMap(([origin, label]) => {
    const keys = rows.filter((row) => row.origin === origin);
    if (keys.length === 0) return [];
    return [`${label}: ${keys.length}, геймпасс создан — ${keys.filter((row) => row.createdPasses > 0).length}`];
  });
}
