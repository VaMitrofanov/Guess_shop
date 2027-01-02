/* ─────────────────────────────────────────────────────────────────────────────
   🎧 Сообщения ВК слушает одна копия бота.

   Выкатка ВК-бота идёт внахлёст: новый контейнер поднялся, а старый ещё около
   минуты работает. ВК отдаёт события каждому, кто слушает, поэтому клиент в эту
   минуту мог получить два ответа. А событие, пришедшее, пока не слушал никто
   (падение, перезапуск), терялось: новая копия начинала «с этого момента».

   Право слушать — строка `WbSyncCursor(vk-longpoll)`: замок на 20 секунд, который
   копия продлевает каждые 5, и номер последнего полученного события (`cursor`).
   Старая по сигналу замолкает, доделывает начатое и отдаёт строку; новая ждёт её
   и продолжает с того же события. Старая упала — замок истечёт сам.

   Новая копия замок не отбирает, сколько бы ни ждала: старая жива и отвечает, а
   если выкатка сорвётся, Coolify уберёт как раз новую.
   ───────────────────────────────────────────────────────────────────────── */

import { randomUUID } from "node:crypto";
import type { VK } from "vk-io";

export const POLLING_STREAM = "vk-longpoll";
const LEASE_MS = 20_000;
const RENEW_MS = 5_000;
/**
 * Дольше ВК не слушал никто — начинаем с новых: старое уже разобрали люди. Сам ВК
 * хранит от 100 до 300 последних событий; на номер старше или «из будущего»
 * отвечает `failed: 1` с текущим, и vk-io продолжает с него (проверено 27.12.2026).
 */
const RESUME_MAX_AGE_MS = 60 * 60_000;

type LeaseRow = { cursor: string | null; lastSuccessAt: Date | null };
export type LeaseDb = {
  wbSyncCursor: {
    createMany(args: { data: { stream: string }[]; skipDuplicates: true }): Promise<unknown>;
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
    findUnique(args: { where: { stream: string }; select: { cursor: true; lastSuccessAt: true } }): Promise<LeaseRow | null>;
  };
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class PollingLease {
  private readonly id = randomUUID();
  private renewing: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly db: LeaseDb, private readonly now: () => number = Date.now) {}

  /** Дождаться права слушать. Возвращает номер события, с которого продолжать; `null` — с новых. */
  async take(signal?: AbortSignal): Promise<number | null> {
    let created = false;
    for (let tries = 0; !signal?.aborted; tries++) {
      try {
        if (!created) {
          await this.db.wbSyncCursor.createMany({ data: [{ stream: POLLING_STREAM }], skipDuplicates: true });
          created = true;
        }
        const now = new Date(this.now());
        const { count } = await this.db.wbSyncCursor.updateMany({
          where: { stream: POLLING_STREAM, OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }, { leaseId: this.id }] },
          data: { leaseId: this.id, leaseUntil: new Date(now.getTime() + LEASE_MS), lastAttemptAt: now },
        });
        if (count === 1) return await this.lastEvent();
        if (tries % 60 === 0) console.log("[VK] сообщения слушает другая копия бота — ждём, когда она закончит");
      } catch (error) {
        if (tries % 30 === 0) console.warn("[VK] право слушать ВК не получено, пробуем дальше:", errorText(error));
      }
      await pause(1_000);
    }
    return null;
  }

  private async lastEvent(): Promise<number | null> {
    const row = await this.db.wbSyncCursor.findUnique({ where: { stream: POLLING_STREAM }, select: { cursor: true, lastSuccessAt: true } });
    const ts = Number(row?.cursor);
    if (!ts || !row?.lastSuccessAt) return null;
    return this.now() - row.lastSuccessAt.getTime() < RESUME_MAX_AGE_MS ? ts : null;
  }

  /** Продлевать, пока слушаем. Строку забрала другая копия — `onLost`: замолчать сразу. */
  hold(lastTs: () => number, onLost: () => void): void {
    this.renewing = setInterval(() => {
      const now = new Date(this.now());
      this.db.wbSyncCursor.updateMany({
        where: { stream: POLLING_STREAM, leaseId: this.id },
        data: { leaseUntil: new Date(now.getTime() + LEASE_MS), lastSuccessAt: now, ...cursorOf(lastTs()) },
      }).then(
        ({ count }) => { if (count === 0 && this.renewing) { this.stopRenewing(); onLost(); } },
        // База не ответила — чужих тоже не пустит: слушаем дальше.
        (error) => console.warn("[VK] право слушать не продлено:", errorText(error)),
      );
    }, RENEW_MS);
  }

  /** Отдать право следующей копии вместе с номером последнего события. */
  async release(ts: number): Promise<void> {
    this.stopRenewing();
    await this.db.wbSyncCursor.updateMany({
      where: { stream: POLLING_STREAM, leaseId: this.id },
      data: { leaseId: null, leaseUntil: null, lastSuccessAt: new Date(this.now()), ...cursorOf(ts) },
    });
  }

  private stopRenewing(): void {
    if (this.renewing) clearInterval(this.renewing);
    this.renewing = null;
  }
}

const cursorOf = (ts: number) => (ts > 0 ? { cursor: String(ts) } : {});

/** Часть vk-io, до которой нет официального доступа: номер события и приёмник. */
interface PollingTransport { ts: number; subscribe(handler: (update: unknown) => void): void }
const transportOf = (vk: VK) => (vk.updates as unknown as { pollingTransport: PollingTransport }).pollingTransport;

/** Слушать ВК с события `ts` (`null` — с новых). */
export async function listen(vk: VK, ts: number | null): Promise<void> {
  if (ts) transportOf(vk).ts = ts;
  await vk.updates.startPolling();
}

export const lastEventOf = (vk: VK): number => Number(transportOf(vk).ts) || 0;

/**
 * Перестать слушать. Возвращает номер последнего события, отданного обработчикам.
 * Начатый запрос к ВК ещё до 25 секунд висит и может вернуть новые события — их
 * уже не берём: получит следующая копия.
 */
export function stopListening(vk: VK): number {
  const ts = lastEventOf(vk);
  transportOf(vk).subscribe(() => undefined);
  void vk.updates.stop();
  return ts;
}

/** Обработчики, которые ещё идут: vk-io запускает их и не ждёт. */
export class InFlight {
  private readonly runs = new Set<Promise<unknown>>();

  /** Middleware для `vk.updates.use`. */
  readonly track = (_ctx: unknown, next: () => Promise<unknown>): Promise<unknown> => {
    const run = next();
    this.runs.add(run);
    const forget = () => this.runs.delete(run);
    run.then(forget, forget);
    return run;
  };

  async done(): Promise<void> {
    await Promise.allSettled([...this.runs]);
  }
}
