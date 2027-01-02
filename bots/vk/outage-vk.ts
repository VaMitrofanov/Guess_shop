/**
 * База молчит — пишем руководителям сообщества в ВК. Список людей и отправку даёт
 * сам ВК: ни база, ни Telegram для этого не нужны (`bots/shared/outage-alarm.ts`).
 */
import type { VK } from "vk-io";
import { OutageAlarm, type Outage } from "../shared/outage-alarm";
import { spanRu } from "../shared/span";

export const outageText = ({ down, silentMs }: Outage): string => down
  ? [
    `🔴 База не отвечает уже ${spanRu(silentMs)}`,
    "",
    "Стоят сайт, бот в Telegram и заказы. Проверьте сервер в Амстердаме: 27 декабря его отключали за неоплаченный счёт.",
    "",
    "Когда связь вернётся, напишем сюда же.",
  ].join("\n")
  : `✅ База снова отвечает. Связи не было ${spanRu(silentMs)}.`;

export function vkOutageAlarm(vk: VK, groupId: number): OutageAlarm {
  return new OutageAlarm(async (outage) => {
    const { items = [] } = await vk.api.call("groups.getMembers", { group_id: groupId, filter: "managers" }) as { items?: Array<{ id: number }> };
    const sent = await Promise.all(items.map(({ id }) =>
      vk.api.messages.send({ peer_id: id, message: outageText(outage), random_id: Math.floor(Math.random() * 2 ** 31) }).then(() => true, () => false)));
    console.warn(`[outage] база ${outage.down ? "молчит" : "вернулась"} (${spanRu(outage.silentMs)}), сказали: ${sent.filter(Boolean).length} из ${sent.length}`);
    return sent.some(Boolean);
  });
}
