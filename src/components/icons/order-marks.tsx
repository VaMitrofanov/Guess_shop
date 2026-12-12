import type { SVGProps } from "react";

/* ─────────────────────────────────────────────────────────────────────────────
   Значки заказа — одни на сайт и TWA (30.11.2026, владелец: «единый дизайн
   интерфейса в ТВА и админке»).

   • RaiseIcon — «Поднять»: стрелка к планке, заказ уходит первым (`priorityAt`).
     Заменил ⚡ «Вперёд очереди» и звезду в «Автовыкупе».
   • FavoriteIcon — «Избранное» (`isFavorite`): звезда, залита, когда отмечено.

   Цвет — `currentColor`: красит кнопка. В тексте (тосты, подписи групп) у
   «Поднять» знак `RAISE_MARK`, у избранного — `FAVORITE_MARK`.
   ───────────────────────────────────────────────────────────────────────── */

export const RAISE_MARK = "↑";
export const FAVORITE_MARK = "★";

type MarkProps = Omit<SVGProps<SVGSVGElement>, "ref"> & { size?: number | string; on?: boolean };

/** ↑ «Поднять» — выкупать первым. `on` — поднят (линии толще). */
export function RaiseIcon({ size = 18, on = false, ...rest }: MarkProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={on ? 2.8 : 2.2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      <path d="M5 4h14" />
      <path d="M12 20V9" />
      <path d="M7 13.5L12 8.5l5 5" />
    </svg>
  );
}

/** ★ «Избранное». `on` — в избранном (залита). */
export function FavoriteIcon({ size = 18, on = false, ...rest }: MarkProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2"
      strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      <path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" />
    </svg>
  );
}
