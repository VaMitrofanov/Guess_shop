/* ─────────────────────────────────────────────────────────────────────────────
   ⏳ Кто ждёт ответа человека (27.12.2026).

   Вопрос передан человеку — клиент прочитал «передали, ответим» и ждёт. За этим
   не следил никто: в ботах TG и ВК не было ни срока, ни второго сигнала, а в
   чате поддержки таймер жил в памяти и стирался выкаткой. 27.12.2026 клиент ВК
   прождал больше пяти часов: карточка просто уехала вверх.

   Теперь на каждого ждущего есть запись в базе (`WbSyncCursor`, поток
   `handoff:<канал>:<id>`). Здесь — сама запись: завести, дописать, закрыть. Что
   делать с молчанием, решает `handoff-sweep.ts`:
     20 минут тишины → отвечает ИИ → не смог или нельзя → напоминаем админам.

   Открывает запись любой, кто обещал клиенту человека: `notifySupportShown`
   (боты) и `handleWithAi` (чат поддержки). Закрывает тот, кто ответил: менеджер,
   ИИ или админ кнопкой.
   ───────────────────────────────────────────────────────────────────────── */

import { randomBytes } from "node:crypto";
import { noteAdminReply } from "./buyer-conversation-notice";
import { updateCursorJson, type CursorJsonDb } from "./cursor-json";
import { maskPastedKey } from "./key-extract";
import { goButton, type NoticeButton } from "./notice-buttons";
import { tgEdit } from "./notify";
import { formatAdminNotice, orderRef } from "./notify-format";
import { maskPassword } from "./support-ai-log";
import type { CardRef } from "./wb-ai-cards";

export type HandoffChannel = "tg_bot" | "vk_bot" | "tg_pa";
export const HANDOFF_CHANNEL_RU: Record<HandoffChannel, string> = { tg_bot: "бот TG", vk_bot: "ВК", tg_pa: "@RobloxBank_PA" };

export interface Handoff {
  /** С какого момента клиент без ответа. */
  at: number;
  /** Когда он писал последний раз. */
  saidAt: number;
  question: string;
  /** Тема — словами для админа. */
  topic: string;
  /** Собеседник: HTML со ссылкой на диалог. */
  who: string;
  code?: string;
  amount?: number;
  /** Решает только человек — ИИ не отвечает, а напоминает. */
  humanOnly: boolean;
  /** Когда ИИ пробовал ответить вместо человека. */
  triedAt?: number;
  /** ИИ ответил — никто не ждёт. Запись живёт дальше: позовёт человека снова — ИИ уже не ответит. */
  doneAt?: number;
  /** Ответ, который ИИ предложил человеку; `draftId` — чтобы кнопка старой карточки не отправила новый. */
  draft?: string;
  draftId?: string;
  /** Когда смотреть на запись в следующий раз. */
  nextAt: number;
  /** Карточка админам, которая сейчас висит. */
  cards: CardRef[];
  /** Скриншот к вопросу: `file_id` Telegram или ссылка ВК. */
  photo?: string;
  /** Подключение Business, через которое пишем в чат поддержки. */
  connId?: string;
}

/** Почему зовут человека. `question` — слова клиента, без наших пометок. */
export type HandoffWhy = Pick<Handoff, "question"> & Partial<Pick<Handoff, "topic" | "humanOnly" | "draft">>;
type HandoffInput = HandoffWhy & Pick<Handoff, "who"> & Partial<Pick<Handoff, "code" | "amount" | "photo" | "connId">>;

/** Человек молчит столько — отвечает ИИ. */
export const HUMAN_SILENT_MS = 20 * 60_000;
/** ИИ уже ответил вместо человека, а клиент за это время зовёт снова — ИИ не помог, нужен человек. */
const AI_ONCE_MS = 24 * 3600_000;
const QUESTION_MAX = 1500;

export const HANDOFF_STREAM = "handoff:";
const streamOf = (channel: HandoffChannel, peer: string) => `${HANDOFF_STREAM}${channel}:${peer}`;

type Row = { stream: string; metadata: unknown };
export type HandoffDb = CursorJsonDb & {
  wbSyncCursor: {
    findUnique(args: { where: { stream: string }; select: { metadata: true } }): Promise<{ metadata: unknown } | null>;
    findMany(args: { where: { stream: { startsWith: string } }; select: { stream: true; metadata: true } }): Promise<Row[]>;
    deleteMany(args: { where: { stream: string } }): Promise<unknown>;
  };
};

function asHandoff(value: unknown): Handoff | null {
  const h = value as Handoff | null;
  return h && typeof h.at === "number" && typeof h.nextAt === "number" && typeof h.question === "string" ? h : null;
}

/** Клиент дописал — новые слова в конец, повтор не дублируем; длинное обрезаем с начала. */
function joined(before: string | undefined, said: string): string {
  const text = !before || before === said ? said : before.includes(said) ? before : `${before}\n${said}`;
  return text.length > QUESTION_MAX ? `…${text.slice(1 - QUESTION_MAX)}` : text;
}

