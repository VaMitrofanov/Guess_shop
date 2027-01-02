import type { Context } from "telegraf";

/**
 * Дописать к уведу, чем кончилось дело, не потеряв его вид.
 *
 * Telegram отдаёт сообщение текстом без тегов, а разметку — отдельно
 * (`entities`). Раньше брали один текст: после нажатия кнопки пропадали цитаты,
 * копируемый код и ссылка на диалог, а голый `<` в имени ронял правку целиком —
 * кнопки оставались, и казалось, что нажатие не сработало.
 *
 * `markup` — кнопки, которые остаются (`noticeMarkup`); без него их не будет.
 */
export async function appendToNotice(ctx: Context, line: string, markup: object = {}): Promise<void> {
  const message = ctx.callbackQuery?.message as { text?: string; entities?: unknown[] } | undefined;
  if (!message?.text) return;
  await ctx.editMessageText(`${message.text}\n\n${line}`, {
    ...(message.entities?.length ? { entities: message.entities as never } : {}),
    link_preview_options: { is_disabled: true },
    ...markup,
  }).catch((err: unknown) => console.warn("[notice-edit] увед не поправлен:", err instanceof Error ? err.message : err));
}
