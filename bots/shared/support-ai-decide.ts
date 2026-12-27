/* ─────────────────────────────────────────────────────────────────────────────
   Одно решение ИИ-поддержки на все каналы: @RobloxBank_PA, бот TG, бот ВК и
   чат заказа WB.

   Раньше каждый канал сам спрашивал модель и сам проверял ответ — и правки
   расходились: переспрос на молчание был только в PA, код заказа чата WB
   считался выдуманным, скриншот терялся. Теперь канал собирает вопрос и
   доставляет ответ, а между ними — `askWorker`: сумма со скриншота → модель →
   переспрос, если она промолчала на вопрос, → проверки (`guardDecision`) →
   «отвечает сам» (`workerDecides`) → остановленный проверкой ответ модель один
   раз переписывает (27.12.2026: до этого он молча уходил человеку, а в боте
   клиент просто ждал).
   ───────────────────────────────────────────────────────────────────────── */

import { maskPastedKey } from "./key-extract";
import {
  IGNORE_RETRY_HINT, boughtRecently, guardDecision, ignoreNeedsSecondLook, plain, refundGoesToWb, workerDecides, type PaAiDecision, type SupportChannel,
} from "./pa-ai-support";
import { decideSupport, type SupportImage, type SupportTurn } from "./support-ai";
import type { SupportCustomer } from "./support-ai-context";
import { screenshotFact } from "./support-ai-facts";

export interface WorkerQuestion {
  channel: Exclude<SupportChannel, "wb_review">;
  customer: SupportCustomer;
  /** Сверх данных покупателя: шаг в боте, подсказки чата WB, разговор с ботом. */
  notes?: Array<string | null | undefined>;
  /** Переписка; последней — реплика покупателя. */
  turns: SupportTurn[];
  /** Всё, на что ещё не ответили, — одним текстом. */
  text: string;
  /** Заказы, которые ИИ в этом ответе может изменить сам. */
  writableCodes?: string[];
  image?: SupportImage;
  /** Разговор ведёт человек: ответ модели — только черновик для него. */
  humanLeads?: boolean;
  /** Код заказа, в чате которого идёт разговор: называть его можно. */
  orderCode?: string | null;
}

export interface WorkerDeps {
  decide?: typeof decideSupport;
  readScreenshot?: typeof screenshotFact;
}

/** Решение с проверками, текст готов к отправке. `null` — модель не ответила, `out_of_money` — пуст баланс. */
export async function askWorker(q: WorkerQuestion, deps: WorkerDeps = {}): Promise<PaAiDecision | "out_of_money" | null> {
  const { orders, codeOrders } = q.customer;
  const onScreen = q.image ? await (deps.readScreenshot ?? screenshotFact)(q.image.data, orders[0]?.amount, orders[0]?.robloxUsername) : null;
  const context = [q.customer.context, ...(q.notes ?? []), onScreen].filter(Boolean).join("\n");
  // Ключ Roblox — тысяча знаков шума: модели достаточно знать, что он здесь был.
  const turns = q.turns.map((t) => ({ role: t.role, text: maskPastedKey(t.text) }));
  const ask = (hint: string | null, writableCodes: string[]) => (deps.decide ?? decideSupport)({
    channel: q.channel, turns, writableCodes, context: hint ? `${context}\n\n${hint}` : context, ...(q.image ? { image: q.image } : {}),
  });

  const first = await ask(null, q.writableCodes ?? []);
  if (!first || first === "out_of_money") return first;
  let answer = first;
  if (first.action === "ignore" && !q.humanLeads && ignoreNeedsSecondLook(q.text)) {
    // Без права записи: первый проход мог уже что-то изменить.
    const again = await ask(IGNORE_RETRY_HINT, []);
    if (again && again !== "out_of_money") answer = again;
  }

  const opts = {
    completedOnly: boughtRecently(orders),
    greeted: turns.some((t) => t.role === "assistant"),
    refundViaWb: refundGoesToWb(orders, codeOrders),
    noKey: q.customer.noKey,
    known: [context, q.orderCode, ...turns.map((t) => t.text)].filter(Boolean).join("\n"),
    lastBotReply: turns.filter((t) => t.role === "assistant").at(-1)?.text,
  };
  const check = (d: PaAiDecision) => {
    const checked = guardDecision(d, q.text, q.channel, opts);
    return q.humanLeads ? checked : workerDecides(checked, q.text, q.channel, opts);
  };
  const { retry, ...checkedOnce } = check(answer);
  let decision: PaAiDecision = checkedOnce;
  if (retry && !q.humanLeads) {
    const again = await ask(retry, []);
    const second = again && again !== "out_of_money" ? check(again) : null;
    if (second?.action === "reply") decision = { ...second, summary: `${second.summary} (переписан: первый остановила проверка)`.trim() };
  }
  return { ...decision, reply: plain(decision.reply), draft: plain(decision.draft), tone: first.tone };
}
