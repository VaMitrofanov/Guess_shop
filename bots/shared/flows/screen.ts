/* ─────────────────────────────────────────────────────────────────────────────
   Экран сценария — общий язык ботов (волна 2 «один сценарий», 14.12.2026).

   Сценарий клиента пишется один раз в `bots/shared/flows/*`, а TG и ВК только
   рисуют его экраны: TG — HTML и inline-кнопки, ВК — тот же текст без тегов и
   payload-кнопки (лимиты 40 символов / 10 кнопок / 6 рядов держит сам ВК-бот,
   `enforceVkInlineKbLimits`). Картинка, свёрнутые подробности и цвет главной
   кнопки — общие с квестом (`screen-look.ts`).

   Кнопка несёт id из словаря callback'ов TG (`FLOW` здесь, `QUEST` в
   `gamepass-quest.ts`). ВК исторически называет часть команд иначе
   (`find_gp_start` против `find_gp`), перевод — `vkPayloadFor`, одно место на
   оба бота.

   «Напишите нам» — не кнопка сценария, а `support`: в TG это кнопка `sup:<повод>`
   (тап зовёт менеджера), в ВК — строка со ссылкой, кнопки поддержки там нет.
   ───────────────────────────────────────────────────────────────────────── */

import { QUEST, type QuestScreen } from "../gamepass-quest";
import { screenPlain, type ScreenLook, type ScreenTone } from "../screen-look";

export type FlowPlatform = "TG" | "VK";
export type FlowVia = "tg-bot" | "vk-bot";

export interface FlowButton {
  /** Действие — callback TG (`FLOW`, `QUEST`); для ссылки не нужен. */
  id: string;
  label: string;
  /** Есть `url` — кнопка-ссылка. */
  url?: string;
  /** «Скопировать» — только в Telegram: в ВК таких кнопок нет, и она там не рисуется. */
  copy?: string;
  /** Цвет: главная кнопка экрана — `positive`, запасные — `secondary`. */
  tone?: ScreenTone;
}

export interface FlowSupport {
  label: string;
  /** Повод — этап, с которого позвали помощь (`sup:<повод>` в TG). */
  reason: string;
  /** Сам показ — сигнал админам «человек упёрся» (TG `fireHurdleAlert`). */
  hurdle?: boolean;
}

export interface FlowScreen extends ScreenLook {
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
  orders: "orders_list",
  startDirect: "start_direct",
  /** Прямой заказ — те же callback'и, что в `CB` (`admin.ts`). */
  startDirectAnyway: "start_direct_any",
  directPack: (amount: number): string => `dp:${amount}`,
  directCatalog: "dp:all",
  directCompact: "dp:back",
  directCustom: "dp:custom",
  directBonus: "confirm_direct",
  directNoBonus: "confirm_direct_nb",
  directNickOk: "dir_nick_ok",
  directNickNew: "dir_nick_new",
  directSubmit: "dir_submit",
  directBack: "dir_back",
  directCancel: "dir_cancel",
  directPaySite: (intentId: string): string => `dps:${intentId}`,
  directPayCard: (intentId: string): string => `dpb:${intentId}`,
  directPayTransfer: (intentId: string): string => `dpm:${intentId}`,
  directCancelIntent: (intentId: string): string => `uci:${intentId}`,
  menu: "menu",
  findGp: QUEST.nick,
  findGpRetry: QUEST.recheck,
  sendGpLink: QUEST.passid,
  questFork: QUEST.fork,
  keyRecheck: QUEST.keyStored,
  gpPick: (passId: string): string => `gp_pick:${passId}`,
  /** Поменять ник или геймпасс в заказе, который ещё не выкуплен. */
  changeNick: "change_nick",
  /** Шаги ключа без заказа — то же, что `?start=key` и слово «ключ». */
  keyStart: "key_start",
  /** Частые вопросы: по этапу заказа, весь список, вторая страница (ВК), один ответ. */
  faq: "faq",
  faqAll: "faq_all",
  faqMore: "faq_more",
  faqItem: (key: string): string => `fq:${key}`,
  /** После выкупа: «робуксов нет», «не нахожу строку», ответы «там столько» и «там меньше». */
  robuxCheck: "rbx_chk",
  robuxWhere: "rbx_where",
  robuxEnough: "rbx_pend",
  robuxLow: "rbx_low",
  /** Витрина кодов Roblox — то же, что `CODES_CB.open`. */
  codes: "codes",
  /** Открыть один из нескольких заказов. */
  orderPick: (code: string): string => `ord:${code}`,
  /** Заказ вернули — начать заново: ник, ключ или другой пасс. */
  resubmit: (code: string, amount: number): string => `user_resubmit:${code}:${amount}`,
} as const;

