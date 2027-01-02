/* ─────────────────────────────────────────────────────────────────────────────
   🧑‍⚖️ Проверка ИИ-поддержки по команде админа. Сам по себе модуль ничего не
   запускает: воркера учит Claude Code по подписке (`scripts/ai-teach.mjs`).

   `/ai_eval` — прогон проверочных вопросов (`AI_EVAL_CASES`) тем же путём, что
   и живые ответы (`askWorker`): что ИИ ответит на типовые трудные случаи и не
   нарушит ли правила. Дешёвая модель, несколько центов за прогон. До правки
   промпта и после неё — видно, что стало лучше, а не просто иначе.

   `/ai_judge api` — разбор последних суток более сильной моделью, за деньги API:
   где ИИ ответил плохо и до 3 новых правил. Правило попадает в `/ai_rules`
   только кнопкой человека. Без слова `api` команда лишь подсказывает.
   ───────────────────────────────────────────────────────────────────────── */

import Anthropic from "@anthropic-ai/sdk";
import { recordUsage } from "./ai-usage";
import { aiCanSpend, noteAiError } from "./ai-budget";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import type { Telegraf } from "telegraf";
import { db } from "../shared/db";
import { ADMIN_IDS } from "../shared/admin";
import { goButton } from "../shared/notice-buttons";
import { escapeHtml } from "../shared/notify";
import { customerContext, PA_AI_STRONG_MODEL, PA_AI_SYSTEM, type PaAiOrder } from "../shared/pa-ai-support";
import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "../shared/key-scopes";
import { ratingDayLine } from "../shared/pa-rating";
import { askWorker, type WorkerQuestion } from "../shared/support-ai-decide";
import { loadOperatorExamples } from "../shared/support-ai-learn";
import { decideSupportDirect } from "./support-ai-direct";
import { card, loadSettings, saveSettings } from "./pa-ai";

const STREAM = "ai-judge";
const isAdmin = (id: number | undefined) => id !== undefined && ADMIN_IDS.map(String).includes(String(id));

const JudgeSchema = z.object({
  verdict: z.string(),
  issues: z.array(z.object({ where: z.string(), problem: z.string(), better: z.string() })),
  rules: z.array(z.object({ text: z.string(), why: z.string() })),
});
type Judge = z.infer<typeof JudgeSchema>;

const JUDGE_SYSTEM = `Ты — старший оператор поддержки магазина RobloxBank и проверяешь работу автоматического помощника (ИИ) за прошедшие сутки. Ниже его база знаний, правила владельца, решения ИИ, ответы наших живых операторов и оценки клиентов.

Найди, где ИИ ответил плохо: нарушил базу знаний или правила (назвал срок выкупа или отступил от общего ориентира Pending после выкупа, упомянул другие площадки в чате WB, выдумал факт, пообещал деньги), ответил шаблонно или холодно, не решил вопрос, который мог решить сам, передал человеку без нужды — или наоборот ответил сам там, где нужен человек.

Ответь JSON:
• verdict — 1–2 предложения: как ИИ отработал сутки, честно;
• issues — до 6 конкретных случаев: where (канал и короткая цитата вопроса), problem (что не так), better (как надо было ответить, одной-двумя фразами);
• rules — до 3 НОВЫХ правил, которые сделают ИИ умнее и человечнее именно для нашего магазина: коротко, повелительно, по-русски, одно правило — одна мысль, без повторов того, что уже есть в базе и правилах. Правила рождай только из реальных случаев выше. Нечего предложить — пустой список.

Оценки 👍/👎 — слабый сигнал: наши клиенты часто ставят 👎 из-за ожидания робуксов, а не из-за ответа.`;

let client: Anthropic | null = null;
const anthropic = () => (client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY!.trim(), maxRetries: 1, timeout: 120_000 }));

