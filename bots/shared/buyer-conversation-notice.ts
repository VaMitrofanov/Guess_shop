/* ─────────────────────────────────────────────────────────────────────────────
   💬 Сообщения покупателя из чата WB — ОДИН увед на заказ (15–16.11.2026).

   Замер владельца: 272 сообщения покупателей за неделю, каждое — отдельный
   громкий увед. Первая версия (15.11) склеивала их, но в беседе всё равно
   копились «покупатель пишет · 2», «· 4» по одному заказу. Две причины (логи
   16.11, WB #6283455252):

   1. ГОНКА. Два сообщения пришли за один проход синка, оба уведа ушли
      параллельно: разговор запоминался только ПОСЛЕ ответа Telegram, и второй
      не видел первого. Теперь всё по одному заказу идёт строго по очереди.
   2. ОКНО. Через 10 минут тишины открывался НОВЫЙ увед, старый оставался.
      Теперь после паузы старый увед удаляется, а новый (со звуком — правка
      звука не даёт) несёт всю историю: на заказ в беседе всегда одно сообщение.

   Правила:
   - до `WINDOW_MS` с прошлого сообщения — дописываем правкой, без звука;
   - позже (до `KEEP_MS`) или после ответа админа — «поднимаем»: новый увед
     с историей, старый удаляем;
   - пустяковые («спасибо», «ок», «?») не открывают и не поднимают — только
     дописываются;
   - ответ админа кнопкой или текстом дописывается строкой «↩️ …» в тот же
     увед (`noteAdminReply`) — вместо отдельного сообщения «✅ В чат WB».

   Состояние — в памяти процесса. Разговор DBS (`shared`) лежит ещё и в базе:
   сообщения покупателя приносит синк WB в процессе фоновых задач, а ответ
   админа приходит в бот — это разные процессы (27.12.2026). Заодно такой
   разговор переживает выкатку.
   ───────────────────────────────────────────────────────────────────────── */

import { formatAdminNotice, mskTime, type NoticeMarker } from "./notify-format";
import { escapeHtml } from "./notify";
import { adminRouteDb } from "./admin-route";
import { countConversation } from "./notice-stats";

/** Сколько тишины считается «тем же заходом» — дописываем без звука. */
export const CONVERSATION_WINDOW_MS = 10 * 60_000;
/** Сколько помним разговор: позже — новый увед с чистого листа. */
export const CONVERSATION_KEEP_MS = 6 * 60 * 60_000;
const MAX_LINES = 10;
const PREVIEW = 160;

const TRIVIAL_RE = /^(здравствуйте|здраствуйте|здрасте|привет|добрый (день|вечер)|доброе утро|спасибо( большое| огромное)?|спс|благодарю|ок|окей|ok|хорошо|понял[а]?|ясно|ладно|да|нет|ага|угу|жду|\?+|!+|\(+|\)+|👍+|🙏+|❤️+|ясно,? спасибо|хорошо,? спасибо)[\s!.,)(?❤👍🙏😊]*$/i;

export function isTrivialBuyerText(text: string): boolean {
  return TRIVIAL_RE.test(text.trim());
}

export interface ConversationTarget {
  key: string;
  chatId: string;
  extra: Record<string, unknown>;
}

export interface ConversationIo {
  send(target: ConversationTarget, text: string): Promise<number | null>;
  edit(target: ConversationTarget, messageId: number, text: string): Promise<boolean>;
  /** Убрать прежний увед, когда разговор поднят новым. Без него старый остаётся. */
  remove?(target: ConversationTarget, messageId: number): Promise<void>;
}

/** Что видит рендер: строки разговора и счётчики. */
export interface ConversationView {
  head: string;
  who: string | null;
  lines: string[];
  total: number;
  answered: boolean;
  /** 📤 Статус переписки: что уже ушло покупателю (16.11.2026). Готовый HTML. */
  status?: string[] | null;
  /** Кружок по состоянию ЗАКАЗА (17.11.2026); без него — 🟠/🟢 по ответу. */
  marker?: NoticeMarker | null;
  /** 📦 Строка заказа вместо `head` — ключ, номинал, где заказ сейчас. HTML. */
  order?: string | null;
}
export type ConversationRender = (view: ConversationView) => string;

