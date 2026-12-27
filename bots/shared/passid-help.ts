/* ─────────────────────────────────────────────────────────────────────────────
   «Уже есть геймпасс»: где взять его номер — один экран на TG и VK.

   Поиск по нику у большинства пустой: игры новых аккаунтов Roblox скрывает,
   и пасс находится только по номеру. Номер проще ссылки: в таблице Passes
   рядом с ним кнопка копирования (13.11.2026). На картинке — та же таблица,
   что в инструкции сайта; с 27.12.2026 она в одном сообщении с шагами.

   Цены — недостающих пассов (`missingPassPrices`): заказ на 2000 собирается из
   двух, и до 27.12.2026 именно эта строка просила «ровно 2858 R$» и привела к
   пассу, который мы больше не принимаем.
   ───────────────────────────────────────────────────────────────────────── */

import { boldMark, needText } from "./gamepass-plan";
import { QUEST, guideUrlFor } from "./gamepass-quest";
import { escapeHtml } from "./notify";
import { PASS_ID_STEPS } from "./pass-steps";
import { stepLines } from "./screen-look";
import { urlButton, type FlowScreen } from "./flows/screen";

/** `prices` — цены пассов, которых заказу не хватает: одна или несколько. */
export function passIdScreen(o: { code: string; prices: readonly number[]; nick?: string | null }): FlowScreen {
  const place = o.nick ? `«${escapeHtml(o.nick)}'s Place»` : "«ваш ник's Place»";
  return {
    text: [
      "🔢 <b>Пришлите номер геймпасса или ссылку на него</b>",
      "",
      ...stepLines(PASS_ID_STEPS),
      "",
      o.prices.length > 1
        ? `💰 ${needText(o.prices, boldMark)}. Присылать можно по одному.`
        : `💰 Цена — ровно <b>${o.prices[0]} R$</b>.`,
    ].join("\n"),
    folds: [{
      title: "🤔 Не получается найти?",
      lines: [
        "• Откройте страницу в браузере, а не в приложении Roblox. На телефоне меню прячется под ☰ слева вверху.",
        `• Игра обычно называется ${place}. Она может быть скрыта — геймпасс всё равно найдём.`,
        "• Номер — это 9–10 цифр. Номер игры и цена не подойдут.",
      ],
      short: "🤔 Открывайте в браузере, а не в приложении. На телефоне меню — под ☰ слева вверху. Номер — это 9–10 цифр.",
    }],
    picture: "passId",
    rows: [
      [{ id: QUEST.nick, label: "🔎 Найти по нику", tone: "secondary" }, urlButton("📖 Инструкция", guideUrlFor(o.code))],
    ],
  };
}
