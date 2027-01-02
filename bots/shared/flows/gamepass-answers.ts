/* ─────────────────────────────────────────────────────────────────────────────
   Ответы на присланный геймпасс — экраны для TG и ВК (27.12.2026).

   Каждый отвечает на два вопроса: что с геймпассом и что сделать. Сначала итог
   обычными словами, потом не больше трёх шагов; из слов Roblox — только те, что
   человек увидит на экране. Проверка пасса и запись заказа — `gamepass-submit.ts`.

   Порядок причин «цена не та» — по частоте (владелец, 18.10.2026: «чаще всего
   цена реально не та, а потом уже рег. цена»): Managed pricing называем первым,
   только когда его подтвердил product-info.
   ───────────────────────────────────────────────────────────────────────── */

import { heldOrderBuyerHtml } from "../held-order-notice";
import { escapeHtml } from "../notify";
import { MAX_PASS_NET, boldMark, evenPairPrice, passCountText, passPriceChoice, passPriceRule, passPricesFor, passesText } from "../gamepass-plan";
import { QUEST, guideUrlFor } from "../gamepass-quest";
import { isWbCardCode } from "../order-code";
import { priceSteps, saleCheckSteps, saleSteps } from "../pass-steps";
import { nf, stepLines } from "../screen-look";
import { FLOW, urlButton, type FlowButton, type FlowScreen } from "./screen";


const statusButton: FlowButton = { id: FLOW.status, label: "📊 Статус заказа", tone: "primary" };
const guideButton = (wbCode: string): FlowButton => urlButton("📖 Инструкция", guideUrlFor(wbCode));

/** Под экраном с правкой: «сделаем сами» по ключу — если владелец пасса известен, — и инструкция. */
const fixRows = (wbCode: string, byKey?: boolean): FlowButton[][] => [
  ...(byKey ? [[{ id: QUEST.key, label: "🔑 Сделайте за меня", tone: "positive" as const }]] : []),
  [guideButton(wbCode)],
];

const lines = (...parts: string[]): string => parts.join("\n");

/* ── Геймпасс не подошёл ──────────────────────────────────────────────── */

export interface WrongPrice {
  wbCode: string;
  /** Нужная цена: для набора — цена ЭТОЙ части, а не всего заказа. */
  expected: number;
  actual: number;
  owner?: string | null;
  /** Managed pricing подтверждён product-info (не «скорее всего»). */
  managed?: boolean;
  /** `userBasePriceInRobux` — цена, которую покупатель поставил сам. */
  basePrice?: number | null;
  /** Цена относится к одной части набора. */
  part?: boolean;
  byKey?: boolean;
}

/** Цена не та: сколько стоит, сколько нужно и три шага, как поправить. */
export function wrongPriceScreen(o: WrongPrice): FlowScreen {
  const want = Math.round(o.expected);
  const now = Math.round(o.actual);
  const rows = fixRows(o.wbCode, o.byKey);
  if (o.managed) {
    const base = o.basePrice == null ? null : Math.round(o.basePrice);
    return {
      text: lines(
        "⚠️ <b>Roblox сам меняет цену вашего геймпасса</b>",
        "",
        `${base === null ? "Сейчас" : `Вы поставили <b>${base} R$</b>, а сейчас`} он стоит <b>${now} R$</b>. Пока так, выкупить его не получится.`,
        "",
        ...stepLines(priceSteps(want, true)),
      ),
      rows,
    };
  }
  return {
    text: lines(
      "🔎 <b>Проверили геймпасс — осталось поправить цену</b>",
      "",
      `✅ В продаже${o.owner ? `, аккаунт <b>${escapeHtml(o.owner)}</b>` : ""}`,
      `❌ Цена <b>${now} R$</b>, а нужно <b>${want} R$</b>${o.part ? " — это одна часть заказа" : ""}`,
      "",
      ...stepLines(priceSteps(want)),
    ),
    folds: [{
      title: `🤔 Ставили ${want}, а цена другая?`,
      lines: ["Значит, её меняет сам Roblox. На той же странице <b>Sales</b> выключите <b>Managed pricing</b>, снова впишите цену и нажмите <b>Save Changes</b>."],
      short: `🤔 Ставили ${want}, а цена другая? На странице Sales выключите Managed pricing и сохраните цену ещё раз.`,
    }],
    rows,
  };
}

