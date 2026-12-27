/* ─────────────────────────────────────────────────────────────────────────────
   Начало заказа — экраны до геймпасса, одни на TG и ВК (27.12.2026).

   «Код активирован» было написано в ботах одиннадцать раз и по-разному: где-то
   первой стояла инструкция, где-то ник, а где-то обе вместе с ценой и ссылкой.
   Теперь экран один, меняется только заголовок — зачем человек сейчас здесь.
   Дальше всегда одно действие: прислать ник. По нику бот сам видит, что на
   аккаунте уже есть, и предлагает ключ; инструкция — второй кнопкой.

   Ник, присланный обычным сообщением, оба бота принимают и без кнопки.
   ───────────────────────────────────────────────────────────────────────── */

import { escapeHtml } from "../notify";
import { HAVE_PASS_LABEL, QUEST, guideUrlFor, type QuestScreen } from "../gamepass-quest";
import { isWbCardCode } from "../order-code";
import type { ScreenFold } from "../screen-look";
import { FLOW, urlButton, type FlowButton, type FlowScreen } from "./screen";
import { nf } from "../screen-look";

const guideButton = (code: string): FlowButton => urlButton("📖 Инструкция", guideUrlFor(code));
/** Геймпасс уже есть — прислать его номер или ссылку. */
const havePassButton: FlowButton = { id: FLOW.sendGpLink, label: HAVE_PASS_LABEL, tone: "secondary" };

/** Ник, который уже знаем: из этого заказа, иначе из прошлых. Тот же порядок, что у кнопки «Да, на …» (`QUEST.recheck`). */
export const knownNickOf = (
  order: { probableNick?: string | null; robloxUsername?: string | null } | null | undefined,
  user: { robloxUsername?: string | null } | null | undefined,
): string | null => order?.probableNick ?? order?.robloxUsername ?? user?.robloxUsername ?? null;

/** «Рады видеть вас снова, Лиза!» — тем, кто уже покупал; новичку хватает заголовка. */
export function startHello(status: { isReturning: boolean; orderCount: number }, name?: string | null): string | null {
  if (!status.isReturning && status.orderCount === 0) return null;
  return `${status.orderCount >= 5 ? "👑" : "👋"} Рады видеть вас снова${name ? `, ${escapeHtml(name)}` : ""}!`;
}

/** Почему человек видит экран: от этого зависит только заголовок. */
export type OrderStartReason = "activated" | "subscribed" | "back" | "paid" | "fix";

export interface OrderStart {
  reason: OrderStartReason;
  /** Код WB. Внутренние коды (`DIR-…`) человеку не показываем. */
  code: string;
  /** Сколько робуксов придёт (с бонусом). */
  amount: number;
  /** Ник из этого заказа или прошлого: предложить одной кнопкой. */
  nick?: string | null;
  /** Живых заказов у человека: если несколько, говорим, для какого нужен ник. */
  orders?: number;
  /** Строка для тех, кто вернулся (`startHello`). */
  hello?: string | null;
}

function startTitle({ reason, code, amount }: OrderStart): string {
  const activated = isWbCardCode(code) ? `Код ${code} активирован` : "Заказ создан";
  switch (reason) {
    case "activated": return `✅ <b>${activated}</b>`;
    case "subscribed": return `✅ <b>Спасибо за подписку! ${activated}</b>`;
    case "back": return `👋 <b>Ваш заказ на ${nf(amount)} R$ ждёт вас</b>`;
    case "paid": return "✅ <b>Оплата получена, спасибо!</b>";
    case "fix": return `🔄 <b>Исправим заказ на ${nf(amount)} R$</b>`;
  }
}

function startLead({ reason, amount }: OrderStart): string {
  if (reason === "fix") return "Прошлый геймпасс не подошёл. Проверим аккаунт заново и скажем, что поменять.";
  const pass = "остался один шаг — геймпасс. Это способ доставки: мы его покупаем, и робуксы приходят на ваш аккаунт.";
  return reason === "back" ? pass.replace(/^о/, "О") : `<b>${nf(amount)} R$</b> ждут вас, ${pass}`;
}

