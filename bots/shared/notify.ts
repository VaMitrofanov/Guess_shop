/**
 * Raw Telegram & VK API helpers.
 *
 * These avoid importing the full library in modules that only need to
 * send/edit messages — keeping the dependency graph clean.
 */

import { countNoticeSent } from "./notice-stats";
import { isDelivered, telegramCall, telegramDelivers, telegramDescription, type TelegramReply } from "./telegram-api";
import { vkCall } from "./vk-api";
import { vkUploadMessagePhoto } from "./vk-photo";

// ── Telegram ──────────────────────────────────────────────────────────────────

/** The id of a message we just sent, when the transport gave us one.
 *
 * Anything that wants to edit its own message later needs this; the bridge used
 * to drop it, so callers silently lost the handle and re-sent instead. */
export function tgMessageId(sent: unknown): number | null {
  const id = (sent as { result?: { message_id?: unknown } | null } | null)?.result?.message_id;
  return typeof id === "number" ? id : null;
}

/** Чем кончилась отправка в Telegram — для тех, кому важно, ПОВТОРЯТЬ ли.
 *
 * «Заблокировал бота», «удалил аккаунт», «чат не найден» — навсегда: повтор
 * через час получит тот же отказ. GP-watch раньше считал любой отказ
 * временным и каждый час заново будил админов одним и тем же алертом
 * (FLBDVYK, 11.10.2026). Пустой ответ (мост не ответил) — временный. */
type TgDeliveryOutcome = "delivered" | "permanent" | "transient";

const PERMANENT_TG_REFUSALS = [
  "bot was blocked by the user",
  "user is deactivated",
  "chat not found",
  "bot can't initiate conversation",
];

export function tgDeliveryOutcome(sent: unknown): TgDeliveryOutcome {
  const body = (sent ?? {}) as TelegramReply;
  if (isDelivered(body)) return "delivered";
  const reason = `${telegramDescription(body)} ${body.warning ?? ""}`.toLowerCase().replace(/_/g, " ");
  if (PERMANENT_TG_REFUSALS.some((p) => reason.includes(p))) return "permanent";
  return "transient";
}

/** «can't parse entities» — в тексте сломан HTML (голый `<`, незакрытый тег). */
export function isMarkupRefusal(reply: unknown): boolean {
  const body = (reply ?? {}) as TelegramReply;
  return body.ok !== true && /can't parse entities/i.test(telegramDescription(body));
}

