/* ─────────────────────────────────────────────────────────────────────────────
   ИИ-поддержка в ботах TG и ВК — одна на оба (`bots/tg/tg-ai.ts` и
   `bots/vk/vk-ai.ts` дают только канал: кто пишет и куда отвечать).

   ИИ получает лишь «разговорный» текст и только там, где автомат бота сам
   ответить не смог: код WB, пасс, ключ, ник, сумму разбирают ветки бота.

   • off — ничего не делаем, работает старая логика;
   • dry — покупатель видит старую логику, админам карточка «ответил бы»;
   • on  — ответ через `AI_DEBOUNCE_MS` после последнего сообщения, один на всю
           серию; передача человеку — обычное обращение в поддержку с сутью и
           черновиком; модель не ответила — тоже человеку, с записью в журнал.

   Описание с кнопки поддержки тоже сначала читает ИИ (`intakeForAi`). Человек
   20 минут молчит — ИИ отвечает и на переданное (`handoff-sweep.ts`).
   ───────────────────────────────────────────────────────────────────────── */

import { isBotFlowInput } from "./buyer-step";
import { db } from "./db";
import { aiAnsweredHandoff, type HandoffWhy } from "./handoff";
import { escapeHtml } from "./notify";
import { CATEGORY_RU, HUMAN_ONLY_CATEGORIES } from "./pa-ai-support";
import { Bursts, TurnMemory, isConversationalText, supportChannelMode, unansweredLast, type SupportImage } from "./support-ai";
import { loadSupportCustomer } from "./support-ai-context";
import { askWorker } from "./support-ai-decide";
import { aiLogCard, aiLogRecord, recallTurns } from "./support-ai-log";
import { SUPPORT_CONTEXT_LABELS } from "./support-context-labels";
import { clipProblemText } from "./support-intake";
import { SUPPORT_METRIC_EVENT, recordSupportMetric } from "./support-metric";

/**
 * Темы кнопки поддержки, где сначала отвечает ИИ: 28.11.2026 — в ВК, с 27.12 — и
 * в Telegram. Робуксы и Pending идут своим путём со скриншотом, долгое ожидание и
 * смена ника после выкупа — сразу человеку: там нужно действие, а не ответ.
 */
const AI_FIRST_INTAKE = new Set([
  "general", "no_place", "code_not_found", "code_mine", "nick_not_found", "place_closed", "wrong_price", "no_pass_yet", "pass_format", "pass_not_found",
  "pass_private", "pass_inactive", "pass_price", "pass_deleted", "pass_changed", "rejected", "resubmit",
]);

/** Описание с кнопки поддержки → вопрос для ИИ. `null` — сразу человеку. */
export function intakeForAi(contextKey: string, text: string): string | null {
  if (!AI_FIRST_INTAKE.has(contextKey) || !clipProblemText(text)) return null;
  return contextKey === "general" ? text : `[нажал кнопку поддержки: ${SUPPORT_CONTEXT_LABELS[contextKey]}] ${text}`;
}

export interface BotAiChannel {
  channel: "tg_bot" | "vk_bot";
  /** Начало ключа журнала: `tg:<id>`, `vk:<id>`. */
  prefix: "tg" | "vk";
  via: "tg-bot" | "vk-bot";
  /** Название в карточках админам. */
  title: string;
  findUser: (id: string) => Promise<{ id: string; name: string | null } | null>;
}

export interface BotAiDeps {
  /** Имя из мессенджера — когда в базе его нет. */
  name: () => Promise<string | null>;
  /** Собеседник для карточки админам (HTML, со ссылкой). */
  who: (name: string | null) => string;
  /** Где человек в боте — одной фразой, для модели. */
  step?: string;
  reply: (text: string) => Promise<unknown>;
  /** Обычное обращение в поддержку с готовым описанием; `why` — для записи «ждёт человека». */
  escalate: (problemText: string, why: HandoffWhy) => Promise<void>;
}

type Said = { text: string; image?: SupportImage };
type Outcome = "handled" | "ignored" | "failed";

export class BotAi {
  readonly memory = new TurnMemory();
  private readonly bursts = new Bursts<Said>();
  constructor(private readonly bot: BotAiChannel) {}

  /** `true` — сообщение взял ИИ; `false` — пусть работает старая логика. */
  async take(id: string, text: string, deps: BotAiDeps, image?: SupportImage): Promise<boolean> {
    // Код WB, пасс, ключ — работа автомата бота, не ИИ (EPNCB7B, 12.12.2026).
    if (isBotFlowInput(text)) return false;
    if (!isConversationalText(text)) {
      // Короткий ответ на вопрос самого ИИ (ник, ссылка, «да») — тоже ему.
      await this.recall(id);
      if (!text.trim() || !this.memory.awaitsReply(id)) return false;
    }
    const mode = await supportChannelMode(db, this.bot.channel);
    if (mode === "off") return false;
    await this.recall(id);
    this.memory.push(id, "user", text);
    if (mode === "dry") return (await this.answer(id, [{ text, image }], deps, mode)) === "handled";
    this.bursts.add(id, { text, image }, async (said) => {
      const outcome = await this.answer(id, said, deps, "on").catch((e) => {
        console.warn(`[${this.bot.via}] ИИ упал:`, e instanceof Error ? e.message : e);
        return "failed" as const;
      });
      const question = said.map((s) => s.text).join("\n");
      if (outcome === "failed") await deps.escalate(question, { question });
    });
    return true;
  }

