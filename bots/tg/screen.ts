/* ─────────────────────────────────────────────────────────────────────────────
   Экран с картинкой в Telegram: фото и текст — одним сообщением.

   Картинка — украшение, а не условие: не загрузилась, не влезла подпись или
   Telegram отказал — тот же текст с теми же кнопками уходит без неё. Пузырь
   «Ищу…» превращается в фото на месте (`editMessageMedia`, Bot API 7.11).
   ───────────────────────────────────────────────────────────────────────── */

import type { Context, Telegram } from "telegraf";
import { fitsCaption, type ScreenPicture } from "../shared/screen-look";
import { forgetTgPicture, rememberTgPicture, screenPictureBytes, tgPictureFileId } from "../shared/screen-pictures";

type Extra = Record<string, unknown>;
type Sent = { message_id: number };
type PhotoSizes = { photo?: { file_id: string }[] };

const mediaOf = (name: ScreenPicture): string | { source: Buffer } => tgPictureFileId(name) ?? { source: screenPictureBytes(name) };
const largest = (sent: unknown): string | undefined => (sent as PhotoSizes | null)?.photo?.at(-1)?.file_id;
/** Настройки превью у фото лишние: Telegraf принял бы их `url` за файл и пошёл качать. */
const photoExtra = (extra: Extra): Extra => Object.fromEntries(Object.entries(extra).filter(([key]) => key !== "link_preview_options"));

function pictureFailed(name: ScreenPicture, err: unknown): void {
  forgetTgPicture(name);
  console.warn(`[TG/screen] картинка ${name} не ушла:`, err instanceof Error ? err.message : err);
}

/** Новое сообщение: фото с подписью, не вышло — обычный текст. */
export async function sendScreen(ctx: Pick<Context, "reply" | "replyWithPhoto">, html: string, extra: Extra, picture?: ScreenPicture): Promise<Sent> {
  if (picture && fitsCaption(html)) {
    try {
      const sent = await ctx.replyWithPhoto(mediaOf(picture), { ...photoExtra(extra), caption: html });
      rememberTgPicture(picture, largest(sent));
      return sent;
    } catch (err) {
      pictureFailed(picture, err);
    }
  }
  return ctx.reply(html, extra);
}

/** Переписать своё сообщение на месте; с картинкой текст превращается в фото. Отказ — исключением. */
export async function editIntoScreen(
  telegram: Pick<Telegram, "editMessageText" | "editMessageMedia">,
  at: { chatId: number; messageId: number },
  html: string,
  extra: Extra,
  picture?: ScreenPicture,
): Promise<void> {
  if (picture && fitsCaption(html)) {
    try {
      const { parse_mode, reply_markup } = extra as { parse_mode?: "HTML"; reply_markup?: never };
      const sent = await telegram.editMessageMedia(at.chatId, at.messageId, undefined,
        { type: "photo", media: mediaOf(picture), caption: html, ...(parse_mode ? { parse_mode } : {}) },
        reply_markup ? { reply_markup } : undefined);
      rememberTgPicture(picture, largest(sent));
      return;
    } catch (err) {
      pictureFailed(picture, err);
    }
  }
  await telegram.editMessageText(at.chatId, at.messageId, undefined, html, extra);
}