/** Пасс не продаётся. `unsure` — Roblox не подтвердил продажу, но и не сказал «снят». */
export function notForSaleScreen(o: { wbCode: string; denomination: number; expected: number; wantsSet: boolean; unsure: boolean }): FlowScreen {
  const price = o.wantsSet ? passPriceChoice(o.denomination, boldMark) : `<b>${o.expected} R$</b>`;
  return {
    text: lines(
      o.unsure ? "🔎 <b>Roblox не подтверждает, что геймпасс продаётся</b>" : "🔎 <b>Геймпасс нашли, но он не продаётся</b>",
      "",
      // Закрытая игра — не помеха выкупу (11.12.2026).
      ...(o.unsure ? ["Чаще всего он снят с продажи или удалён. Закрытая игра не мешает, открывать её не нужно.", ""] : []),
      ...stepLines(o.unsure ? saleCheckSteps(price) : saleSteps(price)),
    ),
    rows: [[guideButton(o.wbCode)]],
  };
}

const OUT_OF = ["", "", "двух", "трёх", "четырёх"];

/**
 * Заказ больше 1500 одним пассом не закрыть (27.12.2026): вместо отказа — какую
 * цену поставить этому пассу и какой создать ещё. То же для чата WB, без
 * разметки, — `splitStepsText` (`gamepass-acceptance.ts`).
 */
export function splitScreen(o: { wbCode: string; orderAmount: number; byKey?: boolean }): FlowScreen {
  const prices = passPricesFor(o.orderAmount);
  const rest = prices.slice(1);
  const even = evenPairPrice(o.orderAmount);
  return {
    text: lines(
      `🧩 <b>Нужны ${passCountText(prices.length)} вместо одного</b>`,
      "",
      `С одного выкупаем до <b>${nf(MAX_PASS_NET)} R$</b>, поэтому ваши <b>${nf(o.orderAmount)} R$</b> соберём из ${OUT_OF[prices.length] ?? prices.length} — придёт ровно столько же.`,
      "",
      ...stepLines([
        `У этого поменяйте цену на <b>${prices[0]} R$</b>`,
        rest.length === 1 ? `Создайте ещё один — за <b>${rest[0]} R$</b>` : `Создайте ещё ${passesText(rest, boldMark)}`,
        "Пришлите ссылки сюда, можно по одной",
      ]),
    ),
    folds: [{
      title: "🤔 Где поменять цену?",
      lines: [
        "Откройте геймпасс в Roblox → <b>Sales</b>, впишите цену и нажмите <b>Save Changes</b>.",
        ...(even ? [`Подойдут и два геймпасса по <b>${even} R$</b>.`] : []),
      ],
      short: `Цена меняется в Roblox: геймпасс → Sales → Save Changes.${even ? ` Подойдут и два по ${even} R$.` : ""}`,
    }],
    rows: fixRows(o.wbCode, o.byKey),
  };
}

/** Roblox ответил, что такого пасса нет. */
export const passNotFoundScreen = (): FlowScreen => ({
  text: lines(
    "🔎 <b>Такого геймпасса в Roblox нет</b>",
    "",
    "Чаще всего ссылка ведёт на игру, а не на геймпасс, или он ещё не опубликован. Проще прислать его номер — <b>Pass ID</b>.",
  ),
  rows: [[{ id: QUEST.passid, label: "🔢 Где взять номер", tone: "positive" }]],
  support: { label: "💬 Написать нам", reason: "pass_not_found", hurdle: true },
});

/** Roblox молчит. Заказ больше 1500 без проверки не принять: непонятно, часть это или вся сумма. */
export const offlineRetryScreen = (wbCode: string, denomination: number): FlowScreen => ({
  text: lines("⏳ <b>Roblox сейчас не отвечает</b>", "", `Пришлите ссылку ещё раз через пару минут. ${passPriceRule(denomination, boldMark)}.`),
  rows: [[guideButton(wbCode)]],
  support: { label: "💬 Вопросы по заказу?", reason: "roblox_down", hurdle: true },
});

/** Roblox молчит, но пасс один на весь заказ: принимаем, цену сверит менеджер. */
export const offlineAcceptedScreen = (expected: number): FlowScreen => ({
  text: lines("⏳ <b>Roblox сейчас не отвечает</b>", "", `Проверим геймпасс сами и напишем. Важно одно: его цена — ровно <b>${expected} R$</b>.`),
  rows: [[statusButton]],
  support: { label: "💬 Вопросы по заказу?", reason: "roblox_down", hurdle: true },
});

/* ── Заказ ─────────────────────────────────────────────────────────────── */

