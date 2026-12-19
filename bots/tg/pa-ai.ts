/* ─────────────────────────────────────────────────────────────────────────────
   ИИ-поддержка @RobloxBank_PA: вызов Claude Haiku 5.5 и карточки админам.

   Режимы (меняются командой в беседе админов, без деплоя):
   • /support_here        — эта беседа = чат админов поддержки;
   • /support_mode dry    — модель думает, покупателю НИЧЕГО не уходит, в беседу
                            приходит «бот ответил бы: …» (по умолчанию);
   • /support_mode on     — отвечает сам, проблемы — карточкой с черновиком;
   • /support_mode off    — выключено (работает старый шаблон «где заказ»).
   Настройки — в `WbSyncCursor` (stream `pa-support`), миграции не нужно.

   Карточка проблемы: суть, заказ, черновик и кнопки «📤 Отправить черновик» /
   «✋ Сам отвечу». Черновики живут в памяти процесса: после рестарта кнопка
   скажет «устарело» — открыть чат и ответить руками.

   Передача человеку (26.11.2026, разбор чата Татьяны К.): пока чат передан,
   бот покупателю не пишет, но каждое новое сообщение покупателя приходит
   карточкой «➕ дописал» со СВЕЖИМ черновиком — модель видит всю переписку.
   Кнопка старой карточки после этого не шлёт (черновик мог спрашивать то, что
   покупатель уже прислал). «📤 Отправить черновик» снимает передачу — бот
   снова отвечает в чате сам; «✋ Сам отвечу» — молчит, пока не ответит оператор.
   ───────────────────────────────────────────────────────────────────────── */

import type { Telegraf } from "telegraf";
import { db } from "../shared/db";
import { ADMIN_IDS } from "../shared/admin";
import { escapeHtml, tgEdit } from "../shared/notify";
import { adminTargets } from "../shared/admin-route";
import { heldLabel } from "../shared/notify-format";
import { aiLogRecord, recallTurns } from "../shared/support-ai-log";
import { screenshotFact } from "../shared/support-ai-facts";
import { recordOperatorExample } from "../shared/support-ai-learn";
import {
  CATEGORY_RU, HANDOFF_TEXT, IGNORE_RETRY_HINT, guardDecision, ignoreNeedsSecondLook, plain, refundGoesToWb, workerDecides, type PaAiDecision,
} from "../shared/pa-ai-support";
import { loadSupportCustomer } from "../shared/support-ai-context";
import { twaOrderRows } from "./twa-order-link";
import { resetSupportModeCache, type SupportAiMode, type SupportChannelKey } from "../shared/support-ai";
import { decideSupportDirect, supportAiCallsToday } from "./support-ai-direct";
import { paChatTranscript, paSendAsAccount, reactPaMessage } from "./pa-desk-worker";
import { CREDENTIALS_MASK, OPERATOR_MARK, looksLikeCredentials } from "../shared/pa-desk";

export type PaAiMode = "on" | "dry" | "off";
const STREAM = "pa-support";
const DAILY_CAP = 300;
/** Сколько последних сообщений чата помним и отдаём модели (30.11.2026: 12 → 24 — менеджер пишет короткими сериями). */
const HISTORY = 24;
/** После передачи человеку бот молчит в чате столько (или пока не ответит оператор). */
const HANDOFF_QUIET_MS = 6 * 3600_000;

type Turn = { role: "user" | "assistant"; text: string; at: number };
const history = new Map<number, Turn[]>();
/** Чат передан человеку: когда и какой черновик сейчас актуален. */
const openCards = new Map<number, { chat: string; id: number; at: number }>();
function closeSupportCard(peer: number, label: string) {
  const card = openCards.get(peer);
  openCards.delete(peer);
  if (card) void tgEdit(card.chat, card.id, "✅ " + escapeHtml(label), { reply_markup: { inline_keyboard: [] } });
}

const handedOff = new Map<number, { at: number; draftId: string | null }>();
const drafts = new Map<string, { connId: string; chatId: number; text: string; at: number }>();
/** Черновики, которые перебил «➕ дописал» со свежим черновиком. */
const staleDrafts = new Set<string>();
/** Темы беседы админов (форум): куда что слать. */
export type PaTopic = "support" | "test" | "digest" | "assistant" | "ideas" | "updates";
type Channels = Partial<Record<SupportChannelKey, SupportAiMode>>;
export type PaSettings = { chatId: number | null; mode: PaAiMode; topics: Partial<Record<PaTopic, number>>; digestDay?: string; channels: Channels; rules: string[]; loadedAt: number };
let settings: PaSettings = { chatId: null, mode: "dry", topics: {}, channels: {}, rules: [], loadedAt: 0 };
/** Чат → когда последний раз звали человека, потому что ИИ не ответил. */
const aiSilentNotified = new Map<number, number>();

export function rememberTurn(chatId: number, role: Turn["role"], text: string) {
  if (!text.trim()) return;
  const list = history.get(chatId) ?? [];
  // Логин и пароль в ответ на просьбу о входе — не в память, не в модель и не в примеры (30.11.2026).
  const lastOut = role === "user" ? [...list].reverse().find((t) => t.role === "assistant")?.text ?? null : null;
  const safe = role === "user" && looksLikeCredentials(text, lastOut) ? CREDENTIALS_MASK : text;
  list.push({ role, text: safe.slice(0, 1500), at: Date.now() });
  while (list.length > HISTORY) list.shift();
  history.set(chatId, list);
  if (history.size > 2000) history.delete(history.keys().next().value as number);
}

