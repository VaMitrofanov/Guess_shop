/* ─────────────────────────────────────────────────────────────────────────────
   Прямой заказ: сумма → бонус → ник → проверка. Экраны одни на TG и ВК (27.12.2026).

   Раньше каждый бот собирал их сам: «● ● ○ ○ ○ Шаг 2/5 · Бонус», столбики с
   чертой «━━━», «Ваш курс 0.880 ₽/R$». Человеку нужно три вещи: сколько придёт,
   куда и сколько заплатить — остальное в свёрнутой строке или на следующем шаге.

   Экраны геймпасса — `direct-plan.ts`, оплаты — `flows/direct-pay.ts`.
   ───────────────────────────────────────────────────────────────────────── */

import type { UnfinishedCorridorOrder } from "../corridor-guard";
import { bonusPassLine } from "../direct-gamepass-copy";
import { directManagedPriceLine, directPartsLines } from "../direct-plan";
import { boldMark, type PlanPart } from "../gamepass-plan";
import { QUEST, guideUrlFor } from "../gamepass-quest";
import { escapeHtml } from "../notify";
import { CUSTOM_MAX, CUSTOM_MIN, DIRECT_PACKS, directPrice, fmtRub } from "../retail-pricing";
import { nf } from "../screen-look";
import { whereNickFold } from "./order-start";
import { FLOW, urlButton, type FlowButton, type FlowPlatform, type FlowScreen } from "./screen";

/** «Назад» и «Отменить» — внизу каждого шага. */
export const leaveRow: FlowButton[] = [
  { id: FLOW.directBack, label: "◀️ Назад", tone: "secondary" },
  { id: FLOW.directCancel, label: "❌ Отменить", tone: "secondary" },
];

export type DirectPhase = "amount" | "bonus" | "nick" | "gamepass" | "summary";

/** «Шаг 2 из 4»: с бонусом шагов пять, без него — четыре. */
export function directStepLine(hasBonusStep: boolean | undefined, phase: DirectPhase): string {
  const phases: DirectPhase[] = ["amount", ...(hasBonusStep ? ["bonus" as const] : []), "nick", "gamepass", "summary"];
  return `<i>Шаг ${phases.indexOf(phase) + 1} из ${phases.length}</i>`;
}

const MAIN_PACKS = [500, 1000, 2000];
/** ВК вмещает 10 кнопок: в полном списке там нет 400 и 1200. */
const packsOf = (platform: FlowPlatform): readonly number[] =>
  platform === "VK" ? DIRECT_PACKS.filter((amount) => amount !== 400 && amount !== 1200) : DIRECT_PACKS;
const pairs = <T>(items: readonly T[]): T[][] =>
  items.reduce<T[][]>((rows, item, i) => (i % 2 ? rows[rows.length - 1].push(item) : rows.push([item]), rows), []);

