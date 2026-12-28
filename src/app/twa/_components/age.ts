/* ─────────────────────────────────────────────────────────────────────────────
   Возраст очереди — одна шкала на все экраны TWA.

   Пороги жили копиями в `OrdersScreen` и `Dashboard`, и «ждёт 6 ч» на одном
   экране было жёлтым, а на другом оранжевым. Экраны спорили о том, что срочно,
   и оба выглядели правыми.

   Шкала считает от «сколько это ждёт человека»: до двух часов — норма рабочего
   ритма, до полусуток — стоит посмотреть, до суток — уже плохо, дальше — красное.
   ───────────────────────────────────────────────────────────────────────── */

import { C } from "./theme";

export { fmtAge } from "@/lib/order-presentation";

export function ageColor(iso: string | null | undefined): string {
  if (!iso) return C.textTertiary;
  const mins = (Date.now() - new Date(iso).getTime()) / 60_000;
  if (mins < 120) return C.green;
  if (mins < 720) return C.yellow;
  if (mins < 1440) return C.orange;
  return C.red;
}
