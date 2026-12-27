import { prisma } from "@/lib/prisma";
import { telegramCall, telegramDescription } from "../../../bots/shared/telegram-api";
import { vkCall } from "../../../bots/shared/vk-api";

/**
 * Подписка на наш канал — условие скидки 1 % на коды (владелец, 15.11.2026:
 * «скидка 1 % — регистрация + подписка на группу; максимально форсить
 * трафик в группу»).
 *
 * Проверяем по-настоящему, где это возможно:
 * - аккаунт с Telegram (вход через TG или покупатель бота) — `getChatMember`
 *   канала через мост TG-хоста (RF Web до Telegram не достаёт);
 * - аккаунт с ВК — `groups.isMember` группы токеном сообщества.
 * Подписка на любой из двух засчитывается. Аккаунт только с почтой проверить
 * нечем — ему предлагаем привязать Telegram.
 *
 * Результат кэшируется на пользователе: «подписан» — на 12 часов, «нет» — на
 * 5 минут (человек только что подписался и вернулся). Кнопка «Я подписался»
 * проверяет сразу (`force`). Сбой проверки (сеть, мост) не отнимает скидку,
 * которая уже была засчитана.
 */

export const TG_CHANNEL = process.env.TG_CHANNEL_ID?.trim() || "@Roblox_Bank_Tg";
export const TG_CHANNEL_URL = "https://t.me/Roblox_Bank_Tg";
export const VK_GROUP_URL = "https://vk.ru/bankroblox";
const VK_GROUP_ID = process.env.VK_GROUP_ID?.trim() || "237309399";

const FRESH_YES_MS = 12 * 60 * 60 * 1000;
const FRESH_NO_MS = 5 * 60 * 1000;

export type SubscriptionCheck = {
  subscribed: boolean;
  /** Чем можем проверить: tg / vk / оба / нечем (только почта). */
  via: "tg" | "vk" | "both" | "none";
};

async function tgIsMember(tgId: string): Promise<boolean | null> {
  if (!process.env.TG_TOKEN) return null;
  try {
    const reply = await telegramCall("getChatMember", { chat_id: TG_CHANNEL, user_id: Number(tgId) }, { timeoutMs: 8_000 });
    const status = (reply.result as { status?: string | null } | null | undefined)?.status;
    if (reply.ok && status) return ["member", "administrator", "creator", "restricted"].includes(status);
    // «user not found» / «PARTICIPANT_ID_INVALID» — человек не в канале.
    return /not found|participant/i.test(telegramDescription(reply)) ? false : null;
  } catch {
    return null;
  }
}

async function vkIsMember(vkId: string): Promise<boolean | null> {
  if (!process.env.VK_TOKEN) return null;
  try {
    const { response } = await vkCall<number>("groups.isMember", { group_id: VK_GROUP_ID, user_id: vkId }, { timeoutMs: 8_000, retry: true });
    return typeof response === "number" ? response === 1 : null;
  } catch {
    return null;
  }
}

export async function channelSubscription(userId: string, opts: { force?: boolean } = {}): Promise<SubscriptionCheck> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { tgId: true, vkId: true, channelSubscribed: true, channelCheckedAt: true },
  });
  if (!user) return { subscribed: false, via: "none" };
  const via: SubscriptionCheck["via"] = user.tgId && user.vkId ? "both" : user.tgId ? "tg" : user.vkId ? "vk" : "none";
  if (via === "none") return { subscribed: false, via };

  const age = user.channelCheckedAt ? Date.now() - user.channelCheckedAt.getTime() : Infinity;
  if (!opts.force && age < (user.channelSubscribed ? FRESH_YES_MS : FRESH_NO_MS)) {
    return { subscribed: user.channelSubscribed, via };
  }

  const [tg, vk] = await Promise.all([
    user.tgId ? tgIsMember(user.tgId) : Promise.resolve(null),
    user.vkId ? vkIsMember(user.vkId) : Promise.resolve(null),
  ]);
  if (tg === null && vk === null) {
    // Проверить не удалось — оставляем прошлый ответ, не наказываем за сбой.
    return { subscribed: user.channelSubscribed, via };
  }
  const subscribed = tg === true || vk === true;
  await prisma.user.update({ where: { id: userId }, data: { channelSubscribed: subscribed, channelCheckedAt: new Date() } }).catch(() => undefined);
  return { subscribed, via };
}