/** Тот же текст без разметки — запасная отправка, когда HTML не принят. */
export const plainNotice = (html: string): string =>
  escapeHtml(stripHtml(html).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&"));

/** Send a text message to a Telegram chat. Returns the sent message object. */
export async function tgSend(
  chatId: string | number,
  text: string,
  extra: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  let reply = await tgSendRaw(chatId, text, extra);
  // Кривая разметка — Telegram отвергает сообщение целиком. Уходит текстом.
  if (isMarkupRefusal(reply)) {
    console.error(`[notify] Telegram не разобрал разметку, шлю текстом: ${stripHtml(text).split("\n")[0].slice(0, 120)}`);
    reply = await tgSendRaw(chatId, plainNotice(text), extra);
  }
  if ((reply as TelegramReply)?.ok === true) countNoticeSent(chatId, extra.message_thread_id, text);
  return reply;
}

/** Не бросает: нет связи — пустой ответ, для `tgDeliveryOutcome` это «повторить позже». */
async function tgSendRaw(chatId: string | number, text: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  try {
    return await telegramCall("sendMessage", { chat_id: chatId, text, disable_web_page_preview: true, ...extra }) as Record<string, unknown>;
  } catch (err) {
    console.warn("[notify] tgSend:", err instanceof Error ? err.message : err);
    return {};
  }
}

/** Edit a message we sent earlier, in place.
 *
 * A DBS order used to produce four or five separate admin messages as it moved;
 * ten orders a day buried the queue in fifty. One card per order, rewritten as
 * the order advances, keeps the whole chain to a single readable message.
 *
 * Returns false when Telegram refuses — most often because the text is
 * unchanged or the message is too old to edit — so the caller can fall back to
 * sending a fresh one. */
export async function tgEdit(
  chatId: string | number,
  messageId: number,
  text: string,
  extra: Record<string, unknown> = {}
): Promise<boolean> {
  try {
    const reply = await telegramCall("editMessageText", { chat_id: chatId, message_id: messageId, text, disable_web_page_preview: true, ...extra });
    if (reply.ok === true) return true;
    // Telegram answers an edit that changes nothing with HTTP 400 "message is
    // not modified". The message already says exactly this, which is the
    // outcome we wanted — reading it as failure is what made the caller send a
    // second identical card. The bridge answers this case as success already;
    // this covers the direct path.
    return /message is not modified/i.test(telegramDescription(reply));
  } catch (err) {
    console.warn("[notify] tgEdit error:", err instanceof Error ? err.message : err);
    return false;
  }
}

/** Remove a message we sent earlier.
 *
 * Used when a card has to be re-created — the old one is deleted rather than
 * left behind, so the chat holds one card per order and not a trail of stale
 * ones. Never throws: a card that cannot be cleaned up is not worth failing a
 * sync cycle over. */
export async function tgDelete(chatId: string | number, messageId: number): Promise<void> {
  await telegramDelivers("deleteMessage", { chat_id: chatId, message_id: messageId });
}

/**
 * Отправка фото админам. Возвращает, дошло ли — и это не косметика.
 *
 * Раньше функция была `Promise<void>`, глотала сетевую ошибку в `.catch` и
 * **не смотрела на ответ вообще**. Telegram не умеет забрать фото по чужой
 * ссылке (истёкший URL VK CDN, недоступный хост) и отвечает 400 — а вызывающий
 * код видел успех. Вместе с `Promise.allSettled` в `sendAdminReviewCard` это
 * давало разбор 28.08: покупательница получила «✅ Отзыв получен», админам не
 * ушло ничего, ни одной строки в логах, и бонус ей никто не начислил.
 * Провал обязан быть слышным — иначе на него нельзя ответить фолбэком.
 */
export async function tgSendPhoto(
  chatId: string | number,
  /** Ссылка/file_id — или сами байты (см. `telegram-photo.ts`). */
  photo: string | Buffer,
  caption: string,
  extra: Record<string, unknown> = {}
): Promise<boolean> {
  const photoField = typeof photo === "string" ? { photo } : { photo_base64: photo.toString("base64") };
  return telegramDelivers("sendPhoto", { chat_id: chatId, ...photoField, caption, ...extra }, { timeoutMs: 20_000 });
}

// ── VK ────────────────────────────────────────────────────────────────────────

type VkPublicProfile = {
  name: string;
  username: string | null;
  image: string | null;
  deactivated: string | null;
  isClosed: boolean;
};

type VkUser = {
  id?: number;
  first_name?: string;
  last_name?: string;
  screen_name?: string;
  photo_100?: string;
  deactivated?: string;
  is_closed?: boolean;
};

/** Fetch the public fields VK actually returned for a user. A provider/API
 * failure is `null`, not a made-up profile: callers can preserve known data. */
export async function vkGetProfile(vkUserId: number): Promise<VkPublicProfile | null> {
  try {
    if (!process.env.VK_TOKEN) return null;
    const { response } = await vkCall<VkUser[]>("users.get",
      { user_ids: vkUserId, fields: "screen_name,photo_100,deactivated,is_closed", v: "5.199" },
      { timeoutMs: 5_000, retry: true });
    const u = response?.[0];
    if (!u?.first_name) return null;
    const screenName = typeof u.screen_name === "string" && u.screen_name !== `id${u.id}`
      ? u.screen_name
      : null;
    return {
      name: [u.first_name, u.last_name].filter(Boolean).join(" "),
      username: screenName,
      image: typeof u.photo_100 === "string" ? u.photo_100 : null,
      deactivated: typeof u.deactivated === "string" ? u.deactivated : null,
      isClosed: u.is_closed === true,
    };
  } catch {
    return null;
  }
}

/** Backwards-compatible name-only helper for message copy. */
export async function vkGetName(vkUserId: number): Promise<string> {
  const profile = await vkGetProfile(vkUserId);
  if (profile) return profile.name;
  return `VK #${vkUserId}`;
}

/**
 * Разрешил ли этот человек сообществу писать ему?
 *
 * VK-вход на сайте создаёт профиль БЕЗ диалога с сообществом: чтобы бот мог
 * написать, нужно нажать «Начать». Замер 11.09.2026: из 151 VK-покупателя за
 * 30 дней **37 (24,5 %) не нажали** — им не ушло ни одного сообщения, включая
 * «заказ выкуплен» по 17 закрытым заказам.
 *
 * `null` — VK не ответил (лимит, сеть). Это НЕ «нельзя писать»: вызывающий
 * должен отличать «точно нет» от «не знаем», иначе один таймаут VK превращается
 * в отказ обслуживать человека.
 */
export async function vkCanReceive(vkUserId: string | number): Promise<boolean | null> {
  const groupId = process.env.VK_GROUP_ID;
  if (!process.env.VK_TOKEN || !groupId) return null;
  try {
    const { response } = await vkCall<{ is_allowed?: number }>("messages.isMessagesFromGroupAllowed", { group_id: groupId, user_id: vkUserId }, { timeoutMs: 5_000, retry: true });
    return response ? Boolean(response.is_allowed) : null;
  } catch {
    return null;
  }
}

/**
 * Send a text message to a VK user. Pass `extra` for e.g. an inline `keyboard`.
 * Returns true only when VK confirmed the send — error 901 (user never wrote
 * to the community) and friends otherwise vanish silently, and callers like the
 * GP-watcher must know to retry / alert instead of marking "notified".
 */
export async function vkSend(
  vkUserId: string | number,
  message: string,
  extra: Record<string, string> = {}
): Promise<boolean> {
  try {
    const { response, error } = await vkCall("messages.send",
      { user_id: vkUserId, message, random_id: Date.now() + Math.floor(Math.random() * 1000), ...extra },
      // Второй запрос с тем же `random_id` ВК узнаёт: дважды клиент сообщение не получит.
      { retry: true });
    if (error) console.warn("[notify] vkSend VK error:", error.error_code, error.error_msg);
    return !error && response !== undefined;
  } catch (err) {
    console.warn("[notify] vkSend error:", err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * Фото байтами с подписью. `messages.send` не берёт ни ссылку, ни file_id
 * Telegram: сначала загрузка (`vk-photo.ts`), потом сообщение с вложением.
 */
export async function vkSendPhoto(vkUserId: string | number, photo: Buffer, caption: string, keyboard?: string | null): Promise<boolean> {
  const attachment = await vkUploadMessagePhoto(vkUserId, photo, undefined, { type: "image/jpeg", name: "photo.jpg" });
  return attachment ? vkSend(vkUserId, caption, { attachment, ...(keyboard ? { keyboard } : {}) }) : false;
}

// ── Util ──────────────────────────────────────────────────────────────────────

/** Strip HTML tags for platforms that don't support HTML formatting. */
export function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, "");
}

/**
 * Escape &, <, > for Telegram HTML parse_mode. User-controlled strings
 * (display names, gamepass titles) MUST pass through this before being
 * embedded in an HTML message — otherwise Telegram rejects the whole
 * message ("can't parse entities") and the notification is silently lost.
 */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
