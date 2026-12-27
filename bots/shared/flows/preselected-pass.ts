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
import { FLOW, urlButton, type FlowPlatform, type FlowScreen } from "./screen";
import { exactCode } from "../search-keys";

export type PreselectedPassDb = Pick<PrismaClient, "wbCode" | "wbOrder">;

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
      await ch.show({
        text:
          `✅ <b>Заказ уже оформлен</b> — ваш геймпасс принят! 🙌\n\n` +
          `🔑 Код ВБ: <code>${code}</code>\n` +
          `📊 Слежу за статусом: приняли → выкупаем → готово ✨\n\n` +
          `Как только выкупим — сразу напишу сюда.`,
        rows: [
          [{ id: FLOW.status, label: "📊 Мой заказ", tone: "positive" }],
          [{ id: FLOW.startDirect, label: "💎 Купить ещё напрямую", tone: "primary" }],
        ],
      });
      return true;
    }

    // Иначе — выкупить выбранный одной кнопкой. Больше 1500 на руки один пасс не
    // закроет: тот же приём проверит его и доберёт набор.
    const passPrice = needsSplit(amount) ? null : expectedGamepassPrice(amount);
    await ch.show({
      text:
        `🎯 Вы уже выбрали геймпасс на сайте!\n\n` +
        (passPrice === null
          ? `Собираем из него заказ на <b>${amount} R$</b>? Жмите «✅ Да» — проверю и скажу, хватает ли.`
          : `Выкупаем его за <b>${passPrice} R$</b>? Жмите «✅ Да» — проверю и оформлю заказ.`),
      rows: [
        [{ id: FLOW.gpPick(gpId), label: passPrice === null ? "✅ Да, проверить" : `✅ Да, выкупаем (${passPrice} R$)`, tone: "positive" }],
        [{ id: FLOW.findGp, label: "🔎 Выбрать другой геймпасс", tone: "primary" }],
        [urlButton("📖 Инструкция", guideUrl)],
      ],
    });
    return true;
  } catch (err: unknown) {
    console.error(`[${ch.platform}] offerPreselectedGamepass:`, errText(err));
    return false;
  }
}