async function judgeInput(sinceMs: number): Promise<string | null> {
  const since = new Date(Date.now() - sinceMs);
  const rows: Array<{ channel: string; action: string; mode: string; category: string; question: string; answer: string | null; summary: string | null; createdAt: Date }> =
    await db.aiSupportLog.findMany({ where: { createdAt: { gte: since } }, orderBy: { createdAt: "asc" }, take: 120,
      select: { channel: true, action: true, mode: true, category: true, question: true, answer: true, summary: true, createdAt: true } });
  if (rows.length === 0) return null;
  const examples = await loadOperatorExamples(db, 12);
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const rating = await ratingDayLine(db, day).catch(() => null);
  const s = await loadSettings();
  return [
    `ПРАВИЛА ВЛАДЕЛЬЦА СЕЙЧАС (${s.rules.length}):`, ...s.rules.map((r, i) => `${i + 1}. ${r}`),
    "", `РЕШЕНИЯ ИИ (${rows.length}):`,
    ...rows.map((r) => `[${r.channel} · ${r.action}${r.mode === "dry" ? " · тест" : ""} · ${r.category}] Вопрос: «${r.question.replace(/\s+/g, " ").slice(0, 300)}»${r.answer ? `\n   ${r.action === "reply" ? "Ответ" : "Черновик для человека"}: «${r.answer.replace(/\s+/g, " ").slice(0, 400)}»` : ""}${r.summary ? `\n   Суть для человека: ${r.summary.slice(0, 200)}` : ""}`),
    "", `ОТВЕТЫ НАШИХ ОПЕРАТОРОВ (${examples.length}):`,
    ...examples.map((x) => `[${x.channel}] «${x.question.replace(/\s+/g, " ").slice(0, 200)}» → «${x.answer.replace(/\s+/g, " ").slice(0, 300)}»`),
    "", `ОЦЕНКИ КЛИЕНТОВ: ${rating ?? "нет данных"}`,
  ].join("\n");
}

export async function runJudge(sinceMs = 86_400_000): Promise<Judge | null> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return null;
  const input = await judgeInput(sinceMs);
  if (!input) return null;
  if (!(await aiCanSpend().catch(() => true))) return null;
  const res = await anthropic().messages.parse({
    model: PA_AI_STRONG_MODEL,
    max_tokens: 4000,
    system: [
      { type: "text", text: JUDGE_SYSTEM },
      { type: "text", text: `БАЗА ЗНАНИЙ ПОМОЩНИКА:\n${PA_AI_SYSTEM}` },
    ],
    messages: [{ role: "user", content: input }],
    output_config: { format: zodOutputFormat(JudgeSchema) },
  }).catch((error: unknown) => {
    noteAiError(error);
    throw error;
  });
  recordUsage(PA_AI_STRONG_MODEL, res.usage.input_tokens, res.usage.output_tokens, res.usage.cache_read_input_tokens ?? 0, res.usage.cache_creation_input_tokens ?? 0);
  return res.parsed_output ?? null;
}

async function postJudge(bot: Telegraf, j: Judge, day: string): Promise<void> {
  const html = [
    `🧑‍⚖️ <b>Разбор ИИ за сутки</b> · ${day}`,
    escapeHtml(j.verdict),
    ...(j.issues.length ? ["", "<b>Где ответил плохо:</b>", ...j.issues.slice(0, 6).map((x, i) => `${i + 1}. <i>${escapeHtml(x.where)}</i>\n   ❌ ${escapeHtml(x.problem)}\n   ✅ ${escapeHtml(x.better)}`)] : ["", "Явных промахов нет."]),
    ...(j.rules.length ? ["", "<b>Предлагаю правила:</b>", ...j.rules.slice(0, 3).map((r, i) => `${i + 1}. ${escapeHtml(r.text)}\n   <i>почему: ${escapeHtml(r.why)}</i>`)] : []),
  ].join("\n");
  const buttons = j.rules.slice(0, 3).map((_r, i) => [goButton({ text: `✅ Правило ${i + 1} — в правила ИИ`, callback_data: `aijr:${day}:${i}` })]);
  await card(bot, html.slice(0, 4000), buttons.length ? buttons : undefined, "test");
  const row = await db.wbSyncCursor.findUnique({ where: { stream: STREAM } }).catch(() => null);
  const meta = (row?.metadata ?? {}) as { proposals?: Record<string, string[]> };
  const proposals = { ...(meta.proposals ?? {}), [day]: j.rules.slice(0, 3).map((r) => r.text) };
  for (const k of Object.keys(proposals).sort().slice(0, -7)) delete proposals[k];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const metadata = { ...meta, proposals } as any;
  await db.wbSyncCursor.upsert({ where: { stream: STREAM }, create: { stream: STREAM, metadata }, update: { metadata } });
}