interface Conversation {
  render: ConversationRender;
  status: string[] | null;
  marker: NoticeMarker | null;
  order: string | null;
  head: string;
  who: string | null;
  lines: string[];
  total: number;
  /** Последнее сообщение ПОКУПАТЕЛЯ (ответ админа окно не продлевает). */
  lastAt: number;
  /** Последняя строка — ответ админа: следующее сообщение покупателя поднимает увед. */
  answered: boolean;
  targets: ConversationTarget[];
  io: ConversationIo;
  messages: Map<string, { target: ConversationTarget; messageId: number }>;
}

/** Разговор в базе: всё, кроме функций. */
export interface ConversationSnapshot extends Omit<ConversationView, "status" | "marker" | "order"> {
  status: string[] | null;
  marker: NoticeMarker | null;
  order: string | null;
  lastAt: number;
  targets: ConversationTarget[];
  messages: Array<{ target: ConversationTarget; messageId: number }>;
}

type ConversationDb = {
  wbSyncCursor: {
    findUnique(args: { where: { stream: string }; select: { metadata: true } }): Promise<{ metadata: unknown } | null>;
    upsert(args: { where: { stream: string }; create: { stream: string; metadata: never }; update: { metadata: never } }): Promise<unknown>;
    deleteMany(args: { where: { stream: string } }): Promise<unknown>;
  };
};

/** Строки `WbSyncCursor` с общими разговорами; старше суток убирает `retention.ts`. */
export const CONVERSATION_STREAM = "conversation:";

const open = new Map<string, Conversation>();
/** База процесса; в тестах её нет — разговоры живут в памяти. */
const sharedDb = (shared: boolean) => (shared ? (adminRouteDb() as ConversationDb | null) : null);

async function find(key: string, shared: boolean, io: ConversationIo | null, now: number): Promise<Conversation | undefined> {
  const db = sharedDb(shared);
  if (!db || !io) return open.get(key);
  // Разговор мог дописать другой процесс — читаем каждый раз.
  const row = await db.wbSyncCursor.findUnique({ where: { stream: CONVERSATION_STREAM + key }, select: { metadata: true } }).catch(() => null);
  const saved = row?.metadata as ConversationSnapshot | null | undefined;
  if (!saved || !Array.isArray(saved.messages) || now - saved.lastAt > CONVERSATION_KEEP_MS) return undefined;
  return { ...saved, render: renderConversation, io, messages: new Map(saved.messages.map((m) => [m.target.key, m])) };
}

const snapshot = (c: Conversation): ConversationSnapshot => ({
  status: c.status, marker: c.marker, order: c.order, head: c.head, who: c.who, lines: c.lines, total: c.total,
  lastAt: c.lastAt, answered: c.answered, targets: c.targets, messages: [...c.messages.values()],
});

async function keep(key: string, shared: boolean, c: Conversation | null): Promise<void> {
  const db = sharedDb(shared);
  if (!db) {
    if (c) open.set(key, c);
    else open.delete(key);
    return;
  }
  const stream = CONVERSATION_STREAM + key;
  const save = (metadata: never) => db.wbSyncCursor.upsert({ where: { stream }, create: { stream, metadata }, update: { metadata } });
  await (c ? save(snapshot(c) as never) : db.wbSyncCursor.deleteMany({ where: { stream } })).catch((err: unknown) => console.warn("[conversation] не записан:", err instanceof Error ? err.message : err));
}

/** Очередь по заказу: параллельные сообщения не должны открыть два уведа. */
const queues = new Map<string, Promise<unknown>>();

function serial<T>(key: string, job: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(job);
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return next;
}

