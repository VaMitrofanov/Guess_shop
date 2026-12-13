/* ─────────────────────────────────────────────────────────────────────────────
   🔑 «Ключ не выходит» — увед админам на ТРЕТИЙ одинаковый отказ ключа подряд
   (13.12.2026, RPYW7XB: 6 ключей «не та строка universe» за 44 минуты; бот
   объяснял одно и то же, а люди узнали только со скрина владельца).

   Считаем по базе (`RobloxKeyOutcome`), а не в памяти: TG, ВК и сайт — разные
   процессы, а клиент ходит между ними. Увед один на серию — на третьем отказе,
   когда четвёртый с конца исход другой (или его нет). Сбои Roblox (сеть, лимит,
   «Roblox отказал») не считаем: клиент тут ни при чём, их повторяет воркер.

   Это задача, а не хроника (`feedback: увед = задача`): маркер «нужно
   действие», тема «Нужно действие», ответом на карточку заказа, кнопка TWA.
   ───────────────────────────────────────────────────────────────────────── */

import { tgSend, escapeHtml } from "./notify";
import { formatAdminNotice, orderRef } from "./notify-format";
import { adminTargetsForNotice, replyToRootFor, twaStartappUrl } from "./admin-route";
import { orderThreadRoots } from "./order-thread";
import { keyResultLabel } from "./order-key-view";
import type { KeyOutcomeVia } from "./key-outcomes";
import { loadSnapshotNoticeLine } from "./buyer-snapshot";

/** На каком одинаковом отказе подряд зовём человека. */
export const KEY_REFUSAL_STREAK = 3;
const WINDOW_MS = 24 * 3_600_000;

/** Исходы, в которых клиент ни при чём (или это не отказ). */
const NOT_CLIENT_FAULT = new Set(["ok", "partial", "network", "roblox_error", "rate_limited", "replaced"]);

export interface RefusalRow { result: string; createdAt: Date }

export interface RefusalStreak { result: string; first: Date; last: Date }

/**
 * Серия из `KEY_REFUSAL_STREAK` одинаковых отказов на конце истории (свежие
 * первыми). `null` — серии нет или о ней уже сказали (четвёртый такой же).
 */
export function refusalStreak(rows: RefusalRow[]): RefusalStreak | null {
  if (rows.length < KEY_REFUSAL_STREAK) return null;
  const head = rows.slice(0, KEY_REFUSAL_STREAK);
  const result = head[0].result;
  if (NOT_CLIENT_FAULT.has(result) || result.startsWith("stale:")) return null;
  if (!head.every((r) => r.result === result)) return null;
  if (rows.length > KEY_REFUSAL_STREAK && rows[KEY_REFUSAL_STREAK].result === result) return null;
  return { result, first: head[KEY_REFUSAL_STREAK - 1].createdAt, last: head[0].createdAt };
}

const VIA: Record<KeyOutcomeVia, string> = { "tg-bot": "TG", "vk-bot": "ВК", site: "сайт", admin: "админ" };

export function keyRefusalText(input: {
  via: KeyOutcomeVia;
  code: string | null;
  denomination: number | null;
  nick: string | null;
  streak: RefusalStreak;
  /** 🧾 «У клиента сейчас» одной строкой (`buyer-snapshot.ts`), уже HTML. */
  snapshotLine?: string | null;
}): string {
  const minutes = Math.max(1, Math.round((input.streak.last.getTime() - input.streak.first.getTime()) / 60_000));
  return formatAdminNotice({
    marker: "action",
    zone: "ПОДДЕРЖКА",
    title: "ключ не выходит — напишите клиенту",
    lines: [
      orderRef({ code: input.code, denomination: input.denomination }, [
        input.nick ? escapeHtml(input.nick) : null,
        VIA[input.via],
      ]),
      `🔑 ${KEY_REFUSAL_STREAK} раза подряд «${escapeHtml(keyResultLabel(input.streak.result))}» за ${minutes} мин — бот объяснил, клиент не справился`,
      input.snapshotLine ?? null,
    ],
  });
}

type RefusalDb = {
  robloxKeyOutcome: {
    findMany(args: {
      where: { createdAt: { gte: Date }; OR: Array<Record<string, unknown>> };
      orderBy: { createdAt: "desc" };
      take: number;
      select: { result: true; createdAt: true };
    }): Promise<RefusalRow[]>;
  };
  wbOrder: { findFirst(args: unknown): Promise<{ amount: number | null } | null> };
};

/**
 * Записанный исход ключа → увед, если это третий одинаковый отказ подряд.
 * Зовётся ПОСЛЕ `recordKeyOutcome`. Никогда не бросает: поток клиента важнее.
 */
export async function watchKeyRefusals(
  db: RefusalDb,
  entry: { via: KeyOutcomeVia; result: string; nick?: string | null; code?: string | null },
  opts: { snapshotLine?: (code: string | null, nick: string | null) => Promise<string | null>; now?: Date } = {},
): Promise<boolean> {
  try {
    if (NOT_CLIENT_FAULT.has(entry.result)) return false;
    const nick = entry.nick?.trim() || null;
    const code = entry.code?.trim() || null;
    const who: Array<Record<string, unknown>> = [];
    if (nick) who.push({ nick: { equals: nick, mode: "insensitive" } });
    if (code) who.push({ code });
    if (who.length === 0) return false;
    const since = new Date((opts.now ?? new Date()).getTime() - WINDOW_MS);
    const rows = await db.robloxKeyOutcome.findMany({
      where: { createdAt: { gte: since }, OR: who },
      orderBy: { createdAt: "desc" },
      take: KEY_REFUSAL_STREAK + 1,
      select: { result: true, createdAt: true },
    });
    const streak = refusalStreak(rows);
    if (!streak) return false;

    const order = code
      ? await db.wbOrder.findFirst({ where: { wbCode: code }, select: { amount: true } }).catch(() => null)
      : null;
    // 🧾 У клиента сейчас (`buyer-snapshot.ts`): по коду заказа; без кода строки нет.
    const snapshotLine = opts.snapshotLine
      ? await opts.snapshotLine(code, nick).catch(() => null)
      : code ? await loadSnapshotNoticeLine(db, { code }) : null;
    const text = keyRefusalText({ via: entry.via, code, denomination: order?.amount ?? null, nick, streak, snapshotLine });
    const notice = { marker: "action" as const, zone: "ПОДДЕРЖКА" as const };
    const [targets, roots] = await Promise.all([
      adminTargetsForNotice(notice),
      orderThreadRoots(db as never, code),
    ]);
    const twaUrl = twaStartappUrl(code);
    const markup = twaUrl ? { reply_markup: { inline_keyboard: [[{ text: "📱 Открыть в TWA", url: twaUrl }]] } } : {};
    await Promise.allSettled(targets.map((t) => tgSend(t.chatId, text, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      ...markup,
      ...replyToRootFor(roots, t),
      ...t.extra,
    })));
    console.log(`[key-refusal] ${KEY_REFUSAL_STREAK}× ${streak.result}: ${code ?? "—"} / ${nick ?? "—"} (${entry.via})`);
    return true;
  } catch (err) {
    console.warn("[key-refusal] не отправлено:", err instanceof Error ? err.message : err);
    return false;
  }
}
