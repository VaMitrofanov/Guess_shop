import { countNoticeSent } from "../../bots/shared/notice-stats";
import { isMarkupRefusal, plainNotice } from "../../bots/shared/notify";
import { isDelivered, telegramCall, telegramDescription } from "../../bots/shared/telegram-api";

interface TelegramSendExtra {
  reply_markup?: unknown;
  /** Ответ на живую карточку заказа — Telegram рисует цитату и собирает ветку. */
  reply_to_message_id?: number;
  /** Обязателен рядом с `reply_to_message_id`: корень могли удалить. */
  allow_sending_without_reply?: boolean;
  /** Тема беседы админов (14.11.2026, `bots/shared/admin-route.ts`). */
  message_thread_id?: number;
  /** Тихое уведомление: автоматика работает, человеку делать нечего. */
  disable_notification?: boolean;
}

/**
 * `message_id` отправленного сообщения — или null, если отправка не удалась.
 *
 * Нужен там, где сообщение становится КОРНЕМ ветки заказа: без id ответить на
 * него нечем. Обычным уведомлениям хватает `sendTelegramMessage` с его
 * boolean — тот просто оборачивает этот вызов.
 */
export async function sendTelegramMessageId(
  token: string,
  chatId: string,
  text: string,
  extra?: TelegramSendExtra,
): Promise<number | null> {
  const body = await sendTelegramRaw(token, chatId, text, extra);
  const id = (body as { result?: { message_id?: unknown } } | null)?.result?.message_id;
  return typeof id === "number" ? id : null;
}

export async function sendTelegramMessage(
  token: string,
  chatId: string,
  text: string,
  extra?: TelegramSendExtra,
): Promise<boolean> {
  return (await sendTelegramRaw(token, chatId, text, extra)) !== null;
}

/** Общее тело отправки: ответ Telegram или null, если сообщение не дошло. */
async function sendTelegramRaw(token: string, chatId: string, text: string, extra: TelegramSendExtra = {}): Promise<unknown | null> {
  const fields = {
    chat_id: chatId,
    // Без превью ссылок (15.11.2026): ссылка на профиль ВК в карточке выкупа
    // разворачивалась в «VK | Welcome! …» на пол-экрана. Боты так делают давно.
    disable_web_page_preview: true,
    link_preview_options: { is_disabled: true },
    ...extra,
  };
  try {
    let reply = await telegramCall("sendMessage", { ...fields, text }, { token });
    // Кривая разметка — Telegram отвергает сообщение целиком. Уходит текстом.
    if (isMarkupRefusal(reply)) {
      console.error(`[telegram] разметка не принята, шлю текстом chat_id=${chatId}: ${telegramDescription(reply)}`);
      reply = await telegramCall("sendMessage", { ...fields, text: plainNotice(text) }, { token });
    }
    if (!isDelivered(reply)) {
      const reason = telegramDescription(reply);
      // Старые id админов, которых больше нет, — не новость.
      if (!/chat.not.found/i.test(reason)) console.error(`[telegram] не доставлено chat_id=${chatId}: ${reason || "ответ без причины"}`);
      return null;
    }
    countNoticeSent(chatId, extra.message_thread_id, text);
    return reply;
  } catch (err) {
    console.error(`[telegram] не отправлено chat_id=${chatId}:`, err);
    return null;
  }
}
