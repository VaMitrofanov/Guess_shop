/* Уведы в тестах: текст, каким он уйдёт в Telegram, и проверка, что Telegram его примет. */

import type { NoticeArgs } from "../admin-notice";
import { formatAdminNotice } from "../notify-format";

/** Текст уведа; неразрывный пробел в тысячах — обычным, чтобы сравнивать строкой. */
export const noticeText = ([notice]: NoticeArgs | [NoticeArgs[0]]): string =>
  formatAdminNotice(notice).replace(/\u00a0/g, " ");

const TAGS = new Set(["a", "b", "blockquote", "code", "i", "pre", "s", "tg-emoji", "tg-spoiler", "tg-time", "u"]);
/** Внутрь этих тегов Telegram ничего не вкладывает. */
const LEAF = new Set(["code", "pre", "tg-time"]);

/**
 * Чем Telegram подавится: голый `<`, незакрытый или чужой тег. Один такой символ
 * в имени покупателя — и сообщение отклоняется целиком (CODE-827TX8XJ, 15.11.2026).
 * `<tg-time>` живёт только на верхнем уровне: внутри `<b>` и цитаты он не работает.
 */
export function telegramHtmlErrors(html: string): string[] {
  const errors: string[] = [];
  const open: string[] = [];
  for (const m of html.matchAll(/<(\/?)([a-z][a-z-]*)((?:\s[^<>]*)?)>|</gi)) {
    const near = html.slice(m.index, m.index + 30);
    if (!m[2]) { errors.push(`голый «<»: ${near}`); continue; }
    const tag = m[2].toLowerCase();
    if (!TAGS.has(tag)) { errors.push(`чужой тег: ${near}`); continue; }
    if (m[1]) {
      if (open.pop() !== tag) errors.push(`закрыт не тот тег: ${near}`);
      continue;
    }
    if (open.some((t) => LEAF.has(t)) || (tag === "tg-time" && open.length > 0)) errors.push(`тег внутри ${open.join(">")}: ${near}`);
    open.push(tag);
  }
  if (open.length) errors.push(`не закрыт: ${open.join(", ")}`);
  return errors;
}
