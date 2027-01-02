/* ─────────────────────────────────────────────────────────────────────────────
   Частые вопросы — один список и одни экраны на TG и ВК (27.12.2026).

   До этого у каждого бота был свой список из девяти ответов, и в ВК он уходил
   одной простынёй. Теперь сверху вопросы того этапа, на котором заказ
   (`smart-faq.ts`), остальные — по кнопке, а под каждым ответом следующий шаг.

   Про геймпасс первым говорим «сделаем за вас по ключу» (владелец, 25.12.2026:
   ключ — первым всегда), ручной путь — вторым.
   ───────────────────────────────────────────────────────────────────────── */

import { expectedGamepassPrice, passPricesFor, passesText } from "../gamepass-plan";
import { HAVE_PASS_LABEL, QUEST, guideUrlFor } from "../gamepass-quest";
import { PENDING_PAGE_BUTTON, PENDING_PAGE_URL } from "../pending-info";
import { REVIEW_BONUS_FAQ } from "../review-eligibility";
import { NO_ROBUX_BUTTON, ROBLOX_TRANSACTIONS_URL, ROBUX_CONFIRM, fmtDateRu } from "../robux-eta";
import { robuxWaitText } from "../robux-wait";
import { stepLines, type ScreenFold } from "../screen-look";
import { CHANGE_NICK_LABEL, GP_HIDDEN_ITEM, STAGE_KEYS, faqContextLines, personalFaqAnswer, priceLabelSuffix, type FaqOrder, type FaqStage } from "../smart-faq";
import { codesFold } from "./pending";
import { FLOW, urlButton, type FlowButton, type FlowPlatform, type FlowScreen } from "./screen";

export interface FaqItem {
  key: string;
  label: string;
  /** Общий ответ. Под конкретный заказ его уточняет `personalFaqAnswer`. */
  answer: string;
  /** Подробности — свёрнуто. */
  folds?: readonly ScreenFold[];
  /** Главная кнопка под ответом. */
  button?: FlowButton;
  /** Показать ссылку «Что такое геймпасс и Pending». */
  about?: boolean;
}

const priceRow = (amount: number): string => `${amount} R$ → <b>${expectedGamepassPrice(amount)} R$</b>`;

