/* ─────────────────────────────────────────────────────────────────────────────
   🎨 Кнопки уведов админам: цвет = смысл (25.12.2026, владелец: «использовать
   функции тг, нарядить… только чтобы было функционально»).

     синяя   — открыть заказ в TWA: одна и та же во всех уведах;
     зелёная — двигает дело вперёд: отправить, начислить, оплата принята;
     красная — отказ.

   Остальные — без цвета: когда цветное всё, цвет ничего не говорит. Цвет — поле
   `style` кнопки (Bot API 9.4). «Скопировать» делает сам Telegram (`copy_text`).
   ───────────────────────────────────────────────────────────────────────── */

import { twaStartappUrl } from "./admin-route";

/** Больше Telegram в «Скопировать» не принимает. */
export const COPY_TEXT_MAX = 256;

export interface NoticeButton {
  text: string;
  callback_data?: string;
  url?: string;
  copy_text?: { text: string };
  style?: "primary" | "success" | "danger";
}

export const goButton = <T extends { text: string }>(button: T): T & { style: "success" } => ({ ...button, style: "success" });
export const stopButton = <T extends { text: string }>(button: T): T & { style: "danger" } => ({ ...button, style: "danger" });

/** «📱 Открыть в TWA» — ссылка `t.me/<бот>?startapp=<код>`: годится и беседе, и личке. */
export function twaButton(code: string | null | undefined): NoticeButton | null {
  const url = twaStartappUrl(code);
  return url ? { text: "📱 Открыть в TWA", url, style: "primary" } : null;
}

/** Поле `reply_markup` уведа о заказе: свои ряды, под ними «Открыть в TWA». Нечего показать — пусто. */
export function noticeMarkup(code: string | null | undefined, rows: NoticeButton[][] = []): { reply_markup?: { inline_keyboard: NoticeButton[][] } } {
  const twa = twaButton(code);
  const all = [...rows.filter((row) => row.length > 0), ...(twa ? [[twa]] : [])];
  return all.length ? { reply_markup: { inline_keyboard: all } } : {};
}
