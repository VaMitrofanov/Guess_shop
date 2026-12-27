/* ─────────────────────────────────────────────────────────────────────────────
   Напоминания клиенту — одни на TG и ВК (27.12.2026; раньше у ВК была своя копия
   без кнопок). Геймпасс: первое повторяет начало заказа, дальше предлагаем
   сделать его за человека — инструкцию он к этому времени уже видел. Бонус за
   отзыв: сколько, до какого дня и куда добавится.
   ───────────────────────────────────────────────────────────────────────── */

import { QUEST, guideUrlFor } from "../gamepass-quest";
import { orderStartScreen } from "./order-start";
import { FLOW, urlButton, type FlowScreen } from "./screen";
import { nf } from "../screen-look";


const LATER: Record<2 | 3 | 4, { title: string; lead: (order: string) => string }> = {
  2: {
    title: "🙌 <b>Геймпасс сделаем за вас</b>",
    lead: (order) => `${order} ждёт только его. Нажмите «🔑 Сделайте за меня» — хватит телефона, а дальше всё на нас.`,
  },
  3: {
    title: "💬 <b>Застряли? Поможем</b>",
    lead: (order) => `${order} ждёт только геймпасс. Напишите, на чём остановились, — подскажем следующий шаг. Или сделаем его за вас.`,
  },
  4: {
    title: "⏳ <b>Ваши робуксы всё ещё за вами</b>",
    lead: (order) => `${order} открыт и не сгорает. Напишите сюда «помогите» — проведём по шагам. Или сделаем геймпасс за вас.`,
  },
};

/** «Заказ ждёт геймпасс». `hint` — чем помочь именно этому человеку (`reminderHelp`). */
export function gamepassReminderScreen(o: {
  /** Какое по счёту: 1 — через 3 часа, 4 — через неделю (`AWAITING_SCHEDULE`). */
  level: number;
  code: string;
  amount: number;
  nick?: string | null;
  hint?: string | null;
}): FlowScreen {
  const order = `Заказ на <b>${nf(o.amount)} R$</b>`;
  if (o.level <= 1 && !o.hint) return orderStartScreen({ reason: "back", code: o.code, amount: o.amount, nick: o.nick });
  const step = LATER[Math.min(4, Math.max(2, o.level)) as 2 | 3 | 4];
  return {
    text: o.hint
      ? `👋 <b>Ваш заказ на ${nf(o.amount)} R$ ждёт вас</b>\n\n${o.hint}`
      : `${step.title}\n\n${step.lead(order)}`,
    rows: [
      [{ id: FLOW.keyStart, label: "🔑 Сделайте за меня", tone: "positive" }],
      [{ id: QUEST.nick, label: "🔎 Ввести ник", tone: "secondary" }, urlButton("📖 Инструкция", guideUrlFor(o.code))],
    ],
    ...(o.level >= 3 ? { support: { label: "💬 Нужна помощь?", reason: "no_pass_yet" } } : {}),
  };
}

const buyRow: FlowScreen["rows"] = [[{ id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" }]];

function daysLeftText(n: number): string {
  const tens = n % 100;
  const ones = n % 10;
  const word = tens > 10 && tens < 20 ? "дней" : ones === 1 ? "день" : ones >= 2 && ones <= 4 ? "дня" : "дней";
  return `${n} ${word}`;
}

/** Бонус за отзыв ещё действует. `last` — последнее напоминание перед сгоранием. */
export const bonusReminderScreen = (o: { amount: number; daysLeft: number; until: string; last: boolean }): FlowScreen => ({
  text: [
    o.last ? `⏰ <b>Бонус ${o.amount} R$ скоро сгорит</b>` : `🎁 <b>У вас есть бонус ${o.amount} R$</b>`,
    "",
    `Это спасибо за ваш отзыв. Он действует до <b>${o.until}</b> — ещё ${daysLeftText(o.daysLeft)}.`,
    "",
    "Добавим его к следующей прямой покупке — здесь или на robloxbank.ru. К картам Wildberries он не применяется.",
  ].join("\n"),
  rows: buyRow,
});

export const bonusExpiredScreen = (o: { amount: number; days: number }): FlowScreen => ({
  text: `⌛ <b>Бонус ${o.amount} R$ за отзыв закончился</b>\n\nОн действовал ${daysLeftText(o.days)}. Робуксы напрямую можно купить в любое время.`,
  rows: buyRow,
});