export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    key: "how_gp", label: "📖 Как создать геймпасс?", about: true,
    answer: "Проще всего ничего не создавать: пришлите ключ из Roblox, и мы сделаем игру и геймпасс за вас. Это минута с телефона.\n\nХотите сами — откройте <b>📖 Инструкцию</b>, там все шаги с картинками.",
    button: { id: FLOW.keyStart, label: "🔑 Сделайте за меня", tone: "positive" },
  },
  {
    key: "price", label: "💰 Какую цену ставить?",
    answer: [
      "Roblox забирает себе 30%, поэтому цена геймпасса больше, чем заказ:",
      "",
      ...[500, 1000, 1500].map(priceRow),
      `2000 R$ → ${passesText(passPricesFor(2000), (price) => `<b>${price}</b>`)}`,
      "",
      "Цена для вашего заказа — в карточке <b>📊 Мой заказ</b>.",
    ].join("\n"),
  },
  {
    key: "when_buy", label: "⏳ Когда выкупят?",
    answer: "Выкупаем по очереди, ваш заказ никуда не пропадёт. Точное время не обещаем: многое зависит от того, как быстро отвечает Roblox.\n\nКак только выкупим — сразу напишем сюда. От вас ничего не нужно 👌",
  },
  {
    key: "when_rbx", label: "💎 Когда придут робуксы?", about: true,
    answer: `Сразу после выкупа они уже в Roblox, в статусе <b>Pending</b>. ${robuxWaitText("vy")} На баланс их переведёт сам Roblox, от вас ничего не нужно.\n\n` +
      `🔍 Увидеть: <a href="${ROBLOX_TRANSACTIONS_URL}">roblox.com/transactions</a> в браузере → строка <b>Pending Robux</b>.`,
    folds: [codesFold],
  },
  {
    key: "wrong_gp", label: "✏️ Не тот геймпасс или ник",
    answer: `Пока заказ не выкуплен, поменять можно и то и другое. Откройте <b>📊 Мой заказ</b> и нажмите <b>${CHANGE_NICK_LABEL}</b>.`,
    button: { id: FLOW.status, label: "📊 Мой заказ", tone: "primary" },
  },
  { ...GP_HIDDEN_ITEM, answer: personalFaqAnswer(GP_HIDDEN_ITEM.key, null, "none") ?? "", button: { id: QUEST.passid, label: HAVE_PASS_LABEL, tone: "positive" } },
  {
    key: "managed", label: "⚙️ Что такое Managed pricing?",
    answer: [
      "Это настройка Roblox: с ней он сам меняет цену геймпасса. По чужой цене выкупить его не получится, поэтому настройка должна быть выключена.",
      "",
      ...stepLines([
        "Откройте геймпасс в Roblox → <b>Sales</b>",
        "Выключите <b>Managed pricing</b>",
        "Впишите цену ещё раз и нажмите <b>Save Changes</b>",
      ]),
    ].join("\n"),
  },
  { ...REVIEW_BONUS_FAQ, button: { id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" } },
  {
    key: "what_now", label: "🤔 Что мне делать сейчас?",
    answer: "Есть код с карты Wildberries — пришлите его сюда, и начнём.\n\nЗаказ уже оформлен — ничего делать не нужно: выкупим геймпасс и сразу напишем.",
  },
];

const itemOf = (key: string): FaqItem | undefined => FAQ_ITEMS.find((item) => item.key === key);

/** Личная инструкция, а без заказа — общая: там начинают с кода карты. */
const guideButton = (order: FaqOrder | null | undefined): FlowButton =>
  urlButton("📖 Инструкция", order ? guideUrlFor(order.isDirectOrder ? "" : order.wbCode ?? "") : "https://robloxbank.ru/guide?source=wb");
const menuButton: FlowButton = { id: FLOW.menu, label: "👤 Моё меню", tone: "secondary" };
const support = (label: string) => ({ label, reason: "general" });

/** «Что дальше» — по этапу заказа: под любым ответом и под рассказом про Pending. */
export function faqNextButtons(order: FaqOrder | null | undefined, stage: FaqStage): FlowButton[][] {
  switch (stage) {
    case "gp":
      return [
        [{ id: QUEST.nick, label: "🔎 Ввести ник Roblox", tone: "positive" }],
        [{ id: QUEST.passid, label: HAVE_PASS_LABEL, tone: "secondary" }, guideButton(order)],
      ];
    case "queue":
      return [
        [{ id: FLOW.status, label: "📊 Мой заказ", tone: "primary" }],
        ...(order?.isDirectOrder ? [] : [[{ id: FLOW.changeNick, label: CHANGE_NICK_LABEL, tone: "secondary" as const }]]),
      ];
    case "done":
      return [
        [urlButton("🔍 Открыть Transactions", ROBLOX_TRANSACTIONS_URL)],
        [{ id: ROBUX_CONFIRM.command, label: ROBUX_CONFIRM.label, tone: "positive" }],
        [{ id: "rbx_chk", label: NO_ROBUX_BUTTON, tone: "secondary" }],
      ];
    case "none":
      return [[{ id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" }], [guideButton(order)]];
  }
}

/** Ответ на вопрос: сам ответ, его кнопка и следующий шаг по заказу. Нет такого вопроса — `null`. */
export function faqAnswerScreen(key: string, order: FaqOrder | null | undefined, stage: FaqStage): FlowScreen | null {
  const item = itemOf(key);
  if (!item) return null;
  const personal = personalFaqAnswer(key, order, stage);
  const bought = key === "when_rbx" && stage === "done" && order?.completedAt
    ? `\n\n📌 Ваш заказ на ${order.amount} R$ выкуплен ${fmtDateRu(new Date(order.completedAt))}.`
    : "";
  const next = faqNextButtons(order, stage);
  // Кнопка ответа главная: одинаковую из «что дальше» не повторяем, у прочих снимаем цвет.
  const own = item.button;
  const rest = own
    ? next.map((row) => row.filter((b) => b.id !== own.id || b.url).map((b) => (b.url ? b : { ...b, tone: "secondary" as const }))).filter((row) => row.length > 0)
    : next;
  return {
    text: `<b>${item.label}</b>\n\n${personal ?? item.answer}${bought}`,
    ...(item.folds ? { folds: item.folds } : {}),
    rows: [
      ...(own ? [[own]] : []),
      ...rest,
      ...(item.about ? [[urlButton(PENDING_PAGE_BUTTON, PENDING_PAGE_URL)]] : []),
      [{ id: FLOW.faq, label: "⬅️ Все вопросы", tone: "secondary" }, menuButton],
    ],
    support: support("💬 Не помогло — написать нам"),
  };
}

/** Рядов под сообщением ВК — не больше шести: пять вопросов и ряд «ещё / меню». */
const VK_PAGE = 5;

export type FaqPage = "stage" | "all" | "more";

/**
 * Меню вопросов: шапка с заказом и вопросы его этапа. Этапа нет — весь список;
 * в ВК он на двух страницах.
 */
export function faqMenuScreen(order: FaqOrder | null | undefined, stage: FaqStage, platform: FlowPlatform, page: FaqPage = "stage"): FlowScreen {
  const byStage = page === "stage" && stage !== "none";
  const all = platform === "VK" ? (page === "more" ? FAQ_ITEMS.slice(VK_PAGE) : FAQ_ITEMS.slice(0, VK_PAGE)) : FAQ_ITEMS;
  const items = byStage ? STAGE_KEYS[stage].flatMap((key) => itemOf(key) ?? []) : all;
  const about = platform === "TG" || byStage ? [[urlButton(PENDING_PAGE_BUTTON, PENDING_PAGE_URL)]] : [];
  const step = (id: string, label: string): FlowButton => ({ id, label, tone: "secondary" });
  const turn = byStage
    ? [step(FLOW.faqAll, "➕ Другие вопросы")]
    : platform === "TG" ? [] : [page === "more" ? step(FLOW.faqAll, "⬅️ Назад") : step(FLOW.faqMore, "➕ Ещё вопросы")];
  const context = faqContextLines(order, stage);
  return {
    text: ["❓ <b>Частые вопросы</b>", ...(context.length ? ["", ...context] : []), "", "Выберите вопрос — ответим сразу 👇"].join("\n"),
    rows: [
      ...items.map((item): FlowButton[] => [{
        id: FLOW.faqItem(item.key),
        label: item.key === "price" ? `${item.label}${priceLabelSuffix(order, stage)}` : item.label,
        tone: "primary",
      }]),
      ...about,
      [...turn, menuButton],
    ],
    support: support("💬 Нет моего вопроса — написать нам"),
  };
}