/** Клиент ждёт человека. Уже ждал — дописываем: срок считается с первого вопроса. */
export async function openHandoff(db: HandoffDb, channel: HandoffChannel, peer: string, said: HandoffInput, now = Date.now()): Promise<Handoff> {
  return await updateCursorJson(db, streamOf(channel, peer), (row) => {
    const old = asHandoff(row);
    const waiting = old?.doneAt ? null : old;
    const next: Handoff = {
      at: waiting?.at ?? now, saidAt: now,
      // Ключ и пароль — не в базу и не в карточки.
      question: joined(waiting?.question, maskPassword(maskPastedKey(said.question.trim()))),
      topic: said.topic ?? waiting?.topic ?? "вопрос",
      who: said.who,
      code: said.code ?? waiting?.code, amount: said.amount ?? waiting?.amount,
      humanOnly: Boolean(said.humanOnly || waiting?.humanOnly || (old?.doneAt && now - old.doneAt < AI_ONCE_MS)),
      triedAt: waiting?.triedAt,
      // Без нового черновика прежний снимаем: он написан до того, что клиент дописал.
      ...(said.draft ? { draft: said.draft, draftId: randomBytes(4).toString("hex") } : {}),
      nextAt: Math.min(waiting?.nextAt ?? Infinity, now + HUMAN_SILENT_MS),
      cards: waiting?.cards ?? [],
      photo: said.photo ?? waiting?.photo, connId: said.connId ?? waiting?.connId,
    };
    return next as unknown as Record<string, unknown>;
  }) as unknown as Handoff;
}

/** Кто ждёт. ИИ уже ответил — никто. */
export async function loadHandoff(db: HandoffDb, channel: HandoffChannel, peer: string): Promise<Handoff | null> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: streamOf(channel, peer) }, select: { metadata: true } });
  const h = asHandoff(row?.metadata);
  return h && !h.doneAt ? h : null;
}

/** Все, кто ждёт в канале. */
export async function loadHandoffs(db: HandoffDb, channel: HandoffChannel): Promise<Array<{ peer: string; h: Handoff }>> {
  const prefix = streamOf(channel, "");
  const rows = await db.wbSyncCursor.findMany({ where: { stream: { startsWith: prefix } }, select: { stream: true, metadata: true } });
  return rows.flatMap((row) => {
    const h = asHandoff(row.metadata);
    return h && !h.doneAt ? [{ peer: row.stream.slice(prefix.length), h }] : [];
  });
}

/** Поправить запись, если клиент всё ещё ждёт (и подходит под `when`). Закрыли раньше нас — `null`, строку не воскрешаем. */
export async function amendHandoff(
  db: HandoffDb, channel: HandoffChannel, peer: string, patch: Partial<Handoff>, when: (h: Handoff) => boolean = () => true,
): Promise<Handoff | null> {
  let changed: Handoff | null = null;
  await updateCursorJson(db, streamOf(channel, peer), (row) => {
    const h = asHandoff(row);
    changed = h && !h.doneAt && when(h) ? { ...h, ...patch } : null;
    return changed as Record<string, unknown> | null;
  });
  return changed;
}

export interface HandoffAnswer {
  /** Кто ответил — для карточки: «@ivan», «менеджер», «ИИ». */
  by: string;
  /** Что ответил: строкой попадёт в карточку обращения. */
  text?: string;
  /** Ответил ИИ: позовёт клиент человека снова — отвечает уже человек. */
  ai?: boolean;
}

/** Клиенту ответили. Карточки закрываем. `false` — он никого и не ждал. */
export async function closeHandoff(db: HandoffDb, channel: HandoffChannel, peer: string, answer: HandoffAnswer, now = Date.now()): Promise<boolean> {
  const h = await loadHandoff(db, channel, peer);
  if (!h) return false;
  if (answer.ai) {
    if (!await amendHandoff(db, channel, peer, { doneAt: now, cards: [] })) return false;
  } else {
    await db.wbSyncCursor.deleteMany({ where: { stream: streamOf(channel, peer) } });
  }
  const done = formatAdminNotice({
    marker: "done", zone: "ПОДДЕРЖКА", title: `ответ дан · ${answer.by}`,
    lines: [orderRef({ code: h.code, denomination: h.amount }, [h.who, HANDOFF_CHANNEL_RU[channel]])],
  });
  await Promise.all(h.cards.map((card) => tgEdit(card.c, card.m, done, { parse_mode: "HTML", reply_markup: { inline_keyboard: [] } })));
  // Карточка обращения из бота живёт отдельно (`sendAdminSupportAlert`): дописываем в неё ответ.
  if (channel !== "tg_pa") {
    await noteAdminReply(`sup:${channel === "vk_bot" ? "VK" : "TG"}:${peer}`, answer.by, answer.text?.slice(0, 300) || "ответили").catch(() => false);
  }
  return true;
}

/** ИИ сам ответил на новое сообщение ждущего. Решать должен человек — запись остаётся. */
export async function aiAnsweredHandoff(db: HandoffDb, channel: HandoffChannel, peer: string, text: string): Promise<void> {
  const h = await loadHandoff(db, channel, peer);
  if (h && !h.humanOnly) await closeHandoff(db, channel, peer, { by: "ИИ", text, ai: true });
}

/** Нажатия разбирает `bots/tg/handoff-tg.ts`. */
export const HANDOFF_CB = /^hoff:(send|own|ok):(tg_bot|vk_bot|tg_pa):(\d+)(?::(\w+))?$/;

export function handoffButtons(channel: HandoffChannel, peer: string, h: Pick<Handoff, "draft" | "draftId" | "humanOnly">): NoticeButton[][] {
  const id = `${channel}:${peer}`;
  return [[
    ...(h.draft ? [goButton({ text: "📤 Отправить", callback_data: `hoff:send:${id}:${h.draftId}` })] : []),
    ...(h.humanOnly ? [] : [{ text: "✋ Сам отвечу", callback_data: `hoff:own:${id}` }]),
    { text: "✅ Решено", callback_data: `hoff:ok:${id}` },
  ]];
}
