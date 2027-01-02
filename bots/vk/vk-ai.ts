/**
 * ИИ-поддержка в диалоге сообщества ВК (13.11.2026). Правила и порядок — в
 * `bots/shared/support-ai-bots.ts`, здесь только канал. Модели в этом процессе
 * нет: решение даёт мост (`POST /support-ai`) на хосте TG-бота.
 */

import { db } from "../shared/db";
import type { HandoffWhy } from "../shared/handoff";
import { escapeHtml } from "../shared/notify";
import type { SupportImage } from "../shared/support-ai";
import { BotAi, type BotAiDeps } from "../shared/support-ai-bots";
import { vkDialogLink } from "../shared/vk-links";

const ai = new BotAi({
  channel: "vk_bot", prefix: "vk", via: "vk-bot", title: "ВК",
  findUser: (vkId) => db.user.findUnique({ where: { vkId }, select: { id: true, name: true } }),
});

/**
 * Состояния, в которых бот ждёт конкретный ввод — их ИИ не перехватывает.
 * Шаг ключа — можно (13.12.2026): сам ключ, ссылка и пасс до ИИ не доходят
 * (`isBotFlowInput`), а вопрос своими словами раньше получал «это не похоже на
 * ключ». ИИ видит, о чём бот просил (`deps.step`, `key-wait.ts`).
 */
export function vkStateAllowsAi(stateType: string | undefined): boolean {
  if (!stateType) return true;
  return !stateType.startsWith("AWAITING_DIRECT");
}

/** Реплика сообщества (менеджер или бот) — в историю для модели. */
export function rememberVkOutbox(peer: number, text: string): void {
  ai.memory.push(String(peer), "assistant", text);
}

export interface VkAiDeps {
  reply: (text: string) => Promise<unknown>;
  /** Обычный вызов поддержки с готовым описанием (алерт + пауза бота). */
  escalate: (problemText: string, why: HandoffWhy) => Promise<void>;
  firstName: () => Promise<string>;
  /** Где человек в боте — одной фразой для модели (шаг ключа, скриншот на шаге). */
  step?: string;
}

const depsOf = (vkUserId: number, deps: VkAiDeps): BotAiDeps => ({
  step: deps.step, reply: deps.reply, escalate: deps.escalate,
  name: deps.firstName,
  who: (name) => vkDialogLink(vkUserId, escapeHtml(name ?? `VK ${vkUserId}`)),
});

/** `true` — сообщение обработано ИИ; `false` — пусть работает старая логика. */
export function tryVkAi(vkUserId: number, text: string, deps: VkAiDeps, image?: SupportImage): Promise<boolean> {
  return ai.take(String(vkUserId), text, depsOf(vkUserId, deps), image);
}

/**
 * Обращение через кнопку поддержки (28.11.2026, 4E7XZ7H): раньше описание сразу
 * уходило менеджеру и бот вставал на паузу 24 ч — клиент молчал в ответ на
 * «Ничего не получается». Теперь сначала отвечает ИИ (тема кнопки — в тексте);
 * передать человеку он решает сам. `false` — пусть идёт старый путь.
 */
export function answerVkIntake(vkUserId: number, text: string, deps: VkAiDeps, image?: SupportImage): Promise<boolean> {
  return ai.answerNow(String(vkUserId), text, depsOf(vkUserId, deps), image);
}

/** Бот останавливают — ответить на сообщения, которые ещё ждут. */
export const flushVkAi = () => ai.flush();
