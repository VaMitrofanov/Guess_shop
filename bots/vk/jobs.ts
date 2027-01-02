/** Фоновые задачи ВК-бота. Исполнитель, замки и журнал — `bots/shared/jobs.ts`. */
import type { VK } from "vk-io";
import { db } from "../shared/db";
import { sweepHandoffs } from "../shared/handoff-sweep";
import { tally, type JobSpec } from "../shared/jobs";
import { syncOrderPins } from "../shared/order-pin";
import { inspectPaymentWorkerFromIndependentProcess } from "../shared/payment-worker-watchdog";
import { VkDialogLabelSync, loadVkLabelSnapshots } from "../shared/vk-dialog-labels";
import { vkHandoffs } from "./handoff-vk";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

export function vkJobs(vk: VK, groupId: number): JobSpec[] {
  const handoffs = vkHandoffs(vk, groupId);
  const jobs: JobSpec[] = [
    { name: "handoff-vk", title: "Клиент ВК ждёт человека", everyMs: MINUTE, firstMs: 75 * SECOND, run: () => sweepHandoffs("vk_bot", handoffs) },
    { name: "order-pins-vk", title: "Закреп заказа в ВК", everyMs: 2 * MINUTE, firstMs: MINUTE, run: () => syncVkPins(vk, groupId) },
  ];
  // Метки диалогов в «Сообщениях» сообщества: кто ждёт робуксы, кто пропал без пасса, кто в поддержке.
  if (process.env.VK_DIALOG_LABELS !== "off") {
    const labels = new VkDialogLabelSync({ call: (method, params) => vk.api.call(method, params) }, groupId);
    jobs.push({
      name: "vk-labels", title: "Метки диалогов ВК", everyMs: 2 * MINUTE, firstMs: 30 * SECOND,
      run: async () => {
        const r = await labels.run((vkIds) => loadVkLabelSnapshots(db, vkIds));
        return tally({ "меток поставлено": r.bound, "снято": r.unbound, "комментариев": r.notes });
      },
    });
  }
  // TG-бот лежит — о стоящей очереди оплат скажет ВК: у него свой хост и свой процесс.
  if (process.env.VK_WORKER_WATCHDOG_ENABLED !== "false") {
    jobs.push({ name: "payment-watchdog", title: "Сторож очереди оплат", everyMs: MINUTE, firstMs: 10 * SECOND, run: () => inspectPaymentWorkerFromIndependentProcess() });
  }
  return jobs;
}

/**
 * Живой закреп заказа (`order-pin.ts`): правим карточку на месте; ВК не даёт
 * править (старое сообщение) — новая карточка и закреп её. Писать человеку нельзя
 * (901 и т. п.) — стадию двигаем, не бьёмся вечно.
 */
async function syncVkPins(vk: VK, groupId: number): Promise<string | null> {
  const updated = await syncOrderPins(db, "VK", async (pin, text) => {
    const peer_id = Number(pin.chatId);
    if (pin.cmid) {
      try {
        await vk.api.call("messages.edit", { peer_id, conversation_message_id: pin.cmid, message: text, group_id: groupId, keep_forward_messages: 1 });
        return {};
      } catch { /* ниже — новая карточка */ }
    }
    try {
      const sent = (await vk.api.call("messages.send", { peer_ids: String(peer_id), random_id: Math.floor(Math.random() * 2 ** 31), message: text })) as Array<{ conversation_message_id?: number }>;
      const cmid = sent?.[0]?.conversation_message_id;
      if (cmid) await vk.api.call("messages.pin", { peer_id, conversation_message_id: cmid }).catch(() => undefined);
      return { cmid };
    } catch (err) {
      const code = (err as { code?: number })?.code;
      if (code === 901 || code === 900 || code === 902 || code === 7) {
        console.warn(`[order-pin] VK ${pin.code}: писать нельзя (${code})`);
        return {};
      }
      throw err;
    }
  });
  return tally({ "обновлено закрепов": updated });
}
