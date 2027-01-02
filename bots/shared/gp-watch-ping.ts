/* ─────────────────────────────────────────────────────────────────────────────
   👁 GP-watch: что спрашиваем у клиента о найденном пассе и что отвечаем на его
   кнопку. Текст один на воркер, кнопку «Оповестить» в админке и оба бота: до
   27.12.2026 он был переписан в четырёх местах, и все четыре умели только один
   пасс на весь заказ.

   Модуль чистый — его читает и сайт.
   ───────────────────────────────────────────────────────────────────────── */

import { passesText, type ClosingPass } from "./gamepass-plan";

export type GpWatchConfirmResult =
  | { status: "ok"; passes: ClosingPass[]; nick: string; wbCode: string }
  /** Заказ уже ушёл дальше: пасс поставил менеджер или сам клиент. */
  | { status: "already" }
  /** Нужных пассов на аккаунте больше нет: сняты с продажи или сменилась цена. */
  | { status: "gone" }
  /** Кнопку нажал не владелец заказа. */
  | { status: "forbidden" }
  | { status: "error" };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const strip = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const bold = (s: string) => `<b>${s}</b>`;

/** О каких пассах уже спросили (`WbOrder.gpWatchNotifiedPassId`): набор — номера через «+». */
export const gpWatchKey = (passes: readonly ClosingPass[]): string => passes.map((pass) => pass.gamepassId).join("+");

/** Вопрос клиенту: «это ваш геймпасс?» — для Telegram (HTML) и ВК (без разметки). */
export function gpWatchPing(orderId: string, nick: string, passes: readonly ClosingPass[]) {
  const many = passes.length > 1;
  const line = (pass: ClosingPass) => `${bold(esc(pass.name))} · ${bold(`${pass.price} R$`)}`;
  const html =
    `🎉 ${bold(many ? "Похоже, ваши геймпассы готовы!" : "Похоже, ваш геймпасс готов!")}\n\n` +
    `Ник: ${bold(esc(nick))}\n` +
    (many ? `Геймпассы:\n${passes.map((pass) => `• ${line(pass)}`).join("\n")}` : `Геймпасс: ${line(passes[0])}`) +
    `\n\n${many ? "Это ваши геймпассы? Подтвердите — и мы сразу заберём их в выкуп 💛" : "Это ваш геймпасс? Подтвердите — и мы сразу заберём его в выкуп 💛"}`;
  return {
    html,
    plain: strip(html),
    tgMarkup: {
      inline_keyboard: [[
        { text: "✅ Да, это мой", callback_data: `gpw_ok:${orderId}` },
        { text: "❌ Не мой ник", callback_data: `gpw_no:${orderId}` },
      ]],
    },
    vkKeyboard: JSON.stringify({
      inline: true,
      buttons: [[
        { action: { type: "text", label: "✅ Да, это мой", payload: JSON.stringify({ command: "gpw_ok", orderId }) }, color: "positive" },
        { action: { type: "text", label: "❌ Не мой ник", payload: JSON.stringify({ command: "gpw_no", orderId }) }, color: "negative" },
      ]],
    }),
  };
}

/** Ответ на «✅ Да, это мой» (Telegram HTML). Для ВК — `gpWatchReplyPlain`. */
export function gpWatchReply(res: GpWatchConfirmResult): string {
  switch (res.status) {
    case "ok": {
      const what = res.passes.length > 1
        ? `Приняли ${passesText(res.passes.map((pass) => pass.price), bold)}`
        : `Геймпасс ${bold(esc(res.passes[0].name))} (${res.passes[0].price} R$) принят`;
      return `✅ Отлично! ${what} на ник ${bold(esc(res.nick))}.\n\nЗаказ в очереди на выкуп: выкупим и сразу напишем сюда 💛`;
    }
    case "already":
      return "✅ Этот заказ уже в работе — ничего делать не нужно.";
    case "gone":
      return "⚠️ Геймпасс сейчас не находится по этому нику. Проверьте, что он выставлен на продажу за нужную цену, и пришлите ссылку сюда.";
    case "forbidden":
      return "⚠️ Этот заказ привязан к другому аккаунту — действие отклонено.";
    default:
      return "😕 Не получилось. Пришлите ссылку на геймпасс сюда — поможем.";
  }
}

/** Ответ на «❌ Не мой ник»: дальше ждём правильный. */
export const GP_WATCH_DECLINED = "👍 Хорошо, это не ваш. Пришлите свой ник в Roblox — найдём нужный геймпасс.";

export const gpWatchReplyPlain = (res: GpWatchConfirmResult): string => strip(gpWatchReply(res));