/** Сколько робуксов: главные суммы, прошлая — первой, остальные по кнопке. */
export function directPacksScreen(o: {
  platform: FlowPlatform;
  bonus: number;
  rubleDiscount: number;
  /** Сумма прошлого прямого заказа. */
  lastAmount?: number;
  /** Показать все суммы. */
  catalog?: boolean;
}): FlowScreen {
  const button = (amount: number, again = false): FlowButton => ({
    id: FLOW.directPack(amount),
    label: `${again ? "🔄 " : ""}${amount} R$ — ${fmtRub(Math.max(0, directPrice(amount) - o.rubleDiscount))}`,
    tone: again ? "positive" : "primary",
  });
  const custom: FlowButton = { id: FLOW.directCustom, label: "✏️ Своя сумма", tone: "secondary" };
  const cancel: FlowButton = { id: FLOW.directCancel, label: "❌ Отменить", tone: "secondary" };
  const again = !o.catalog && o.lastAmount && DIRECT_PACKS.includes(o.lastAmount) ? [[button(o.lastAmount, true)]] : [];
  return {
    text: [
      "💎 <b>Сколько робуксов вам нужно?</b>",
      directStepLine(o.bonus > 0, "amount"),
      "",
      "Выберите сумму — цена сразу на кнопке.",
      ...(o.bonus > 0 ? [`🎁 К любой добавим ваш бонус <b>${nf(o.bonus)} R$</b>.`] : []),
      ...(o.rubleDiscount > 0 ? [`🏷 Ваша скидка <b>${fmtRub(o.rubleDiscount)}</b> уже в ценах.`] : []),
    ].join("\n"),
    rows: o.catalog
      ? [
        ...pairs(packsOf(o.platform).map((amount) => button(amount))),
        [custom, cancel],
        ...(o.platform === "TG" ? [[{ id: FLOW.directCompact, label: "◀️ Свернуть", tone: "secondary" as const }]] : []),
      ]
      : [
        ...again,
        ...pairs([...MAIN_PACKS.map((amount) => button(amount)), { id: FLOW.directCatalog, label: "📋 Все суммы", tone: "secondary" as const }]),
        [custom, cancel],
      ],
  };
}

/** Своя сумма числом. `wrong` — прислали не число или мимо границ. */
export const directCustomScreen = (o: { wrong?: boolean } = {}): FlowScreen => ({
  text: [
    o.wrong ? "🤔 <b>Нужно просто число</b>" : "✏️ <b>Сколько робуксов вам нужно?</b>",
    "",
    `Напишите сюда число от <b>${nf(CUSTOM_MIN)}</b> до <b>${nf(CUSTOM_MAX)}</b>. Например, <code>700</code>.`,
  ].join("\n"),
  rows: [[{ id: FLOW.startDirect, label: "◀️ К суммам", tone: "secondary" }, { id: FLOW.directCancel, label: "❌ Отменить", tone: "secondary" }]],
});

/** Бонус: цена та же, робуксов больше. */
export const directBonusScreen = (o: { amount: number; bonus: number; rublePrice: number }): FlowScreen => ({
  text: [
    "🎁 <b>Добавить ваш бонус?</b>",
    directStepLine(true, "bonus"),
    "",
    `Заплатите как за ${nf(o.amount)} R$ — <b>${fmtRub(o.rublePrice)}</b>, а получите <b>${nf(o.amount + o.bonus)} R$</b>.`,
  ].join("\n"),
  folds: [{ title: "🎫 А если геймпасс уже готов?", lines: [bonusPassLine(o.amount + o.bonus, o.amount, boldMark)] }],
  rows: [
    [{ id: FLOW.directBonus, label: `✅ Да, +${o.bonus} R$`, tone: "positive" }],
    [{ id: FLOW.directNoBonus, label: "Без бонуса", tone: "secondary" }],
    leaveRow,
  ],
});

/** Куда отправить: прошлый ник одной кнопкой или ввод нового. */
export function directNickScreen(o: { hasBonusStep?: boolean; nick?: string | null }): FlowScreen {
  const step = directStepLine(o.hasBonusStep, "nick");
  if (o.nick) {
    return {
      text: [`👤 <b>Отправляем на ${escapeHtml(o.nick)}?</b>`, step, "", "Это ваш ник из прошлого раза. Робуксы придут на него."].join("\n"),
      rows: [
        [{ id: FLOW.directNickOk, label: `✅ Да, на ${o.nick}`, tone: "positive" }],
        [{ id: FLOW.directNickNew, label: "✏️ Другой ник", tone: "secondary" }],
        leaveRow,
      ],
    };
  }
  return {
    text: ["👤 <b>На какой ник в Roblox отправить?</b>", step, "", "Пришлите его сюда — посмотрим, что на аккаунте уже есть. Есть ссылка на геймпасс — подойдёт и она."].join("\n"),
    folds: [whereNickFold],
    rows: [leaveRow],
  };
}

