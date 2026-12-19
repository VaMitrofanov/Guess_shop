/* ─────────────────────────────────────────────────────────────────────────────
   ✏️ Окно смены ника (29.11.2026, JDDR6UB).

   Кнопка «⚠️ Ошибся с ником? Изменить заказ» показывается у заказа в очереди
   (PENDING), а любой ввод после неё проходит защиту от «отставшего» состояния
   (`sweepStale*OrderState`): заказ не ждёт пасс → «всё уже принято, ничего
   присылать не нужно». Кнопка не работала НИКОГДА — покупатель прислал новый
   ник, бот его выбросил, заказ выкупили на чужой аккаунт.

   Теперь нажатие открывает окно на 30 минут на этот заказ: пока оно открыто,
   защита пропускает ввод для заказа в PENDING, и дальше работает обычный путь
   ника/пасса (он умеет заменять пасс у заказа в очереди — маркер 🔁).
   Выкуп уже идёт (IN_PROGRESS) — окно не открывается: робуксы не вернуть.
   ───────────────────────────────────────────────────────────────────────── */

export const CHANGE_NICK_WINDOW_MS = 30 * 60_000;

/** Можно ли сейчас менять ник у заказа в этом статусе (по кнопке покупателя). */
export function nickChangeAllowedFor(status: string): boolean {
  return status === "AWAITING_GAMEPASS" || status === "REJECTED" || status === "PENDING" || status === "ERROR";
}

/** Покупателю, когда менять уже поздно. */
export function nickChangeTooLateText(status: string): string {
  return status === "COMPLETED"
    ? "Этот заказ уже выкуплен — робуксы отправлены на аккаунт, чей геймпасс был в заказе, и поменять ник уже нельзя. Если тут ошибка — напишите в поддержку, разберёмся."
    : "Этот заказ уже выкупается прямо сейчас — поменять ник не успеем. Если тут ошибка — напишите в поддержку, менеджер проверит.";
}

export function createChangeNickWindow(now: () => number = Date.now) {
  const open = new Map<string, { wbCode: string; until: number }>();
  return {
    open(userId: string | number, wbCode: string): void {
      open.set(String(userId), { wbCode: wbCode.toUpperCase(), until: now() + CHANGE_NICK_WINDOW_MS });
    },
    /** Окно открыто на этот заказ и заказ в нём ещё можно менять. */
    allows(userId: string | number, wbCode: string, status: string): boolean {
      const w = open.get(String(userId));
      if (!w || w.until < now()) return false;
      return w.wbCode === wbCode.toUpperCase() && nickChangeAllowedFor(status);
    },
    close(userId: string | number): void {
      open.delete(String(userId));
    },
  };
}
