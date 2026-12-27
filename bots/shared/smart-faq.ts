/* ─────────────────────────────────────────────────────────────────────────────
   🧭 Умный FAQ (15.11.2026, владелец: «бот понимает статус заказа и от этого
   строит ссылки… ушёл читать — а в конце кнопка вернуться к геймпассу»).

   Общий для TG и ВК: этап заказа → шапка FAQ, порядок вопросов, ответы с
   цифрами заказа и строка «что дальше». Тексты — в разметке Telegram, ВК
   снимает теги сам; список вопросов и кнопки — `flows/faq.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import { expectedGamepassPrice, neededPassesText, needsSplit, passPricesFor } from "./gamepass-plan";
import { HAVE_PASS_LABEL } from "./gamepass-quest";
import { escapeHtml } from "./notify";
import { isWbCardCode } from "./order-code";
import { fmtDateRu } from "./robux-eta";

export type FaqStage = "gp" | "queue" | "done" | "none";

export interface FaqOrder {
  wbCode: string | null;
  amount: number;
  status: string;
  completedAt: Date | null;
  robloxUsername: string | null;
  isDirectOrder?: boolean | null;
  heldAt?: Date | null;
}

const DONE_DAYS = 30;

export function faqStage(order: FaqOrder | null | undefined, now = Date.now()): FaqStage {
  if (!order) return "none";
  if (order.status === "AWAITING_GAMEPASS") return "gp";
  if (["PENDING", "IN_PROGRESS", "ERROR"].includes(order.status)) return "queue";
  if (order.status === "COMPLETED" && order.completedAt && now - order.completedAt.getTime() < DONE_DAYS * 86_400_000) return "done";
  return "none";
}

/** Вопросы про этот этап — сверху FAQ, в этом порядке. Остальное — «Другие вопросы». */
export const STAGE_KEYS: Record<FaqStage, string[]> = {
  gp: ["how_gp", "price", "managed", "gp_hidden"],
  queue: ["when_buy", "wrong_gp", "what_now"],
  done: ["when_rbx", "bonus"],
  none: [],
};

/** Геймпасс создан, а поиск по нику его не находит. */
export const GP_HIDDEN_ITEM = {
  key: "gp_hidden",
  label: "🙈 Геймпасс есть, а бот его не видит",
};

/** Кнопка карточки заказа: поменять ник или геймпасс, пока заказ не выкуплен. */
export const CHANGE_NICK_LABEL = "✏️ Поменять ник или геймпасс";

const b = (s: string) => `<b>${s}</b>`;

function stageWord(order: FaqOrder, stage: FaqStage): string {
  if (order.heldAt && stage === "queue") return "🔎 на проверке у менеджера";
  if (stage === "gp") return "⏳ ждём ваш геймпасс";
  if (stage === "queue") return order.status === "IN_PROGRESS" ? "🔧 выкупаем геймпасс" : "🕐 в очереди на выкуп";
  if (stage === "done") return `✅ выкуплен${order.completedAt ? ` ${fmtDateRu(order.completedAt)}` : ""}, робуксы в Pending`;
  return "";
}

/** Шапка над вопросами: заказ и этап. Пусто — заказа, о котором стоит говорить, нет. */
export function faqContextLines(order: FaqOrder | null | undefined, stage: FaqStage): string[] {
  if (!order || stage === "none") return [];
  const ref = stage !== "done" && isWbCardCode(order.wbCode)
    ? ` · код <code>${escapeHtml(order.wbCode)}</code>`
    : order.robloxUsername ? ` · ник <code>${escapeHtml(order.robloxUsername)}</code>` : "";
  return [`📦 Заказ на ${order.amount} R$${ref}`, `Сейчас: ${b(stageWord(order, stage))}`];
}

/** Последняя строка объяснения «Геймпасс и Pending»: куда вернуться. */
export function stageNextLine(stage: FaqStage): string | null {
  if (stage === "gp") return "⏳ Ваш заказ ждёт геймпасс — продолжить можно кнопкой ниже.";
  if (stage === "queue") return "🕐 Ваш заказ в очереди на выкуп. Выкупим и сразу напишем сюда.";
  if (stage === "done") return `✅ Ваш заказ выкуплен — загляните в строку ${b("Pending Robux")}.`;
  return null;
}

/**
 * Ответ под заказ (HTML) или `null` — тогда общий текст пункта. Только там, где
 * этап меняет смысл ответа: цена (своя цифра), «что делать», «не тот ник»,
 * «бот не видит геймпасс».
 */
export function personalFaqAnswer(key: string, order: FaqOrder | null | undefined, stage: FaqStage): string | null {
  if (key === "price" && order && stage === "gp") {
    const what = needsSplit(order.amount)
      ? `нужны ${neededPassesText(order.amount, b)}`
      : `поставьте цену ${b(`${expectedGamepassPrice(order.amount)} R$`)}`;
    return `Для вашего заказа на ${b(`${order.amount} R$`)} ${what}.\n\n` +
      `Roblox забирает себе 30% с продажи, поэтому придёт ровно ${order.amount} R$.\n\n` +
      `⚠️ Проверьте на странице <b>Sales</b>, что ${b("Managed pricing")} выключен: иначе Roblox поменяет цену сам и выкупить не получится.`;
  }
  if (key === "what_now") {
    if (stage === "gp") return "Пришлите свой ник в Roblox — проверим аккаунт и скажем, что дальше. Геймпасс можем сделать за вас.";
    if (stage === "queue") return order?.heldAt
      ? "Ничего: заказ на проверке у менеджера, он напишет сюда."
      : "Ничего: заказ в очереди. Выкупим и сразу напишем сюда.";
    if (stage === "done") return `Ничего: заказ выкуплен, робуксы уже на вашем аккаунте в статусе Pending. Увидеть их можно в строке ${b("Pending Robux")} — кнопка ниже.`;
  }
  if (key === "wrong_gp") {
    if (stage === "gp") return "Заказ ещё не оформлен, поэтому всё просто: пришлите нужный ник — и выберите геймпасс заново.";
    if (stage === "queue") return order?.isDirectOrder
      ? "Напишите нам — поменяем ник, пока заказ не выкуплен."
      : `Пока заказ не выкуплен, поменять можно и то и другое — кнопка ${b(CHANGE_NICK_LABEL)} ниже.`;
    if (stage === "done") return "Этот заказ уже выкуплен, робуксы ушли владельцу геймпасса — поменять ник больше нельзя. Если это ошибка, напишите нам.";
  }
  if (key === GP_HIDDEN_ITEM.key) {
    return "Так бывает, если игра закрыта или геймпасс создан только что: поиск по нику его ещё не видит. Ничего страшного, открывать игру не нужно.\n\n" +
      `Нажмите ${b(HAVE_PASS_LABEL)} и пришлите его номер или ссылку. Главное, чтобы он был в продаже и с нужной ценой.`;
  }
  return null;
}

/** «— 715 R$» к пункту про цену; у набора из двух — «— 2143 + 715 R$», длиннее в кнопку не влезет. */
export function priceLabelSuffix(order: FaqOrder | null | undefined, stage: FaqStage): string {
  const prices = order && stage === "gp" ? passPricesFor(order.amount) : [];
  return prices.length && prices.length <= 2 ? ` — ${prices.join(" + ")} R$` : "";
}
