/* ─────────────────────────────────────────────────────────────────────────────
   ⏱ Два времени ожидания — «кольцо в эстафете» (30.11.2026, владелец выбрал А1).

   Слева тихая серая капсула — сколько заказ был у покупателя; она упирается в
   кольцо — нашу часть: в центре крупно «сколько у нас», дуга — какая доля всего
   пути уже у нас, точка на кольце — момент, когда заказ стал нашим (пришёл пасс
   или ключ). Цвет — срочность по шкале `ageTone`. Пасса ещё нет — пунктир без
   срочного цвета: ход за покупателем. Внизу строки — волосок той же пропорции.

   Слов «время скидывания пасса» нет нигде (просьба владельца): части различаются
   цветом и формой. Один компонент на TWA и сайт — числа не спорят между экранами.
   Логика — `waitSplit` в `src/lib/order-presentation.ts`.
   ───────────────────────────────────────────────────────────────────────────── */

import type { CSSProperties, ReactNode } from "react";
import { fmtSpan, type Tone, type WaitSplit } from "@/lib/order-presentation";

const TONE_HEX: Partial<Record<Tone, string>> = {
  green: "#30d158",
  yellow: "#ffd60a",
  orange: "#ff9f0a",
  red: "#ff453a",
};
const CLIENT = "rgba(170,164,184,.55)";
const CLIENT_BG = "rgba(170,164,184,.14)";
const DONE = "rgba(247,245,255,.42)";

const colorOf = (split: WaitSplit): string =>
  split.state === "done" ? DONE : TONE_HEX[split.tone] ?? CLIENT;

const ring = (size: number, thick: number): CSSProperties => {
  const mask = `radial-gradient(farthest-side, transparent calc(100% - ${thick}px), #000 calc(100% - ${thick - 1}px))`;
  return { position: "absolute", inset: 0, borderRadius: "50%", WebkitMaskImage: mask, maskImage: mask };
};

