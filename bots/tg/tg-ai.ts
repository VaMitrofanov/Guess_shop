/**
 * ИИ-поддержка в самом боте @RobloxBankBot (13.11.2026). Правила и порядок — в
 * `bots/shared/support-ai-bots.ts`, здесь только канал: кто пишет и куда отвечать.
 */

import { db } from "../shared/db";
import { escapeHtml } from "../shared/notify";
import type { SupportImage } from "../shared/support-ai";
import { BotAi } from "../shared/support-ai-bots";

const ai = new BotAi({
  channel: "tg_bot", prefix: "tg", via: "tg-bot", title: "Бот TG",
  findUser: (tgId) => db.user.findUnique({ where: { tgId }, select: { id: true, name: true } }),
});

export interface TgAiDeps {
  tgId: number;
  name: string;
  username?: string | null;
  /** Где человек в боте — одной фразой, для модели. */
  step: string;
  reply: (text: string) => Promise<unknown>;
  /** Обычное обращение в поддержку с готовым описанием. */
  escalate: (problemText: string) => Promise<void>;
}

/** `true` — сообщение обработано ИИ; `false` — пусть работает старая логика. */
export function tryTgAi(text: string, deps: TgAiDeps, image?: SupportImage): Promise<boolean> {
  return ai.take(String(deps.tgId), text, {
    step: deps.step, reply: deps.reply, escalate: deps.escalate,
    name: async () => deps.name,
    who: (name) => (deps.username ? `@${escapeHtml(deps.username)}` : `<a href="tg://user?id=${deps.tgId}">${escapeHtml(name ?? deps.name)}</a>`),
  }, image);
}

/** Бот останавливают — ответить на сообщения, которые ещё ждут. */
export const flushTgAi = () => ai.flush();
