/* ─────────────────────────────────────────────────────────────────────────────
   ⭐ Тихая оценка поддержки @RobloxBank_PA (17.11.2026).

   Владелец: «кнопки оценки поддержки норм, только тихая, чтобы нам голову
   лишний раз не ебала».

   Когда разговор, похоже, закончен — последним написали мы, покупатель молчит
   больше часа, а до этого он сам писал в течение суток, — бот присылает в чат
   поддержки одно сообщение без звука: «Как вам ответ поддержки?» с 👍 / 👎.
   Одному человеку — не чаще раза в 14 дней. Голос ничего не запускает: ни
   уведомлений админам, ни ИИ. Итог за вчера — одной строкой в утренней сводке
   «Системы» (`notice-stats-report.ts`).

   Всё состояние — в `WbSyncCursor` `pa-rating`: кого спрашивали и счётчики по
   дням (МСК). Миграции не нужно.
   ───────────────────────────────────────────────────────────────────────── */

import { updateCursorJson, type CursorJsonDb } from "./cursor-json";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const RATING_STREAM = "pa-rating";
/** Пауза после нашего последнего ответа: раньше — разговор, может, ещё идёт. */
export const RATING_AFTER_S = 3600;
/** Позже суток — уже не про этот разговор. */
export const RATING_BEFORE_S = 24 * 3600;
/** Одного человека спрашиваем не чаще. */
export const RATING_REPEAT_MS = 14 * 24 * 3600_000;
/** Вопросов за один проход воркера. */
export const RATING_CAP = 5;

export const RATING_TEXT = "Как вам ответ поддержки? Оцените одним нажатием — так мы поймём, что улучшить.";
export const RATING_CB = { up: "pr:up", down: "pr:dn" } as const;
export const RATING_KEYBOARD = [[
  { text: "👍 Помогли", callback_data: RATING_CB.up },
  { text: "👎 Не помогли", callback_data: RATING_CB.down },
]];
export function ratingThanks(vote: "up" | "down"): string {
  return vote === "up"
    ? "Спасибо за оценку! 💙"
    : "Спасибо, что сказали. Если вопрос ещё не решён — напишите здесь, ответим.";
}

export interface RatingMeta {
  asked?: Record<string, string>;
  days?: Record<string, { asked: number; up: number; down: number }>;
}

export const mskDay = (at: number = Date.now()) => new Date(at + 3 * 3600_000).toISOString().slice(0, 10);

export interface ChatTail {
  /** Последнее сообщение в чате. */
  last: { out: boolean; date: number; text: string; viaBot: boolean } | null;
  /** Когда покупатель писал последний раз (unix-секунды) или `null`. */
  lastIncoming: number | null;
  /** Наше последнее сообщение перед «спасибо» покупателя (если последним написал он). */
  prevOut?: { date: number; text: string } | null;
  /** Последнее решение ИИ в этом чате — передача человеку (вопрос ещё у человека). */
  escalated?: boolean;
}

/*
 * 29.11.2026, владелец: «оценка — только в конце диалога, после решения
 * проблемы, а не просто так». Раньше хватало «мы ответили, он молчит час» —
 * и оценку просили посреди дела (N2FGRLC: «пришлите ник» → через час «оцените»).
 */

/** Наш ответ чего-то ждёт от покупателя — разговор не закончен. */
export function asksSomething(text: string): boolean {
  const t = text.toLowerCase();
  if (t.includes("?")) return true;
  return /(пришлите|напишите|отправьте|скиньте|пройдите|откройте|создайте|нажмите|проверьте|уточните|подскажите|сообщите|дайте знать|как (откроете|сделаете|будет готово))/u.test(t);
}

/** Наш ответ — «передали человеку»: решения ещё нет. */
export function isHandoffText(text: string): boolean {
  return /передал[иа]? (ваш )?вопрос|позвали (коллегу|оператора|менеджера)|ответит (коллега|оператор|менеджер)/iu.test(text);
}

