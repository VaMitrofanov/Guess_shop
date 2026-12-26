/* ─────────────────────────────────────────────────────────────────────────────
   📨 Увед админам — одной функцией (26.12.2026).

   Ревью уведов нашло полтора десятка мест, которые сами собирали текст и слали
   его отдельным сообщением: без значка срочности, не ответом на карточку заказа
   и без «Открыть в TWA» — код заказа приходилось искать руками.

   `sendAdminNotice` делает всё сразу: текст (`formatAdminNotice`), тема и звук
   (`admin-route.ts`), ответ на карточку заказа (`order-thread.ts`), кнопки
   (`notice-buttons.ts`). Мимо неё идут только карточка «ждёт выкупа»
   (`order-card-live.ts`), разговоры (`buyer-conversation-notice.ts`), живая
   карточка DBS и карточки с фото.
   ───────────────────────────────────────────────────────────────────────── */

import { adminRouteDb, adminTargets, isLoud, replyToRootFor, topicForNotice, type AdminTopic } from "./admin-route";
import { noticeMarkup, type NoticeButton } from "./notice-buttons";
import { tgSend } from "./notify";
import { formatAdminNotice, type AdminNotice } from "./notify-format";
import { orderThreadRoots } from "./order-thread";

export interface NoticeOptions {
  /** Код заказа: увед ляжет ответом на его карточку, под ним — «Открыть в TWA». */
  code?: string | null;
  /** Свои кнопки — над «Открыть в TWA». */
  rows?: NoticeButton[][];
  /** Тема, если не по смыслу уведа (`topicForNotice`). */
  topic?: AdminTopic;
  /** Звук (и копия в личку у прямых и кодов), если не по срочности. */
  loud?: boolean;
  /** Карточки заказа, которые вызывающий уже прочитал: `{ ключ получателя: id }`. */
  roots?: Record<string, number> | null;
}

/** Готовые аргументы `sendAdminNotice` — так увед отдают сборщики текстов. */
export type NoticeArgs = [notice: AdminNotice, opts?: NoticeOptions];

/** Отправить увед. Возвращает, сколько получателей его приняли; никогда не бросает. */
export async function sendAdminNotice(notice: AdminNotice, opts: NoticeOptions = {}): Promise<number> {
  try {
    const [targets, known] = await Promise.all([
      adminTargets(opts.topic ?? topicForNotice(notice), { loud: opts.loud ?? isLoud(notice.marker), urgent: notice.marker === "urgent" }),
      orderThreadRoots(adminRouteDb(), opts.code),
    ]);
    const roots = { ...known, ...opts.roots };
    const text = formatAdminNotice(notice);
    const sent = await Promise.all(targets.map(async (t) => {
      const reply = await tgSend(t.chatId, text, {
        parse_mode: "HTML", ...noticeMarkup(opts.code, opts.rows), ...replyToRootFor(roots, t), ...t.extra,
      }).catch((err: unknown) => ({ ok: false, description: err instanceof Error ? err.message : String(err) }));
      if (reply?.ok === true) return true;
      console.warn(`[admin-notice] «${notice.title}» не доставлено chat_id=${t.chatId}: ${JSON.stringify(reply).slice(0, 200)}`);
      return false;
    }));
    return sent.filter(Boolean).length;
  } catch (err) {
    console.warn(`[admin-notice] «${notice.title}» упало: ${err instanceof Error ? err.message : err}`);
    return 0;
  }
}
