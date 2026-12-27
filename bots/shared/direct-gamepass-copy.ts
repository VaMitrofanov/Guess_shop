/* ─────────────────────────────────────────────────────────────────────────────
   Что бот говорит покупателю про геймпасс в прямом заказе.

   Один текст на TG и VK: расхождение здесь означает, что два канала объясняют
   человеку разные правила про одни и те же деньги.

   Порядок путей задан владельцем 08.09.2026 и обратен прежнему: сначала ключ
   («один раз и забыл»), потом инструкция, и только потом «пасс уже есть».
   Раньше первым везде стоял «создам сам» — самый долгий путь предлагался как
   основной, а самый быстрый прятался вторым.
   ───────────────────────────────────────────────────────────────────────── */

import { MAX_PASS_NET, boldMark, needPhrase, needsSplit, netFromPrice, neededPassesText, passPricesFor, passShortText } from "./gamepass-plan";
import type { DirectRequote } from "./direct-requote";

/** Шаг бонуса: что изменится в пассе, если взять бонус. */
export function bonusPassLine(totalAmount: number, amount: number, mark?: (text: string) => string): string {
  const without = needsSplit(amount) ? neededPassesText(amount) : passShortText(amount).replace("геймпасс ", "");
  return needsSplit(totalAmount)
    ? `С бонусом нужны ${neededPassesText(totalAmount, mark)} (без бонуса — ${without}).`
    : `С бонусом цена геймпасса — ${passShortText(totalAmount, mark).replace("геймпасс ", "")} (без бонуса — ${without}).`;
}

/** Продажа ключа: почему это лучший путь. Одна формулировка на все экраны. */
const KEY_PITCH_LINES = [
  "🔑 <b>Сделаем за вас</b> — самый быстрый путь",
  "Пришлёте один ключ из Roblox — создадим геймпасс сами, с точной ценой.",
  "• ключ делается прямо с телефона, в приложении Roblox — компьютер не нужен",
  "• пароль не нужен, ключ отзывается в любой момент",
  "• <b>один раз настроил — и про геймпассы можно забыть</b>: следующие заказы будут создаваться сами",
  "• минута против 3–5 минут ручной возни и цены, которую легко ошибиться",
] as const;


/**
 * Пасс есть, но он не под этот заказ.
 *
 * Ключевая мысль: мы не отказываем. У пасса есть своя честная цена заказа, и мы
 * её называем — человек решает, ехать на неё или поправить пасс.
 */
export function priceMismatchText(opts: {
  passRobux: number;
  totalAmount: number;
  requote: DirectRequote | null;
  plain?: boolean;
}): string {
  const { passRobux, totalAmount, requote } = opts;
  const net = netFromPrice(passRobux);
  const need = needPhrase(passPricesFor(totalAmount), boldMark);
  const lines = [
    `⚠️ <b>Этот геймпасс — под другой объём</b>`,
    "",
    needsSplit(net)
      ? `Ваш пасс стоит <b>${passRobux} R$</b> — это ${net} R$ на руки. С одного геймпасса мы выкупаем не больше ${MAX_PASS_NET} R$ на руки.`
      : `Ваш пасс стоит <b>${passRobux} R$</b>. Roblox удерживает 30%, поэтому за него вы получите <b>${net} R$</b>, а не ${totalAmount}.`,
    "",
  ];
  if (requote) {
    lines.push(
      `Два варианта — оба рабочие:`,
      "",
      `1️⃣ <b>Едем на ${requote.totalAmount} R$</b> за <b>${requote.rublePrice} ₽</b> — ничего менять не нужно, пасс уже готов.`,
      `2️⃣ Оставить ${totalAmount} R$ — тогда ${need}.`,
    );
  } else {
    lines.push(`Для заказа на ${totalAmount} R$ ${need}.`);
  }
  lines.push("", ...KEY_PITCH_LINES);
  const text = lines.join("\n");
  return opts.plain ? text.replace(/<\/?b>/g, "") : text;
}

