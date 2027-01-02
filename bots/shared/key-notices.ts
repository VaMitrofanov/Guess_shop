/* ─────────────────────────────────────────────────────────────────────────────
   🔑 Уведы менеджеру о ключе покупателя (26.12.2026).

   Одна форма на ботов, поддержку, чат WB и воркер отложенных ключей: заказ,
   причина словами, что покупателю уже ответили. До этого шесть мест писали
   каждое своё («🤫 Ключ при менеджере…», «🔑 Ключ покупателя устарел…») — без
   номинала, не ответом на карточку заказа и с кодом отказа вместо причины.

   Каждая функция отдаёт готовые аргументы `sendAdminNotice`.
   ───────────────────────────────────────────────────────────────────────── */

import type { NoticeArgs } from "./admin-notice";
import { keyFixShort } from "./key-steps";
import { showsPlaceHelp, showsScopeFix } from "./no-place";
import { COPY_TEXT_MAX } from "./notice-buttons";
import { escapeHtml } from "./notify";
import { orderRef } from "./notify-format";
import { keyResultLabel } from "./order-key-view";
import { KEY_VIA_RU, type KeyVia } from "./key-quiet";

const nickPart = (nick: string | null | undefined): string | null => (nick ? `ник <code>${escapeHtml(nick)}</code>` : null);

/** Причина словами; код рядом — только если он говорит больше, чем слова. */
function reason(error: string | null | undefined): string {
  const words = keyResultLabel(error);
  return `🔑 <b>${escapeHtml(words)}</b>${error && error !== words ? ` · <code>${escapeHtml(error)}</code>` : ""}`;
}

/**
 * Ключ не сработал, пока с клиентом говорит менеджер: бот причину клиенту не
 * пишет (`key-quiet.ts`), а менеджеру даёт готовый ответ.
 */
export function quietKeyNotice(input: {
  via: KeyVia;
  wbCode?: string | null;
  nick?: string | null;
  buyer?: string | null;
  code?: string | null;
  /** Причина словами. */
  title: string;
  /** Ответ, который бот дал бы клиенту сам. */
  text: string;
  /** Права ключа по ответу Roblox — назвать ровно то, чего не хватает. */
  scopes?: readonly string[] | null;
}): NoticeArgs {
  // Не хватает прав — ответ сразу со ссылкой, где они уже стоят (решение 25.12.2026: новый ключ первым).
  const answer = showsPlaceHelp(input.code) || showsScopeFix(input.code) ? keyFixShort(input.code, input.scopes) : input.text;
  return [{
    marker: "action",
    zone: "ПОДДЕРЖКА",
    title: "ключ не сработал — ответьте клиенту",
    lines: [
      orderRef({ code: input.wbCode }, [nickPart(input.nick), input.buyer ? escapeHtml(input.buyer) : null, KEY_VIA_RU[input.via]]),
      `🔑 <b>${escapeHtml(input.title)}</b>${input.code ? ` · <code>${escapeHtml(input.code)}</code>` : ""}`,
      "Бот сказал только «ключ получили, менеджер на связи». Готовый ответ:",
      `<blockquote>${escapeHtml(answer)}</blockquote>`,
    ],
  }, {
    code: input.wbCode,
    rows: answer.length <= COPY_TEXT_MAX ? [[{ text: "📋 Скопировать ответ", copy_text: { text: answer } }]] : [],
  }];
}

/** Ключ прислали, а заказа у клиента нет: клиента ведёт менеджер, сам ключ — ему (владелец 12.12.2026: не секрет). */
export function keyNoOrderNotice(input: { via: KeyVia; buyer: string; nick: string | null; key: string; saved: boolean }): NoticeArgs {
  return [{
    marker: "action",
    zone: "ПОДДЕРЖКА",
    title: "ключ без заказа",
    lines: [
      [escapeHtml(input.buyer), nickPart(input.nick), KEY_VIA_RU[input.via]].filter(Boolean).join(" · "),
      input.saved
        ? "💾 Ключ сохранён: появится заказ — пасс создастся сам"
        : "⚠️ Ключ не сохранён, чей он — не узнали. Вставьте в заказ руками: TWA → «Ключ покупателя»",
      "Бот сказал только «ключ получили, менеджер на связи»",
      `🔑 <code>${escapeHtml(input.key.trim())}</code>`,
    ],
  }];
}