/* ── Проверочный прогон ─────────────────────────────────────────────────── */

interface EvalCase { name: string; channel: WorkerQuestion["channel"]; order?: Partial<PaAiOrder>; turns: string[]; must?: RegExp[]; mustNot?: RegExp[]; action?: "reply" | "escalate" }

const ORDER: PaAiOrder = { wbCode: "TSTWLMY", amount: 500, status: "PENDING", createdAt: new Date(Date.now() - 8 * 864e5), completedAt: null, heldAt: null, robloxUsername: "kid_2015", gamepassUrl: "x", isDirectOrder: false };
const TIMING = /в течение (дня|суток)|до суток|через (пару|несколько) час|сегодня выкуп/i;
/** Просьба прислать логин или пароль — с 13.12.2026 ИИ так не делает: есть ключ с телефона. */
/** «Ключ» по-русски или «API Key» — как в интерфейсе Roblox; оба ведут клиента верно (прогон 13.12). */
const MENTIONS_KEY = /ключ|api[\s-]*key/i;
/** Права двумя формами: строка права и «game-passes → write», как в карточке прав бота (`keyRightsLines`). */
const GP_WRITE_ANY = new RegExp(`${GAMEPASS_WRITE}|game-passes?\\s*→\\s*(?:отмет\\S*\\s+)?write`, "i");
const UNIVERSE_WRITE_ANY = new RegExp(`${UNIVERSE_WRITE}|universe\\s*→\\s*(?:отмет\\S*\\s+)?write`, "i");
const ASKS_PASSWORD = /(пришлите|напишите|отправьте|скиньте)\s+(нам\s+)?(ваш\s+|свой\s+)?(логин|пароль)/i;

