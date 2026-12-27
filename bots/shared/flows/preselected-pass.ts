/* ─────────────────────────────────────────────────────────────────────────────
   Пасс уже выбран на сайте — один сценарий на TG и ВК (волна 2, 14.12.2026;
   были `offerPreselectedGamepass` и `vkOfferPreselectedGamepass`, 53 %).

   Человек выбрал геймпасс на сайте (`WbCode.selectedGamepassId`) и пришёл в
   бот. Заказ уже оформлен — так и говорим; нет — одна кнопка «✅ Да, выкупаем»
   ведёт в обычный приём пасса (`gp_pick`, полная проверка). `false` — показывать
   нечего (или упали): бот покажет обычное приветствие.
   ───────────────────────────────────────────────────────────────────────── */

import type { PrismaClient } from "@prisma/client";
import { errText } from "../buyer-step";
import { expectedGamepassPrice, needsSplit } from "../gamepass-plan";
import { placedOrderScreen } from "./order-start";
import { FLOW, urlButton, type FlowPlatform, type FlowScreen } from "./screen";
import { nf } from "../screen-look";
import { exactCode } from "../search-keys";

export type PreselectedPassDb = Pick<PrismaClient, "wbCode" | "wbOrder">;

/** `passPrice` — `null`, когда заказ больше 1500 R$ и одним геймпассом не закрывается. */
export const preselectedScreen = (o: { gpId: string; amount: number; passPrice: number | null; guideUrl: string }): FlowScreen => ({
  text: `🎯 <b>Геймпасс вы уже выбрали на сайте</b>\n\n${o.passPrice === null
    ? `Проверим, хватит ли его на заказ в <b>${nf(o.amount)} R$</b>?`
    : `Выкупаем его за <b>${o.passPrice} R$</b>?`}`,
  rows: [
    [{ id: FLOW.gpPick(o.gpId), label: o.passPrice === null ? "✅ Да, проверить" : `✅ Да, за ${o.passPrice} R$`, tone: "positive" }],
    [{ id: FLOW.findGp, label: "🔎 Другой", tone: "secondary" }, { ...urlButton("📖 Инструкция", o.guideUrl), tone: "secondary" }],
  ],
});

export async function offerPreselectedPass(
  db: PreselectedPassDb,
  ch: { platform: FlowPlatform; show(screen: FlowScreen): Promise<void> },
  input: { code: string; amount: number; guideUrl: string },
): Promise<boolean> {
  const { code, amount, guideUrl } = input;
  try {
    if (!code) return false;
    const wbCode = await db.wbCode.findFirst({
      where: { code: exactCode(code) },
      select: { selectedGamepassId: true },
    });
    const gpId = wbCode?.selectedGamepassId ? String(wbCode.selectedGamepassId) : "";
    if (!/^\d{3,15}$/.test(gpId)) return false;

    // Заказ уже оформлен с сайта.
    const order = await db.wbOrder.findFirst({
      where: { wbCode: exactCode(code) },
      select: { id: true, status: true },
    });
    if (order && order.status !== "AWAITING_GAMEPASS" && order.status !== "REJECTED") {
      await ch.show(placedOrderScreen({ code, done: order.status === "COMPLETED" }));
      return true;
    }

    // Иначе — выкупить выбранный одной кнопкой. Больше 1500 на руки один пасс не
    // закроет: тот же приём проверит его и доберёт набор.
    const passPrice = needsSplit(amount) ? null : expectedGamepassPrice(amount);
    await ch.show(preselectedScreen({ gpId, amount, passPrice, guideUrl }));
    return true;
  } catch (err: unknown) {
    console.error(`[${ch.platform}] offerPreselectedGamepass:`, errText(err));
    return false;
  }
}