/** Реплика менеджера в память чата — с пометкой, чтобы модель не приняла её за свою (30.11.2026). */
export function rememberOperatorTurn(chatId: number, text: string) {
  if (text.trim()) rememberTurn(chatId, "assistant", `${OPERATOR_MARK} ${text.trim()}`);
}

/** Разговор того же человека с ботом @RobloxBankBot за 3 суток — воркер PA не начинает заново (HWCNGCD). */
async function botTalkBlock(chatId: number, orderCodes: string[]): Promise<string> {
  const turns = await recallTurns(db, "tg_bot", `tg:${chatId}`, 72 * 3600_000, 8);
  const asked = orderCodes.length
    ? await db.orderEvent.findMany({
        where: { type: "SUPPORT_REQUEST_DELIVERED", createdAt: { gte: new Date(Date.now() - 72 * 3600_000) }, order: { wbCode: { in: orderCodes } } },
        orderBy: { createdAt: "desc" }, take: 2, select: { payload: true },
      }).catch(() => [])
    : [];
  const lines = turns.map((t) => `${t.role === "user" ? "покупатель" : "бот"}: ${t.text.slice(0, 400)}`);
  for (const e of asked.reverse()) {
    const p = (e.payload ?? {}) as { text?: string; via?: string };
    if (p.text) lines.push(`покупатель → в поддержку из бота: ${String(p.text).slice(0, 300)}`);
  }
  return lines.length
    ? `\nРАЗГОВОР ЭТОГО ЖЕ ЧЕЛОВЕКА С БОТОМ @RobloxBankBot (последние 3 суток; это уже было — продолжай с этого места, не спрашивай заново):\n${lines.join("\n")}`
    : "";
}

/** Оператор написал в чат — передача закрыта, бот снова может отвечать позже. */
export function operatorReplied(chatId: number, text?: string) {
  /* 🧠 Оператор ответил покупателю — учимся на этой паре (27.11, с 28.11 на всех). */
  // 28.11.2026: учимся на КАЖДОМ ответе оператора, не только после передачи от ИИ.
  if (text?.trim()) {
    const turns = history.get(chatId) ?? [];
    const q: string[] = [];
    for (let i = turns.length - 1; i >= 0 && turns[i].role === "user"; i--) q.unshift(turns[i].text);
    if (q.length) void recordOperatorExample(db, { channel: "tg_pa", question: q.join("\n"), answer: text, by: "оператор PA" });
  }
  const old = handedOff.get(chatId);
  if (old?.draftId) staleDrafts.add(old.draftId);
  handedOff.delete(chatId);
  closeSupportCard(chatId, "Поддержка ответила");
}

/**
 * Сообщение покупателя в переданном чате разобрал не ИИ, а другой обработчик
 * (бот сам предложил привязать заказ по коду, принял пасс) — старый черновик
 * мог просить ровно это. Снимаем его и коротко сообщаем админам.
 */
export async function handledDuringHandoff(bot: Telegraf, chatId: number, who: string, text: string, what: string): Promise<void> {
  const h = handedOff.get(chatId);
  if (!h || Date.now() - h.at >= HANDOFF_QUIET_MS) return;
  if (h.draftId) staleDrafts.add(h.draftId);
  h.draftId = null;
  await card(bot, `➕ <b>${escapeHtml(who)}</b> дописал:\n💬 «${escapeHtml(text.slice(0, 600))}»\n\n🤖 ${escapeHtml(what)}. Прежний черновик снят.`, undefined, "support", false, chatId).catch(() => undefined);
}

const newDraftId = () => Math.random().toString(36).slice(2, 10);

function putDraft(id: string, d: { connId: string; chatId: number; text: string }) {
  drafts.set(id, { ...d, at: Date.now() });
  if (drafts.size > 500) drafts.delete(drafts.keys().next().value as string);
  if (staleDrafts.size > 1000) staleDrafts.delete(staleDrafts.values().next().value as string);
}

function draftButtons(id: string, hasDraft: boolean) {
  return [[
    ...(hasDraft ? [{ text: "📤 Отправить", callback_data: `paai:send:${id}` }] : []),
    { text: "✋ Сам отвечу", callback_data: `paai:own:${id}` },
  ]];
}

export async function loadSettings(force = false): Promise<PaSettings> {
  if (!force && Date.now() - settings.loadedAt < 60_000) return settings;
  const row = await db.wbSyncCursor.findUnique({ where: { stream: STREAM } }).catch(() => null);
  const meta = (row?.metadata ?? {}) as { mode?: PaAiMode; topics?: PaSettings["topics"]; digestDay?: string; channels?: Channels; rules?: string[] };
  settings = {
    chatId: row?.cursor ? Number(row.cursor) : null,
    mode: meta.mode === "on" || meta.mode === "off" ? meta.mode : "dry",
    topics: meta.topics ?? {},
    digestDay: meta.digestDay,
    channels: meta.channels ?? {},
    rules: Array.isArray(meta.rules) ? meta.rules.filter((r) => typeof r === "string") : [],
    loadedAt: Date.now(),
  };
  return settings;
}

