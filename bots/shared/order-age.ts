const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function plural(value: number, forms: [string, string, string]): string {
  const mod100 = value % 100;
  const mod10 = value % 10;
  if (mod100 >= 11 && mod100 <= 14) return forms[2];
  if (mod10 === 1) return forms[0];
  if (mod10 >= 2 && mod10 <= 4) return forms[1];
  return forms[2];
}

/** Compact operator-facing age of an order, measured from its original creation.
 * Сайт берёт её отсюда же (`src/lib/order-age.ts` — реэкспорт). */
export function formatOrderAge(createdAt: Date | string, now: Date | number = Date.now()): string {
  const createdMs = new Date(createdAt).getTime();
  const nowMs = now instanceof Date ? now.getTime() : now;
  const diff = Number.isFinite(createdMs) ? Math.max(0, nowMs - createdMs) : 0;
  const minutes = Math.floor(diff / MINUTE_MS);

  if (minutes < 60) return `🟢 ${minutes} мин`;

  const hours = Math.floor(diff / HOUR_MS);
  const remainingMinutes = minutes % 60;
  if (hours < 24) return `🟢 ${hours} ч${remainingMinutes ? ` ${remainingMinutes} мин` : ""}`;

  const days = Math.floor(diff / DAY_MS);
  const remainingHours = hours % 24;
  const age = `${days} ${plural(days, ["день", "дня", "дней"])}${remainingHours ? ` ${remainingHours} ч` : ""}`;
  if (days >= 14) return `🔴 ${age} · старше 2 недель`;
  if (days >= 7) return `🔴 ${age} · недельный`;
  if (days >= 3) return `🟠 ${age}`;
  return `🟡 ${age}`;
}

/** Метка давнего заказа к живому времени уведа (`liveTime`): 🟠 от 3 дней, 🔴 от недели, свежим — ничего. */
export function orderAgeMark(createdAt: Date | string, now: Date | number = Date.now()): "" | "🟠 " | "🔴 " {
  const days = (new Date(now).getTime() - new Date(createdAt).getTime()) / DAY_MS;
  return days >= 7 ? "🔴 " : days >= 3 ? "🟠 " : "";
}

/**
 * Этап заказа в очереди (PENDING) по времени — одна строка для TG и ВК
 * (волна 2, 15.12.2026; были `pendingStage` и `vkPendingStage`).
 *
 * Статус видимо движется, пока заказ просто стоит в очереди, но не обещает
 * лишнего: только «в очереди / проверяем / готовим». Что менеджер взял заказ,
 * говорит настоящий IN_PROGRESS — его ставят руками.
 */
export function pendingStage(createdAt: Date | string, now: number = Date.now()): { label: string; note: string } {
  const mins = (now - new Date(createdAt).getTime()) / MINUTE_MS;
  if (mins < 3) return { label: "🆕 Заказ создан", note: "Только что приняли — ставим в очередь на выкуп." };
  if (mins < 12) return { label: "🔍 Проверяем геймпасс", note: "Сверяем геймпасс и цену перед выкупом." };
  if (mins < 30) return { label: "📋 Поставлен в очередь", note: "Заказ в очереди — скоро возьмём в работу." };
  if (mins < 90) return { label: "💼 Готовим к выкупу", note: "Менеджер вот-вот возьмёт ваш геймпасс в работу." };
  if (mins < 360) return { label: "⏳ В очереди на выкуп", note: "Сейчас у Roblox задержки, поэтому очередь движется медленнее обычного. Заказ на месте — уведомим сразу, как выкупим 🙏" };
  return { label: "⏳ В очереди на выкуп", note: "Заказ в очереди и никуда не пропадёт — из-за задержек Roblox выкуп сейчас может занять до нескольких суток. Уведомим сразу, как выкупим 🙏" };
}
