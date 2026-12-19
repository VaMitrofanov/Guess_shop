/* ─────────────────────────────────────────────────────────────────────────────
   Экран сценария — общий язык ботов (волна 2 «один сценарий», 14.12.2026).

   Сценарий клиента пишется один раз в `bots/shared/flows/*`, а TG и ВК только
   рисуют его экраны: TG — HTML и inline-кнопки, ВК — тот же текст без тегов и
   payload-кнопки (лимиты 40 символов / 10 кнопок / 6 рядов держит сам ВК-бот,
   `enforceVkInlineKbLimits`).

   Кнопка несёт id из словаря callback'ов TG (`FLOW` здесь, `QUEST` в
   `gamepass-quest.ts`). ВК исторически называет часть команд иначе
   (`find_gp_start` против `find_gp`), перевод — `vkPayloadFor`, одно место на
   оба бота.

   «Напишите нам» — не кнопка сценария, а `support`: в TG это кнопка `sup:<повод>`
   (тап зовёт менеджера), в ВК — строка со ссылкой, кнопки поддержки там нет.
   ───────────────────────────────────────────────────────────────────────── */

import { QUEST, type QuestScreen } from "../gamepass-quest";

export type FlowPlatform = "TG" | "VK";
export type FlowVia = "tg-bot" | "vk-bot";

export interface FlowButton {
  /** Действие — callback TG (`FLOW`, `QUEST`); для ссылки не нужен. */
  id: string;
  label: string;
  /** Есть `url` — кнопка-ссылка. */
  url?: string;
  /** Подсказка цвета для ВК; TG цвета кнопок не знает. */
  tone?: "primary" | "positive" | "secondary";
}

export interface FlowSupport {
  label: string;
  /** Повод — этап, с которого позвали помощь (`sup:<повод>` в TG). */
  reason: string;
  /** Сам показ — сигнал админам «человек упёрся» (TG `fireHurdleAlert`). */
  hurdle?: boolean;
}

export interface FlowScreen {
  /** Текст с минимальной разметкой: `<b>`, `<code>`, `<a href>`. ВК снимает теги. */
  text: string;
  /** Ряды кнопок: внешний массив — ряды, внутренний — кнопки в ряду. */
  rows?: FlowButton[][];
  support?: FlowSupport;
  /** Под ответом — меню бота (TG: reply-клавиатура, если нет inline-кнопок; ВК — без изменений). */
  menu?: boolean;
}

/**
 * Пузырь «Ищу… / Создаём…»: итог шага встаёт в то же видимое сообщение —
 * иначе он уезжает ниже экрана, и человек жалуется «анимация исчезла, а
 * ответа нет». TG правит пузырь каждый раз, ВК — один раз, дальше новыми
 * сообщениями. Не вышло поправить — новым сообщением ниже.
 */
export interface FlowBubble {
  /** Строка с минимальной разметкой (`<b>`, `<code>`); ВК снимает теги. */
  say(html: string): Promise<void>;
  /** Экран квеста (итог разбора, отказ по ключу) — с кнопками. */
  quest(screen: QuestScreen): Promise<void>;
}

/** Кнопки сценария — те же callback'и, что TG понимает с давних пор. */
export const FLOW = {
  status: "refresh_status",
  startDirect: "start_direct",
  menu: "menu",
  findGp: QUEST.nick,
  findGpRetry: QUEST.recheck,
  sendGpLink: QUEST.passid,
  questFork: QUEST.fork,
  keyRecheck: QUEST.keyStored,
  gpPick: (passId: string): string => `gp_pick:${passId}`,
} as const;

/** Ссылка-кнопка «📖 Инструкция». */
export const urlButton = (label: string, url: string): FlowButton => ({ id: "url", label, url });

/** ВК: строка поддержки вместо кнопки `sup:`. */
export const VK_SUPPORT_LINE = "💬 Напишите сюда — ответим здесь. Или в Telegram: https://t.me/RobloxBank_PA";

/** Команды ВК, которые называются не так, как callback'и TG. */
const VK_COMMANDS: Record<string, string> = {
  [QUEST.nick]: "find_gp_start",
  [QUEST.recheck]: "find_gp_recheck",
  [FLOW.status]: "status",
};

/** Payload кнопки ВК для id сценария. */
export function vkPayloadFor(id: string): { command: string; passId?: string } {
  const pick = /^gp_pick:(\d{3,15})$/.exec(id);
  if (pick) return { command: "gp_pick", passId: pick[1] };
  return { command: VK_COMMANDS[id] ?? id };
}

/** Текст экрана для ВК: без тегов, ссылка — «текст адрес», сущности раскрыты. */
export function flowPlainText(html: string): string {
  return html
    .replace(/<a href="([^"]+)">([^<]*)<\/a>/g, (_m, href: string, label: string) => (label && label !== href ? `${label} ${href}` : href))
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&amp;/g, "&");
}

/** Весь текст экрана для ВК — со строкой поддержки, если она есть. */
export function vkScreenText(screen: FlowScreen): string {
  const text = flowPlainText(screen.text);
  return screen.support ? `${text}\n\n${VK_SUPPORT_LINE}` : text;
}
