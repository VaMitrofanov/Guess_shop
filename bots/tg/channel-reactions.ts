/* ─────────────────────────────────────────────────────────────────────────────
   Реакции под постами канала (02.01.2027).

   Владелец: «отключить факи, клоунов и т. д.». Bot API список реакций менять не
   умеет, это право владельца канала — @RobloxBank_PA, поэтому правит воркер
   аккаунта при старте. Трогаем, только пока в канале разрешено что-то из
   `BAD_REACTIONS` или разрешено всё подряд: свой добрый набор владельца не сбиваем.
   ───────────────────────────────────────────────────────────────────────── */

import { Api, type TelegramClient } from "telegram";
import { TG_CHANNEL_URL } from "../shared/bot-links";

/** Что остаётся под постами. Порядок — как в меню реакций. */
export const GOOD_REACTIONS = ["❤", "👍", "🔥", "🎉", "🤩", "😍", "👏", "💯", "⚡", "🏆", "🙏", "🤝"] as const;

/** Хоть одна из этих разрешена — ставим свой набор. */
const BAD_REACTIONS = new Set(["🖕", "🤡", "💩", "🤬", "😡", "👎", "🤮", "🥱", "🥴", "💊", "😴", "🤨", "💔", "🍌", "🌭"]);

/** Нужна ли правка: `null` — в канале разрешены все реакции. */
export function reactionsNeedCleanup(current: readonly string[] | null): boolean {
  return current === null || current.some((emoji) => BAD_REACTIONS.has(emoji));
}

/** По номеру канал находится, пока он среди загруженных диалогов; иначе — по нику. */
const channelPeer = (tg: TelegramClient, channelId: string) =>
  tg.getInputEntity(channelId).catch(() => tg.getInputEntity(TG_CHANNEL_URL.split("/").pop()!));

/** Возвращает строку для лога. Платную реакцию-звезду не трогаем. */
export async function tidyChannelReactions(tg: TelegramClient, channelId: string | undefined): Promise<string> {
  if (!channelId) return "канал не настроен";
  const peer = await channelPeer(tg, channelId);
  const { fullChat } = await tg.invoke(new Api.channels.GetFullChannel({ channel: peer }));
  if (!(fullChat instanceof Api.ChannelFull)) return "это не канал";
  const allowed = fullChat.availableReactions;
  // Реакции выключены совсем — это решение владельца, не включаем.
  if (!allowed || allowed instanceof Api.ChatReactionsNone) return "реакции выключены, не трогаем";
  const current = allowed instanceof Api.ChatReactionsSome
    ? allowed.reactions.flatMap((r) => (r instanceof Api.ReactionEmoji ? [r.emoticon] : []))
    : null;
  if (!reactionsNeedCleanup(current)) return `порядок, разрешено ${current!.length}`;
  await tg.invoke(new Api.messages.SetChatAvailableReactions({
    peer,
    availableReactions: new Api.ChatReactionsSome({ reactions: GOOD_REACTIONS.map((emoticon) => new Api.ReactionEmoji({ emoticon })) }),
  }));
  return `было ${current ? current.length : "все"}, оставили ${GOOD_REACTIONS.length}`;
}

/** Уровень канала: от него зависят цвет обложки (5), значок (8) и фон (9). */
export async function channelBoosts(tg: TelegramClient, channelId: string): Promise<string> {
  const s = await tg.invoke(new Api.premium.GetBoostsStatus({ peer: await channelPeer(tg, channelId) }));
  return `уровень ${s.level}, бустов ${s.boosts}${s.nextLevelBoosts ? `, до следующего уровня нужно ${s.nextLevelBoosts}` : ""}`;
}