  /** Ответить сразу, без ожидания серии: описание проблемы из кнопки поддержки. */
  async answerNow(id: string, text: string, deps: BotAiDeps, image?: SupportImage): Promise<boolean> {
    if ((await supportChannelMode(db, this.bot.channel)) !== "on") return false;
    await this.recall(id);
    this.memory.push(id, "user", text);
    return (await this.answer(id, [{ text, image }], deps, "on")) === "handled";
  }

  /** Процесс останавливают — ответить на то, что ждёт. */
  flush(): Promise<void> {
    return this.bursts.flush();
  }

  private async recall(id: string): Promise<void> {
    if (!this.memory.has(id)) this.memory.seed(id, await recallTurns(db, this.bot.channel, `${this.bot.prefix}:${id}`));
  }

  private async answer(id: string, said: Said[], deps: BotAiDeps, mode: "on" | "dry"): Promise<Outcome> {
    const { bot } = this;
    const text = said.map((s) => s.text).join("\n");
    const user = await bot.findUser(id).catch(() => null);
    const name = user?.name ?? await deps.name().catch(() => null);
    const customer = await loadSupportCustomer(db, { userId: user?.id, name, history: true });
    const order = customer.orders[0];
    const d = await askWorker({
      channel: bot.channel, customer, text,
      notes: [deps.step ? `\nГДЕ ЧЕЛОВЕК В БОТЕ: ${deps.step}` : null],
      turns: unansweredLast(this.memory.get(id), said.map((s) => ({ role: "user" as const, text: s.text }))),
      writableCodes: mode === "on" ? customer.ownedCodes : [],
      image: said.map((s) => s.image).filter(Boolean).pop(),
    });
    const log = (entry: { action: "reply" | "escalate" | "ignore"; category: string; answer?: string | null; summary?: string | null; tone?: string | null }) =>
      void aiLogRecord(db, { channel: bot.channel, mode, peerKey: `${bot.prefix}:${id}`, orderCode: order?.wbCode ?? null, question: text, ...entry });
    if (!d || d === "out_of_money") {
      if (mode === "on") log({ action: "escalate", category: "other", summary: "ИИ не дал ответа (ошибка модели, лимит или баланс) — передано человеку" });
      return "failed";
    }

    const answer = d.reply;
    const record = () => log({
      action: d.action, category: d.category, answer: d.action === "reply" ? answer : d.draft || null, summary: d.summary || null, tone: d.tone ?? null,
    });
    const topic = CATEGORY_RU[d.category];
    const head = [
      `👤 ${deps.who(name)} · ${bot.title}`,
      order ? `📦 ${order.wbCode} · ${order.amount} R$ · ${order.status}${order.heldAt ? " · ❄️" : ""}` : "📦 заказов в базе нет",
      ...(deps.step ? [`🧭 ${escapeHtml(deps.step)}`] : []),
      "",
      `💬 «${escapeHtml(text.slice(0, 600))}»`,
    ].join("\n");

    if (mode === "dry") {
      record();
      if (d.action === "reply") {
        await aiLogCard(db, `🧪 <b>${bot.title}: ответил бы сам</b> · ${topic}\n${head}\n\n🤖 ${escapeHtml(answer)}`);
      } else if (d.action === "escalate") {
        await aiLogCard(db, `🧪 <b>${bot.title}: передал бы вам</b> · ${topic}\n${head}\n\n🧾 ${escapeHtml(d.summary || "—")}` +
          (d.draft ? `\n\n🤖 <b>Ответ:</b>\n${escapeHtml(d.draft)}` : ""));
      }
      return "ignored";
    }

    if (d.action === "reply") {
      await deps.reply(answer);
      record();
      this.memory.push(id, "assistant", answer, { ai: true });
      void aiAnsweredHandoff(db, bot.channel, id, answer).catch((e) => console.warn(`[${bot.via}] ждущий не закрыт:`, e instanceof Error ? e.message : e));
      void aiLogCard(db, `🤖 <b>${bot.title}: ответил сам</b> · ${topic}\n${head}\n\n🤖 ${escapeHtml(answer)}`, { silent: true });
      void recordSupportMetric(db as never, {
        type: SUPPORT_METRIC_EVENT.SELF_SERVED, wbCode: order?.wbCode, via: bot.via, payload: { kind: "ai", category: d.category },
      });
      return "handled";
    }
    record();
    if (d.action === "ignore") return "ignored";
    await deps.escalate([
      text,
      "",
      `🤖 ${d.summary || topic}`,
      d.draft ? `🤖 Ответ воркера: ${d.draft}` : "",
    ].filter(Boolean).join("\n"), { question: text, topic, humanOnly: HUMAN_ONLY_CATEGORIES.has(d.category), draft: d.draft || undefined });
    return "handled";
  }
}
