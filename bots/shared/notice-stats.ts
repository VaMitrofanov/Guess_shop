/* ─────────────────────────────────────────────────────────────────────────────
   📊 Сколько уведов ушло админам — по темам и по видам, за сутки (16.11.2026).

   До этого посчитать шум было не по чему: логи контейнера живут только с
   последнего рестарта. Теперь:
   - каждая отправка (`tgSend`, `src/lib/telegram.ts`, карточки ИИ) отмечает
     НОВОЕ сообщение (правки не считаются) по ключу `<chat>#<тема>` или `<chat>`
     для лички — и по виду, то есть по заголовку: иначе видно, что в теме 40
     уведов, но не видно, каких (25.12.2026);
   - склейка разговоров (`buyer-conversation-notice.ts`) отмечает, сколько
     сообщений покупателей легло правкой в уже открытый увед вместо нового;
   - раз в 10 минут счётчики дописываются в `WbSyncCursor` `admin-notice-stats`
     (по дню МСК, хранится 8 дней) — оба бота пишут в одну строку;
   - утром TG-бот шлёт сводку за вчера в тему «Система» (`notice-stats-report`).
   ───────────────────────────────────────────────────────────────────────── */

import { adminRouteDb } from "./admin-route";
import { updateCursorJson, type CursorJsonDb } from "./cursor-json";

export const NOTICE_STATS_STREAM = "admin-notice-stats";
const FLUSH_MS = 10 * 60_000;
const KEEP_DAYS = 8;

export interface NoticeDay {
  /** `<chat>#<тема>` или `<chat>` → новых сообщений. */
  sent: Record<string, number>;
  /** Заголовок уведа (`noticeKind`) → новых сообщений в беседе. */
  kinds?: Record<string, number>;
  /** Сообщений покупателя, дописанных правкой в открытый увед. */
  merged: number;
  /** Уведов, поднятых заново (старый удалён). */
  resurfaced: number;
}

type CursorDb = CursorJsonDb;

const pending = new Map<string, NoticeDay>();
let timer: ReturnType<typeof setInterval> | null = null;

export function mskDay(now: Date = new Date()): string {
  return new Date(now.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}

function today(now?: Date): NoticeDay {
  const day = mskDay(now);
  let d = pending.get(day);
  if (!d) { d = { sent: {}, merged: 0, resurfaced: 0 }; pending.set(day, d); }
  return d;
}

function ensureTimer(): void {
  if (timer || process.env.NODE_ENV === "test" || process.env.JEST_WORKER_ID) return;
  timer = setInterval(() => {
    void flushNoticeStats(adminRouteDb() as CursorDb)
      .catch((err) => console.warn("[notice-stats] flush:", err instanceof Error ? err.message : err));
  }, FLUSH_MS);
  timer.unref?.();
}

/** Вид уведа — его заголовок без значка и чисел: «WB · покупатель пишет». */
export function noticeKind(html: string): string | null {
  // «➕ <b>Имя</b> дописал» (карточки ИИ): жирным там имя покупателя, а не заголовок.
  if (html.startsWith("➕")) return "покупатель дописал";
  const title = /<b>(.*?)<\/b>/.exec(html.split("\n")[0])?.[1];
  const kind = title?.replace(/<[^>]+>/g, "").replace(/[ ·×(]*\d[\d\s.,:]*\)?/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return kind || null;
}

/** Беседа админов или личка админа — остальные чаты уведами не считаются. */
function isAdminChat(chatId: string | number): boolean {
  const id = String(chatId);
  if (id.startsWith("-")) return true;
  return (process.env.ADMIN_IDS ?? "").split(",").map((s) => s.trim()).includes(id);
}

/** Новое сообщение ушло в Telegram. */
export function countNoticeSent(chatId: string | number, threadId?: unknown, html = "", now?: Date): void {
  if (!isAdminChat(chatId)) return;
  const inTopic = typeof threadId === "number";
  const key = inTopic ? `${chatId}#${threadId}` : String(chatId);
  const d = today(now);
  d.sent[key] = (d.sent[key] ?? 0) + 1;
  // Копии в личку — те же уведы: по видам считаем только беседу.
  const kind = inTopic ? noticeKind(html) : null;
  if (kind) d.kinds = { ...d.kinds, [kind]: (d.kinds?.[kind] ?? 0) + 1 };
  ensureTimer();
}

export function countConversation(result: "opened" | "appended" | "resurfaced" | "skipped", now?: Date): void {
  if (result === "appended") today(now).merged += 1;
  else if (result === "resurfaced") today(now).resurfaced += 1;
  else return;
  ensureTimer();
}

function addCounts(into: Record<string, number> = {}, from: Record<string, number> = {}): Record<string, number> {
  const sum = { ...into };
  for (const [k, v] of Object.entries(from)) sum[k] = (sum[k] ?? 0) + v;
  return sum;
}

function addDay(into: NoticeDay, from: NoticeDay): NoticeDay {
  return {
    sent: addCounts(into.sent, from.sent),
    kinds: addCounts(into.kinds, from.kinds),
    merged: into.merged + from.merged,
    resurfaced: into.resurfaced + from.resurfaced,
  };
}

/** Дописать накопленное в базу и обнулить. Ошибка — счётчики вернутся в память. */
export async function flushNoticeStats(db: CursorDb): Promise<void> {
  if (pending.size === 0) return;
  const batch = new Map(pending);
  pending.clear();
  try {
    // Сбрасывают три процесса (TG, ВК, сайт) — под замком, иначе пачки затирают друг друга.
    await updateCursorJson<{ days?: Record<string, NoticeDay> }>(db, NOTICE_STATS_STREAM, (meta) => {
      const days = { ...(meta.days ?? {}) };
      for (const [day, d] of batch) days[day] = addDay(days[day] ?? { sent: {}, merged: 0, resurfaced: 0 }, d);
      const keep = Object.keys(days).sort().slice(-KEEP_DAYS);
      return { ...meta, days: Object.fromEntries(keep.map((k) => [k, days[k]])) };
    });
  } catch (err) {
    for (const [day, d] of batch) pending.set(day, addDay(pending.get(day) ?? { sent: {}, merged: 0, resurfaced: 0 }, d));
    throw err;
  }
}

/** Для тестов. */
export function resetNoticeStats(): void {
  pending.clear();
}

export function pendingNoticeStats(): Map<string, NoticeDay> {
  return pending;
}
