/* ─────────────────────────────────────────────────────────────────────────────
   Цвет раздела — один на всю админку и TWA (29.11.2026, владелец: «эти цвета
   пронести по всей ТВА и админке, чтобы они реально прилипли к каждому
   разделу (везде)»). Палитра — из мокапа новой главной (версия 3).

   Каждый раздел: `accent` — текст, число, иконка, кнопка; `soft` — фон
   квадрата-иконки и плашки; `bg`/`border` — фон и рамка полосы раздела.
   Модуль чистый: годится и сайту (inline style / CSS-переменные), и TWA.
   ───────────────────────────────────────────────────────────────────────── */

export type SectionId =
  | "rbxruby" | "codes" | "direct" | "rush" | "asks" | "rebuy" | "pinned"
  | "hidden" | "wbReturns" | "awaitingPass" | "favorites";

export interface SectionColor { accent: string; soft: string; bg: string; border: string; onAccent: string }

export const SECTION_COLORS: Record<SectionId, SectionColor> = {
  rbxruby: { accent: "#4ade80", soft: "#173b26", bg: "#0f1a14", border: "#1f3a2a", onAccent: "#0b0c0f" },
  codes: { accent: "#fdba74", soft: "#3a2810", bg: "#1c1509", border: "#4a3414", onAccent: "#1c1509" },
  direct: { accent: "#9db2ff", soft: "#14254a", bg: "#0e1424", border: "#22335a", onAccent: "#0e1424" },
  rush: { accent: "#fca5a5", soft: "#3d1418", bg: "#1d0f12", border: "#4a2329", onAccent: "#1d0f12" },
  asks: { accent: "#fde047", soft: "#33290c", bg: "#18150a", border: "#3d3412", onAccent: "#18150a" },
  rebuy: { accent: "#f0abfc", soft: "#3a1640", bg: "#1b0f1d", border: "#46254d", onAccent: "#1b0f1d" },
  pinned: { accent: "#bef264", soft: "#26330f", bg: "#141a0a", border: "#33421a", onAccent: "#141a0a" },
  hidden: { accent: "#d8b4fe", soft: "#2a1a40", bg: "#150f1f", border: "#33224d", onAccent: "#150f1f" },
  wbReturns: { accent: "#f9a8d4", soft: "#3a1631", bg: "#1a0f17", border: "#43223a", onAccent: "#1a0f17" },
  awaitingPass: { accent: "#5eead4", soft: "#123236", bg: "#0c1719", border: "#1c3a3f", onAccent: "#0c1719" },
  // ★ «Избранное» (30.11.2026) — золото вкладки «Избранное» в TWA; «Поднять» — салатовый `pinned`.
  favorites: { accent: "#ffd60a", soft: "#3a320a", bg: "#17150a", border: "#3f3712", onAccent: "#17150a" },
};

export function sectionColor(id: SectionId): SectionColor {
  return SECTION_COLORS[id];
}

/** CSS-переменные раздела (`--sec-accent` и т. д.) — для стилей сайта. */
export function sectionVars(id: SectionId): Record<string, string> {
  const c = SECTION_COLORS[id];
  return { "--sec-accent": c.accent, "--sec-soft": c.soft, "--sec-bg": c.bg, "--sec-border": c.border, "--sec-on": c.onAccent };
}
