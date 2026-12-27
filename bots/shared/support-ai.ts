/* ─────────────────────────────────────────────────────────────────────────────
   Ядро ИИ-поддержки для всех каналов (13.11.2026): @RobloxBank_PA, диалог
   сообщества ВК, чат заказа WB.

   Anthropic отвечает 403 из РФ и из HK, поэтому ключ живёт только на хосте,
   откуда API доступен (TG-бот). Процесс без ключа (ВК-бот в РФ) спрашивает
   решение у моста `POST /support-ai` — так же, как Roblox и Telegram.

   Модуль без зависимостей (его тянет ВК-бот: в его образе нет zod и SDK
   Anthropic). Сам вызов модели — `support-ai-direct.ts`, динамическим импортом.

   Режим каналов ВК и WB — в строке настроек @RobloxBank_PA (`WbSyncCursor`
   stream `pa-support`, `metadata.channels`): off (по умолчанию) · dry
   (только карточка «бот ответил бы») · on. Меняется командой
   `/support_mode vk|wb on|dry|off` в беседе админов, без деплоя.
   ───────────────────────────────────────────────────────────────────────── */

import { asksSomething } from "./pa-rating";
import { asPaAiDecision, type PaAiDecision, type SupportChannel } from "./pa-ai-support";
import { http } from "./http";

export type SupportAiMode = "on" | "dry" | "off";
export type SupportTurn = { role: "user" | "assistant"; text: string };
export type SupportImage = { data: string; mediaType: "image/jpeg" | "image/png" | "image/webp" };
export interface SupportAiRequest {
  channel: SupportChannel;
  /** Данные покупателя (`customerContext`). */
  context: string;
  /** Только подтверждённые заказы текущего диалога. Нет списка — только чтение. */
  writableCodes?: string[];
  /** Последние реплики чата, последняя — покупателя. */
  turns: SupportTurn[];
  image?: SupportImage;
}
export type SupportAiResult = PaAiDecision | "out_of_money" | null;

const DIRECT_MODULE = "../tg/support-ai-direct";

export function hasDirectSupportAi(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.ANTHROPIC_API_KEY?.trim());
}

