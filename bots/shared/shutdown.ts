/* ─────────────────────────────────────────────────────────────────────────────
   🛑 Остановка бота: перестать брать новое, закончить начатое, выйти.

   До 27.12.2026 по сигналу бот сохранял шаги и гасил опрос, а процесс жил дальше:
   его держали таймеры и соединения с базой. Docker ждал 30 секунд и убивал его
   посреди чего угодно, и всё это время новый TG-бот стартовать не мог. Теперь
   `finish` доводит начатое, и процесс выходит сам.

   Запускать бота нужно через `node --import tsx`, а не командой `tsx`: та стоит
   между Docker и ботом и на сигнал отвечает по-своему.
   ───────────────────────────────────────────────────────────────────────── */

/** Docker убивает контейнер через 30 секунд — выходим раньше сами. */
export const SHUTDOWN_DEADLINE_MS = 25_000;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} с`;

/** Дождаться дела, но не дольше `limitMs`. Не бросает: одно сорвалось — остальные идут. */
export async function settle(what: string, work: Promise<unknown>, limitMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), limitMs); });
  try {
    if (await Promise.race([work, late]) !== "late") return true;
    console.warn(`[stop] ${what}: не успели за ${seconds(limitMs)}`);
  } catch (error) {
    console.warn(`[stop] ${what}:`, error instanceof Error ? error.message : error);
  } finally {
    clearTimeout(timer);
  }
  return false;
}

/**
 * Подписаться на остановку. `finish` зовётся один раз, сколько бы сигналов ни
 * пришло; не уложился в срок — выходим как есть. Возвращает ту же остановку для
 * вызова из кода (`stop("зависла задача", 1)`).
 */
export function onShutdown(tag: string, finish: () => Promise<void>, deadlineMs = SHUTDOWN_DEADLINE_MS): (why: string, code?: number) => void {
  let started = false;
  const stop = (why: string, code = 0) => {
    if (started) return;
    started = true;
    const at = Date.now();
    console.log(`[${tag}] останавливаемся: ${why}`);
    const hard = setTimeout(() => {
      console.error(`[${tag}] не закончили за ${seconds(deadlineMs)} — выходим`);
      process.exit(1);
    }, deadlineMs);
    void finish()
      .catch((error) => console.error(`[${tag}] остановка сорвалась:`, error))
      .finally(() => {
        clearTimeout(hard);
        console.log(`[${tag}] остановились за ${seconds(Date.now() - at)}`);
        process.exit(code);
      });
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  return stop;
}