/** «Код активирован», «заказ ждёт вас», «оплата получена» — и один следующий шаг: ник. */
export function orderStartScreen(o: OrderStart): FlowScreen {
  const several = (o.orders ?? 1) > 1;
  // Второй код почти всегда берут на другой аккаунт: прошлый ник не предлагаем (жалоба 21.08).
  const nick = several ? null : o.nick;
  const text = [
    startTitle(o),
    "",
    ...(o.hello ? [o.hello] : []),
    startLead(o),
    "",
    ...(several ? [`📦 Заказов у вас <b>${o.orders}</b>, и ник у каждого свой${isWbCardCode(o.code) ? `. Этот — по коду <code>${o.code}</code>` : ""}.`, ""] : []),
    nick
      ? `Отправляем на <b>${escapeHtml(nick)}</b>, как в прошлый раз?`
      : "👇 Пришлите свой <b>ник в Roblox</b> — проверим аккаунт и поможем с остальным.",
  ].join("\n");
  return {
    text,
    ...(isWbCardCode(o.code) && o.reason !== "fix" ? { picture: "codeActive" as const } : {}),
    rows: [
      ...(nick
        ? [[{ id: QUEST.recheck, label: `✅ Да, на ${nick}`, tone: "positive" as const }], [{ id: QUEST.nick, label: "✏️ Другой ник", tone: "secondary" as const }, guideButton(o.code)]]
        : [[{ id: QUEST.nick, label: "🔎 Ввести ник Roblox", tone: "positive" as const }], [guideButton(o.code)]]),
      ...(several ? [[{ id: FLOW.orders, label: "📦 Мои заказы", tone: "secondary" as const }]] : []),
    ],
  };
}

/** Подсказка под любым вопросом о нике. */
export const whereNickFold: ScreenFold = {
  title: "🤔 Где посмотреть ник?",
  lines: ["Откройте в Roblox свой профиль: ник написан под именем и начинается с @. Например, <b>@Lisa_2015</b>."],
  short: "Ник написан в профиле Roblox под именем и начинается с @.",
};

/** «Ввести ник»: что это такое и зачем. `change` — меняем ник в уже оформленном заказе. */
export function nickPromptScreen(o: { amount: number; code?: string | null; change?: boolean }): FlowScreen {
  // Код нужен тому, у кого заказов несколько: видно, к какому уйдёт ник.
  const order = `заказ на <b>${nf(o.amount)} R$</b>${isWbCardCode(o.code) ? ` (код <code>${o.code}</code>)` : ""}`;
  return {
    text: o.change
      ? [
        "✏️ <b>На какой ник переделать заказ?</b>",
        "",
        `Пришлите новый <b>ник в Roblox</b>. Найдём на нём геймпасс и переоформим ${order}, прежний геймпасс из него уберём.`,
        "",
        "Передумали — просто ничего не присылайте, заказ останется как есть.",
      ].join("\n")
      : [
        "🔎 <b>Какой у вас ник в Roblox?</b>",
        "",
        `Пришлите его сюда — посмотрим, что у вас уже есть, и соберём ${order}.`,
      ].join("\n"),
    folds: [whereNickFold],
  };
}

/** Прислали не ник: каким он бывает и где его взять. `rows` — кнопки своего шага (прямой заказ, меню). */
export const nickFormatScreen = (o: { rows?: FlowButton[][] } = {}): FlowScreen => ({
  text: [
    "🤔 <b>Это не похоже на ник Roblox</b>",
    "",
    "В нём 3–20 символов: английские буквы, цифры и «_». Например, <code>Lisa_2015</code>.",
    "",
    `Ник написан в профиле Roblox под именем, после знака @.${o.rows?.length === 0 ? "" : " Есть ссылка на геймпасс — подойдёт и она."}`,
  ].join("\n"),
  rows: o.rows ?? [[havePassButton]],
});

/** Ждём ник или геймпасс, а пришло непонятное. */
export const unclearInputScreen = (code: string): FlowScreen => ({
  text: [
    "🤔 <b>Не получилось разобрать</b>",
    "",
    "Пришлите что-то одно:",
    "• свой <b>ник в Roblox</b> — например, <code>Lisa_2015</code>;",
    "• <b>ссылку на геймпасс</b> или его номер.",
  ].join("\n"),
  rows: [
    [{ id: QUEST.nick, label: "🔎 Ввести ник Roblox", tone: "positive" }],
    [{ id: QUEST.passid, label: "🔢 Где взять номер", tone: "secondary" }, guideButton(code)],
  ],
});

