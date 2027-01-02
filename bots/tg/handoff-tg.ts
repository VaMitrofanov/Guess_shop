/**
 * Кто ждёт человека в Telegram: бот @RobloxBankBot и чат поддержки. Правила — в
 * `bots/shared/handoff.ts` и `handoff-sweep.ts`; здесь — где смотреть переписку,
 * как отправить ответ, и кнопки карточек (в том числе за ВК: карточки в Telegram).
 */
import type { Telegraf } from "telegraf";
import { ADMIN_IDS } from "../shared/admin";
import { db } from "../shared/db";
import { HANDOFF_CB, amendHandoff, closeHandoff, handoffButtons, loadHandoff, type HandoffChannel } from "../shared/handoff";
import type { HandoffIo } from "../shared/handoff-sweep";
import { noticeMarkup } from "../shared/notice-buttons";
import { vkSend } from "../shared/notify";
import { orNullAfter } from "../shared/or-null-after";
import { OPERATOR_MARK, type ChatTurn } from "../shared/pa-desk";
import { fetchSupportImage, supportChannelMode } from "../shared/support-ai";
import { managerWroteAt } from "./manager-on-line";
import { appendToNotice } from "./notice-edit";
import { deliverReply, paAiMode, rememberTurn } from "./pa-ai";
import { paChatTranscript } from "./pa-desk-worker";
import { rememberTgReply } from "./tg-ai";

/** Дольше переписку не ждём: проход повторится через минуту. */
const READ_MS = 8_000;
/** «✋ Сам отвечу» — столько не напоминаем. */
const OWN_MS = 60 * 60_000;

const managerAfter = (chatId: string, talk: ChatTurn[] | null, at: number): boolean => managerWroteAt(Number(chatId)) > at
  || Boolean(talk?.some((t) => t.at > at && t.role === "assistant" && t.text.startsWith(OPERATOR_MARK)));

export function tgHandoffs(bot: Telegraf): Record<Exclude<HandoffChannel, "vk_bot">, HandoffIo> {
  const photo = async (fileId: string) => fetchSupportImage(String(await bot.telegram.getFileLink(fileId)));
  return {
    tg_bot: {
      aiOn: async () => (await supportChannelMode(db, "tg_bot")) === "on",
      photo,
      async look(tgId, h) {
        // Клиентам бота менеджер отвечает из @RobloxBank_PA.
        const talk = await orNullAfter(READ_MS, paChatTranscript(tgId));
        if (managerAfter(tgId, talk, h.at)) return { answered: "менеджер", turns: null };
        const moved = talk?.some((t) => t.role === "user" && t.at > h.at);
        return { answered: moved ? "разговор уже в @RobloxBank_PA" : null, turns: null };
      },
      async send(tgId, _h, text) {
        await bot.telegram.sendMessage(tgId, text, { link_preview_options: { is_disabled: true } });
        rememberTgReply(tgId, text);
        return true;
      },
    },
    tg_pa: {
      aiOn: async () => (await paAiMode()) === "on",
      photo,
      async look(chatId, h) {
        const talk = await orNullAfter(READ_MS, paChatTranscript(chatId));
        return { answered: managerAfter(chatId, talk, h.at) ? "менеджер" : null, turns: talk };
      },
      async send(chatId, h, text) {
        if (!h.connId) return false;
        const sent = await deliverReply(bot, { connId: h.connId, chatId: Number(chatId) }, text);
        if (!sent.ok) throw new Error(sent.error);
        rememberTurn(Number(chatId), "assistant", text);
        return true;
      },
    },
  };
}

/** «📤 Отправить», «✋ Сам отвечу» и «✅ Решено» под карточками поддержки. */
export function registerHandoffActions(bot: Telegraf): void {
  const io = tgHandoffs(bot);
  bot.action(HANDOFF_CB, async (ctx) => {
    const say = (text: string, alert = false) => ctx.answerCbQuery(text, { show_alert: alert }).catch(() => undefined);
    if (!ADMIN_IDS.map(String).includes(String(ctx.from.id))) return say("Только для админов");
    const [, act, , peer, draftId] = ctx.match;
    const channel = ctx.match[2] as HandoffChannel;
    const who = ctx.from.username ? `@${ctx.from.username}` : ctx.from.first_name;

    const h = await loadHandoff(db, channel, peer);
    if (!h) {
      await say("Клиенту уже ответили");
      await ctx.editMessageReplyMarkup(undefined).catch(() => undefined);
      return;
    }
    if (act === "ok") {
      await closeHandoff(db, channel, peer, { by: who });
      return say("Закрыто");
    }
    if (act === "own") {
      await amendHandoff(db, channel, peer, { humanOnly: true, nextAt: Date.now() + OWN_MS });
      await appendToNotice(ctx, `✋ Отвечает ${who}`, noticeMarkup(h.code, handoffButtons(channel, peer, { ...h, humanOnly: true })));
      return say("ИИ в разговор не вмешается. Если за час клиенту не ответят — напомним");
    }
    if (!h.draft || h.draftId !== draftId) return say("Клиент дописал после этой карточки — ответ устарел. Смотрите свежую карточку", true);
    const sent = channel === "vk_bot" ? await vkSend(peer, h.draft) : await io[channel].send(peer, h, h.draft).catch((error: unknown) => {
      console.warn("[handoff] ответ кнопкой не ушёл:", error instanceof Error ? error.message : error);
      return false;
    });
    if (!sent) return say("Не ушло — ответьте клиенту в чате", true);
    await closeHandoff(db, channel, peer, { by: who, text: h.draft });
    return say("Отправлено");
  });
  // Карточки, которые ушли до 27.12.2026: их черновики жили в памяти бота.
  bot.action(/^paai:/, (ctx) => ctx.answerCbQuery("Карточка старая — ответьте клиенту в чате", { show_alert: true }).catch(() => undefined));
}
