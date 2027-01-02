/**
 * Кто ждёт человека в диалогах сообщества ВК. Правила — `bots/shared/handoff.ts`
 * и `handoff-sweep.ts`; здесь — переписка и отправка. Кнопки карточек разбирает
 * TG-бот (`bots/tg/handoff-tg.ts`).
 */
import type { VK } from "vk-io";
import { db } from "../shared/db";
import type { HandoffIo } from "../shared/handoff-sweep";
import { OPERATOR_MARK } from "../shared/pa-desk";
import { fetchSupportImage, supportChannelMode, type SupportTurn } from "../shared/support-ai";
import { managerWroteAfter, type VkDialogMessage } from "../shared/vk-api";
import { resumeSupport } from "./support-pause";

/** Переписка для модели: от старого к новому, реплики менеджера помечены. */
export function vkTurns(newestFirst: VkDialogMessage[]): SupportTurn[] {
  return [...newestFirst].reverse().flatMap((m): SupportTurn[] => {
    const text = m.text?.trim() || (m.attachments?.length ? "[фото/файл]" : "");
    if (!text) return [];
    if (!m.out) return [{ role: "user", text }];
    return [{ role: "assistant", text: m.admin_author_id ? `${OPERATOR_MARK} ${text}` : text }];
  });
}

export function vkHandoffs(vk: VK, groupId: number): HandoffIo {
  return {
    aiOn: async () => (await supportChannelMode(db, "vk_bot")) === "on",
    photo: fetchSupportImage,
    async look(vkId, h) {
      const { items = [] } = await vk.api.call("messages.getHistory", { group_id: groupId, peer_id: Number(vkId), count: 40 }) as { items?: VkDialogMessage[] };
      return { answered: managerWroteAfter(items, h.at) ? "менеджер" : null, turns: vkTurns(items) };
    },
    async send(vkId, _h, text) {
      await vk.api.messages.send({ peer_id: Number(vkId), message: text, random_id: Math.floor(Math.random() * 2 ** 31), dont_parse_links: true });
      // Бот молчал, чтобы не мешать человеку. Человек не пришёл — бот снова в разговоре.
      await resumeSupport(db, Number(vkId));
      return true;
    },
  };
}