type KeyOrderRef = { wbCode: string; amount: number };

/** Пассов вышло меньше, чем нужно заказу: головной уже привязан. */
export function keyPartialNotice(input: { order: KeyOrderRef; nick: string; from: string; created: number; needed: number }): NoticeArgs {
  return [{
    marker: "action",
    zone: "ВЫКУП",
    title: "ключ создал не все пассы",
    lines: [
      orderRef({ code: input.order.wbCode, denomination: input.order.amount }, [nickPart(input.nick)]),
      `🎫 Создано <b>${input.created} из ${input.needed}</b>, первый привязан — дособерите заказ · ключ ${escapeHtml(input.from)}`,
    ],
  }, { code: input.order.wbCode }];
}

/** Ключ из чата WB создал пассы, а заказ по ним не записался: набор не полный или заказ появился раньше. */
export function keyNoOrderPassesNotice(input: { order: KeyOrderRef; nick: string; passes: string[]; needed: number }): NoticeArgs {
  return [{
    marker: "action",
    zone: "ВЫКУП",
    title: "пассы по ключу есть, заказ не собран",
    lines: [
      orderRef({ code: input.order.wbCode, denomination: input.order.amount }, [nickPart(input.nick)]),
      `🎫 Создано <b>${input.passes.length} из ${input.needed}</b>: ${input.passes.map((id) => `<code>${escapeHtml(id)}</code>`).join(", ")}`,
      "Соберите заказ с этими пассами в /admin. Покупателю ответили «проверим и напишем»",
    ],
  }, { code: input.order.wbCode }];
}

/** Ключ не сработал, и отложить его нельзя: дальше только руками. */
export function keyFailedNotice(input: { order: KeyOrderRef; nick: string; from: string; error?: string | null }): NoticeArgs {
  return [{
    marker: "action",
    zone: "ПОДДЕРЖКА",
    title: `ключ ${escapeHtml(input.from)} не сработал`,
    lines: [
      orderRef({ code: input.order.wbCode, denomination: input.order.amount }, [nickPart(input.nick)]),
      reason(input.error),
      "Покупателю ответили «передали коллеге»",
    ],
  }, { code: input.order.wbCode }];
}

/** Ключ привязали в кабинете на сайте, а пасс заказу, который его ждёт, не создался. */
export function keyCabinetNotice(input: { order: KeyOrderRef; nick: string; buyer: string; error?: string | null }): NoticeArgs {
  return [{
    marker: "action",
    zone: "САЙТ",
    title: "ключ из кабинета не создал пасс — заказ ждёт",
    lines: [
      orderRef({ code: input.order.wbCode, denomination: input.order.amount }, [nickPart(input.nick), input.buyer]),
      reason(input.error),
    ],
  }, { code: input.order.wbCode }];
}

/** Отложенный ключ перевыпустили, удалили или выключили. */
export function keyStaleNotice(input: { order: KeyOrderRef; nick: string; error?: string | null }): NoticeArgs {
  return [{
    marker: "action",
    zone: "ПОДДЕРЖКА",
    title: "ключ покупателя устарел",
    lines: [
      orderRef({ code: input.order.wbCode, denomination: input.order.amount }, [nickPart(input.nick)]),
      reason(input.error),
      "Нужен новый ключ или пасс от покупателя",
    ],
  }, { code: input.order.wbCode }];
}

/** Отложенный ключ ждал месяц — больше не пробуем. */
export function keyExpiredNotice(input: { nick: string; error?: string | null }): NoticeArgs {
  return [{
    marker: "action",
    zone: "ПОДДЕРЖКА",
    title: "ключ ждал 30 дней, пасс так и не создан",
    lines: [nickPart(input.nick), reason(input.error), "Больше сами не пробуем"],
  }];
}
