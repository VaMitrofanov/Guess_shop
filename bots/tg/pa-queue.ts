/* ─────────────────────────────────────────────────────────────────────────────
   Чаты @RobloxBank_PA — каждый своей очередью, вне обработчика бота.

   Telegraf берёт следующие обновления, только когда разобрал текущую пачку:
   раньше, пока ИИ думал над ответом в поддержке, @RobloxBankBot не отвечал
   никому. Теперь обработчик ставит работу в очередь чата и сразу свободен.
   Внутри чата порядок строгий: сообщение, пришедшее, пока ИИ отвечает, ждёт.
   Разные чаты друг друга не держат.
   ───────────────────────────────────────────────────────────────────────── */

/** Зависший запрос не должен запереть чат навсегда. */
const STUCK_MS = 5 * 60_000;

const tails = new Map<number, Promise<void>>();

/** Выполнить после всего, что уже идёт в этом чате. Ошибка — в журнал, очередь идёт дальше. */
export function inChatOrder(chatId: number, work: () => Promise<unknown>): Promise<void> {
  const run = (tails.get(chatId) ?? Promise.resolve())
    .then(() => withinLimit(work))
    .catch((error) => console.warn(`[pa-business] чат ${chatId}: ${error instanceof Error ? error.message : error}`));
  tails.set(chatId, run);
  void run.then(() => { if (tails.get(chatId) === run) tails.delete(chatId); });
  return run;
}

/** Дождаться всех очередей: перед остановкой бота. */
export async function chatsIdle(): Promise<void> {
  await Promise.all([...tails.values()]);
}

async function withinLimit(work: () => Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("обработка зависла — берём следующее сообщение")), STUCK_MS);
  });
  try {
    await Promise.race([work(), stuck]);
  } finally {
    clearTimeout(timer);
  }
}