/** Кольцо: «у нас» в центре (или «у покупателя» серым пунктиром, пока пасса нет). */
export function WaitRing({ split, size = 56, thick, fontSize }: { split: WaitSplit; size?: number; thick?: number; fontSize?: number }) {
  const t = thick ?? Math.max(4, Math.round(size / 10));
  const k = colorOf(split);
  const waiting = split.state === "client";
  const greyPart = 100 - split.oursShare;
  const fill = waiting
    ? `repeating-conic-gradient(${CLIENT} 0 9deg, transparent 9deg 15deg)`
    : `conic-gradient(${CLIENT} 0 ${greyPart}%, ${k} ${greyPart}% 100%)`;
  const full = waiting ? fmtSpan(split.clientMs) : split.oursMs !== null ? fmtSpan(split.oursMs) : "—";
  // В маленьком кольце «1д 3ч» упирается в обод — без пробела.
  const text = size < 60 ? full.replace(" ", "") : full;
  const dot = Math.max(9, Math.round(size / 6));
  return (
    <span
      aria-label={waiting ? `пасса нет, ${text}` : `${fmtSpan(split.clientMs)} + ${text}`}
      style={{ position: "relative", width: size, height: size, flex: "none", display: "grid", placeItems: "center", borderRadius: "50%" }}
    >
      <span aria-hidden style={{ ...ring(size, t), background: fill }} />
      {!waiting && split.oursMs !== null && (
        <span aria-hidden style={{ position: "absolute", inset: 0, transform: `rotate(${greyPart * 3.6}deg)` }}>
          <span style={{ position: "absolute", left: "50%", top: t / 2, width: dot, height: dot, borderRadius: "50%", background: k, transform: "translate(-50%,-50%)", boxShadow: "0 0 0 2px rgba(18,15,28,.9)" }} />
        </span>
      )}
      <b style={{ position: "relative", font: `${waiting ? 600 : 700} ${fontSize ?? (size >= 80 ? 24 : 14)}px/1 -apple-system, BlinkMacSystemFont, "SF Pro Display", Inter, system-ui, sans-serif`, letterSpacing: "-.02em", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", color: waiting ? CLIENT : k }}>
        {text}
      </b>
    </span>
  );
}

/** Серая капсула «сколько у покупателя» — упирается в кольцо. */
function ClientPill({ split, flush = true, fontSize = 14 }: { split: WaitSplit; flush?: boolean; fontSize?: number }) {
  const waiting = split.state === "client";
  return (
    <span style={{
      font: `600 ${fontSize}px/1 -apple-system, BlinkMacSystemFont, Inter, system-ui, sans-serif`, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap",
      color: CLIENT, padding: fontSize < 14 ? "5px 7px" : "6px 10px", border: `1px ${waiting ? "dashed" : "solid"} rgba(255,255,255,.09)`,
      borderRadius: flush ? "999px 0 0 999px" : 999, borderRight: flush ? 0 : undefined,
      background: waiting ? `repeating-linear-gradient(90deg, ${CLIENT_BG} 0 6px, transparent 6px 9px)` : CLIENT_BG,
    }}>
      {waiting ? "—" : fmtSpan(split.clientMs)}
    </span>
  );
}

/** А1: капсула + кольцо — для строк списков. `fontSize` меньше 14 — плотная таблица сайта. */
export function WaitRelay({ split, size = 56, fontSize }: { split: WaitSplit; size?: number; fontSize?: number }) {
  if (split.state === "none") return null;
  return (
    <span style={{ display: "inline-flex", alignItems: "center", flex: "none", opacity: split.state === "done" ? 0.7 : 1 }}>
      {split.state !== "client" && <ClientPill split={split} fontSize={fontSize} />}
      <WaitRing split={split} size={size} fontSize={fontSize} />
    </span>
  );
}

/** Волосок внизу строки: та же пропорция. Родитель — position: relative. */
export function WaitHair({ split }: { split: WaitSplit }) {
  if (split.state === "none") return null;
  const waiting = split.state === "client";
  const k = colorOf(split);
  return (
    <span aria-hidden style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 3, display: "flex", pointerEvents: "none" }}>
      <i style={{ display: "block", height: "100%", width: waiting ? "100%" : `${100 - split.oursShare}%`, background: waiting ? `repeating-linear-gradient(90deg, ${CLIENT} 0 6px, transparent 6px 10px)` : CLIENT }} />
      {!waiting && <i style={{ display: "block", height: "100%", width: `${split.oursShare}%`, background: k }} />}
    </span>
  );
}

const MSK_MOMENT = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
const moment = (iso: string | null) => (iso ? MSK_MOMENT.format(new Date(iso)).replace(" в ", ", ").replace(/\.(,|$)/, "$1") : "—");

/** Карточка заказа: большое кольцо, капсула и два момента — полый кружок и залитый. */
export function WaitCard({ split, children }: { split: WaitSplit; children?: ReactNode }) {
  if (split.state === "none") return null;
  const waiting = split.state === "client";
  const k = colorOf(split);
  const dotBase: CSSProperties = { width: 10, height: 10, borderRadius: "50%", display: "inline-block", flex: "none" };
  return (
    <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0,1fr)", gap: "6px 16px", alignItems: "center" }}>
      <WaitRing split={split} size={88} thick={8} />
      <div style={{ display: "grid", gap: 8, minWidth: 0, justifyItems: "start" }}>
        {children}
        {!waiting && <ClientPill split={split} flush={false} />}
        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "5px 8px", alignItems: "center", font: "500 14px/1.2 -apple-system, BlinkMacSystemFont, Inter, system-ui, sans-serif", color: "rgba(247,245,255,.72)", fontVariantNumeric: "tabular-nums" }}>
          <i aria-hidden style={{ ...dotBase, border: `2px solid ${CLIENT}` }} />
          <span>{moment(split.createdAt)}</span>
          <i aria-hidden style={{ ...dotBase, ...(waiting ? { border: "2px dashed rgba(247,245,255,.38)" } : { background: k }) }} />
          <span style={waiting ? { color: "rgba(247,245,255,.38)" } : undefined}>{waiting ? "—" : moment(split.readyAt)}</span>
        </div>
      </div>
    </div>
  );
}
