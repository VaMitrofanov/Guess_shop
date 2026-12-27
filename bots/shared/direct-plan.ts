/* ─────────────────────────────────────────────────────────────────────────────
   Прямой заказ в ботах — на том же движке, что коридор ВБ.

   До 24.09.2026 прямой заказ в TG/VK искал ОДИН пасс ровно на всю сумму: пак
   2000 требовал пасс за 2858 R$, который не может выкупить ни один донор (у
   них 1500 «чистых»), ключ создавал такой же один пасс, а уже выставленные
   пассы покупателя не засчитывались. Коридор ВБ к тому времени давно собирал
   заказ из того, что есть (`planFromOwned`), просил создать только
   недостающее и принимал пасс по одному Pass ID.

   Здесь то, чего прямому заказу не хватало, в одном месте для обоих ботов:
   • разбор аккаунта — `planFromOwned` на сумму С бонусом;
   • экран «что нужно сделать» — теми же словами, что квест ВБ
     (`accountNeedLines`), но с кнопками прямого заказа;
   • приём выбранного набора — общее правило `acceptGamepasses`.

   Модуль без телеграма и ВК: кнопки описаны действиями, каждый бот рисует их
   своими callback'ами / payload'ами.
   ───────────────────────────────────────────────────────────────────────── */

import {
  MAX_PASS_NET,
  boldMark,
  createTargetsFor,
  expectedGamepassPrice,
  needPhrase,
  needsSplit,
  netFromPrice,
  passPricesFor,
  planFromOwned,
  type CheckPlan,
  type CreateTarget,
  type OwnedPass,
  type PlanPart,
} from "./gamepass-plan";
import { accountNeedLines } from "./gamepass-quest";
import { passFitsAmount, requoteForPass, type DirectRequote } from "./direct-requote";
import { acceptGamepasses, type AcceptanceResult } from "./gamepass-acceptance";
import { saleSteps } from "./pass-steps";
import { fmtRub } from "./retail-pricing";
import { getGamepassDetails } from "./roblox";
import type { GamesVisibility } from "./roblox-owned-games";
import { stepLines } from "./screen-look";

type DirectPlanAction = "requote" | "keyStored" | "key" | "guide" | "pick" | "nick" | "back" | "cancel";

interface DirectPlanButton {
  action: DirectPlanAction;
  label: string;
  /** Для `guide` — адрес инструкции. */
  url?: string;
  /** Для `pick` — пасс, под который пересчитать заказ. */
  gamepassId?: string;
  tone?: "primary" | "positive" | "secondary";
}

export interface DirectPlanScreen {
  /** Текст с `<b>`/`<code>`; VK снимает теги `plainText`. */
  text: string;
  rows: DirectPlanButton[][];
}

const nf = (n: number): string => n.toLocaleString("ru-RU");
const GUIDE_URL = "https://robloxbank.ru/guide?source=direct";
/** «Назад» и «Отменить» — внизу каждого экрана прямого заказа. */
const leaveRow: DirectPlanButton[] = [
  { action: "back", label: "◀️ Назад", tone: "secondary" },
  { action: "cancel", label: "❌ Отменить", tone: "secondary" },
];

/** Разбор аккаунта под сумму заказа (оплаченное + бонус). */
export function directPlan(totalAmount: number, owned: readonly OwnedPass[]): CheckPlan {
  return planFromOwned(totalAmount, owned);
}

/** Пассы, которые создаём по ключу, — эталонный набор, как у квеста ВБ. */
export function directKeyTargets(totalAmount: number): CreateTarget[] {
  return createTargetsFor(totalAmount);
}

/** Слить списки пассов одного аккаунта; свежие сведения побеждают. */
export { mergeOwned } from "./gamepass-plan";

/** Готовый план → части. `null`, если создавать ещё что-то нужно. */
export function readyParts(plan: CheckPlan): PlanPart[] | null {
  return plan.kind === "ready" || plan.kind === "assembled" ? plan.parts : null;
}

/**
 * Экран «чего не хватает» — те же слова, что у квеста ВБ (`accountNeedLines`),
 * кнопки прямого заказа. Пассы не той цены предлагаются честным пересчётом
 * («заказ на N R$»), а не молчаливым «оформить не то».
 */