export type RefusedCommit =
  | { kind: "duplicate" }
  | { kind: "claimed" }
  | { kind: "changed" }
  | { kind: "bad_split" }
  | { kind: "exists"; completed: boolean }
  | { kind: "error" };

/** Ответ на исход транзакции, кроме «принят» (тот — `gamepassAcceptedScreen`). */
export function commitResultScreen(result: RefusedCommit): FlowScreen {
  const dupe = { label: "💬 Если что-то не так", reason: "order_dupe" };
  switch (result.kind) {
    case "duplicate":
      // Не «застрял»: тот же пасс с сайта и из бота — штатный сценарий.
      return {
        text: "✅ <b>Этот геймпасс уже принят</b>\n\nЗаказ в очереди: выкупим и сразу напишем сюда.",
        rows: [[statusButton]], support: dupe,
      };
    case "changed":
      return {
        text: "🔄 <b>Заказ успел измениться</b>\n\nЭтот геймпасс к нему не привязали. Что с заказом сейчас — по кнопке ниже.",
        rows: [[statusButton]], support: { label: "💬 Написать в поддержку", reason: "general" },
      };
    case "claimed":
      return {
        text: "🔒 <b>Этот код уже активирован на другом аккаунте</b>\n\nЕсли карта ваша, напишите нам — разберёмся.",
        support: { label: "💬 Написать в поддержку", reason: "general" },
      };
    case "bad_split":
      return {
        text: "🧩 <b>Сумма геймпассов не сошлась с заказом</b>\n\nПроверим сами, чтобы вы получили ровно свою сумму.",
        support: { label: "💬 Написать нам", reason: "split_mismatch", hurdle: true },
      };
    case "exists":
      return result.completed
        ? {
          text: "✅ <b>Заказ по этому коду уже выполнен</b>\n\nОдин код — один заказ. Хотите ещё робуксов? Можно купить прямо здесь, без карты WB.",
          rows: [[{ id: FLOW.startDirect, label: "💎 Купить напрямую", tone: "positive" }]],
          support: dupe,
        }
        : {
          text: "✅ <b>Заказ по этому коду уже создан</b>\n\nОн в работе: выкупим и сразу напишем сюда.",
          rows: [[statusButton]], support: dupe,
        };
    case "error":
      return {
        text: "😕 <b>Не получилось сохранить заказ</b>\n\nПришлите геймпасс ещё раз через минуту. Не поможет — напишите нам.",
        support: { label: "💬 Написать в поддержку", reason: "general" },
      };
  }
}

/** Геймпасс есть, но заказ заморожен: выкуп ждёт проверки. */
export const heldOrderScreen = (reason: string | null, wbCode: string): FlowScreen => ({ text: heldOrderBuyerHtml(reason, wbCode), rows: [[statusButton]] });

/** «Геймпасс принят» — или, если заказ заморожен, честное «ждёт проверки». */
export function gamepassAcceptedScreen(o: { wbCode: string; amount: number; creator: string | null; parts: number; held: string | null }): FlowScreen {
  if (o.held) return heldOrderScreen(o.held, o.wbCode);
  const many = o.parts > 1;
  return {
    text: lines(
      `🎉 <b>${many ? "Геймпассы приняты" : "Геймпасс принят"}!</b>`,
      "",
      `<b>${nf(o.amount)} R$</b>${o.creator ? ` для <b>${escapeHtml(o.creator)}</b>` : ""} — в очереди на выкуп. Дальше всё делаем мы: выкупим и сразу напишем сюда.`,
      ...(isWbCardCode(o.wbCode) ? ["", `Код <code>${o.wbCode}</code>`] : []),
    ),
    folds: [{
      title: "❓ Что дальше и что проверить",
      lines: [
        "После выкупа робуксы попадут в <b>Pending</b> — это ожидание внутри Roblox, на баланс их переводит он сам.",
        `Пока не меняйте цену ${many ? "геймпассов" : "геймпасса"} и проверьте на странице <b>Sales</b>, что <b>Managed pricing</b> выключен: иначе Roblox поменяет цену сам и выкупить не получится.`,
      ],
      short: `⚙️ Пока не меняйте цену ${many ? "геймпассов" : "геймпасса"} и проверьте на странице Sales, что Managed pricing выключен: иначе выкупить не получится.`,
    }],
    picture: "passAccepted",
    rows: [[statusButton, { id: FLOW.menu, label: "👤 Моё меню", tone: "secondary" }]],
  };
}