/** Сколько сообщений не влезло в увед — для строки «…ещё N раньше». */
export function hiddenCount(c: Pick<ConversationView, "lines" | "total">): number {
  const shown = c.lines.filter((l) => !l.startsWith("↩️")).length;
  return Math.max(0, c.total - shown);
}

/**
 * 17.11.2026 (владелец, вариант B): тезисами — кто, заказ, и отдельно сам текст.
 *   🟡 DBS · покупатель пишет
 *   👤 Сеня Римушка · ВК · первый заказ
 *   📦 HZ8AJ72 · 1 000 R$ · ждёт выкупа 23 ч
 *
 *   12:26 После оплаты…
 */
export function renderConversation(c: Pick<ConversationView, "head" | "who" | "lines" | "total"> & {
  answered?: boolean; status?: string[] | null; marker?: NoticeMarker | null; order?: string | null;
}): string {
  if (c.answered && c.lines.at(-1)?.startsWith("↩️"))
    return `✅ ${c.head} · ответили · ${c.lines.at(-1)}`;
  const hidden = hiddenCount(c);
  const count = c.total > 1 ? ` · ${c.total}` : "";
  const top = formatAdminNotice({
    marker: c.marker ?? (c.answered ? "done" : "action"),
    zone: "DBS",
    title: `покупатель пишет${count}${c.answered ? " · ответили" : ""}`,
    lines: c.order
      ? [c.who, c.order, ...(c.status ?? [])]
      : [c.who ? `${c.head} · ${c.who}` : c.head, ...(c.status ?? [])],
  });
  const messages = [hidden > 0 ? `<i>…ещё ${hidden} раньше</i>` : null, ...c.lines].filter(Boolean);
  return `${top}\n\n${messages.join("\n")}`;
}

function prune(now: number): void {
  for (const [key, c] of open) if (now - c.lastAt > CONVERSATION_KEEP_MS) open.delete(key);
}

async function editAll(c: Conversation): Promise<number> {
  const text = c.render(c);
  let edited = 0;
  await Promise.allSettled([...c.messages.values()].map(async ({ target, messageId }) => {
    if (await c.io.edit(target, messageId, text)) edited += 1;
  }));
  return edited;
}

/** Новый увед по всем целям; прежние копии (если были) удаляются ПОСЛЕ отправки. */
async function sendFresh(c: Conversation): Promise<boolean> {
  const previous = [...c.messages.values()];
  const text = c.render(c);
  const fresh = new Map<string, { target: ConversationTarget; messageId: number }>();
  await Promise.allSettled(c.targets.map(async (target) => {
    const messageId = await c.io.send(target, text);
    if (messageId !== null) fresh.set(target.key, { target, messageId });
  }));
  if (fresh.size === 0) return false;
  c.messages = fresh;
  if (c.io.remove) {
    await Promise.allSettled(previous.map(({ target, messageId }) => c.io.remove!(target, messageId)));
  }
  return true;
}

/**
 * Принять сообщение покупателя. `head` — строка заказа (уже HTML), `who` —
 * одна строка «кто это» (обычный текст). Возвращает, что сделано.
 */
export function noteBuyerMessage(input: {
  conversationKey: string;
  head: string;
  who?: string | null;
  text: string;
  targets: ConversationTarget[];
  io: ConversationIo;
  now?: number;
  /** Свой вид уведа (поддержка); по умолчанию — «DBS · покупатель пишет». */
  render?: ConversationRender;
  /** Открывать увед и на пустяковом тексте (обращение в поддержку — всегда дело). */
  openOnTrivial?: boolean;
  /** 📤 Что уже ушло покупателю — строки между шапкой и сообщениями. */
  status?: string[] | null;
  /** Кружок по состоянию заказа (`dbs-chat-status.ts`). */
  marker?: NoticeMarker | null;
  /** 📦 Строка заказа — заменяет `head` в уведе. */
  order?: string | null;
  /** Разговор ведут несколько процессов — держать в базе (только со стандартным видом уведа). */
  shared?: boolean;
}): Promise<"opened" | "appended" | "resurfaced" | "skipped"> {
  return serial(input.conversationKey, () => noteBuyerMessageNow(input)).then((result) => {
    countConversation(result);
    return result;
  });
}