/** Поиск по нику не ответил: это не «ника нет». */
export const searchDownScreen = (code: string): QuestScreen => ({
  text: "⏳ <b>Roblox сейчас не отвечает</b>\n\nПопробуйте ещё раз через минуту. Есть ссылка на геймпасс — пришлите её, этого достаточно.",
  rows: [
    [{ id: QUEST.recheck, label: "🔄 Попробовать ещё раз", tone: "positive" }],
    [{ id: QUEST.passid, label: HAVE_PASS_LABEL, tone: "secondary" }, { id: "url", label: "📖 Инструкция", url: guideUrlFor(code) }],
  ],
});

/** Прошлая проверка аккаунта уже не действует: посмотреть его ещё раз. */
export const staleCheckScreen = (): FlowScreen => ({
  text: "🔄 <b>Проверим аккаунт ещё раз</b>\n\nС прошлой проверки прошло много времени, всё могло измениться. Пришлите свой ник в Roblox.",
  rows: [[{ id: QUEST.nick, label: "🔎 Ввести ник Roblox", tone: "positive" }]],
});

/** Заказа, с которым можно работать, нет: с чего начать. */
export const noOrderScreen = (): FlowScreen => ({
  text: [
    "📦 <b>Активных заказов пока нет</b>",
    "",
    "Есть код с карты Wildberries? Пришлите его сюда — и начнём.",
    "",
    "Карты нет — робуксы можно купить и напрямую.",
  ].join("\n"),
  rows: [
    [{ id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" }],
    [urlButton("📖 Инструкция", "https://robloxbank.ru/guide?source=wb"), { id: FLOW.faq, label: "❓ Вопросы", tone: "secondary" }],
  ],
});

/** Пришли со страницы инструкции, а заказа за человеком нет: что прислать, чтобы мы его нашли. */
export const findOrderScreen = (): FlowScreen => ({
  text: [
    "👋 <b>Здравствуйте! Найдём ваш заказ</b>",
    "",
    "Пришлите сюда одно из двух:",
    "🎟 <b>код с карты</b> — 7 букв и цифр;",
    "📦 <b>код доставки</b> — цифры из чата Wildberries, которыми закрывают доставку.",
  ].join("\n"),
  rows: [[urlButton("📖 Где взять код", "https://robloxbank.ru/guide?source=wb")]],
  support: { label: "💬 Кода нет — помогите", reason: "wbhelp_no_code" },
});

/** Несколько живых заказов: с каким работаем. */
export function orderPickerScreen(orders: readonly { code: string; label: string }[], total = orders.length): FlowScreen {
  return {
    text: [
      "📦 <b>Какой заказ открыть?</b>",
      "",
      `Их у вас <b>${total}</b>, и у каждого свой ник и свой геймпасс.${total > orders.length ? ` Здесь последние ${orders.length}.` : ""}`,
    ].join("\n"),
    rows: [
      ...orders.map((o) => [{ id: FLOW.orderPick(o.code), label: o.label, tone: "primary" as const }]),
      [{ id: FLOW.menu, label: "👤 Моё меню", tone: "secondary" as const }],
    ],
  };
}

/** Прямой заказ не дооформили, и его шаги уже забыты. */
export const directResetScreen = (): FlowScreen => ({
  text: "⏳ <b>Начнём заказ заново?</b>\n\nОн остался недооформленным, и мы его сбросили. Деньги не списывались.",
  rows: [[{ id: FLOW.startDirect, label: "💎 Собрать заказ", tone: "positive" }]],
});

/** Код уже превратился в заказ — например, геймпасс выбрали на сайте. */
export function placedOrderScreen(o: { code: string; done: boolean }): FlowScreen {
  return {
    text: o.done
      ? "✅ <b>Заказ по этому коду выполнен, спасибо!</b>\n\nХотите ещё робуксов? Можно купить прямо здесь, без карты."
      : [
        "✅ <b>Заказ уже оформлен</b>",
        "",
        "Геймпасс, который вы выбрали на сайте, принят. Выкупим и сразу напишем сюда.",
        ...(isWbCardCode(o.code) ? ["", `Код <code>${o.code}</code>`] : []),
      ].join("\n"),
    rows: [
      [{ id: FLOW.status, label: "📊 Мой заказ", tone: o.done ? "secondary" : "positive" }],
      [{ id: FLOW.startDirect, label: "💎 Купить напрямую", tone: o.done ? "positive" : "secondary" }],
    ],
  };
}
