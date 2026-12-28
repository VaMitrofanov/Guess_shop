/* ─────────────────────────────────────────────────────────────────────────────
   🚨 Площадка молчит — сказать людям мимо неё (27.12.2026).

   27.12.2026 сервер в Амстердаме, где база и бот Telegram, два часа был без сети,
   и никто не написал: задачи без базы не идут, а тревоги из Москвы шли через мост
   в том же Амстердаме. Теперь площадки сторожат друг друга:

   • молчит база — ВК-бот из Москвы пишет руководителям сообщества (`bots/vk/outage-vk.ts`);
   • молчит сайт — процесс задач в Амстердаме пишет в беседу админов (`bots/tg/site-watch.ts`).

   База здесь не нужна: всё, что помним, — в памяти процесса.
   ───────────────────────────────────────────────────────────────────────── */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Когда говорим, считая от последнего ответа. Первый порог длиннее выкатки: сайт на ней пропадает на секунды. */
const SAY_AFTER = [3 * MINUTE, HOUR, 3 * HOUR, 8 * HOUR, 24 * HOUR];

export interface Outage {
  /** `false` — площадка снова отвечает; `silentMs` — сколько молчала. */
  down: boolean;
  silentMs: number;
}

export class OutageAlarm {
  private told = 0;
  private silentMs = 0;
  private busy = false;

  /** `say` возвращает `true`, если сообщение дошло хоть кому-то: не дошло — повторим на следующем шаге. */
  constructor(private readonly say: (outage: Outage) => Promise<boolean>) {}

  /** Сколько площадка молчит на эту минуту; отвечает — ноль или чуть больше. */
  async tick(silentMs: number): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (silentMs < SAY_AFTER[0]) {
        if (this.told && await this.say({ down: false, silentMs: this.silentMs })) this.told = 0;
        return;
      }
      this.silentMs = silentMs;
      const due = SAY_AFTER.filter((ms) => silentMs >= ms).length;
      if (due > this.told && await this.say({ down: true, silentMs })) this.told = due;
    } catch (error) {
      console.warn("[outage] тревога не ушла:", error instanceof Error ? error.message : error);
    } finally {
      this.busy = false;
    }
  }
}