export function directNeedsScreen(opts: {
  totalAmount: number;
  nick: string;
  plan: CheckPlan;
  owned: readonly OwnedPass[];
  keyEnabled: boolean;
  storedKey: boolean;
  gamesVisibility?: GamesVisibility | null;
  bonus?: number;
  guideUrl: string;
  /** «Шаг 3 из 4» — строкой под заголовком (`directStepLine`). */
  step?: string;
}): DirectPlanScreen {
  const [title, ...need] = accountNeedLines({ ...opts, amount: opts.totalAmount, owned: [...opts.owned] });
  const lines = [
    title,
    ...(opts.step ? [opts.step] : []),
    ...need,
    "",
    "🔢 Геймпасс уже есть? Пришлите его номер или ссылку прямо сюда — найдём даже в закрытой игре.",
  ];

  // Пассы не под этот объём, но со своей честной ценой заказа. Не больше двух:
  // лимит VK — 6 рядов на клавиатуру.
  const fullPrice = expectedGamepassPrice(opts.totalAmount);
  const alternatives = opts.owned
    .filter((pass) => pass.isForSale !== false && !passFitsAmount(pass.price, opts.totalAmount))
    .filter((pass) => requoteForPass({ passPrice: pass.price, bonus: opts.bonus ?? 0 }) !== null)
    .sort((a, b) => Math.abs(a.price - fullPrice) - Math.abs(b.price - fullPrice))
    .slice(0, 2);
  if (alternatives.length > 0) {
    lines.push("", "Или возьмём готовый — тогда и заказ будет на другую сумму:");
  }

  const targets = directKeyTargets(opts.totalAmount);
  const rows: DirectPlanButton[][] = [];
  if (opts.keyEnabled && opts.storedKey) {
    rows.push([{
      action: "keyStored",
      label: `✨ Создать за меня — ${targets.length > 1 ? `${targets.length} пасса` : "пасс"}`,
      tone: "positive",
    }]);
  } else if (opts.keyEnabled) {
    rows.push([{ action: "key", label: "🔑 Сделайте за меня", tone: "positive" }]);
  }
  rows.push([{ action: "guide", label: "📖 Сделаю сам", url: opts.guideUrl }]);
  for (const pass of alternatives) {
    rows.push([{
      action: "pick",
      gamepassId: pass.gamepassId,
      label: `${pass.price} R$ → заказ на ${netFromPrice(pass.price)} R$`,
      tone: "secondary",
    }]);
  }
  rows.push([{ action: "nick", label: "✏️ Другой ник", tone: "secondary" }, ...leaveRow]);

  return { text: lines.join("\n"), rows };
}

/**
 * Геймпасс есть, но он на другую сумму. Не отказ, а выбор: у такого пасса своя
 * честная цена заказа — берём её или делаем геймпасс под прежнюю сумму
 * (`DIR-39544969`: раньше под предупреждением оставалась кнопка «Оформить»).
 */
export function directOtherAmountScreen(o: { passPrice: number; totalAmount: number; requote: DirectRequote | null; keyEnabled: boolean }): DirectPlanScreen {
  const net = netFromPrice(o.passPrice);
  const need = needPhrase(passPricesFor(o.totalAmount), boldMark);
  const byKey = o.keyEnabled ? ", сделаем за вас" : "";
  const lines = [
    "⚖️ <b>Геймпасс есть, но на другую сумму</b>",
    "",
    needsSplit(net)
      ? `Ваш стоит <b>${o.passPrice} R$</b> — это ${nf(net)} R$ на руки, а с одного геймпасса выкупаем до <b>${nf(MAX_PASS_NET)} R$</b>.`
      : `Ваш стоит <b>${o.passPrice} R$</b>. На руки с него придёт <b>${nf(net)} R$</b>: 30 % забирает Roblox.`,
    "",
    ...(o.requote
      ? stepLines([
        `Берём <b>${nf(o.requote.totalAmount)} R$</b> за <b>${fmtRub(o.requote.rublePrice)}</b> — геймпасс уже готов`,
        `Оставляем <b>${nf(o.totalAmount)} R$</b> — ${need}${byKey}`,
      ])
      : [`Для заказа на <b>${nf(o.totalAmount)} R$</b> ${need}${byKey}.`]),
  ];
  return {
    text: lines.join("\n"),
    rows: [
      ...(o.requote ? [[{ action: "requote" as const, label: `✅ Берём ${o.requote.totalAmount} R$ за ${fmtRub(o.requote.rublePrice)}`, tone: "positive" as const }]] : []),
      ...(o.keyEnabled ? [[{ action: "key" as const, label: "🔑 Сделайте за меня", tone: o.requote ? "primary" as const : "positive" as const }]] : []),
      [{ action: "guide", label: "📖 Сделаю сам", url: GUIDE_URL }, { action: "nick", label: "✏️ Другой ник", tone: "secondary" }],
      leaveRow,
    ],
  };
}

