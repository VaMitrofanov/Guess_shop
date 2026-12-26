/**
 * Уведы сторожа очереди оплат. Наблюдателей два и они независимы — ВК-бот
 * (`payment-worker-watchdog.ts`) и сайт (`src/lib/worker-watchdog.ts`), — а
 * слова одни: до 26.12.2026 каждый писал своими («PAYMENT OUTBOX ЗАСТРЯЛ»).
 */

import type { AdminNotice } from "./notify-format";

const system = (notice: Omit<AdminNotice, "zone">): AdminNotice => ({ zone: "СИСТЕМА", ...notice });

export const paymentWorkerNotice = {
  missing: () => system({
    marker: "urgent",
    title: "очередь оплат не запущена",
    lines: ["TG-бот ещё ни разу не отметился: об оплатах можем не узнать ни мы, ни клиенты"],
    next: "проверить контейнер TG-бота",
  }),
  stale: (minutes: number) => system({
    marker: "urgent",
    title: `очередь оплат стоит ${minutes} мин.`,
    lines: ["TG-бот не отвечает. Платежи сохраняются, а уведомления о них ждут его"],
    next: "проверить контейнер TG-бота",
  }),
  recovered: () => system({ marker: "done", title: "очередь оплат снова работает" }),
  backlog: (count: number) => system({
    marker: "urgent",
    title: `уведомления об оплатах застряли: ${count}`,
    lines: ["Ждут отправки больше 10 минут"],
    next: "проверить свежие оплаты руками: клиент мог не получить подтверждение",
  }),
  backlogCleared: () => system({ marker: "done", title: "уведомления об оплатах разобраны" }),
};
