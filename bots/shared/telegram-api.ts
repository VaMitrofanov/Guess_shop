/* ─────────────────────────────────────────────────────────────────────────────
   Вызов Bot API — один на ботов и сайт.

   Сайт и ВК-бот живут в РФ и Telegram не видят: ходят через мост TG-бота
   (`bridge.ts`, `/tg-proxy`). Мост настроен — идём через него, нет — напрямую.
   До 27.12.2026 эта развилка была написана 14 раз, и половина копий ждала
   ответа без предела.
   ───────────────────────────────────────────────────────────────────────── */

import { http } from "./http";
import { telegramRequestInit } from "./telegram-photo";

/** Ответ Telegram. Мост добавляет своё: отказ целиком — в `detail`, «чат не найден» — `delivered: false`. */
export interface TelegramReply {
  ok?: boolean;
  delivered?: boolean;
  warning?: string;
  /** Мост не достучался до Telegram: `tg_unreachable`. */
  error?: string;
  description?: string;
  result?: unknown;
  detail?: { description?: string } | null;
}

export const telegramDescription = (reply: TelegramReply): string =>
  reply.description ?? reply.detail?.description ?? reply.warning ?? reply.error ?? "";

/** Сообщение дошло. `ok` без `delivered` мало: мост отвечает `ok` и на «чат не найден». */
export const isDelivered = (reply: TelegramReply): boolean => reply.ok === true && reply.delivered !== false;

/** Нет сети или вышло время — бросает, как `fetch`; ответ не разобрать — пустой объект. */
export async function telegramCall(
  method: string,
  fields: Record<string, unknown>,
  opts: { timeoutMs?: number; token?: string } = {},
): Promise<TelegramReply> {
  const bridge = process.env.VALIDATOR_SOURCE_URL?.trim().replace(/\/+$/, "");
  const key = process.env.VALIDATOR_KEY?.trim();
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const response = bridge
    ? await http(`${bridge}/tg-proxy`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(key ? { "x-validator-key": key } : {}) },
      body: JSON.stringify({ method, ...fields }),
      timeoutMs,
    })
    : await http(`https://api.telegram.org/bot${opts.token ?? process.env.TG_TOKEN}/${method}`, { ...telegramRequestInit(fields), timeoutMs });
  return ((await response.json().catch(() => null)) ?? {}) as TelegramReply;
}

/** То же, когда важно одно: дошло или нет. Не бросает, причину отказа пишет в лог. */
export async function telegramDelivers(method: string, fields: Record<string, unknown>, opts: { timeoutMs?: number } = {}): Promise<boolean> {
  try {
    const reply = await telegramCall(method, fields, opts);
    if (isDelivered(reply)) return true;
    console.warn(`[telegram] ${method} не доставлено chat_id=${fields.chat_id}: ${telegramDescription(reply) || "ответ без причины"}`);
  } catch (error) {
    console.warn(`[telegram] ${method} не отправлено chat_id=${fields.chat_id}:`, error instanceof Error ? error.message : error);
  }
  return false;
}
