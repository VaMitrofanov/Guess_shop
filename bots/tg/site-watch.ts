/** Сайт молчит — говорим в беседу админов. Спрашиваем из Амстердама: сайт и ВК-бот живут в Москве. */
import { sendAdminNotice } from "../shared/admin-notice";
import { http } from "../shared/http";
import { OutageAlarm } from "../shared/outage-alarm";
import { spanRu } from "../shared/span";

const SITE = (process.env.WEB_BASE_URL ?? "https://robloxbank.ru").trim().replace(/\/$/, "");

const alarm = new OutageAlarm(async ({ down, silentMs }) => await sendAdminNotice(down
  ? { marker: "urgent", zone: "СИСТЕМА", title: `сайт не отвечает ${spanRu(silentMs)}`, lines: ["Проверьте сервер в Москве: там же стоит и бот ВКонтакте"] }
  : { marker: "done", zone: "СИСТЕМА", title: "сайт снова отвечает", lines: [`Не отвечал ${spanRu(silentMs)}`] }, { topic: "action" }) > 0);

let okAt = Date.now();

export async function watchSite(now: () => number = Date.now): Promise<string | null> {
  const ok = await http(`${SITE}/api/health`, { timeoutMs: 15_000 }).then((response) => response.ok, () => false);
  if (ok) okAt = now();
  await alarm.tick(now() - okAt);
  return ok ? null : "сайт не ответил";
}