/** Решение: сам, если есть ключ, иначе через мост. Любой сбой — `null`. */
export async function decideSupport(req: SupportAiRequest): Promise<SupportAiResult> {
  if (hasDirectSupportAi()) {
    // Путь — в переменной: иначе tsc и сборщик сайта (этот модуль доходит до
    // Web через wb-delivery-sync → wb-chat-ai) потянули бы SDK Anthropic,
    // а он есть только в образе TG-бота. Ключ тоже только там.
    const direct = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ DIRECT_MODULE)) as {
      decideSupportDirect: (r: SupportAiRequest) => Promise<SupportAiResult>;
    };
    return direct.decideSupportDirect(req);
  }
  const bridgeUrl = process.env.VALIDATOR_SOURCE_URL?.trim();
  if (!bridgeUrl) return null;
  const key = process.env.VALIDATOR_KEY?.trim();
  try {
    const res = await http(`${bridgeUrl}/support-ai`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { "x-validator-key": key } : {}) },
      body: JSON.stringify(req),
      timeoutMs: 60_000,
    });
    const body = await res.json().catch(() => null) as { ok?: boolean; result?: unknown } | null;
    if (!res.ok || !body?.ok) return null;
    if (body.result === "out_of_money") return "out_of_money";
    return asPaAiDecision(body.result);
  } catch (err) {
    console.warn(`[support-ai:${req.channel}] мост не ответил:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** Разбор тела запроса моста: всё, что пришло извне, — проверить. */
export function parseSupportAiRequest(raw: unknown): SupportAiRequest | null {
  const r = raw as Partial<SupportAiRequest> | null;
  if (!r || typeof r.context !== "string" || !Array.isArray(r.turns)) return null;
  if (r.channel !== "tg_pa" && r.channel !== "tg_bot" && r.channel !== "vk_bot" && r.channel !== "wb_chat") return null;
  const turns = r.turns
    .filter((t): t is SupportTurn => !!t && (t.role === "user" || t.role === "assistant") && typeof t.text === "string")
    .slice(-12)
    .map((t) => ({ role: t.role, text: t.text.slice(0, 1500) }));
  const image = r.image && typeof r.image.data === "string" && r.image.data.length < 6_500_000
    && ["image/jpeg", "image/png", "image/webp"].includes(r.image.mediaType)
    ? { data: r.image.data, mediaType: r.image.mediaType } : undefined;
  const writableCodes = Array.isArray(r.writableCodes)
    ? r.writableCodes.filter((v): v is string => typeof v === "string" && /^[A-Z0-9-]{6,40}$/i.test(v)).slice(0, 5)
    : [];
  // Обрезка снизу съедала конец данных: шаг в боте и сумму со скриншота.
  return { channel: r.channel, writableCodes, context: r.context.slice(0, 20_000), turns, image };
}

// ── Режимы каналов ──────────────────────────────────────────────────────────

export const SUPPORT_SETTINGS_STREAM = "pa-support";
export type SupportChannelKey = Exclude<SupportChannel, "tg_pa" | "wb_review">;
let cache: { at: number; channels: Partial<Record<SupportChannelKey, SupportAiMode>> } = { at: 0, channels: {} };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Режим канала бота TG/ВК/WB. Нет ни ключа, ни моста — всегда off. */
export async function supportChannelMode(db: Db, channel: SupportChannelKey): Promise<SupportAiMode> {
  if (!hasDirectSupportAi() && !process.env.VALIDATOR_SOURCE_URL?.trim()) return "off";
  if (Date.now() - cache.at > 60_000) {
    const row = await db.wbSyncCursor.findUnique({ where: { stream: SUPPORT_SETTINGS_STREAM } }).catch(() => null);
    const meta = (row?.metadata ?? {}) as { channels?: Partial<Record<SupportChannelKey, SupportAiMode>> };
    cache = { at: Date.now(), channels: meta.channels ?? {} };
  }
  const m = cache.channels[channel];
  return m === "on" || m === "dry" ? m : "off";
}

export function resetSupportModeCache(): void {
  cache = { at: 0, channels: {} };
}

/** Куда слать карточки ИИ: беседа админов и её темы (настраивает TG-бот). */
export async function supportCardTarget(db: Db): Promise<{ chatId: number | null; topics: Record<string, number> }> {
  const row = await db.wbSyncCursor.findUnique({ where: { stream: SUPPORT_SETTINGS_STREAM } }).catch(() => null);
  const meta = (row?.metadata ?? {}) as { topics?: Record<string, number> };
  return { chatId: row?.cursor ? Number(row.cursor) : null, topics: meta.topics ?? {} };
}

/**
 * Текст «разговорный» — его стоит отдать модели, а не автомату ботов: вопрос
 * или фраза из нескольких слов. Ник, ссылка, код, сумма, email сюда не попадают.
 */
export { asksSomething };

export function isConversationalText(text: string): boolean {
  const t = text.trim();
  if (/^(?:помогите|не получается|не работает|не пришли|где (?:заказ|робуксы)|что делать|нет робуксов|не могу|ошибка|нужен менеджер)[?!.… ]*$/iu.test(t)) return true;
  if (t.length < 6 || t.length > 1500) return false;
  if (/https?:\/\/|roblox\.com|\S+@\S+\.\S+/i.test(t)) return false;
  const words = t.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  return words.length >= 3 || (/\?\s*$/.test(t) && /\p{L}{3}/u.test(t));
}

/**
 * ⏳ Серия сообщений одного человека (27.11.2026): покупатель пишет «здравствуйте» /
 * «у меня проблема» / «робуксы не пришли» тремя сообщениями — отвечаем один раз,
 * на всё сразу, через `ms` после последнего. Ждём не в обработчике бота: иначе
 * стоял бы весь поток апдейтов.
 */
export const AI_DEBOUNCE_MS = 15_000;
export class Bursts<T> {
  private readonly open = new Map<string, { items: T[]; timer: ReturnType<typeof setTimeout>; answer: (items: T[]) => Promise<void> }>();
  /** Ответы, которые уже пишутся. */
  private readonly running = new Set<Promise<void>>();
  constructor(private readonly ms = AI_DEBOUNCE_MS) {}

  add(key: string, item: T, answer: (items: T[]) => Promise<void>): void {
    const items = [...this.cancel(key), item];
    this.open.set(key, { items, answer, timer: setTimeout(() => void this.fire(key), this.ms) });
  }

  /** Отвечать не нужно (ответил менеджер) — забыть серию и вернуть её. */
  cancel(key: string): T[] {
    const burst = this.open.get(key);
    if (!burst) return [];
    clearTimeout(burst.timer);
    this.open.delete(key);
    return burst.items;
  }

  /** Процесс останавливают: ответить на всё, что ждёт, сейчас — после рестарта этих сообщений уже не будет. */
  async flush(): Promise<void> {
    for (const key of [...this.open.keys()]) void this.fire(key);
    await Promise.all([...this.running]);
  }

  private async fire(key: string): Promise<void> {
    const answer = this.open.get(key)?.answer;
    const items = this.cancel(key);
    if (!answer) return;
    const run = answer(items).catch((e) => console.warn("[support-ai] ответ на серию упал:", e instanceof Error ? e.message : e));
    this.running.add(run);
    await run;
    this.running.delete(run);
  }
}

/** Вложение без подписи: в памяти бота, в переписке из Telegram и в журнале помечено по-разному. */
const ATTACHMENT_RE = /^\[(?:фото\/файл|прислал скриншот|прислал файл без текста)\]$/;
/** Память хранит начало длинного сообщения, переписка из Telegram — целиком. */
const sameSaid = (a: string, b: string) => a.slice(0, 500) === b.slice(0, 500) || (ATTACHMENT_RE.test(a) && ATTACHMENT_RE.test(b));

/**
 * Сообщения без ответа — в конец переписки. Пока ИИ отвечал на прошлое,
 * покупатель мог дописать: тогда последней в переписке стоит наша реплика, и
 * модели не на что отвечать.
 */
export function unansweredLast<T extends SupportTurn>(turns: T[], said: T[]): T[] {
  const rest = [...turns];
  for (const s of [...said].reverse()) {
    const i = rest.map((t) => t.role === "user" && sameSaid(t.text, s.text)).lastIndexOf(true);
    if (i >= 0) rest.splice(i, 1);
  }
  return [...rest, ...said];
}

/** Реплики чата в памяти процесса (ВК): последние 12 на собеседника. */
type MemTurn = SupportTurn & { at: number; ai?: boolean };

export class TurnMemory {
  private map = new Map<string, MemTurn[]>();
  constructor(private readonly size = 12, private readonly ttlMs = 6 * 3600_000) {}
  /**
   * `ai` — реплику написал сам ИИ. ВК кладёт сюда ВСЕ исходящие сообщества
   * (бот и менеджер — контекст для модели), и та же реплика ИИ приходит второй
   * раз событием `message_reply`: повтор не дублируем, признак ИИ сохраняем.
   */
  push(key: string, role: SupportTurn["role"], text: string, opts: { ai?: boolean } = {}): void {
    if (!text.trim()) return;
    const now = Date.now();
    const list = (this.map.get(key) ?? []).filter((t) => now - t.at < this.ttlMs);
    const body = text.slice(0, 1500);
    if (role === "assistant") {
      const twin = list.slice(-3).find((t) => t.role === "assistant" && t.text === body && now - t.at < 120_000);
      if (twin) {
        if (opts.ai) twin.ai = true;
        this.map.set(key, list);
        return;
      }
    }
    list.push({ role, text: body, at: now, ...(opts.ai ? { ai: true } : {}) });
    while (list.length > this.size) list.shift();
    this.map.set(key, list);
    if (this.map.size > 3000) this.map.delete(this.map.keys().next().value as string);
  }
  /** Пусто после рестарта — поднять из журнала (`recallTurns`). */
  /** Журнал ИИ хранит только ответы самого ИИ — поднимаем их с признаком `ai`. */
  seed(key: string, turns: Array<SupportTurn & { at: number }>): void {
    if (this.map.has(key) || turns.length === 0) return;
    this.map.set(key, turns.slice(-this.size).map((t) => (t.role === "assistant" ? { ...t, ai: true } : t)));
  }
  has(key: string): boolean {
    return this.map.has(key);
  }
  /**
   * Последним говорил ИИ, и он чего-то ждёт («пришлите ник», «получилось?») —
   * короткий ответ (ник, ссылка, «да») тоже его, а не автомата бота (29.11.2026:
   * иначе ник уходил в никуда и диалог обрывался, N2FGRLC).
   *
   * Только сам ИИ (12.12.2026): в ВК сюда попадают и реплики бота — «Теперь
   * отправьте свой код с карточки Wildberries» считалась вопросом ИИ, код
   * клиента (EPNCB7B) уходил в ИИ, а ИИ без денег передавал его менеджеру.
   */
  awaitsReply(key: string, withinMs = 2 * 3600_000): boolean {
    const list = this.map.get(key) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].role === "user") continue;
      return Boolean(list[i].ai) && Date.now() - list[i].at < withinMs && asksSomething(list[i].text);
    }
    return false;
  }
  get(key: string): SupportTurn[] {
    const now = Date.now();
    return (this.map.get(key) ?? []).filter((t) => now - t.at < this.ttlMs).map(({ role, text }) => ({ role, text }));
  }
}

/** 📷 Картинка по ссылке → для модели (ВК/TG-файл). Больше 3,5 МБ или не картинка — `undefined`. */
export async function fetchSupportImage(url: string): Promise<SupportImage | undefined> {
  try {
    const res = await http(url, { timeoutMs: 15_000 });
    if (!res.ok) return undefined;
    const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const mediaType = (["image/jpeg", "image/png", "image/webp"].includes(type) ? type : /\.png(\?|$)/i.test(url) ? "image/png" : "image/jpeg") as SupportImage["mediaType"];
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 3_500_000) return undefined;
    return { data: buf.toString("base64"), mediaType };
  } catch {
    return undefined;
  }
}

/** Подпись к фото, у которой свой путь (бонус за отзыв, оплата) — ИИ не трогает. */
export const SCREENSHOT_OWN_FLOW_RE = /отзыв|оплат|оплачен|чек|перевод|квитанц/i;

/**
 * Что из инструментов разрешено в этом ответе. Модель видит весь список всегда:
 * он стоит в начале запроса, и другой набор стирал бы кэш всей базы знаний.
 * Права проверяем здесь: чтение — всегда, запись — только подтверждённый заказ
 * этого разговора и только одно изменение за ответ, даже при параллельных вызовах.
 * На экзамене записи не выполняются (`runSupportTool`), поэтому пускаем все.
 */
export function supportToolScope(req: Pick<SupportAiRequest, "channel" | "writableCodes">, exam = false) {
  const readable = new Set(["find_order", "find_by_gamepass", "check_gamepass", "search_passes_by_nick", "order_progress", "guide_link"]);
  const changes = new Set(["attach_gamepass", "change_nick"]);
  const allowed = new Set(req.writableCodes?.map((code) => code.toUpperCase()));
  let changed = false;
  return {
    claim(name: string, input: unknown): boolean {
      if (req.channel === "wb_review") return false;
      if (exam || readable.has(name)) return true;
      const code = (input as { code?: unknown } | null)?.code;
      if (typeof code !== "string" || !allowed.has(code.trim().toUpperCase())) return false;
      // Пометка «торопит» заказ не меняет — место под изменение не занимает.
      if (name === "mark_nag") return true;
      if (!changes.has(name) || changed) return false;
      changed = true;
      return true;
    },
  };
}
