/* ─────────────────────────────────────────────────────────────────────────────
   Экран клиенту не в ответ на его сообщение (27.12.2026): решение менеджера из
   беседы, TWA или сайта. Слова, кнопки и картинка — те же, что показал бы бот.

   📲 Telegram первым, ВК — запасным (18.11.2026): после склейки у человека
   бывают оба канала, и ВК нужен, только когда Telegram не доставил (бот
   заблокирован, чата нет). Картинка и эффект — украшение: не ушли — тот же
   текст без них.
   ───────────────────────────────────────────────────────────────────────── */

import { vkPayloadFor, vkRows, vkScreenText, type FlowScreen } from "./flows/screen";
import { vkSend } from "./notify";
import { buttonStyle, fitsCaption, screenHtml, type ScreenPicture } from "./screen-look";
import { telegramDelivers } from "./telegram-api";
import { enforceVkInlineKbLimits, vkButtonLabel } from "./vk-kb";
import { vkUploadMessagePhoto } from "./vk-photo";

export interface Addressee {
  tgId?: string | null;
  vkId?: string | null;
}

type Extra = Record<string, unknown>;

/** Отказали с эффектом — ещё раз без него: сообщение важнее украшения. */
async function withoutEffectOnRefusal(extra: Extra, send: (extra: Extra) => Promise<boolean>): Promise<boolean> {
  if (await send(extra)) return true;
  if (!("message_effect_id" in extra)) return false;
  const { message_effect_id: _effect, ...rest } = extra;
  void _effect;
  return send(rest);
}

/** Текст в Telegram (HTML). `true` — Telegram доставил. */
export const tgText = (chatId: string, text: string, extra: Extra = {}): Promise<boolean> =>
  withoutEffectOnRefusal(extra, (fields) => telegramDelivers("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true, ...fields }));

/** Фото с подписью; фото не ушло — та же подпись текстом. */
export async function tgPhoto(chatId: string, photo: Uint8Array | null, caption: string, extra: Extra = {}): Promise<boolean> {
  if (photo) {
    const base = { chat_id: chatId, photo_base64: Buffer.from(photo).toString("base64"), caption };
    if (await withoutEffectOnRefusal(extra, (fields) => telegramDelivers("sendPhoto", { ...base, ...fields }, { timeoutMs: 20_000 }))) return true;
  }
  return tgText(chatId, caption, extra);
}

/** Кнопки экрана для Telegram; «напишите нам» — та же кнопка `sup:<повод>`, что в боте. */
export function tgScreenMarkup(screen: FlowScreen): { reply_markup?: { inline_keyboard: object[][] } } {
  const rows: object[][] = (screen.rows ?? []).map((row) => row.map((b) => ({
    text: b.label, ...(b.copy ? { copy_text: { text: b.copy } } : b.url ? { url: b.url } : { callback_data: b.id }), ...buttonStyle(b.tone),
  })));
  if (screen.support) rows.push([{ text: screen.support.label, callback_data: `sup:${screen.support.reason}` }]);
  return rows.length ? { reply_markup: { inline_keyboard: rows } } : {};
}

/** Кнопки экрана для ВК; нет кнопок — `null` (пустую клавиатуру ВК не принимает). */
export function vkScreenKeyboard(screen: FlowScreen): string | null {
  const rows = vkRows(screen);
  if (!rows.length) return null;
  return enforceVkInlineKbLimits({
    inline: true,
    buttons: rows.map((row) => row.map((b) => (b.url
      ? { action: { type: "open_link", link: b.url, label: vkButtonLabel(b.label) } }
      : {
        action: { type: "text", label: vkButtonLabel(b.label), payload: JSON.stringify(vkPayloadFor(b.id)) },
        color: b.tone === "positive" ? "positive" : b.tone === "secondary" ? "secondary" : "primary",
      }))),
  }, "client-screen");
}

export interface SendScreenOptions {
  /** Эффект Telegram (`effectExtra`). */
  effect?: Extra;
  /** Откуда взять картинку: у ботов она в образе (`screen-pictures.ts`), у сайта — в `public/brand`. */
  picture?: (name: ScreenPicture) => Promise<Uint8Array | null> | Uint8Array | null;
}

/** Отправить экран клиенту. Возвращает канал, который его действительно доставил. */
export async function sendClientScreen(to: Addressee, screen: FlowScreen, opts: SendScreenOptions = {}): Promise<"tg" | "vk" | null> {
  const load = async (): Promise<Uint8Array | null> => {
    if (!screen.picture || !opts.picture) return null;
    try {
      return await opts.picture(screen.picture);
    } catch {
      return null;
    }
  };
  if (to.tgId) {
    const html = screenHtml(screen);
    const extra = { ...tgScreenMarkup(screen), ...(opts.effect ?? {}) };
    if (await tgPhoto(to.tgId, fitsCaption(html) ? await load() : null, html, extra)) return "tg";
  }
  if (!to.vkId) return null;
  const photo = await load();
  const attachment = photo ? await vkUploadMessagePhoto(to.vkId, photo).catch(() => null) : null;
  const keyboard = vkScreenKeyboard(screen);
  const sent = await vkSend(to.vkId, vkScreenText(screen), { ...(attachment ? { attachment } : {}), ...(keyboard ? { keyboard } : {}) });
  if (sent && to.tgId) console.warn(`[notify] Telegram не доставил ${to.tgId} — ушло во ВК`);
  return sent ? "vk" : null;
}