export async function saveSettings(patch: { chatId?: number; mode?: PaAiMode; topics?: PaSettings["topics"]; digestDay?: string; channels?: Channels; rules?: string[] }) {
  const cur = await loadSettings(true);
  const chatId = patch.chatId ?? cur.chatId;
  const next = {
    mode: patch.mode ?? cur.mode,
    topics: patch.topics ?? (patch.chatId && patch.chatId !== cur.chatId ? {} : cur.topics),
    digestDay: patch.digestDay ?? cur.digestDay,
    // Режимы ВК и WB живут в этой же строке — терять их при любой другой правке нельзя.
    channels: { ...cur.channels, ...patch.channels },
    // Правила владельца для ИИ (`/ai_rule`) — тоже здесь; терять при другой правке нельзя.
    rules: patch.rules ?? cur.rules,
  };
  resetSupportModeCache();
  await db.wbSyncCursor.upsert({
    where: { stream: STREAM },
    create: { stream: STREAM, cursor: chatId ? String(chatId) : null, metadata: next },
    update: { cursor: chatId ? String(chatId) : null, metadata: next },
  });
  settings = { chatId, ...next, loadedAt: Date.now() };
}

export async function paAiMode(): Promise<PaAiMode> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return "off";
  return (await loadSettings()).mode;
}

async function decide(chatId: number, context: string, writableCodes: string[], image?: { data: string; mediaType: "image/jpeg" | "image/png" | "image/webp" }): Promise<PaAiDecision | "out_of_money" | null> {
  const turns = (history.get(chatId) ?? []).map(({ role, text }) => ({ role, text }));
  // Скриншот покупателя — к последнему сообщению: Haiku читает картинки
  // (Pending 0 или 500, «Managed pricing» включён, цена не та…).
  return decideSupportDirect({ channel: "tg_pa", context, turns, image, writableCodes });
}

export interface PaIncoming {
  connId: string;
  chatId: number;
  messageId: number;
  fromId: number;
  fromName: string;
  username: string | null;
  text: string;
  hasMedia: boolean;
  /** file_id самой крупной версии фото, если покупатель прислал фото. */
  photoFileId?: string | null;
}

