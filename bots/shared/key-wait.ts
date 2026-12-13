/* ─────────────────────────────────────────────────────────────────────────────
   ⏳ Чего бот ждёт на шаге ключа — и что отвечать на «не то» (13.12.2026,
   скрин владельца по заказу RPYW7XB).

   Было: отказ «Выбрана не та строка universe» ставил ожидание ссылки на игру
   (`needsGameLink` — ключ держится, чтобы ссылку можно было прислать вместо
   правки), хотя просил совсем другое: добавить строку universe тому же ключу.
   Клиентка делала новый ключ, прислала фото ошибки Roblox — и получила «Жду
   ссылку на вашу игру…». Так же бот отвечал на любое «спасибо» или вопрос — по
   кругу, без человека (6 ключей за 44 минуты).

   Стало:
   • бот помнит, о чём просил последним отказом (`KeyAsk`), и повторяет ровно
     это — ссылку на игру просит, только если сам о ней просил;
   • второй промах подряд — менеджер (`createMissCounter`, как давно в ВК);
   • фото без подписи на шаге, где бот ждёт текст, — не ввод: его смотрит ИИ
     поддержки (видит картинку и знает, о чём просили), не вышло — менеджер;
   • вопрос своими словами на шаге ключа — тоже ИИ, а не «это не похоже на ключ».

   Один модуль на TG и ВК: тексты и решения здесь, боты только рисуют.
   ───────────────────────────────────────────────────────────────────────── */

import { GAME_LINK_HOWTO } from "./gamepass-create-messages";

/** О чём бот попросил последним отказом по ключу. */
export type KeyAsk = "universe" | "gamepass" | "game_link" | "key";

/**
 * Главная просьба вердикта (`keyCreateVerdict`). Ссылка на игру у «не видим
 * игру» и «не та строка» — запасной путь, а не просьба: главное там — право
 * universe тому же ключу.
 */
export function keyAskOf(verdict: { placeHelp?: string | null; fixScope?: string | null; needsGameLink?: boolean | null }): KeyAsk {
  if (verdict.placeHelp) return "universe";
  if (verdict.fixScope) return "gamepass";
  if (verdict.needsGameLink) return "game_link";
  return "key";
}

/** Повтор просьбы на сообщение «не то» (HTML: `<b>`; ВК снимает теги). */
export function keyWaitRepromptText(ask: KeyAsk): string {
  switch (ask) {
    case "universe":
      return "⏳ Жду ключ с правом <b>universe → write</b>. Добавьте эту строку тому же ключу (шаги — в сообщении выше) или пришлите сюда новый ключ.";
    case "gamepass":
      return "⏳ Жду ключ с правом <b>game-pass → write</b>. Добавьте эту строку тому же ключу (шаги — в сообщении выше) или пришлите сюда новый ключ.";
    case "game_link":
      return `Жду ссылку на вашу игру: ${GAME_LINK_HOWTO}\n\nИли пришлите новый ключ.`;
    case "key":
    default:
      return "Это не похоже на ключ. Ключ — одна длинная строка без пробелов; скопируйте её целиком кнопкой <b>Copy Key To Clipboard</b>.";
  }
}

/** Кнопка «🔄 Поправил — проверить» к повтору — только там, где ключ сохранён и просили право. */
export function keyWaitOffersStoredRetry(ask: KeyAsk, saved: boolean): boolean {
  return saved && (ask === "universe" || ask === "gamepass");
}

const ASK_WORDS: Record<KeyAsk, string> = {
  universe: "чтобы клиент добавил тому же ключу строку universe → write (или прислал новый ключ)",
  gamepass: "чтобы клиент добавил тому же ключу строку game-pass → write (или прислал новый ключ)",
  game_link: "ссылку на игру клиента (или новый ключ)",
  key: "сам ключ — одну длинную строку из Roblox",
};

/** Подпись фото без текста — так его видит ИИ и журнал поддержки. */
export const STEP_SCREENSHOT_TEXT = "[скриншот без подписи]";

/**
 * Где человек — одной фразой для ИИ поддержки («ГДЕ ЧЕЛОВЕК В БОТЕ»). С ней
 * модель отвечает про текущий шаг, а не пересказывает инструкцию с начала.
 */
export function keyStepForAi(last: { ask: KeyAsk; title?: string | null } | null, opts: { screenshot?: boolean } = {}): string {
  const said = last?.title ? `; последний ответ бота — «${last.title}»` : "";
  const ask = ASK_WORDS[last?.ask ?? "key"];
  const shot = opts.screenshot
    ? ". Прислал скриншот без подписи: посмотри, что на нём (экран Roblox, ошибка), и скажи, что нажать дальше"
    : "";
  return `делает ключ Roblox для заказа — бот ждёт ${ask}${said}${shot}`;
}

/** Шаги, где бот ждёт текст: фото там — показать, что не выходит, а не ввод. */
export type TextStep = "key" | "pass_link" | "nick";

const STEP_WORDS: Record<TextStep, string> = {
  key: "",
  pass_link: "ждёт ссылку на геймпасс или его ID",
  nick: "ждёт ник Roblox",
};

/** То же для шагов ника и ссылки на пасс. */
export function textStepForAi(step: Exclude<TextStep, "key">, opts: { screenshot?: boolean } = {}): string {
  const shot = opts.screenshot
    ? ". Прислал скриншот без подписи: посмотри, что на нём, и скажи, что прислать текстом"
    : "";
  return `бот ${STEP_WORDS[step]}${shot}`;
}

type Clock = () => number;
const DAY_MS = 24 * 3_600_000;

export interface KeyAskMemo { ask: KeyAsk; title: string; saved: boolean; at: number }

/**
 * Последняя просьба по ключу на человека. Память процесса и сутки: после
 * рестарта бот просто вернётся к «пришлите ключ», а ключ уже отложен в базе
 * (`parked-key.ts`).
 */
export function createKeyAskStore(ttlMs = DAY_MS, now: Clock = Date.now) {
  const asks = new Map<string, KeyAskMemo>();
  return {
    remember(userId: string | number, verdict: { title: string; placeHelp?: string | null; fixScope?: string | null; needsGameLink?: boolean | null; saved?: boolean | null }): void {
      asks.set(String(userId), { ask: keyAskOf(verdict), title: verdict.title, saved: Boolean(verdict.saved), at: now() });
    },
    get(userId: string | number): KeyAskMemo | null {
      const hit = asks.get(String(userId));
      if (!hit) return null;
      if (now() - hit.at > ttlMs) {
        asks.delete(String(userId));
        return null;
      }
      return hit;
    },
    forget(userId: string | number): void {
      asks.delete(String(userId));
    },
  };
}

/** Сколько промахов подряд терпим на шаге ключа, прежде чем звать менеджера. */
export const KEY_WAIT_MAX_MISSES = 2;

/** Промахи подряд (не ключ, не ссылка) на человека; удачный ввод обнуляет. */
export function createMissCounter() {
  const misses = new Map<string, number>();
  return {
    /** Промахов подряд, включая этот. */
    note(userId: string | number): number {
      const next = (misses.get(String(userId)) ?? 0) + 1;
      misses.set(String(userId), next);
      return next;
    },
    reset(userId: string | number): void {
      misses.delete(String(userId));
    },
  };
}
