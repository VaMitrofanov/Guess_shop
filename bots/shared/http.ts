/* ─────────────────────────────────────────────────────────────────────────────
   🌐 Запрос к внешнему сервису: Telegram, ВК, WB, Roblox, банк, таблицы.

   До 27.12.2026 каждый модуль звал `fetch` сам: 43 вызова из 136 ждали ответа без
   предела, и один зависший сервис держал клиента или фоновую задачу. Теперь
   правила одни:

   • на запрос — `timeoutMs`, обычно 10 секунд, вместе с повторами и чтением
     ответа; `signal` вызывающего тоже действует;
   • повторяем только безопасное: чтение (GET), вызов с пометкой `retry` или
     запрос, который точно не ушёл — соединения не было;
   • сколько ждали и чем кончилось, считает `service-stats.ts`.

   Telegram зовём через `telegram-api.ts`, ВК — через `vk-api.ts`. Голый `fetch`
   в серверном коде не пускает линтер (`eslint.config.mjs`).
   ───────────────────────────────────────────────────────────────────────── */

import { countCall, serviceOf } from "./service-stats";

export interface HttpInit extends RequestInit {
  timeoutMs?: number;
  /** `true` — вызов можно слать дважды без вреда; `false` — не повторять совсем. */
  retry?: boolean;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const PAUSES_MS = [300, 1_000];
/** Сервис или прокси перед ним временно не отвечает. */
const TEMPORARY = new Set([502, 503, 504]);
/** Соединения не было: сервис запроса не видел. */
const NEVER_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

const neverSent = (error: unknown) => NEVER_SENT.has((error as { cause?: { code?: string } } | null)?.cause?.code ?? "");

export async function http(url: string | URL, init: HttpInit = {}): Promise<Response> {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, retry, signal, ...request } = init;
  const startedAt = Date.now();
  const deadline = AbortSignal.timeout(timeoutMs);
  const limit = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const repeatable = retry ?? /^(GET|HEAD)$/i.test(request.method ?? "GET");
  const done = (ok: boolean) => countCall(serviceOf(url), Date.now() - startedAt, ok);

  for (let attempt = 0; ; attempt++) {
    const pause = PAUSES_MS[attempt];
    const hasTime = pause !== undefined && Date.now() - startedAt + pause < timeoutMs;
    try {
      const response = await fetch(url, { ...request, signal: limit });
      if (!TEMPORARY.has(response.status) || !repeatable || !hasTime) {
        done(response.status < 500 && response.status !== 429);
        return response;
      }
      void response.body?.cancel().catch(() => undefined);
    } catch (error) {
      const again = repeatable || (retry !== false && neverSent(error));
      if (limit.aborted || !again || !hasTime) {
        // Прервал сам вызывающий — сервис тут ни при чём.
        if (!signal?.aborted) done(false);
        throw error;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}