const PARTS_SHOWN = 6;
/** Набор построчно; длинный (заказ на десятки тысяч) — только начало. */
function partsLines(parts: readonly PlanPart[]): string[] {
  const lines = directPartsLines(parts.slice(0, PARTS_SHOWN).map((part) => ({ ...part, name: escapeHtml(part.name) })));
  return parts.length > PARTS_SHOWN ? [...lines, `…и ещё ${parts.length - PARTS_SHOWN}`] : lines;
}

/** Последний взгляд перед оплатой: сколько, куда, чем и за сколько. */
export function directSummaryScreen(o: {
  hasBonusStep?: boolean;
  totalAmount: number;
  bonus: number;
  rubleDiscount: number;
  rublePrice: number;
  nick: string;
  pass: { name: string; price: number };
  /** Набор из нескольких геймпассов; один — `null`. */
  parts?: readonly PlanPart[] | null;
  /** Roblox сам меняет цену геймпасса: выкуп сорвётся. */
  managedPrice?: boolean;
}): FlowScreen {
  const set = o.parts && o.parts.length > 1 ? o.parts : null;
  return {
    text: [
      "✅ <b>Всё верно?</b>",
      directStepLine(o.hasBonusStep, "summary"),
      "",
      `💎 Придёт: <b>${nf(o.totalAmount)} R$</b>${o.bonus > 0 ? `, из них <b>${nf(o.bonus)}</b> — ваш бонус` : ""}`,
      `👤 На ник: <b>${escapeHtml(o.nick)}</b>`,
      set
        ? `🎫 Геймпассы: <b>${set.length}</b>, выкупим каждый`
        : `🎫 Геймпасс: <b>${escapeHtml(o.pass.name.slice(0, 30))}</b> за ${nf(o.pass.price)} R$`,
      `💰 К оплате: <b>${fmtRub(o.rublePrice)}</b>${o.rubleDiscount > 0 ? `, скидка ${fmtRub(o.rubleDiscount)} учтена` : ""}`,
      ...(o.managedPrice ? ["", directManagedPriceLine] : []),
    ].join("\n"),
    ...(set ? { folds: [{ title: "🎫 Какие геймпассы", lines: partsLines(set) }] } : {}),
    rows: [[{ id: FLOW.directSubmit, label: "✅ Всё верно, к оплате", tone: "positive" }], leaveRow],
  };
}

/** Передумал сам: до оплаты дело не дошло. */
export const directCancelledScreen = (): FlowScreen => ({
  text: "👌 <b>Отменили, деньги не списывались</b>\n\nЗахотите вернуться — начнём с выбора суммы.",
  rows: [[{ id: FLOW.startDirect, label: "💎 Собрать заново", tone: "primary" }]],
});

/**
 * У человека есть оплаченный на Wildberries заказ без геймпасса, а он идёт
 * покупать ещё (`corridor-guard.ts`). Не запрет: продолжить — первым, купить — рядом.
 */
export const corridorHoldScreen = (order: UnfinishedCorridorOrder, o: { savedNick?: string | null } = {}): FlowScreen => ({
  text: [
    "📦 <b>Сначала закончим оплаченный заказ?</b>",
    "",
    `По коду <code>${escapeHtml(order.wbCode)}</code> вас ждут <b>${nf(order.amount)} R$</b> — не хватает только геймпасса. За этот заказ вы уже заплатили на Wildberries, второй раз платить не нужно.`,
  ].join("\n"),
  rows: [
    [{ id: order.nick ?? o.savedNick ? QUEST.recheck : QUEST.nick, label: "▶️ Продолжить заказ", tone: "positive" }],
    [urlButton("📖 Инструкция", guideUrlFor(order.wbCode, order.nick ?? undefined))],
    [{ id: FLOW.startDirectAnyway, label: "💎 Всё равно купить ещё", tone: "secondary" }],
  ],
});
