/* ─────────────────────────────────────────────────────────────────────────────
   Ключ живой проверки пасса (gp-live-check) в экранах админки.

   12.12.2026 (заказ на 1000): проверка запоминалась по НОМЕРУ ЗАКАЗА. Админ сменил
   пасс (429 R$ → 1429 R$), а карточка до перезапуска TWA показывала цену
   старого: «⚠ цена пасса 429 R$ ≠ 1 429 R$» — «ничего не поменялось». Теперь
   ключ — заказ вместе с его пассом(ами): сменился пасс, снята разбивка или
   куплена часть — проверка спрашивается заново, старый ответ не подставляется.
   ───────────────────────────────────────────────────────────────────────── */

export interface GpLiveKeyed {
  id: string;
  amount?: number;
  gamepassUrl?: string | null;
  /** Строки «Первым делом» несут пассы списком. */
  gamepassIds?: readonly string[] | null;
  splitGamepasses?: ReadonlyArray<{ gamepassId: string; amount?: number; purchasedAt?: unknown }> | null;
}

export function gpLiveKey(order: GpLiveKeyed): string {
  const split = (order.splitGamepasses ?? [])
    .map((part) => `${part.gamepassId}:${part.amount ?? ""}${part.purchasedAt ? "+" : ""}`)
    .join(",");
  return `${order.id}|${order.amount ?? ""}|${order.gamepassUrl ?? ""}|${split}|${(order.gamepassIds ?? []).join(",")}`;
}