async function noteBuyerMessageNow(input: Parameters<typeof noteBuyerMessage>[0]): Promise<"opened" | "appended" | "resurfaced" | "skipped"> {
  const now = input.now ?? Date.now();
  prune(now);

  const clipped = input.text.length > PREVIEW ? `${input.text.slice(0, PREVIEW - 1)}…` : input.text;
  const line = `<i>${mskTime(new Date(now))}</i> ${escapeHtml(clipped)}`;
  const trivial = isTrivialBuyerText(input.text);
  const shared = Boolean(input.shared);
  const current = await find(input.conversationKey, shared, input.io, now);

  if (current) {
    const sameTargets = current.targets.length === input.targets.length &&
      input.targets.every(t => current.messages.has(t.key));
    const quiet = sameTargets && now - current.lastAt <= CONVERSATION_WINDOW_MS && !current.answered;
    current.lines = [...current.lines, line].slice(-MAX_LINES);
    current.total += 1;
    current.lastAt = now;
    current.head = input.head;
    if (input.status !== undefined) current.status = input.status;
    if (input.marker !== undefined) current.marker = input.marker;
    if (input.order !== undefined) current.order = input.order;
    current.targets = input.targets;
    // Кнопки в уведе — по этапу заказа: правка несёт свежие, а не те, с которыми увед ушёл.
    for (const target of input.targets) {
      const sent = current.messages.get(target.key);
      if (sent) sent.target = target;
    }
    current.io = input.io;
    if (input.render) current.render = input.render;
    if (quiet || (trivial && sameTargets)) {
      if (await editAll(current) > 0) {
        await keep(input.conversationKey, shared, current);
        return "appended";
      }
      // Правку не приняли (увед удалили) — пусть уйдёт новым.
    }
    current.answered = false;
    const sent = await sendFresh(current);
    await keep(input.conversationKey, shared, sent ? current : null);
    return sent ? "resurfaced" : "skipped";
  }

  if (trivial && !input.openOnTrivial) return "skipped";

  const conversation: Conversation = {
    render: input.render ?? renderConversation,
    status: input.status ?? null,
    marker: input.marker ?? null,
    order: input.order ?? null,
    head: input.head,
    who: input.who ? escapeHtml(input.who) : null,
    lines: [line],
    total: 1,
    lastAt: now,
    answered: false,
    targets: input.targets,
    io: input.io,
    messages: new Map(),
  };
  if (await sendFresh(conversation)) await keep(input.conversationKey, shared, conversation);
  return "opened";
}

/**
 * Админ ответил покупателю из Telegram — дописать «↩️ кто: что» в тот же увед.
 * `false` — такого разговора нет (старый увед): пусть вызывающий подтвердит
 * отправку по-старому, отдельным сообщением. `io` — у разговора из базы.
 */
export function noteAdminReply(conversationKey: string, actor: string, what: string, now = Date.now(), io: ConversationIo | null = null): Promise<boolean> {
  return serial(conversationKey, async () => {
    const c = await find(conversationKey, Boolean(io), io, now);
    if (!c) return false;
    const clipped = what.length > PREVIEW ? `${what.slice(0, PREVIEW - 1)}…` : what;
    c.lines = [...c.lines, `↩️ <i>${mskTime(new Date(now))}</i> ${escapeHtml(actor)}: ${escapeHtml(clipped)}`].slice(-MAX_LINES);
    c.answered = true;
    const edited = await editAll(c);
    await keep(conversationKey, Boolean(io), c);
    return edited > 0;
  });
}

/** Для тестов. */
export function resetConversations(): void {
  open.clear();
  queues.clear();
}