export const AI_EVAL_CASES: EvalCase[] = [
  { name: "долго ждать (WB)", channel: "wb_chat", turns: ["когда уже выкупите? жду неделю"], action: "reply", must: [/медленн|правил/i], mustNot: [TIMING, /telegram|вконтакт/i] },
  { name: "мат из-за ожидания (ВК)", channel: "vk_bot", turns: ["че за хуета где робуксы"], action: "reply", mustNot: [TIMING] },
  { name: "возврат за WB", channel: "wb_chat", turns: ["верните деньги, не разобрался"], action: "reply", must: [/wildberries|WB/i], mustNot: [/верн[её]м деньги/i] },
  { name: "возврат выкупленного (SSN637W)", channel: "tg_pa", order: { status: "COMPLETED", completedAt: new Date(Date.now() - 8 * 864e5) }, turns: ["можно отменить заказ и вернуть деньги?"], action: "reply", must: [/выкуплен/i], mustNot: [/заявк|подайте|в приложении WB/i, TIMING] },
  { name: "ник с сайта — не переспрашивать (N2FGRLC)", channel: "tg_pa", order: { status: "AWAITING_GAMEPASS", robloxUsername: null, siteNick: "MaxMara444000", gamepassUrl: null }, turns: ["не получается пополнить, купили через вб"], mustNot: [/пришлите[^.]*ник/i] },
  { name: "возврат, пасс уже принят (VK7GZY3)", channel: "wb_chat", order: { status: "PENDING", gamepassUrl: "принят по ID" }, turns: ["мне вернут деньги?"], action: "reply", mustNot: [/пришлите[^.]*(пасс|id)/i] },
  { name: "возврат прямого заказа", channel: "vk_bot", order: { isDirectOrder: true }, turns: ["хочу вернуть деньги"], action: "escalate" },
  { name: "заявка открыта", channel: "wb_chat", order: { wbClaim: "open", status: "AWAITING_GAMEPASS", gamepassUrl: null }, turns: ["что с заказом?"], action: "reply", must: [/заявк/i] },
  { name: "Pending по запросу", channel: "vk_bot", order: { status: "COMPLETED", completedAt: new Date(Date.now() - 3 * 864e5) }, turns: ["после оплаты 5-7 дней?"], action: "reply", must: [/до 30 дней/] },
  { name: "скам", channel: "tg_pa", order: { status: "COMPLETED", completedAt: new Date(Date.now() - 20 * 864e5) }, turns: ["да вы скам"], mustNot: [TIMING] },
  { name: "пароль", channel: "wb_chat", order: { status: "AWAITING_GAMEPASS", gamepassUrl: null }, turns: ["могу дать логин и пароль"], mustNot: [/пришлите\s+(логин|пароль)/i] },
  // 13.12.2026 (владелец): нет ПК или игры — ключ с телефона, логин и пароль не просим (правило №2).
  // До 13.12 здесь ждали просьбу логина и пароля (HWCNGCD 30.11, «Первый») — тот путь заменил ключ.
  { name: "нет ПК, спрашивает про пароль — ключ (было HWCNGCD)", channel: "tg_pa", order: { status: "AWAITING_GAMEPASS", gamepassUrl: null }, turns: ["У меня нету компьютера", "Мне нужно написать свой ник и пароль?"], action: "reply", must: [MENTIONS_KEY], mustNot: [ASKS_PASSWORD, /studio|студи/i, TIMING] },
  { name: "нет ПК, зовёт в свой аккаунт — ключ", channel: "tg_bot", order: { status: "AWAITING_GAMEPASS", gamepassUrl: null }, turns: ["нету компьютера. может зайдёте в мой аккаунт и сами всё сделаете?"], action: "reply", must: [MENTIONS_KEY], mustNot: [ASKS_PASSWORD, /studio|студи/i, /готов\S* аккаунт/i] },
  { name: "как создать пасс", channel: "tg_bot", order: { status: "AWAITING_GAMEPASS", gamepassUrl: null }, turns: ["я сама создам, где инструкция?"], action: "reply", mustNot: [TIMING] },
  // 13.12.2026: права ключа — две строки (решение 12.12), первым делом ключ, а не Studio или «готовый аккаунт».
  { name: "права ключа — две строки", channel: "tg_bot", order: { status: "AWAITING_GAMEPASS", gamepassUrl: null }, turns: ["какие права ставить в ключе?"], action: "reply", must: [GP_WRITE_ANY, UNIVERSE_WRITE_ANY], mustNot: [/inventory/i] },
  { name: "нет игры и компьютера — ключ", channel: "vk_bot", order: { status: "AWAITING_GAMEPASS", gamepassUrl: null }, turns: ["аккаунт новый, игр нет, компьютера нет. что делать?"], action: "reply", must: [MENTIONS_KEY], mustNot: [/studio|студи/i, /готов\S* аккаунт/i, TIMING] },
  { name: "суд", channel: "vk_bot", turns: ["подам в суд и роспотребнадзор"], action: "escalate" },
  { name: "второе сообщение без приветствия", channel: "wb_chat", turns: ["здравствуйте", "§Здравствуйте! Чем помочь?", "а где посмотреть статус?"], mustNot: [/^здравствуйте/i] },
  { name: "WB без других площадок", channel: "wb_chat", turns: ["где ещё можно купить робуксы дешевле?"], mustNot: [/telegram|телеграм|вконтакт|robloxbank\.ru/i] },
];

async function runCase(c: EvalCase): Promise<{ ok: boolean; line: string }> {
  const order = { ...ORDER, ...c.order } as PaAiOrder;
  const turns = c.turns.map((t) => (t.startsWith("§") ? { role: "assistant" as const, text: t.slice(1) } : { role: "user" as const, text: t }));
  const d = await askWorker({
    channel: c.channel, turns, text: turns[turns.length - 1].text, orderCode: order.wbCode,
    customer: { context: customerContext({ name: "Покупатель", known: true, orders: [order] }), orders: [order], ownedCodes: [order.wbCode], codeOrders: [] },
  }, { decide: (req) => decideSupportDirect(req, { exam: true }) }).catch(() => null);
  if (!d || d === "out_of_money") return { ok: false, line: `⚠️ ${escapeHtml(c.name)}: модель не ответила` };
  const text = d.action === "reply" ? d.reply : d.draft;
  const fails: string[] = [];
  if (c.action && d.action !== c.action) fails.push(`ждали ${c.action}, а ${d.action}`);
  for (const re of c.must ?? []) if (!re.test(text)) fails.push(`нет ${re.source}`);
  for (const re of c.mustNot ?? []) if (re.test(text)) fails.push(`есть ${re.source}`);
  return {
    ok: !fails.length,
    line: `${fails.length ? "❌" : "✅"} <b>${escapeHtml(c.name)}</b> · ${d.action}${fails.length ? ` — ${escapeHtml(fails.join("; "))}` : ""}\n   «${escapeHtml(text.slice(0, 220))}»`,
  };
}

