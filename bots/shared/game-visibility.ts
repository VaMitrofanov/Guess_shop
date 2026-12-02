/* ─────────────────────────────────────────────────────────────────────────────
   «Игра покупателя скрыта?» (29.11.2026).

   RBXRUBY выкупает пасс только в ОТКРЫТОЙ игре: по скрытой Roblox отдаёт
   заглушку «[TITLE UNAVAILABLE]», и ни мы, ни площадка не видим пасс на плейсе.
   Владелец: «открытая игра ускоряет выкуп — объяснять покупателю, как открыть,
   без сроков; на жалобы „долго“ — сначала ВСЕГДА проверить, правда ли скрыта».

   Признак: пасс находится поиском по нику (публичные игры владельца) → игра
   открыта. Не находится, а игры у ника скрыты/их нет в выдаче → скрыта.
   Roblox не ответил → unknown (тогда покупателю ничего не говорим).
   ───────────────────────────────────────────────────────────────────────── */

import { searchGamepassesByNick } from "./gamepass-search";

export type GameVisibility = "public" | "hidden" | "unknown";

export async function passGameVisibility(nick: string | null | undefined, gamepassId: string | null | undefined, amount = 500): Promise<GameVisibility> {
  if (!nick || !gamepassId) return "unknown";
  try {
    const price = Math.ceil(amount / 0.7);
    const r = await searchGamepassesByNick(nick, price);
    if (r.status === "user_not_found") return "unknown";
    if (r.status === "ok" && r.all.some((g) => String(g.gamepassId) === String(gamepassId))) return "public";
    // Пасс есть у Roblox, но в публичных играх владельца его нет — игра скрыта.
    return "hidden";
  } catch {
    return "unknown";
  }
}

/**
 * Как открыть игру — коротко, по шагам, без сроков. Одна версия текста на бота,
 * ИИ-воркера и сайт (сайт — со скринами в инструкции).
 */
export const OPEN_GAME_STEPS = [
  "Откройте create.roblox.com → «Creations» и нажмите на свою игру.",
  "Слева «Configure» (или «Настройки») → «Basic Info» → в поле «Privacy» / «Доступ» выберите «Public» → «Save».",
  "Если Roblox попросит пройти короткую анкету про игру (Questionnaire) — ответьте «нет» на все вопросы и сохраните.",
] as const;

export const OPEN_GAME_WHY = "Если игра с геймпассом открыта (Public), выкуп проходит быстрее — автоматически.";

export function openGameMessage(): string {
  return [
    "Подсказка: ваша игра в Roblox сейчас закрыта. " + OPEN_GAME_WHY,
    "",
    "Как открыть:",
    ...OPEN_GAME_STEPS.map((s, i) => `${i + 1}. ${s}`),
    "",
    "Геймпасс и цену трогать не нужно. Как откроете — напишите «открыл», проверим.",
  ].join("\n");
}
