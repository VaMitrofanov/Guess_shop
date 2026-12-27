/**
 * Заказ выкуплен — ДВА сообщения (Ф5, 12.07.2026):
 *
 *  • `done` — всем и всегда: робуксы уже в Roblox, что будет дальше, как их
 *    увидеть (`flows/pending.ts`). Никакой рекламы.
 *  • `more` — следом, отдельно, по приоритету:
 *      1. WB-заказ, за который ещё не было бонуса, — только «коды без ожидания».
 *         Об отзыве просим ПОСЛЕ «✅ Робуксы поступили» (13.12.2026): просьба,
 *         пока человек не видел робуксов, приносила ★1 «где робуксы»;
 *      2. бонус уже на счёте → сколько и до какого числа;
 *      3. повторный WB-клиент → закрытый формат для постоянных;
 *      4. прямой заказ → спасибо (+скидка 60 ₽, если её начислила политика
 *         `direct-discount.ts` — один раз за всё время).
 *    Во всех четырёх свёрнуто «как в следующий раз без ожидания» — четыре
 *    места, где взять код (19.11.2026).
 *
 * Шлют бот (`notifyUserCompleted` в `bots/tg/handlers.ts`) и сайт
 * (`src/lib/twa-notify.ts`) — одним `sendClientScreen`.
 */

import { boughtScreen, codesFold } from "./flows/pending";
import { FLOW, type FlowButton, type FlowScreen } from "./flows/screen";
import { fmtDateRu } from "./robux-eta";
import { nf } from "./screen-look";
import { codesTip } from "./robux-wait";
export { fmtDateRu };

export interface CompletedMessagesInput {
  isDirectOrder: boolean;
  /** Все COMPLETED-заказы юзера (включая этот). */
  completedCount: number;
  /** Номинал заказа — столько должно стоять в Pending Robux (24.10.2026). */
  amount?: number | null;
  /** user.reviewBonusGrantedAt — бонус сейчас на балансе (крон обнуляет по истечении). */
  bonusGrantedAt: Date | null;
  /** user.balance (R$ бонуса). */
  bonusBalance: number;
  /** WbCode этого заказа существует и reviewBonusClaimed=false (WB-код, отзыв ещё не оплачен). */
  codeUnclaimed: boolean;
  /** Скидка 60 ₽ действительно начислена этим завершением (решение принимает
   *  `bots/shared/direct-discount.ts`, начисление — там же). Ровно один раз за
   *  всё время, поэтому текст «дарим скидку» больше не может повториться. */
  discountGranted: boolean;
  /** Ник Roblox заказа. */
  nick?: string | null;
}

export interface CompletedMessages {
  kind: "review_pitch" | "bonus_reminder" | "tier2" | "thanks";
  done: FlowScreen;
  more: FlowScreen;
}

const BONUS_EXPIRY_DAYS = 30; // = REVIEW_BONUS_EXPIRY_DAYS (review-eligibility.ts)

const direct = (label: string): FlowButton => ({ id: FLOW.startDirect, label, tone: "positive" });
const codes: FlowButton = { id: FLOW.codes, label: "⚡ Коды без ожидания", tone: "primary" };

export function buildCompletedMessages(inp: CompletedMessagesInput): CompletedMessages {
  const done = boughtScreen({ amount: inp.amount, nick: inp.nick });
  const say = (kind: CompletedMessages["kind"], title: string, lines: string[], main: FlowButton): CompletedMessages => ({
    kind, done,
    more: { text: [`<b>${title}</b>`, "", ...lines].join("\n"), folds: [codesFold], rows: [[main], [codes]] },
  });

  if (!inp.isDirectOrder && !inp.bonusGrantedAt && inp.codeUnclaimed) {
    return {
      kind: "review_pitch", done,
      more: {
        text: `⚡ <b>Хотите в следующий раз без ожидания?</b>\n\n${codesTip(true)}`,
        rows: [[{ ...codes, tone: "positive" }], [{ ...direct("💎 Купить напрямую"), tone: "secondary" }]],
      },
    };
  }

  if (inp.bonusGrantedAt) {
    const until = fmtDateRu(new Date(inp.bonusGrantedAt.getTime() + BONUS_EXPIRY_DAYS * 86_400_000));
    return say("bonus_reminder", `🎁 У вас бонус ${nf(inp.bonusBalance > 0 ? inp.bonusBalance : 100)} R$ — до ${until}`,
      ["Он сам добавится к следующей прямой покупке: в боте или на robloxbank.ru. К картам Wildberries бонус не применяется."], direct("💎 Потратить бонус"));
  }

  const nth = `💛 Это ваш ${inp.completedCount}-й заказ. Спасибо за доверие!`;
  if (!inp.isDirectOrder && inp.completedCount > 1) {
    return say("tier2", nth, [
      "Постоянным клиентам открываем закрытый формат:",
      "• не нужно ждать карт на Wildberries",
      "• самый выгодный курс, без лишних комиссий",
      "• персональное обслуживание",
      "",
      "Напишите нам: <a href=\"https://t.me/RobloxBank_PA\">@RobloxBank_PA</a>. Есть идеи, что улучшить, — тоже пишите, читаем каждое сообщение.",
    ], direct("💎 Купить напрямую"));
  }

  const discount = inp.discountGranted ? ["💰 Дарим вам скидку <b>60 ₽</b> на следующий заказ.", ""] : [];
  return inp.completedCount > 1
    ? say("thanks", nth, [...discount, "Всё ли было удобно? Напишите нам — читаем каждое сообщение."], direct("💎 Купить напрямую"))
    : say("thanks", "💛 Спасибо, что выбрали RobloxBank!", [...discount, "Захотите ещё — мы всегда здесь."], direct("💎 Купить напрямую"));
}
