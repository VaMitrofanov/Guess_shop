/**
 * Куда движок пассов (`gamepass-autocreate.ts`) пишет, чем кончился ключ. Движок
 * общий с сайтом и про базу ботов не знает — запись подключает каждый процесс
 * при старте. Третий одинаковый отказ подряд — увед «ключ не выходит».
 */
import { recordKeyOutcome, setKeyOutcomeSink, type KeyOutcomeVia } from "./key-outcomes";
import { watchKeyRefusals } from "./key-refusal-notice";

export function recordKeyOutcomesIn(db: unknown, via: KeyOutcomeVia): void {
  setKeyOutcomeSink((entry) => {
    void recordKeyOutcome(db as never, { via, ...entry }).then(() => watchKeyRefusals(db as never, { via, ...entry }));
  });
}
