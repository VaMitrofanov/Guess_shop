/* ─────────────────────────────────────────────────────────────────────────────
   Сообщения клиенту о его заказе, которые отправляют менеджер (из бота, TWA и
   сайта) и фоновые задачи, — одни и те же экраны (27.12.2026; до этого у бота и сайта были свои
   копии, и обе советовали «открыть игру», хотя закрытая игра выкупу не мешает).

   Код ВБ — единственный номер, который человек знает: внутренние коды прямых и
   ручных заказов не показываем.
   ───────────────────────────────────────────────────────────────────────── */

import { boldMark, needText, passPricesFor } from "./gamepass-plan";
import { HAVE_PASS_LABEL, QUEST, guideUrlFor, questKeyFailScreen } from "./gamepass-quest";
import { gamepassAcceptedScreen } from "./flows/gamepass-answers";
import { orderStartScreen } from "./flows/order-start";
import { FLOW, urlButton, type FlowScreen } from "./flows/screen";
import { escapeHtml } from "./notify";
import { isWbCardCode } from "./order-code";
import { priceSteps, saleSteps } from "./pass-steps";
import { stepLines } from "./screen-look";

const nf = (n: number): string => n.toLocaleString("ru-RU");
const orderLine = (code: string, amount: number): string =>
  `📦 Заказ на <b>${nf(amount)} R$</b>${isWbCardCode(code) ? ` · код <code>${escapeHtml(code)}</code>` : ""}`;

/** Заказ вернули: что не так и как продолжить. `reason` — словами менеджера. */
export function orderRejectedScreen(o: { code: string; amount: number; reason?: string | null }): FlowScreen {
  const reason = o.reason && o.reason !== "не указана" ? o.reason.trim().replace(/[.\s]+$/, "") : null;
  const prices = passPricesFor(o.amount);
  return {
    text: [
      "🔄 <b>В заказе нужно кое-что поправить</b>",
      "",
      orderLine(o.code, o.amount),
      ...(reason ? [`💬 ${escapeHtml(reason)}.`] : []),
      "",
      `${needText(prices, boldMark)}. Проверьте, что ${prices.length > 1 ? "они выставлены" : "он выставлен"} на продажу.`,
      "",
      "Нажмите кнопку ниже — посмотрим ваш аккаунт и поможем исправить.",
    ].join("\n"),
    rows: [
      [{ id: FLOW.resubmit(o.code, o.amount), label: "🔄 Исправить заказ", tone: "positive" }],
      [urlButton("📖 Инструкция", guideUrlFor(o.code))],
    ],
    support: { label: "💬 Нужна помощь?", reason: "rejected" },
  };
}

/** Roblox стал сам менять цену геймпасса — нужен другой. */
export const passNeededAgainScreen = (o: { code: string; price: number }): FlowScreen => ({
  text: [
    "🔄 <b>Нужен новый геймпасс</b>",
    "",
    `Roblox стал сам менять цену прежнего${isWbCardCode(o.code) ? ` (заказ <code>${escapeHtml(o.code)}</code>)` : ""}, и выкупить его за вашу сумму не получится. Робуксы никуда не делись — заменим геймпасс, и заказ продолжится.`,
    "",
    `Нужен геймпасс за <b>${o.price} R$</b>. Сделаем его за вас по ключу или пришлите свой — ссылкой или номером.`,
  ].join("\n"),
  folds: [{
    title: "🤔 Делаете сами?",
    lines: ["Не включайте <b>Managed pricing</b> и региональные цены: из-за них Roblox и меняет цену."],
    short: "Делаете сами — не включайте Managed pricing: из-за него Roblox и меняет цену.",
  }],
  rows: [[{ id: QUEST.nick, label: "🔎 Проверить аккаунт", tone: "positive" }], [{ id: QUEST.passid, label: HAVE_PASS_LABEL, tone: "secondary" }]],
});

/**
 * Геймпасс создали мы — ключом клиента. От него больше ничего не нужно; цен и
 * числа пассов не называем (владелец, 14.12.2026: «приняли, создали, выкупили»).
 */