/** Скачать фото покупателя для модели. Ошибка — без картинки, не падаем. */
async function loadPhoto(bot: Telegraf, fileId: string) {
  try {
    const link = await bot.telegram.getFileLink(fileId);
    const res = await fetch(link.toString(), { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return undefined;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 4_500_000) return undefined;
    return { data: buf.toString("base64"), mediaType: "image/jpeg" as const };
  } catch {
    return undefined;
  }
}

/**
 * Обработать входящее. Возвращает `true`, если ИИ взял сообщение на себя
 * (ответил, передал или сознательно промолчал); `false` — пусть работает
 * старый шаблон.
 */
/**
 * Ответ, ушедший запасным путём — от самого аккаунта (`paSendAsAccount`).
 * Telegram пришлёт его эхом как «сообщение владельца», и без этой отметки
 * обработчик Business принял бы его за живого оператора: ИИ замолчал бы на 10
 * минут, а ответ ИИ ушёл бы в обучение как ответ человека.
 */
const accountEcho = new Map<number, { text: string; at: number }>();

/** Эхо нашего же ответа от аккаунта? Да — забыть и вернуть true (один раз). */
export function takeAccountEcho(chatId: number, text: string | null | undefined): boolean {
  const hit = accountEcho.get(chatId);
  if (!hit || Date.now() - hit.at > 120_000 || hit.text.trim() !== (text ?? "").trim()) return false;
  accountEcho.delete(chatId);
  return true;
}

type DeliverResult = { ok: true; via: "bot" | "account" } | { ok: false; error: string };

/**
 * 📤 Доставка ответа клиенту (14.12.2026, AYCJDZJ): Business-подключение бота,
 * не вышло — от имени самого аккаунта. Раньше ошибка отправки оставалась
 * строкой в логе контейнера, а клиентка видела в чате один закреп.
 */
async function deliverReply(api: (method: string, payload: Record<string, unknown>) => Promise<unknown>, m: PaIncoming, text: string): Promise<DeliverResult> {
  let botError: string;
  try {
    await api("sendMessage", { business_connection_id: m.connId, chat_id: m.chatId, text });
    return { ok: true, via: "bot" };
  } catch (error) {
    botError = error instanceof Error ? error.message : String(error);
    console.warn(`[pa-ai] ответ через бота не ушёл (чат ${m.chatId}): ${botError}`);
  }
  accountEcho.set(m.chatId, { text, at: Date.now() });
  try {
    if (await paSendAsAccount(String(m.chatId), text)) return { ok: true, via: "account" };
    accountEcho.delete(m.chatId);
    return { ok: false, error: `бот: ${botError}; аккаунт выключен или чат не найден` };
  } catch (error) {
    accountEcho.delete(m.chatId);
    return { ok: false, error: `бот: ${botError}; аккаунт: ${error instanceof Error ? error.message : error}` };
  }
}

export async function handleWithAi(bot: Telegraf, m: PaIncoming): Promise<boolean> {
  const mode = await paAiMode();
  if (mode === "off") return false;
  const api = (method: string, payload: Record<string, unknown>) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (bot.telegram as any).callApi(method, payload);
  const rawText = m.text || (m.photoFileId ? "[прислал скриншот]" : m.hasMedia ? "[прислал файл без текста]" : "");
  if (!rawText) return true;
  // 🧠 Переписка прямо из Telegram (30.11.2026, HWCNGCD): с ответами менеджера и
  // после рестарта. Не вышло за 5 с — память процесса / журнал, как раньше.
  const live = await Promise.race([
    paChatTranscript(String(m.chatId)).catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
  if (live?.length) history.set(m.chatId, live.slice(-HISTORY));
  else if (!history.has(m.chatId)) {
    // 🧠 После рестарта память пуста — поднять разговор из журнала (27.11.2026).
    const past = await recallTurns(db, "tg_pa", `tg:${m.chatId}`);
    if (past.length) history.set(m.chatId, past.slice(-HISTORY));
  }
  const turnsNow = history.get(m.chatId) ?? [];
  const tail = turnsNow[turnsNow.length - 1];
  const prevOut = [...turnsNow].reverse().find((t) => t.role === "assistant")?.text ?? null;
  const text = looksLikeCredentials(rawText, prevOut) ? CREDENTIALS_MASK : rawText;
  // Текущее сообщение уже в переписке из Telegram — заменить его подпись (скриншот), а не задвоить.
  if (live?.length && tail?.role === "user" && Date.now() - tail.at < 180_000) tail.text = text;
  else rememberTurn(m.chatId, "user", text);
  // Передача человеку переживает рестарт (28.11.2026): иначе после каждого
  // деплоя тот же покупатель снова получал карточку «🆘 Нужен человек».
  if (!handedOff.has(m.chatId)) {
    const last = await db.aiSupportLog.findFirst({
      where: { channel: "tg_pa", peerKey: `tg:${m.chatId}`, createdAt: { gte: new Date(Date.now() - 2 * 3600_000) } },
      orderBy: { createdAt: "desc" }, select: { action: true, createdAt: true },
    }).catch(() => null);
    if (last?.action === "escalate") handedOff.set(m.chatId, { at: last.createdAt.getTime(), draftId: null });
  }

  // Уже передали человеку — покупателю бот не пишет, а админам — «➕ дописал»
  // со свежим черновиком: модель видит всю переписку, включая новое сообщение.
  const handedRaw = handedOff.get(m.chatId);
  const handed = handedRaw && Date.now() - handedRaw.at < HANDOFF_QUIET_MS ? handedRaw : null;
  const addedHead = `➕ <b>${escapeHtml(m.fromName)}</b> дописал${m.username ? ` (@${escapeHtml(m.username)})` : ""}:\n💬 «${escapeHtml(text.slice(0, 600))}»`;

  const user = await db.user.findUnique({ where: { tgId: String(m.fromId) }, select: { id: true, name: true } });
  const customer = await loadSupportCustomer(db, { userId: user?.id, name: user?.name ?? m.fromName });
  const { orders, codeOrders } = customer;
  const context = `${customer.context}${await botTalkBlock(m.chatId, orders.map((o) => o.wbCode)).catch(() => "")}`;
  const image = m.photoFileId ? await loadPhoto(bot, m.photoFileId) : undefined;
  // 📷 Распознавание Pending на скрине (27.11.2026) — фактом в данные покупателя.
  const ocrLine = image ? await screenshotFact(image.data, orders[0]?.amount, orders[0]?.robloxUsername) : null;
  const raw = await decide(m.chatId, ocrLine ? `${context}\n${ocrLine}` : context, mode === "on" && !handed && text !== CREDENTIALS_MASK ? customer.ownedCodes : [], image);
  if (handed && (raw === "out_of_money" || !raw)) {
    if (handed.draftId) staleDrafts.add(handed.draftId);
    handed.draftId = null;
    await card(bot, addedHead, undefined, "support", false, m.chatId);
    return true;
  }
  if (raw === "out_of_money") {
    // Сообщение о пустом балансе — одно на случай и «снова отвечает» после
    // пополнения: `ai-budget.ts` (13.12.2026), не карточка на каждый вопрос.
    return false;
  }
  if (!raw) {
    // 29.11.2026 (N2FGRLC): модель не ответила (ошибка, лимит, пустой запрос) —
    // раньше выход был молчаливым: ни журнала, ни карточки, а шаблон на ник
    // ничего не отвечает → покупатель в тишине. Теперь — человеку.
    const k = m.chatId;
    if (Date.now() - (aiSilentNotified.get(k) ?? 0) > 30 * 60_000) {
      aiSilentNotified.set(k, Date.now());
      if (aiSilentNotified.size > 2000) aiSilentNotified.delete(aiSilentNotified.keys().next().value as number);
      const o = orders[0];
      void aiLogRecord(db, {
        channel: "tg_pa", action: "escalate", mode: mode as "on" | "dry", category: "other",
        peerKey: `tg:${m.chatId}`, orderCode: o?.wbCode ?? null, question: text, answer: null,
        summary: "ИИ не дал ответа (ошибка модели/лимит) — передано человеку", tone: null,
      });
      await card(bot, [
        `🆘 <b>ИИ не ответил — ответьте сами</b>`,
        `👤 <b>${escapeHtml(m.fromName)}</b>${m.username ? ` @${escapeHtml(m.username)}` : ""}`,
        o ? `📦 ${o.wbCode} · ${o.amount} R$ · ${o.status}` : "📦 заказов в базе нет",
        "",
        `💬 «${escapeHtml(text.slice(0, 600))}»`,
      ].join("\n"));
    }
    console.warn(`[pa-ai] модель не дала решения для чата ${m.chatId} — карточка человеку`);
    return false;
  }
  // 🤐 Промолчать можно на «спасибо», а не на вопрос (14.12.2026, FRLKX4Z):
  // ignore на сообщение по делу — переспросить модель; снова ignore — человеку.
  let decision: PaAiDecision = raw;
  if (!handed && raw.action === "ignore" && ignoreNeedsSecondLook(text)) {
    const again = await decide(m.chatId, `${context}\n\n${IGNORE_RETRY_HINT}`, [], image);
    decision = again && again !== "out_of_money" && again.action !== "ignore"
      ? again
      : { ...raw, action: "escalate", category: raw.category === "other" ? "complaint" : raw.category, reply: "", draft: "",
          summary: `ИИ не стал отвечать на сообщение по делу — ответьте сами. ${raw.summary || ""}`.trim() };
    console.log(`[pa-ai] ignore на сообщение по делу (чат ${m.chatId}) → ${decision.action}`);
  }
  const guardOpts = {
    completedOnly: orders.length === 1 && orders[0].status === "COMPLETED" && !orders[0].heldAt,
    greeted: (history.get(m.chatId) ?? []).some((t) => t.role === "assistant"),
    refundViaWb: refundGoesToWb(orders, codeOrders),
    known: `${context}\n${(history.get(m.chatId) ?? []).map((t) => t.text).join("\n")}`,
  };
  const guarded = guardDecision(decision, text, "tg_pa", guardOpts);
  // 🔐 Прислал данные для входа — дальше нужен человек (войти, создать плейс и пасс):
  // всегда передача с карточкой, даже если модель хотела ответить сама (30.11.2026).
  const creds = text === CREDENTIALS_MASK;
  const credsDecision = creds && guarded.action !== "escalate"
    ? { ...guarded, action: "escalate" as const, category: "gamepass_problem" as const, draft: guarded.reply || guarded.draft, reply: "" }
    : guarded;
  // 🤖 Воркер отвечает сам вместо передачи (`workerDecides`); пока чат у человека — нет.
  const d = handed || creds ? credsDecision : workerDecides(guarded, text, "tg_pa", guardOpts);
  if (creds) d.summary = `🔐 Прислал данные для входа (в самом чате @RobloxBank_PA, сюда не копируем) — войти, создать плейс и пасс. ${d.summary || ""}`.trim();
  const logDecision = (patch: { action?: PaAiDecision["action"]; summary?: string } = {}) => void aiLogRecord(db, {
    // Пока чат у человека, ответ модели — лишь черновик: в статистике это передача, не «сам».
    channel: "tg_pa", action: patch.action ?? (handed && d.action === "reply" ? "escalate" : d.action), mode: mode as "on" | "dry", category: d.category,
    peerKey: `tg:${m.chatId}`, orderCode: orders[0]?.wbCode ?? null,
    question: text, answer: d.action === "reply" ? plain(d.reply) : d.draft || null, summary: patch.summary ?? (d.summary || null), tone: raw.tone ?? null,
  });
  // Живой ответ пишем в журнал ПОСЛЕ доставки (14.12.2026, AYCJDZJ): раньше журнал
  // говорил «ответил сам», а клиентка видела в чате только закреп.
  const liveReply = !handed && d.action === "reply" && mode === "on";
  if (!liveReply) logDecision();
  const order = orders[0];
  const orderLine = order ? `📦 ${order.wbCode} · ${order.amount} R$ · ${order.status}${order.heldAt ? ` · ${heldLabel(order.heldReason ?? null, 60)}` : ""}` : codeOrders.length ? "🎟 покупка кода Robux на сайте (заказов WB нет)" : "📦 заказов в базе нет";
  const who = `👤 <b>${escapeHtml(m.fromName)}</b>${m.username ? ` @${escapeHtml(m.username)}` : ""}`;
  const quote = `💬 «${escapeHtml(text.slice(0, 600))}»`;

  if (handed) {
    // Ответ, который модель дала бы сама, здесь — тоже лишь черновик: чат у человека.
    const draft = (d.action === "reply" ? d.reply : d.action === "escalate" ? d.draft : "").trim();
    if (!draft) {
      if (handed.draftId) staleDrafts.add(handed.draftId);
      handed.draftId = null;
      await card(bot, `${addedHead}\n${orderLine}\n${escapeHtml(d.summary || "—")}`, undefined, "support", false, m.chatId);
      return true;
    }
    const id = newDraftId();
    putDraft(id, { connId: m.connId, chatId: m.chatId, text: draft });
    if (handed.draftId) staleDrafts.add(handed.draftId);
    handed.draftId = id;
    await card(bot, [
      addedHead,
      orderLine,
      "",
      `🧾 ${escapeHtml(d.summary || "—")}`,
      `\n🤖 <b>Ответ</b> (с учётом нового сообщения):\n${escapeHtml(draft)}`,
    ].join("\n"), draftButtons(id, true), "support", false, m.chatId);
    return true;
  }

  if (d.action === "ignore") return true;

  if (d.action === "reply") {
    if (mode === "dry") {
      await card(bot, `🧪 <b>Тест: бот ответил бы сам</b> · ${CATEGORY_RU[d.category]}\n${who}\n${orderLine}\n\n${quote}\n\n🤖 ${escapeHtml(d.reply)}`, undefined, "test");
      return true;
    }
    const sent = await deliverReply(api, m, d.reply);
    if (!sent.ok) {
      // Ни бот, ни аккаунт не смогли — человеку, с готовым ответом в карточке.
      logDecision({ action: "escalate", summary: `Ответ ИИ не ушёл (${sent.error.slice(0, 120)}). ${d.summary || ""}`.trim() });
      const id = newDraftId();
      putDraft(id, { connId: m.connId, chatId: m.chatId, text: d.reply });
      handedOff.set(m.chatId, { at: Date.now(), draftId: id });
      await card(bot, [
        `🆘 <b>Ответ ИИ не ушёл клиенту — ответьте сами</b> · ${CATEGORY_RU[d.category]}`,
        who,
        orderLine,
        "",
        quote,
        "",
        `⚠️ ${escapeHtml(sent.error.slice(0, 300))}`,
        `\n🤖 <b>Ответ:</b>\n${escapeHtml(d.reply)}`,
      ].join("\n"), draftButtons(id, true));
      return true;
    }
    logDecision(sent.via === "account" ? { summary: `${d.summary || ""} (ушло от аккаунта: бот не смог)`.trim() } : {});
    await api("readBusinessMessage", { business_connection_id: m.connId, chat_id: m.chatId, message_id: m.messageId }).catch(() => undefined);
    rememberTurn(m.chatId, "assistant", d.reply);
    // Журнал «ответил сам» (26.11.2026) с 30.11.2026 в беседу не пишется: ответ
    // лежит в AiSupportLog, итог дня — строкой в утренней сводке. Вернуть — AI_JOURNAL=on.
    if (aiJournalInChat()) await card(bot, `🤖 <b>@RobloxBank_PA: ответил сам</b> · ${CATEGORY_RU[d.category]}\n${who}\n${orderLine}\n\n${quote}\n\n🤖 ${escapeHtml(d.reply)}`, undefined, "test", true);
    return true;
  }

  // escalate
  const draftText = d.draft.trim();
  const id = newDraftId();
  if (d.draft.trim()) putDraft(id, { connId: m.connId, chatId: m.chatId, text: d.draft.trim() });
  const head = mode === "dry" ? "🧪 <b>Тест: бот передал бы вам</b>" : "🆘 <b>Нужен человек</b>";
  const body = [
    `${head} · ${CATEGORY_RU[d.category]}`,
    who,
    orderLine,
    "",
    quote,
    "",
    `🧾 ${escapeHtml(d.summary || "—")}`,
    d.draft.trim() ? `<blockquote expandable>Черновик · ${escapeHtml(d.draft.trim())}</blockquote>` : "",
  ].join("\n");
  const buttons = mode === "on" ? draftButtons(id, Boolean(d.draft.trim())) : undefined;
  await card(bot, body, buttons, mode === "dry" ? "test" : "support", false, m.chatId);
  if (mode === "on") {
    handedOff.set(m.chatId, { at: Date.now(), draftId: d.draft.trim() ? id : null });
    // ✨ З7: 👀 на сообщение клиента — «взяли в работу». Ставит сам аккаунт:
    // Bot API через бизнес-подключение отвечал «message to react not found».
    await reactPaMessage(String(m.chatId), m.messageId, "👀")
      .catch((e: unknown) => console.warn("[pa-ai] 👀 не встала:", e instanceof Error ? e.message : e));
    // Не ушло ни так, ни так — карточка у админов уже есть, клиенту ответит человек.
    const told = await deliverReply(api, m, HANDOFF_TEXT);
    if (told.ok) rememberTurn(m.chatId, "assistant", HANDOFF_TEXT);
    // ⏱ Человек молчит 20 минут — воркер отправляет свой ответ сам (владелец 29.11: «да»).
    if (draftText && !d.guarded && !creds && !["refund", "direct_purchase", "wrong_account"].includes(d.category)) scheduleSilentFallback(bot, id, m.chatId);
  }
  return true;
}

export const HUMAN_SILENT_MS = 20 * 60_000;
/** Черновики, по которым админ нажал «✋ Сам отвечу» — фолбэк их не шлёт. */
const ownedDrafts = new Set<string>();

function scheduleSilentFallback(bot: Telegraf, id: string, chatId: number): void {
  const t = setTimeout(() => {
    void (async () => {
      const h = handedOff.get(chatId);
      const draft = drafts.get(id);
      // Оператор ответил (передача снята), карточку перебил «➕ дописал», «✋ Сам отвечу» или отправили кнопкой.
      if (!h || h.draftId !== id || !draft || staleDrafts.has(id) || ownedDrafts.has(id)) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (bot.telegram as any).callApi("sendMessage", { business_connection_id: draft.connId, chat_id: draft.chatId, text: draft.text });
      rememberTurn(chatId, "assistant", draft.text);
      drafts.delete(id);
      handedOff.delete(chatId);
      closeSupportCard(chatId, "Воркер отправил ответ");
    })().catch((e) => console.warn("[pa-ai] фолбэк 20 мин:", e instanceof Error ? e.message : e));
  }, HUMAN_SILENT_MS);
  (t as { unref?: () => void }).unref?.();
}

/**
 * Тема беседы админов, куда на деле уходит карточка (30.11.2026, «WB трахат»
 * 6 → 3): журнал ИИ и апдейты — в «Сводки и апдейты». Поддержка уезжает в
 * беседу уведов («Сделать», см. `card`), здесь её тема — запасная.
 */
export const PA_TOPIC_HOME: Partial<Record<PaTopic, PaTopic>> = { test: "digest", updates: "digest" };
export function paThread(s: Pick<PaSettings, "topics">, topic: PaTopic): number | undefined {
  return s.topics[PA_TOPIC_HOME[topic] ?? topic] ?? s.topics[topic];
}

/** Журнал «ИИ ответил сам» карточками в беседу — только по env (с 30.11.2026 выключен). */
export const aiJournalInChat = (): boolean => process.env.AI_JOURNAL === "on";

/**
 * Карточка в беседу админов — в нужную тему, если беседа с темами (или, если
 * беседу не назначили, — каждому админу в личку). Поддержка (30.11.2026) —
 * в тему «Сделать» беседы уведов: все «ИИ передал вам» из всех каналов в
 * одном месте. Только в беседу — копию в личку @RobloxBank_PA не шлём: эти
 * чаты аккаунт и так видит у себя.
 */
export async function card(
  bot: Telegraf,
  html: string,
  inline?: Array<Array<{ text: string; callback_data: string }>>,
  topic: PaTopic = "support",
  silent = false,
  peer?: number,
) {
  const s = await loadSettings();
  // Заказ в карточке — сразу кнопка «открыть в TWA» (сводкам не нужна: там списки).
  const twa = topic === "digest" || topic === "updates" ? [] : await twaOrderRows(bot.botInfo?.username, html);
  const keyboard = [...(inline ?? []), ...twa];
  const base = {
    parse_mode: "HTML" as const,
    link_preview_options: { is_disabled: true },
    ...(keyboard.length ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  };
  if (topic === "support") {
    const todo = (await adminTargets("action", { loud: !silent }).catch(() => [])).find((t) => t.group);
    if (todo) {
      const previous = peer ? openCards.get(peer) : null;
      if (previous && previous.chat === String(todo.chatId) && Date.now() - previous.at < HANDOFF_QUIET_MS &&
        await tgEdit(todo.chatId, previous.id, html.slice(0, 4000), { reply_markup: { inline_keyboard: keyboard } })) return;
      const sent = await bot.telegram.sendMessage(todo.chatId, html.slice(0, 4000), { ...base, ...todo.extra }).catch(() => null);
      if (sent) {
        if (peer) {
          for (const [id, item] of openCards) if (Date.now() - item.at >= HANDOFF_QUIET_MS) openCards.delete(id);
          openCards.set(peer, { chat: String(todo.chatId), id: sent.message_id, at: Date.now() });
        }
        return;
      }
    }
  }
  const targets = s.chatId ? [s.chatId] : ADMIN_IDS.map(Number);
  const thread = s.chatId ? paThread(s, topic) : undefined;
  const extra = {
    ...base,
    ...(thread ? { message_thread_id: thread } : {}),
    ...(silent ? { disable_notification: true } : {}),
  };
  await Promise.allSettled(targets.map((t) => bot.telegram.sendMessage(t, html.slice(0, 4000), extra)));
}

const isAdmin = (id: number | undefined) => id !== undefined && ADMIN_IDS.map(String).includes(String(id));

/** Команды беседы и кнопки карточек. Регистрировать до общих обработчиков. */
export function registerPaAiAdmin(bot: Telegraf): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const api = (method: string, payload: Record<string, unknown>) => (bot.telegram as any).callApi(method, payload);

  bot.command("support_here", async (ctx) => {
    if (!isAdmin(ctx.from?.id) || !ctx.chat || ctx.chat.type === "private") return;
    await saveSettings({ chatId: ctx.chat.id });
    await ctx.reply(`✅ Эта беседа — чат поддержки @RobloxBank_PA. Режим: ${settings.mode}.\n/support_mode dry — бот только показывает, что ответил бы\n/support_mode on — отвечает сам, проблемы шлёт сюда\n/support_mode off — выключить`);
  });

  bot.command("support_mode", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const args = (ctx.message?.text ?? "").split(/\s+/).slice(1).map((a) => a.toLowerCase());
    const isMode = (a: string | undefined): a is SupportAiMode => a === "on" || a === "dry" || a === "off";
    const channel: SupportChannelKey | null =
      args[0] === "vk" ? "vk_bot" : args[0] === "wb" ? "wb_chat" : args[0] === "bot" ? "tg_bot" : null;
    const channelRu: Record<SupportChannelKey, string> = { tg_bot: "боте @RobloxBankBot", vk_bot: "ВКонтакте", wb_chat: "чатах WB" };
    if (channel && isMode(args[1])) {
      await saveSettings({ channels: { [channel]: args[1] } });
      await ctx.reply(`✅ ИИ в ${channelRu[channel]}: ${args[1]}`);
      return;
    }
    if (!channel && isMode(args[0])) {
      await saveSettings({ mode: args[0] });
      await ctx.reply(`✅ Режим ИИ-поддержки @RobloxBank_PA: ${args[0]}`);
      return;
    }
    const s = await loadSettings(true);
    await ctx.reply(
      `ИИ-поддержка, сегодня вызовов (лимит ${DAILY_CAP} на канал):\n` +
      `• @RobloxBank_PA — ${s.mode} · ${supportAiCallsToday("tg_pa")}\n` +
      `• бот @RobloxBankBot — ${s.channels.tg_bot ?? "off"} · ${supportAiCallsToday("tg_bot")}\n` +
      `• ВКонтакте — ${s.channels.vk_bot ?? "off"} · ${supportAiCallsToday("vk_bot")}\n` +
      `• чаты WB — ${s.channels.wb_chat ?? "off"} · ${supportAiCallsToday("wb_chat")}\n\n` +
      `Сменить: /support_mode on|dry|off · /support_mode bot|vk|wb on|dry|off`,
    );
  });

  // Дневной лимит ИИ в $ (13.12.2026, `ai-budget.ts`): «/ai_budget» — показать,
  // «/ai_budget 3» — поставить $3 в сутки.
  bot.command("ai_budget", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const arg = (ctx.message?.text ?? "").split(/\s+/)[1];
    const { loadAiBudget, setAiBudget } = await import("./ai-budget");
    const { mskDay, spentOnDayUsd, spentTodayUsd } = await import("./ai-usage");
    if (arg) {
      const v = Number(arg.replace(",", ".").replace("$", ""));
      if (!Number.isFinite(v) || v <= 0) {
        await ctx.reply("Напишите сумму в долларах на сутки: /ai_budget 3");
        return;
      }
      const st = await setAiBudget(v);
      await ctx.reply(`✅ Лимит ИИ: $${st.budgetUsd.toFixed(2)} в сутки (МСК).`);
      return;
    }
    const st = await loadAiBudget(true);
    const [today, yesterday] = await Promise.all([spentTodayUsd(), spentOnDayUsd(mskDay(Date.now() - 86_400_000))]);
    await ctx.reply(
      `💵 ИИ сегодня: $${today.toFixed(2)} из $${st.budgetUsd.toFixed(2)} · вчера $${yesterday.toFixed(2)}\n` +
      (st.outAt ? `⚠️ Баланс Anthropic пуст с ${st.outAt.slice(0, 10)} — проверяю раз в 20 минут.\n` : "Баланс Anthropic: в порядке.\n") +
      "Поменять лимит: /ai_budget 3",
    );
  });

  // Правила владельца для ИИ (26.11.2026): действуют сразу, без деплоя, во всех
  // каналах — блоком «ПРАВИЛА ВЛАДЕЛЬЦА» после базы знаний (`support-ai-direct`).
  bot.command("ai_rule", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const rule = (ctx.message?.text ?? "").replace(/^\/ai_rule(@\w+)?\s*/i, "").trim();
    if (rule.length < 10) {
      await ctx.reply("Напишите правило после команды, например:\n/ai_rule Если в Pending пусто — попросить скриншот профиля с ником и Transactions за месяц");
      return;
    }
    const s = await loadSettings(true);
    const rules = [...s.rules, rule.slice(0, 600)].slice(-60);
    await saveSettings({ rules });
    await ctx.reply(`✅ Правило №${rules.length} добавлено — ИИ учтёт его в течение минуты.\nВсе правила: /ai_rules`);
  });

  bot.command("ai_rules", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const s = await loadSettings(true);
    await ctx.reply(s.rules.length
      ? `Правила ИИ (${s.rules.length}):\n\n${s.rules.map((r, i) => `${i + 1}. ${r}`).join("\n\n")}\n\nУдалить: /ai_rule_del N`
      : "Своих правил пока нет. Добавить: /ai_rule текст");
  });

  bot.command("ai_rule_del", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    const n = Number((ctx.message?.text ?? "").split(/\s+/)[1]);
    const s = await loadSettings(true);
    if (!Number.isInteger(n) || n < 1 || n > s.rules.length) {
      await ctx.reply(`Укажите номер от 1 до ${s.rules.length}: /ai_rule_del N`);
      return;
    }
    const rules = s.rules.filter((_, i) => i !== n - 1);
    await saveSettings({ rules });
    await ctx.reply(`🗑 Правило №${n} удалено. Осталось: ${rules.length}.`);
  });

  bot.action(/^paai:(send|own):(\w+)$/, async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return ctx.answerCbQuery("Только для админов").catch(() => undefined);
    const [, act, id] = ctx.match;
    const who = ctx.from?.username ? `@${ctx.from.username}` : ctx.from?.first_name ?? "админ";
    const draft = drafts.get(id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const original = ((ctx.callbackQuery?.message as any)?.text ?? "") as string;
    if (act === "send" && staleDrafts.has(id)) {
      await ctx.answerCbQuery("Покупатель дописал после этой карточки — ниже карточка «➕ дописал» со свежим ответом", { show_alert: true }).catch(() => undefined);
      return;
    }
    if (act === "own") {
      ownedDrafts.add(id);
      if (ownedDrafts.size > 1000) ownedDrafts.delete(ownedDrafts.values().next().value as string);
      await ctx.answerCbQuery("Ок, бот в этом чате молчит").catch(() => undefined);
      await ctx.editMessageText(`${escapeHtml(original).slice(0, 3500)}\n\n✋ Отвечает ${escapeHtml(who)}`, { parse_mode: "HTML" }).catch(() => undefined);
      return;
    }
    if (!draft) {
      await ctx.answerCbQuery("Ответ устарел (бот перезапускался) — ответьте в чате вручную", { show_alert: true }).catch(() => undefined);
      return;
    }
    try {
      await api("sendMessage", { business_connection_id: draft.connId, chat_id: draft.chatId, text: draft.text });
      rememberTurn(draft.chatId, "assistant", draft.text);
      drafts.delete(id);
      // Черновик ушёл — передача закрыта, на следующее сообщение бот отвечает
      // сам (раньше молчал ещё до 6 часов, и покупатель с кодом ждал впустую).
      handedOff.delete(draft.chatId);
      openCards.delete(draft.chatId);
      await ctx.answerCbQuery("Отправлено").catch(() => undefined);
      await ctx.editMessageText(`✅ Ответ отправил ${escapeHtml(who)} · дальше отвечает воркер`, { parse_mode: "HTML" }).catch(() => undefined);
    } catch (error) {
      await ctx.answerCbQuery(`Не ушло: ${error instanceof Error ? error.message.slice(0, 120) : "ошибка"}`, { show_alert: true }).catch(() => undefined);
    }
  });
}