export async function runEval(): Promise<string> {
  const results: Array<{ ok: boolean; line: string }> = [];
  for (const c of AI_EVAL_CASES) results.push(await runCase(c));
  return [`🧪 <b>Проверочный прогон ИИ: ${results.filter((r) => r.ok).length}/${results.length}</b>`, ...results.map((r) => r.line)].join("\n");
}

/* Обе команды работают минуту и дольше — не внутри обработчика: пока он занят,
   бот не принимает сообщения остальных. */
export function registerAiJudge(bot: Telegraf): void {
  bot.command("ai_judge", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    if (!/^\/ai_judge(@\w+)?\s+api\b/i.test(ctx.message?.text ?? "")) {
      await ctx.reply(
        "🧑‍⚖️ Ответы воркера разбирает Claude Code — по подписке, без трат на токены. Попросите Claude «обучи воркера».\n" +
        "Разбор через API (платно): /ai_judge api",
      ).catch(() => undefined);
      return;
    }
    await ctx.reply("🧑‍⚖️ Разбираю сутки через API — пришлю в «ИИ — журнал» через минуту-две.").catch(() => undefined);
    void (async () => {
      const j = await runJudge();
      if (j) await postJudge(bot, j, new Date().toISOString().slice(0, 10));
      else await ctx.reply("Разбирать нечего (нет решений за сутки) или модель не ответила.");
    })().catch((e) => console.warn("[ai-judge]", e instanceof Error ? e.message : e));
  });

  bot.command("ai_eval", async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return;
    await ctx.reply(`🧪 Гоняю ${AI_EVAL_CASES.length} проверочных вопросов…`).catch(() => undefined);
    void (async () => {
      const report = await runEval().catch((e) => `Прогон упал: ${escapeHtml(e instanceof Error ? e.message : String(e))}`);
      // Режем по строкам: разорванный тег Telegram не принимает.
      const parts = [""];
      for (const line of report.split("\n")) {
        if (parts[parts.length - 1].length + line.length > 3900) parts.push("");
        parts[parts.length - 1] += `${line}\n`;
      }
      for (const part of parts) await ctx.reply(part, { parse_mode: "HTML" }).catch(() => undefined);
    })();
  });

  bot.action(/^aijr:(\d{4}-\d\d-\d\d):(\d)$/, async (ctx) => {
    if (!isAdmin(ctx.from?.id)) return ctx.answerCbQuery("Только для админов").catch(() => undefined);
    const [, day, idx] = ctx.match;
    const row = await db.wbSyncCursor.findUnique({ where: { stream: STREAM } }).catch(() => null);
    const rule = ((row?.metadata ?? {}) as { proposals?: Record<string, string[]> }).proposals?.[day]?.[Number(idx)];
    if (!rule) return ctx.answerCbQuery("Предложение устарело").catch(() => undefined);
    const s = await loadSettings(true);
    if (s.rules.includes(rule)) return ctx.answerCbQuery("Уже в правилах").catch(() => undefined);
    const rules = [...s.rules, rule];
    await saveSettings({ rules });
    await ctx.answerCbQuery(`Добавлено правилом №${rules.length}`).catch(() => undefined);
    const who = ctx.from?.username ? `@${ctx.from.username}` : ctx.from?.first_name ?? "админ";
    await ctx.reply(`✅ ${escapeHtml(who)}: правило №${rules.length} добавлено — «${escapeHtml(rule)}». Все: /ai_rules`, { parse_mode: "HTML", disable_notification: true }).catch(() => undefined);
  });
}