export type DirectPassProblem = { kind: "offline" } | { kind: "noNick"; nick: string } | { kind: "notForSale"; name: string } | { kind: "noOwner" };

/** Прислали ник или геймпасс, а оформить по нему нельзя: что случилось и что сделать. `escape` — для имён в HTML. */
export function directPassProblemScreen(problem: DirectPassProblem, escape: (text: string) => string = (text) => text): DirectPlanScreen {
  const text = problem.kind === "offline"
    ? "⏳ <b>Roblox сейчас не отвечает</b>\n\nПришлите ссылку или свой ник ещё раз через минуту."
    : problem.kind === "noNick"
      ? `🤷 <b>Ника ${escape(problem.nick)} в Roblox нет</b>\n\nПроверьте, как он написан: в профиле под именем, после знака @. Пришлите ещё раз — или ссылку на геймпасс, подойдёт и она.`
    : problem.kind === "noOwner"
      ? "🔎 <b>Геймпасс нашли, а чей он — Roblox не говорит</b>\n\nПришлите свой <b>ник в Roblox</b>: на него придут робуксы."
      : [
        `🔎 <b>Геймпасс «${escape(problem.name)}» не продаётся</b>`,
        "",
        ...stepLines(saleSteps()),
      ].join("\n");
  return { text, rows: [[{ action: "guide", label: "📖 Инструкция", url: GUIDE_URL }], leaveRow] };
}

/** Roblox сам меняет цену пасса: выкуп сорвётся, если её не вернуть. В порядке — не пишем ничего. */
export const directManagedPriceLine = "⚠️ Roblox сам меняет цену этого геймпасса. Выключите <b>Managed pricing</b> на странице <b>Sales</b>, иначе выкуп задержится.";

/** Строки итога про набор из нескольких пассов. */
export function directPartsLines(parts: readonly PlanPart[]): string[] {
  return parts.map((part, index) => {
    const repeat = part.repeat ? " · тот же пасс, купим с другого аккаунта" : "";
    return `${index + 1}. «${part.name.slice(0, 30)}» · <b>${part.price} R$</b> → ${part.amount} R$${repeat}`;
  });
}

/**
 * Последняя проверка перед заявкой — общее правило приёма. Roblox молчит —
 * принимаем: заказ ещё проверят при оплате (`createCanonicalBotOrder`) и
 * прайс-гард выкупа.
 */
export async function acceptDirectSelection(opts: {
  totalAmount: number;
  gamepassId: string;
  parts?: readonly PlanPart[] | null;
  nick: string;
}): Promise<AcceptanceResult> {
  return acceptGamepasses({
    orderAmount: opts.totalAmount,
    gamepassId: opts.gamepassId,
    parts: opts.parts && opts.parts.length > 1
      ? opts.parts.map((part) => ({ gamepassId: part.gamepassId, amount: part.amount }))
      : null,
    claimedNick: opts.nick,
    getDetails: async (id) => {
      const details = await getGamepassDetails(id).catch(() => null);
      if (!details || details.validationSkipped) return null;
      return {
        price: details.price,
        isActive: details.isActive,
        creatorId: details.creatorId,
        creatorName: details.creatorName ?? null,
      };
    },
    onUnreachable: "accept",
  });
}

/** Набор для `DirectIntent.parts` (JSON). Одиночный пасс — `undefined`. */
export function intentPartsJson(parts: readonly PlanPart[] | null | undefined) {
  return parts && parts.length > 1
    ? parts.map((part) => ({ gamepassId: part.gamepassId, amount: part.amount }))
    : undefined;
}
