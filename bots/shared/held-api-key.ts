/* ─────────────────────────────────────────────────────────────────────────────
   Ключ, который ждёт ссылку на игру.

   Когда по нику игры не видны (инвентарь закрыт или игры ещё нет), ключ
   покупателя годный — не хватает только адреса игры. Ключ ждёт здесь, пока
   покупатель пришлёт ссылку следующим сообщением.

   С 27.11.2026 (владелец) срока у ключа в памяти нет: он живёт до привязки
   пасса, `drop` или рестарта бота. Рестарт не теряет ключ насовсем — годный
   ключ ещё и отложен в базу (`parked-key.ts`), и воркер применит его сам.
   ───────────────────────────────────────────────────────────────────────── */

export interface HeldApiKeyStore {
  hold(userId: string | number, key: string): void;
  get(userId: string | number): string | null;
  drop(userId: string | number): void;
}

export function createHeldApiKeyStore(): HeldApiKeyStore {
  const held = new Map<string, string>();
  return {
    hold(userId, key) {
      held.set(String(userId), key);
    },
    get(userId) {
      return held.get(String(userId)) ?? null;
    },
    drop(userId) {
      held.delete(String(userId));
    },
  };
}

/**
 * Ключ с другого аккаунта ждёт ответа «робуксы на владельца ключа?»
 * (11.12.2026). Только память и 15 минут: ключ не лежит дольше, чем человек
 * думает над одной кнопкой.
 */
export interface KeyOwnerSwitch { key: string; owner: string }

export function createKeyOwnerSwitchStore(ttlMs = 15 * 60 * 1000) {
  const held = new Map<string, KeyOwnerSwitch & { at: number }>();
  return {
    hold(userId: string | number, value: KeyOwnerSwitch): void {
      held.set(String(userId), { ...value, at: Date.now() });
    },
    /** Забирает и стирает: кнопка срабатывает один раз. */
    take(userId: string | number): KeyOwnerSwitch | null {
      const hit = held.get(String(userId));
      held.delete(String(userId));
      if (!hit || Date.now() - hit.at > ttlMs) return null;
      return { key: hit.key, owner: hit.owner };
    },
    drop(userId: string | number): void {
      held.delete(String(userId));
    },
  };
}

export type KeyOwnerSwitchStore = ReturnType<typeof createKeyOwnerSwitchStore>;