export const passCreatedScreen = (o: { code: string; nick: string; many: boolean }): FlowScreen => ({
  text: [
    `🎉 <b>Сделали за вас — ${o.many ? "геймпассы готовы" : "геймпасс готов"}</b>`,
    "",
    `Создали ${o.many ? "их" : "его"} на аккаунте <b>${escapeHtml(o.nick)}</b> по ключу, который вы нам прислали. От вас больше ничего не нужно: заказ в очереди, выкупим и сразу напишем сюда.`,
    ...(isWbCardCode(o.code) ? ["", `Код <code>${escapeHtml(o.code)}</code>`] : []),
  ].join("\n"),
  picture: "passAccepted",
  rows: [[{ id: FLOW.status, label: "📊 Статус заказа", tone: "primary" }]],
});

/** Клиент поправил ключ, но прав ещё не хватает: тот же экран, что и при отказе ключа. */
export function keyStillWaitsScreen(o: { code: string; fault: string | null; scopes: string[] }): FlowScreen {
  const placeHelp = o.fault === "no_universe" || o.fault === "games_hidden" ? o.fault : undefined;
  const screen = questKeyFailScreen({
    verdict: { title: "", text: "", retry: true, saved: true, ...(placeHelp ? { placeHelp } : { fixScope: o.fault ?? "bad_scope" }) },
    wbCode: o.code,
    scopes: o.scopes,
  });
  return { ...screen, text: `👀 Видим, что вы поправили ключ — осталось чуть-чуть.\n\n${screen.text}` };
}

/** Нашли подходящий геймпасс на аккаунте клиента сами: присылать ничего не нужно. */
export const passFoundScreen = (o: { code: string; nick: string; prices: number[] }): FlowScreen => ({
  text: [
    `🎉 <b>Нашли ${o.prices.length > 1 ? "ваши геймпассы" : "ваш геймпасс"}</b>`,
    "",
    `На аккаунте <b>${escapeHtml(o.nick)}</b> есть ${o.prices.length > 1 ? "геймпассы" : "геймпасс"} за <b>${o.prices.join(" + ")} R$</b> — то, что нужно. Заказ в очереди: выкупим и сразу напишем сюда.`,
    "",
    "Присылать ничего не нужно. Цену пока не меняйте.",
    ...(isWbCardCode(o.code) ? ["", `Код <code>${escapeHtml(o.code)}</code>`] : []),
  ].join("\n"),
  picture: "passAccepted",
  rows: [[{ id: FLOW.status, label: "📊 Статус заказа", tone: "primary" }]],
});

/** Принятый геймпасс изменился: сняли с продажи или поменялась цена. Исправленный заметим сами. */
export const passBrokenScreen = (o: { kind: "off_sale" | "price"; code: string; price: number; was?: number | null }): FlowScreen => ({
  text: [
    ...(o.kind === "off_sale"
      ? ["🔧 <b>Геймпасс снят с продажи</b>", "", "Пока он не продаётся, выкупить его не получится."]
      : ["🔧 <b>Цена геймпасса изменилась</b>", "", `Сейчас <b>${o.was ? `${nf(o.was)} R$` : "другая"}</b>, а для заказа нужно <b>${nf(o.price)} R$</b>.`]),
    "",
    // Последний шаг («пришлите ссылку ещё раз») не нужен: очередь проверяет пассы сама.
    ...stepLines((o.kind === "off_sale" ? saleSteps(boldMark(`${o.price} R$`)) : priceSteps(o.price)).slice(0, 2)),
    "",
    "Поправите — увидим сами и выкупим, писать нам не нужно.",
  ].join("\n"),
  rows: [[urlButton("📖 Инструкция", guideUrlFor(o.code))]],
  support: { label: "💬 Нужна помощь?", reason: "pass_changed" },
});

/**
 * Заказ завёл или перенёс менеджер: клиент видит обычное начало, а не «за вас
 * что-то сделали руками» (владелец, 04.07.2026).
 */
export const orderLinkedScreen = (o: { code: string; amount: number; hasPass: boolean; nick?: string | null }): FlowScreen =>
  o.hasPass
    ? gamepassAcceptedScreen({ wbCode: o.code, amount: o.amount, creator: o.nick ?? null, parts: 1, held: null })
    : orderStartScreen({ reason: "activated", code: o.code, amount: o.amount, nick: null });
