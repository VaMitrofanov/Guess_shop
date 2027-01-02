/* ─────────────────────────────────────────────────────────────────────────────
   Карточка «Мой заказ» — текст один на TG и ВК (27.12.2026).

   Раньше это были пять строк полей («📅», «💎 Номинал», «📊 Статус: В
   обработке»), а что делать человеку — мелко под ними, и у каждого бота своими
   словами. Теперь сверху заказ, под ним одна мысль: что с ним сейчас и ждём ли
   мы чего-нибудь. Кнопки у каждого бота свои.
   ───────────────────────────────────────────────────────────────────────── */

import { boldMark, needText, passPricesFor } from "./gamepass-plan";
import { escapeHtml, stripHtml } from "./notify";
import { pendingStage } from "./order-age";
import { givenReason, isWbCardCode } from "./order-code";
import { ROBLOX_TRANSACTIONS_URL } from "./robux-eta";
import type { ScreenFold, ScreenLook } from "./screen-look";

export interface StatusCardOrder {
  wbCode: string | null;
  amount: number;
  status: string;
  createdAt: Date | string;
  completedAt?: Date | string | null;
  isDirectOrder?: boolean | null;
  heldAt?: Date | string | null;
  robloxUsername?: string | null;
  gamepassUrl?: string | null;
  rejectionReason?: string | null;
}

const nf = (n: number): string => n.toLocaleString("ru-RU");
const DAY = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", timeZone: "Europe/Moscow" });
/** «27 дек». */
const day = (at: Date | string): string => DAY.format(new Date(at)).replace(".", "");

const WHERE_ROBUX: ScreenFold = {
  title: "🔍 Где их увидеть",
  lines: [
    `Откройте в браузере <a href="${ROBLOX_TRANSACTIONS_URL}">roblox.com/transactions</a> — в приложении Roblox этой страницы нет.`,
    "Строка <b>Pending Robux</b> («Ожидание робуксов»): там сумма вашего заказа.",
  ],
  short: `🔍 Проверить: ${ROBLOX_TRANSACTIONS_URL} в браузере, строка Pending Robux. В приложении Roblox этой страницы нет.`,
};

/** Что с заказом сейчас: одна мысль, а подробности — свёрнуто. */
function now(order: StatusCardOrder, at: number): { lines: string[]; folds?: ScreenFold[] } {
  switch (order.status) {
    case "AWAITING_PAYMENT":
    case "PAYMENT_PENDING":
      return { lines: ["💳 <b>Ждём оплату.</b> Кнопка — в сообщении выше. Оплату увидим сами, скриншот не нужен."] };
    case "AWAITING_GAMEPASS": {
      const need = needText(passPricesFor(order.amount), boldMark);
      return {
        lines: ["⏳ <b>Ждём геймпасс.</b> Пришлите свой ник в Roblox — проверим аккаунт и поможем с остальным."],
        folds: [{
          title: "💰 Делаете геймпасс сами?",
          lines: [`${need}. Готовый пришлите сюда — ссылкой или номером.`],
          short: `💰 Делаете сами? ${need}. Готовый пришлите сюда — ссылкой или номером.`,
        }],
      };
    }
    case "COMPLETED":
      return {
        lines: ["💎 <b>Робуксы уже в Roblox — в статусе Pending.</b> С нашей стороны всё сделано, на баланс их переводит сам Roblox."],
        folds: [WHERE_ROBUX],
      };
    case "REJECTED": {
      const why = givenReason(order.rejectionReason);
      const reason = why ? [`💬 ${escapeHtml(why)}`] : [];
      return order.isDirectOrder
        ? { lines: ["❌ <b>Этот заказ отменён.</b>", ...reason, "", "Захотите — оформите новый, это пара минут."] }
        : { lines: ["🔄 <b>В заказе нужно кое-что поправить.</b>", ...reason, "", "Нажмите кнопку ниже — поправим вместе."] };
    }
    case "IN_PROGRESS":
      return { lines: ["🔧 <b>Выкупаем ваш геймпасс.</b> Напишем сюда, как только закончим."] };
    default: {
      // Заморожен или выкуп споткнулся: этап «вот-вот выкупим» был бы неправдой.
      if (order.heldAt) return { lines: ["🔎 <b>Заказ на проверке у менеджера.</b> От вас ничего не нужно — напишем сюда."] };
      if (order.status === "ERROR") return { lines: ["🔎 <b>Проверяем геймпасс.</b> Нужно будет что-то поправить — напишем сюда."] };
      const stage = pendingStage(order.createdAt, at);
      return { lines: [`${stage.label.replace(/^(\S+) (.+)$/, "$1 <b>$2.</b>")} ${stage.note}`] };
    }
  }
}

/** Та же мысль одной фразой, без разметки: страница кода на сайте, когда код уже открыт. */
export function orderStatusLine(order: StatusCardOrder, at = Date.now()): string {
  const first = now(order, at).lines[0];
  return stripHtml(/<b>(.+?)<\/b>/.exec(first)?.[1] ?? first);
}

export function orderStatusScreen(order: StatusCardOrder, at = Date.now()): ScreenLook {
  const done = order.status === "COMPLETED";
  const sum = `Заказ на ${nf(order.amount)} R$`;
  // Выполненный заказ код карты уже не показывает: он отработан.
  const head = done
    ? `✅ <b>${sum} выполнен</b>${order.completedAt ? ` · ${day(order.completedAt)}` : ""}`
    : `📦 <b>${sum}</b>${isWbCardCode(order.wbCode) ? ` · код <code>${escapeHtml(order.wbCode)}</code>` : ""} · ${day(order.createdAt)}`;
  const state = now(order, at);
  const nick = order.robloxUsername && order.status !== "REJECTED" ? `🎮 ${done ? "Аккаунт" : "Робуксы придут на"} <code>${escapeHtml(order.robloxUsername)}</code>` : null;
  const pass = order.gamepassUrl && !done && order.status !== "REJECTED" ? `🔗 <a href="${escapeHtml(order.gamepassUrl)}">Ваш геймпасс</a>` : null;
  const facts = [nick, pass].filter((line): line is string => Boolean(line));
  return {
    text: [head, "", ...state.lines, ...(facts.length ? ["", ...facts] : [])].join("\n"),
    ...(state.folds ? { folds: state.folds } : {}),
  };
}
