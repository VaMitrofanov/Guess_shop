/* ─────────────────────────────────────────────────────────────────────────────
   🛒 Уведы о шагах заказа — одна форма на TG и ВК (26.12.2026).

   Каждый канал писал их сам, и пары разошлись: заявка из ВК приходила без
   клиента, отмена — без кода и ссылки на диалог, скриншот отзыва от незнакомца —
   без самого скриншота. Функции отдают готовые аргументы `sendAdminNotice`.

   `buyer` — готовый HTML (имя со ссылкой на диалог), остальное экранируем здесь.
   ───────────────────────────────────────────────────────────────────────── */

import type { NoticeArgs } from "./admin-notice";
import { expectedGamepassPrice, needsSplit, passPricesFor, passesText } from "./gamepass-plan";
import { escapeHtml } from "./notify";
import { orderRef } from "./notify-format";

type Channel = "TG" | "VK";
const CHANNEL: Record<Channel, string> = { TG: "📱 TG", VK: "📘 VK" };
const rub = (n: number) => `${n.toLocaleString("ru-RU")} ₽`;
const robux = (n: number) => `${n.toLocaleString("ru-RU")} R$`;

/** Код введён, заказ создан, пасса ещё нет. Хроника: в беседу — только при `chronicleInChat()`. */
export function codeActivatedNotice(input: { channel: Channel; code: string; amount: number; buyer: string; source?: string | null }): NoticeArgs {
  return [{
    marker: "waiting",
    zone: input.source === "WB_DBS" ? "DBS" : "WB",
    title: "код активирован — ждём геймпасс",
    lines: [
      orderRef({ code: input.code, denomination: input.amount }, [needsSplit(input.amount) ? passesText(passPricesFor(input.amount)) : `пасс на ${robux(expectedGamepassPrice(input.amount))}`]),
      `${CHANNEL[input.channel]} · ${input.buyer}`,
    ],
  }, { code: input.code }];
}

/**
 * Прямой заказ собран, клиент выбирает оплату. Тихо, пока всё сходится; громко —
 * если пасс не на ту цену или принадлежит не тому, кого назвал клиент.
 */
export function intentNotice(input: {
  channel: Channel;
  buyer: string;
  nick: string;
  totalAmount: number;
  rublePrice: number;
  /** Цена пасса у Roblox; не отдал — null. */
  passPrice: number | null | undefined;
  needPrice: number;
  /** Набор: каждую часть бот уже сверил. */
  parts?: ReadonlyArray<{ amount: number; price: number }> | null;
  ownerSwitchedFrom?: string | null;
}): NoticeArgs {
  const split = input.parts && input.parts.length > 1 ? input.parts : null;
  const priceOff = !split && input.passPrice != null && Math.abs(input.passPrice - input.needPrice) > 2;
  const check = priceOff || Boolean(input.ownerSwitchedFrom);
  const pass = split
    ? `🧩 Набор: <b>${split.map((p) => p.amount).join(" + ")} R$</b> · пассы ${split.map((p) => p.price).join(" + ")} R$, каждый сверен`
    : priceOff ? `⚠️ Пасс <b>${robux(input.passPrice!)}</b>, а нужен <b>${robux(input.needPrice)}</b>`
    : input.passPrice == null ? `🎫 Пасс на ${robux(input.needPrice)}, цену Roblox не отдал`
    : `🎫 Пасс ${robux(input.passPrice)} — сходится`;
  return [{
    marker: check ? "action" : "progress",
    zone: "ПРЯМОЙ",
    title: check ? "новая заявка — проверьте пасс" : "новая заявка, клиент выбирает оплату",
    lines: [
      `<b>${robux(input.totalAmount)}</b> · ${rub(input.rublePrice)} · ник <code>${escapeHtml(input.nick)}</code>`,
      pass,
      input.ownerSwitchedFrom && `⚠️ Клиент назвал ${escapeHtml(input.ownerSwitchedFrom)}, а пасс у ${escapeHtml(input.nick)} — робуксы получит владелец пасса`,
      `${CHANNEL[input.channel]} · ${input.buyer}`,
    ],
  }];
}

/** Клиент передумал до оплаты: заявка ещё без кода. */
export function intentCancelledNotice(input: { channel: Channel; buyer: string; nick: string; totalAmount: number }): NoticeArgs {
  return [{
    marker: "cancelled",
    zone: "ПРЯМОЙ",
    title: "заявка отменена покупателем",
    lines: [`<b>${robux(input.totalAmount)}</b> · ник <code>${escapeHtml(input.nick)}</code> · ${CHANNEL[input.channel]} · ${input.buyer}`],
  }];
}

/** Клиент отменил неоплаченный прямой заказ. */
export function directCancelledNotice(input: {
  channel: Channel;
  buyer: string;
  code: string;
  amount: number;
  refund?: { bonusRobux: number; discountKopecks: number };
}): NoticeArgs {
  const back = [
    input.refund?.bonusRobux ? `бонус ${robux(input.refund.bonusRobux)}` : null,
    input.refund?.discountKopecks ? `скидку ${rub(input.refund.discountKopecks / 100)}` : null,
  ].filter(Boolean).join(" и ");
  return [{
    marker: "cancelled",
    zone: "ПРЯМОЙ",
    title: "заказ отменён покупателем",
    lines: [
      orderRef({ code: input.code, denomination: input.amount }, [CHANNEL[input.channel], input.buyer]),
      back && `♻️ Вернули на счёт ${back}`,
    ],
  }, { code: input.code }];
}

/** Скриншот отзыва есть, а карточки с кнопками «начислить / отклонить» не будет — смотреть глазами. */
export function reviewByHandNotice(input: { channel: Channel; buyer: string; why: string; code?: string | null; photoUrl?: string | null }): NoticeArgs {
  return [{
    marker: "action",
    zone: "ОТЗЫВ",
    title: "скриншот отзыва — проверьте вручную",
    lines: [
      input.code ? orderRef({ code: input.code }, [CHANNEL[input.channel], input.buyer]) : `${CHANNEL[input.channel]} · ${input.buyer}`,
      `⚠️ ${input.why}`,
      input.photoUrl && `🖼 <a href="${escapeHtml(input.photoUrl)}">Скриншот</a>`,
    ],
  }, { code: input.code }];
}