/** Ссылка-кнопка «📖 Инструкция». */
export const urlButton = (label: string, url: string): FlowButton => ({ id: "url", label, url });

/** ВК: строка поддержки вместо кнопки `sup:`. В Telegram не отправляем: ИИ и менеджер отвечают в этом же диалоге. */
export const VK_SUPPORT_LINE = "💬 Вопрос? Напишите прямо сюда — здесь и ответим.";

/** Команды ВК, которые называются не так, как callback'и TG. */
const VK_COMMANDS: Record<string, string> = {
  [QUEST.nick]: "find_gp_start",
  [QUEST.recheck]: "find_gp_recheck",
  [FLOW.status]: "status",
  [FLOW.directCatalog]: "direct_catalog",
  [FLOW.directCustom]: "direct_custom",
  [FLOW.directBonus]: "direct_confirm",
  [FLOW.directNoBonus]: "direct_confirm_nb",
  [FLOW.directNickOk]: "direct_nick_ok",
  [FLOW.directNickNew]: "direct_nick_new",
  [FLOW.directSubmit]: "direct_submit",
  [FLOW.directBack]: "direct_back",
  [FLOW.directCancel]: "direct_cancel",
};
const VK_PAY_METHODS: Record<string, string> = { dps: "SITE", dpb: "BOT_ACQUIRING", dpm: "MANUAL_TRANSFER" };

export interface VkPayload {
  command: string;
  passId?: string;
  code?: string;
  key?: string;
  amount?: number;
  method?: string;
  intentId?: string;
}

/** Payload кнопки ВК для id сценария. */
export function vkPayloadFor(id: string): VkPayload {
  const pay = /^(dps|dpb|dpm):(.+)$/.exec(id);
  if (pay) return { command: "direct_pay", method: VK_PAY_METHODS[pay[1]], intentId: pay[2] };
  if (id.startsWith("uci:")) return { command: "direct_cancel_intent", intentId: id.slice(4) };
  const pack = /^dp:(\d+)$/.exec(id);
  if (pack) return { command: "direct_pack", amount: Number(pack[1]) };
  const pick = /^gp_pick:(\d{3,15})$/.exec(id);
  if (pick) return { command: "gp_pick", passId: pick[1] };
  const resubmit = /^user_resubmit:([^:]+):\d+$/.exec(id);
  if (resubmit) return { command: "resubmit", code: resubmit[1] };
  if (id.startsWith("fq:")) return { command: "faq_item", key: id.slice(3) };
  if (id.startsWith("ord:")) return { command: "order_pick", code: id.slice(4) };
  return { command: VK_COMMANDS[id] ?? id };
}

/** Кнопки экрана для ВК: без «скопировать», пустых рядов не остаётся. */
export const vkRows = (screen: FlowScreen): FlowButton[][] =>
  (screen.rows ?? []).map((row) => row.filter((button) => !button.copy)).filter((row) => row.length > 0);

/** Весь текст экрана для ВК — со строкой поддержки, если она есть. */
export function vkScreenText(screen: FlowScreen): string {
  const text = screenPlain(screen);
  return screen.support ? `${text}\n\n${VK_SUPPORT_LINE}` : text;
}