/** Покупатель закрыл разговор сам: «спасибо», «понял», «ок». */
export function isClosure(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t.length > 60) return false;
  return /^(спасибо|спс|благодарю|понял|поняла|понятно|ясно|ок|окей|ok|хорошо|отлично|супер|пришли|пришло|всё пришло|все пришло|👍|❤️|🙏)/u.test(t);
}

/** Пора ли спрашивать. Чистая функция — покрыта тестом. */
export function ratingDue(tail: ChatTail, askedAt: string | undefined, nowS: number): boolean {
  const last = tail.last;
  if (!last) return false;
  if (tail.escalated) return false;
  if (askedAt && nowS * 1000 - Date.parse(askedAt) < RATING_REPEAT_MS) return false;

  // Покупатель закрыл сам («спасибо») после нашего окончательного ответа — можно через 10 минут.
  if (!last.out) {
    const prev = tail.prevOut;
    if (!prev || !isClosure(last.text)) return false;
    if (asksSomething(prev.text) || isHandoffText(prev.text)) return false;
    const age = nowS - last.date;
    return age >= 600 && age <= RATING_BEFORE_S;
  }

  // Наш же вопрос об оценке или закреп заказа — не ответ поддержки.
  if (last.text.startsWith("📌") || last.text.startsWith(RATING_TEXT.slice(0, 20))) return false;
  // Ждём от покупателя ник/пасс/скрин или передали человеку — не конец.
  if (asksSomething(last.text) || isHandoffText(last.text)) return false;
  const age = nowS - last.date;
  if (age < RATING_AFTER_S || age > RATING_BEFORE_S) return false;
  // Разговор был: покупатель сам писал в течение суток до нашего ответа.
  if (!tail.lastIncoming || last.date - tail.lastIncoming > RATING_BEFORE_S || tail.lastIncoming > last.date) return false;
  return true;
}

async function load(db: Db): Promise<RatingMeta> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: RATING_STREAM } }).catch(() => null);
  return (row?.metadata ?? {}) as RatingMeta;
}

/** Правка учёта под замком (13.12.2026): голоса и опросы приходят параллельно. */
async function mutate(db: Db, fn: (meta: RatingMeta) => void): Promise<void> {
  await updateCursorJson(db as CursorJsonDb, RATING_STREAM, (raw) => {
    const meta = raw as RatingMeta;
    fn(meta);
    // Старше 60 дней — не храним.
    const cutoff = Date.now() - 60 * 24 * 3600_000;
    for (const [k, v] of Object.entries(meta.asked ?? {})) if (Date.parse(v) < cutoff) delete meta.asked![k];
    for (const k of Object.keys(meta.days ?? {})) if (Date.parse(`${k}T00:00:00Z`) < cutoff) delete meta.days![k];
    return meta as Record<string, unknown>;
  });
}

export async function loadAskedMap(db: Db): Promise<Record<string, string>> {
  return (await load(db)).asked ?? {};
}

export async function recordRatingAsked(db: Db, tgIds: string[]): Promise<void> {
  if (!tgIds.length) return;
  await mutate(db, (meta) => {
    meta.asked ??= {};
    meta.days ??= {};
    const day = mskDay();
    const d = (meta.days[day] ??= { asked: 0, up: 0, down: 0 });
    for (const id of tgIds) { meta.asked[id] = new Date().toISOString(); d.asked++; }
  });
}

export async function recordRatingVote(db: Db, vote: "up" | "down"): Promise<void> {
  await mutate(db, (meta) => {
    meta.days ??= {};
    const d = (meta.days[mskDay()] ??= { asked: 0, up: 0, down: 0 });
    d[vote]++;
  });
}

/** Строка для утренней сводки или `null`, если вчера никого не спрашивали. */
export async function ratingDayLine(db: Db, day: string): Promise<string | null> {
  const d = (await load(db)).days?.[day];
  if (!d || (!d.asked && !d.up && !d.down)) return null;
  const voted = d.up + d.down;
  return `⭐ Оценки поддержки: 👍 ${d.up} · 👎 ${d.down}${d.asked ? ` (спросили ${d.asked}, ответили ${voted})` : ""}`;
}
