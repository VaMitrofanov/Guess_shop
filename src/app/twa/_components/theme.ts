/* ─────────────────────────────────────────────────────────────────────────────
   theme.ts — single source of truth for the Telegram admin app (TWA).

   Liquid Glass / Ultraviolet: deep graphite-violet canvas, translucent layers,
   restrained blur and iOS system accents. The card values intentionally use
   alpha so the static ambient background can show through without adding a
   backdrop-filter to every repeated order card (important on older iPhones).
   ───────────────────────────────────────────────────────────────────────── */

export const C = {
  /* Surfaces */
  bg:         "#101119",
  bgElevated: "#212232",
  card:       "#1b1c29",
  cardTop:    "rgba(255,255,255,0.065)",
  elevated:   "rgba(255,255,255,0.10)",
  hairline:   "rgba(255,255,255,0.09)",
  border:     "rgba(255,255,255,0.12)",

  /* Text */
  textPrimary:   "#f7f6ff",
  textSecondary: "#aaaac2",
  textTertiary:  "#9696b2",
  muted:         "#575161",

  /* Accents — iOS system palette */
  accent: "#b6a0ff",
  green:  "#57dcad",
  red:    "#ff8595",
  yellow: "#ffd60a",
  orange: "#ffba67",
  blue:   "#83c6ff",
  /* ❄️ Заморозка заказа. iOS systemCyan — единственный незанятый оттенок:
     зелёный уже WB и «К выкупу», синий — прямой, оранжевый — Авито, красный —
     ошибка, жёлтая звезда — избранное. Заморозка обязана читаться с одного
     взгляда, поэтому делит цвет ни с чем. */
  ice:    "#64d2ff",
  /* 🔁 Перевыкуп («выкуплен, но не дошёл»). iOS systemPink: оранжевый занят Авито. */
  pink:   "#ff375f",
  /** 📣 «Торопят» — iOS systemPurple: оранжевый занят Авито, голубой — заморозкой. */
  purple: "#bf5af2",
  /** 🧺 Корзина WB — бирюзовый: свободный цвет, не путается со статусами. */
  teal:   "#40c8b0",
} as const;

export const RADIUS = { sm: 11, md: 14, lg: 17, xl: 22, pill: 999 } as const;

export const SHADOW = {
  card: "inset 0 0 0 1px #303140",
  pop:  "0 18px 50px rgba(3,0,12,0.42)",
} as const;


export const tabular = { fontVariantNumeric: "tabular-nums" as const };

export const MONO       = "ui-monospace, SFMono-Regular, Menlo, monospace";

/* tint(hex, 0.11) → "#bf5af21c" — translucent wash behind a colored pill.
   Accepts #rrggbb; alpha is 0..1. Mirrors the `${color}1c` idiom previously
   scattered inline, but readable and reusable. */
export function tint(hex: string, alpha: number): string {
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `${hex}${a}`;
}
