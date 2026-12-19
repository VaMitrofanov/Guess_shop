/* ─────────────────────────────────────────────────────────────────────────────
   ⏱ Кольцо = время. Один знак на TWA и сайт (30.11 «кольцо в эстафете»,
   01.12.2026 — «кольца везде», мокап утверждён владельцем).

   Цифра в центре — главное время, дуга — сколько его прошло, цвет — срочность
   (шкала `ageTone`: до 2 ч зелёный, до 12 ч жёлтый, до суток оранжевый).

   • Эстафета (`WaitRing`/`WaitRelay`) — заказ у нас: серая дуга — сколько был у
     покупателя, цветная — сколько уже у нас, точка — когда пришёл пасс.
   • Ступени — ход за покупателем: пять долек Код · Ник · Пасс · Выкуп · Робуксы
     (светлые — пройдены, фиолетовая — где он сейчас, красная — пасс не тот).
     Без шагов — серый пунктир. Срочного цвета нет: мяч у покупателя.
   • Готово — выкуплен: сплошное зелёное кольцо с галочкой, чтобы выкупленный
     находился глазом сразу (владелец, 01.12.2026).
   • Сутки (`SpanRing`) — ждёт нас без передачи мяча; дуга замыкается за 24 ч.
   • Отсчёт (`CountdownRing`/`TimerRing`) — сколько осталось до срока; вышло —
     красное замкнутое кольцо с минусом. Служебные таймеры — голубые.

   Слов «время скидывания пасса» нет нигде (просьба владельца). Логика —
   `waitSplit`/`spanView`/`countdownView` в `src/lib/order-presentation.ts`.
   ───────────────────────────────────────────────────────────────────────────── */

import type { CSSProperties, ReactNode } from "react";
import {
  countdownView, fmtLeft, fmtSpan, spanView, waitSplit,
  type CountdownView, type RingSpec, type Tone, type WaitSplit,
} from "@/lib/order-presentation";

const TONE_HEX: Partial<Record<Tone, string>> = {
  green: "#30d158",
  yellow: "#ffd60a",
  orange: "#ff9f0a",
  red: "#ff453a",
  blue: "#9db2ff",
};
/** Служебный таймер (проход RBXRUBY, «Отменить»): не про срочность. */
export const SERVICE_HEX = "#9db2ff";
const CLIENT = "rgba(170,164,184,.55)";
const CLIENT_BG = "rgba(170,164,184,.14)";
const TRACK = "rgba(255,255,255,.09)";
const DONE = "#30d158";
const STEP_HEX = { done: "rgba(247,245,255,.55)", current: "#a78bfa", bad: "#ff453a", todo: "rgba(255,255,255,.1)" } as const;
export type StepState = keyof typeof STEP_HEX;
/** Точка строки «У клиента сейчас» — цвета своей дольки (14.12.2026, карточка с
 * кольцами). «Ещё не дошёл» чуть ярче дольки: точка маленькая, иначе не видна. */
export const STEP_DOT: Record<StepState, string> = { ...STEP_HEX, todo: "rgba(255,255,255,.24)" };

const SANS = `-apple-system, BlinkMacSystemFont, "SF Pro Display", Inter, system-ui, sans-serif`;
const hexOf = (tone: Tone): string => TONE_HEX[tone] ?? CLIENT;
const colorOf = (split: WaitSplit): string =>
  split.state === "done" ? DONE : split.state === "client" ? CLIENT : hexOf(split.tone);

const mask = (thick: number): CSSProperties => {
  const m = `radial-gradient(farthest-side, transparent calc(100% - ${thick}px), #000 calc(100% - ${thick - 1}px))`;
  return { position: "absolute", inset: 0, borderRadius: "50%", WebkitMaskImage: m, maskImage: m };
};

/** Пять долек по часовой с просветами по 6°. `palette` — цвета для светлой темы сайта. */
function stepsFill(steps: readonly StepState[], palette?: Partial<Record<StepState, string>>): string {
  const n = steps.length || 1;
  const seg = 360 / n;
  const stops = steps.map((s, i) => {
    const a = i * seg;
    const c = palette?.[s] ?? STEP_HEX[s];
    return `transparent ${a}deg ${a + 3}deg, ${c} ${a + 3}deg ${a + seg - 3}deg, transparent ${a + seg - 3}deg ${a + seg}deg`;
  });
  return `conic-gradient(${stops.join(", ")})`;
}

/** Каркас кольца: обод из `fill`, точка на угле `dotTurn` (доля оборота), текст в центре. */
function Ring({ size, thick, fill, text, color, weight = 700, fontSize, dotTurn, badge, label }: {
  size: number; thick?: number; fill: string; text: ReactNode; color: string; weight?: number;
  fontSize?: number; dotTurn?: number | null; badge?: boolean; label: string;
}) {
  const t = thick ?? Math.max(4, Math.round(size / 10));
  const dot = Math.max(8, Math.round(size / 6));
  const fs = fontSize ?? (size >= 80 ? 22 : size >= 52 ? 14 : 12);
  return (
    <span role="img" aria-label={label}
      style={{ position: "relative", width: size, height: size, flex: "none", display: "grid", placeItems: "center", borderRadius: "50%" }}>
      <span aria-hidden style={{ ...mask(t), background: fill }} />
      {dotTurn != null && (
        <span aria-hidden style={{ position: "absolute", inset: 0, transform: `rotate(${dotTurn * 360}deg)` }}>
          <span style={{ position: "absolute", left: "50%", top: t / 2, width: dot, height: dot, borderRadius: "50%", background: color, transform: "translate(-50%,-50%)", boxShadow: "0 0 0 2px rgba(18,15,28,.9)" }} />
        </span>
      )}
      {badge && (
        <span aria-hidden style={{
          position: "absolute", right: -1, top: -1, width: Math.max(16, Math.round(size / 3.6)), height: Math.max(16, Math.round(size / 3.6)),
          borderRadius: "50%", background: DONE, color: "#062611", display: "grid", placeItems: "center",
          font: `800 ${Math.max(10, Math.round(size / 6.5))}px/1 ${SANS}`, boxShadow: "0 0 0 2px rgba(18,15,28,.9)",
        }}>✓</span>
      )}
      <b aria-hidden style={{ position: "relative", font: `${weight} ${fs}px/1 ${SANS}`, letterSpacing: "-.02em", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", color }}>
        {text}
      </b>
    </span>
  );
}

/** Кольцо одного шага пути (14.12.2026, досье сайта — пять колец вместо полосы):
 * цвет — состояние дольки (пройден светлый, сейчас фиолетовый, беда красная, не
 * дошёл тусклый), в центре — сколько шаг занял или идёт. */
export function StepRing({ state, text, size = 44, fontSize, label }: {
  state: StepState; text: string; size?: number; fontSize?: number; label: string;
}) {
  const color = state === "todo" ? "#8e8e97" : state === "done" ? "#f7f5ff" : STEP_HEX[state];
  return <Ring size={size} fill={STEP_HEX[state]} color={color} weight={650} fontSize={fontSize} text={tight(text, size)} label={label} />;
}

/** «Робуксы у клиента» (14.12.2026): дни с выкупа. Серый пунктир — мяч у Roblox,
 * срочности нет; зелёное с ✓ — клиент подтвердил баланс; красное — «ни в Pending,
 * ни на балансе». Логика — `robuxView` в `src/lib/buyout-summary.ts`. */
export function RobuxRing({ kind, text, size = 64, fontSize }: {
  kind: "pending" | "got" | "none"; text: string; size?: number; fontSize?: number;
}) {
  const red = TONE_HEX.red as string;
  const fill = kind === "got" ? DONE : kind === "none" ? red : `repeating-conic-gradient(${CLIENT} 0 9deg, transparent 9deg 15deg)`;
  const color = kind === "got" ? DONE : kind === "none" ? red : "#b4aec2";
  const label = kind === "got" ? "робуксы на балансе" : kind === "none" ? `клиент не видит робуксы, ${text} с выкупа` : `в Pending ${text}`;
  return <Ring size={size} fill={fill} color={color} weight={kind === "pending" ? 600 : 700} fontSize={fontSize ?? (kind === "got" ? Math.round(size / 2.6) : undefined)} text={text} label={label} />;
}

/** «1д 3ч» в маленьком кольце упирается в обод — без пробела. */
const tight = (text: string, size: number) => (size < 60 ? text.replace(" ", "") : text);

/** Эстафета / ступени / готово — по состоянию заказа. */
export function WaitRing({ split, size = 56, thick, fontSize, steps }: {
  split: WaitSplit; size?: number; thick?: number; fontSize?: number;
  /** Шаги пути покупателя — пока ждём его, кольцо из долек вместо пунктира. */
  steps?: readonly StepState[] | null;
}) {
  if (split.state === "done") {
    const text = split.oursMs !== null ? tight(fmtSpan(split.oursMs), size) : "✓";
    return (
      <Ring size={size} thick={thick} fill={DONE} color={DONE} fontSize={split.oursMs === null ? Math.round(size / 2.6) : fontSize}
        text={text} badge={split.oursMs !== null} label={split.oursMs !== null ? `выкуплен, у нас ${text}` : "выкуплен"} />
    );
  }
  if (split.state === "client") {
    const fill = steps?.length ? stepsFill(steps) : `repeating-conic-gradient(${CLIENT} 0 9deg, transparent 9deg 15deg)`;
    const text = tight(fmtSpan(split.clientMs), size);
    return <Ring size={size} thick={thick} fill={fill} color="#b4aec2" weight={600} fontSize={fontSize} text={text} label={`ждём покупателя, ${text}`} />;
  }
  const k = colorOf(split);
  const grey = 100 - split.oursShare;
  const minutes = Math.floor((split.oursMs ?? 0)/60000);
  const text = split.oursMs === null ? "—" : size >= 42 && minutes >= 60 && minutes < 600
    ? Math.floor(minutes/60)+":"+String(minutes%60).padStart(2,"0") : tight(fmtSpan(split.oursMs), size);
  return (
    <Ring size={size} thick={thick} fill={`conic-gradient(${CLIENT} 0 ${grey}%, ${k} ${grey}% 100%)`} color={k} fontSize={fontSize}
      text={text} dotTurn={split.oursMs !== null ? grey / 100 : null} label={`${fmtSpan(split.clientMs)} у покупателя, ${text} у нас`} />
  );
}

/** Кольцо пути клиента без времени: пять долек Код · Аккаунт · Пасс · Выкуп ·
 * Робуксы и подпись в центре (13.12.2026, страница кода на сайте — тот же знак,
 * что в TWA). `palette` переопределяет цвета долек под тему страницы. */
export function StepsRing({ steps, text, size = 64, label, palette, color = "currentColor", fontSize }: {
  steps: readonly StepState[]; text: ReactNode; size?: number; label: string;
  palette?: Partial<Record<StepState, string>>; color?: string; fontSize?: number;
}) {
  return <Ring size={size} fill={stepsFill(steps, palette)} color={color} fontSize={fontSize} text={text} label={label} />;
}

/** Серая капсула «сколько у покупателя» — упирается в кольцо. */
function ClientPill({ ms, flush = true, fontSize = 14, dashed = false }: { ms: number; flush?: boolean; fontSize?: number; dashed?: boolean }) {
  return (
    <span style={{
      font: `600 ${fontSize}px/1 ${SANS}`, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap",
      color: CLIENT, padding: flush ? (fontSize < 14 ? "5px 7px" : "6px 10px") : fontSize < 14 ? "3px 7px" : "3px 8px",
      border: flush ? `1px ${dashed ? "dashed" : "solid"} rgba(255,255,255,.09)` : 0,
      borderRadius: flush ? "999px 0 0 999px" : 999, borderRight: flush ? 0 : undefined,
      background: CLIENT_BG,
    }}>
      {fmtSpan(ms)}
    </span>
  );
}

/** Капсула + кольцо — для строк списков. `fontSize` меньше 14 — плотная таблица сайта. */
export function WaitRelay({ split, size = 56, fontSize, steps }: { split: WaitSplit; size?: number; fontSize?: number; steps?: readonly StepState[] | null }) {
  if (split.state === "none") return null;
  const pill = split.state === "ours" || (split.state === "done" && split.readyAt !== null);
  return (
    <span style={{ display: "inline-flex", alignItems: "center", flex: "none" }}>
      {pill && <ClientPill ms={split.clientMs} fontSize={fontSize} />}
      <WaitRing split={split} size={size} fontSize={fontSize} steps={steps} />
    </span>
  );
}

/** Волосок внизу строки: та же пропорция. Родитель — position: relative. */
export function WaitHair({ split }: { split: WaitSplit }) {
  if (split.state === "none") return null;
  const waiting = split.state === "client";
  const k = colorOf(split);
  const ours = waiting ? 0 : split.state === "done" && split.readyAt === null ? 100 : split.oursShare;
  return (
    <span aria-hidden style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 3, display: "flex", pointerEvents: "none" }}>
      <i style={{ display: "block", height: "100%", width: waiting ? "100%" : `${100 - ours}%`, background: waiting ? `repeating-linear-gradient(90deg, ${CLIENT} 0 6px, transparent 6px 10px)` : CLIENT }} />
      {!waiting && <i style={{ display: "block", height: "100%", width: `${ours}%`, background: k }} />}
    </span>
  );
}

const MSK_TIME = new Intl.DateTimeFormat("ru-RU", { hour:"2-digit", minute:"2-digit", timeZone:"Europe/Moscow" });
const MSK_DAY = new Intl.DateTimeFormat("ru-RU", { day:"2-digit", month:"2-digit", timeZone:"Europe/Moscow" });

export function OrderTimes({split}: {split: WaitSplit}) {
  const start = new Date(split.createdAt);
  const end = split.readyAt ? new Date(split.readyAt) : null;
  const day = MSK_DAY.format(start);
  const prefix = day === MSK_DAY.format(new Date()) ? "" : day+" ";
  const until = end && MSK_DAY.format(end) !== day ? MSK_DAY.format(end)+" " : "";
  const label = "Активация → готовность к выкупу, МСК";
  return <small title={label} aria-label={label+" · "+moment(split.createdAt)+" → "+moment(split.readyAt)}>
    {prefix}{MSK_TIME.format(start)} → {until}{end ? MSK_TIME.format(end) : "—"}
  </small>;
}

export function OrderClock({split, lastAt}: {split: WaitSplit; lastAt?: string | null}) {
  const duration = (ms: number) => {
    const m = Math.floor(ms/60000);
    return m < 60 ? fmtSpan(ms) : Math.floor(m/60)+" ч "+m%60+" мин";
  };
  return <details style={{fontSize:13, lineHeight:1.65, margin:"8px 0", color:"#c7c4df"}}>
    <summary style={{cursor:"pointer", color:"#c8b9ff"}}>Все этапы · МСК{split.oursMs != null ? " · у нас "+duration(split.oursMs) : ""}</summary>
    <div>Активация · {moment(split.createdAt)}</div>
    {split.readyAt && <div>Готов к выкупу · {moment(split.readyAt)} · до этого {duration(split.clientMs)}</div>}
    {split.doneAt && <div>Выкуп · {moment(split.doneAt)}</div>}
    {lastAt && <div>Последнее обращение · {moment(lastAt)}</div>}
    {(split.oursMs != null || split.state === "client") && <div>Всего · {duration(split.clientMs+(split.oursMs ?? 0))}</div>}
  </details>;
}

const MSK_MOMENT = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
const moment = (iso: string | null) => (iso ? MSK_MOMENT.format(new Date(iso)).replace(" в ", ", ").replace(/\.(,|$)/, "$1") : "—");

/**
 * Моменты пути строками: ○ заказ появился (+ серая капсула «сколько у покупателя»),
 * ● стал нашим (или «чего ждём», пока пасса нет), ✓ выкуплен · кем.
 */
export function WaitMoments({ split, waitingText, by, fontSize = 14, extra }: {
  split: WaitSplit;
  /** Вместо второго момента, пока ждём покупателя: «ждём пасс · молчит 6ч». */
  waitingText?: ReactNode;
  /** Кто выкупил — рядом с ✓. */
  by?: string | null;
  fontSize?: number;
  /** Хвост второй строки (например «клиенту 1 000»). */
  extra?: ReactNode;
}) {
  if (split.state === "none") return null;
  const waiting = split.state === "client";
  const k = colorOf(split);
  const dot: CSSProperties = { width: 10, height: 10, borderRadius: "50%", display: "inline-block", flex: "none", boxSizing: "border-box" };
  const line: CSSProperties = { display: "flex", alignItems: "center", gap: 8, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
  return (
    <span style={{ display: "flex", flexDirection: "column", gap: 5, font: `500 ${fontSize}px/1.25 ${SANS}`, color: "rgba(247,245,255,.72)", fontVariantNumeric: "tabular-nums", minWidth: 0 }}>
      <span style={line}>
        <i aria-hidden style={{ ...dot, border: `2px solid ${CLIENT}` }} />
        {moment(split.createdAt)}
        {!waiting && split.readyAt !== null && <ClientPill ms={split.clientMs} flush={false} fontSize={fontSize} />}
      </span>
      {waiting ? (
        <span style={{ ...line, color: "#c8b6ff" }}>
          <i aria-hidden style={{ ...dot, border: "2px dashed #a78bfa" }} />
          {waitingText ?? "ждём покупателя"}
        </span>
      ) : split.readyAt !== null ? (
        <span style={line}>
          <i aria-hidden style={{ ...dot, background: split.state === "done" ? "rgba(247,245,255,.5)" : k }} />
          {moment(split.readyAt)}
          {extra && <span style={{ color: "rgba(247,245,255,.5)" }}>· {extra}</span>}
        </span>
      ) : extra ? (
        <span style={{ ...line, color: "rgba(247,245,255,.5)" }}>{extra}</span>
      ) : null}
      {split.state === "done" && (
        <span style={{ ...line, color: "#7ee69a", fontWeight: 650 }}>
          <span aria-hidden style={{ width: 10, textAlign: "center", flex: "none" }}>✓</span>
          {split.doneAt ? moment(split.doneAt) : "выкуплен"}{by ? ` · ${by}` : ""}
        </span>
      )}
    </span>
  );
}

/** Карточка заказа на сайте: большое кольцо и моменты. */
export function WaitCard({ split, steps, by, waitingText, children }: {
  split: WaitSplit; steps?: readonly StepState[] | null; by?: string | null; waitingText?: ReactNode; children?: ReactNode;
}) {
  if (split.state === "none") return null;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0,1fr)", gap: "6px 16px", alignItems: "center" }}>
      <WaitRing split={split} size={88} thick={8} steps={steps} />
      <div style={{ display: "grid", gap: 8, minWidth: 0, justifyItems: "start" }}>
        {children}
        <WaitMoments split={split} by={by} waitingText={waitingText} />
      </div>
    </div>
  );
}

/* ── Сутки и отсчёт ────────────────────────────────────────────────────── */

function arcFill(color: string, share: number): string {
  return share >= 100 ? color : `conic-gradient(${color} 0 ${share}%, ${TRACK} ${share}% 100%)`;
}

/** «Сутки»: сколько ждёт нас с `since` (код оплачен, человек ждёт ответа). */
export function SpanRing({ since, size = 56, fontSize, now }: { since: string | null | undefined; size?: number; fontSize?: number; now?: number }) {
  const v = spanView(since, now);
  if (!v) return null;
  const k = hexOf(v.tone);
  const text = tight(fmtSpan(v.ms), size);
  return <Ring size={size} fill={arcFill(k, v.share)} color={k} fontSize={fontSize} text={text} dotTurn={v.share < 100 ? v.share / 100 : null} label={`ждёт ${text}`} />;
}

/** Таймер с готовой долей: `share` — остаток в %, `over` — срок прошёл. */
export function TimerRing({ share, text, color, size = 56, fontSize, over = false, label }: {
  share: number; text: string; color: string; size?: number; fontSize?: number; over?: boolean; label?: string;
}) {
  const s = over ? 100 : Math.min(100, Math.max(0, share));
  return <Ring size={size} fill={arcFill(color, s)} color={color} fontSize={fontSize} text={tight(text, size)} dotTurn={!over && s < 100 && s > 0 ? s / 100 : null} label={label ?? `осталось ${text}`} />;
}

/** «Отсчёт» до срока: `due` — срок, `start` — когда отсчёт начался. */
export function CountdownRing({ due, start, size = 56, fontSize, now, service = false }: {
  due: string | null | undefined; start?: string | null; size?: number; fontSize?: number; now?: number; service?: boolean;
}) {
  const v = countdownView(due, start, now);
  if (!v) return null;
  return <TimerRing share={v.share} over={v.over} text={fmtLeft(v.leftMs)} color={service ? SERVICE_HEX : hexOf(v.tone)} size={size} fontSize={fontSize}
    label={v.over ? `срок прошёл ${fmtSpan(-v.leftMs)} назад` : `осталось ${fmtSpan(v.leftMs)}`} />;
}

/** Кольцо по готовому описанию (`RingSpec`) — для полос главной и плиток. */
export function SpecRing({ spec, size = 48, fontSize }: { spec: RingSpec | null | undefined; size?: number; fontSize?: number }) {
  if (!spec) return null;
  if (spec.kind === "span") return <SpanRing since={spec.since} size={size} fontSize={fontSize} />;
  const split = waitSplit({ status: spec.status, createdAt: spec.createdAt, pendingAt: spec.since, readyAt: spec.since, completedAt: null });
  return <WaitRing split={split} size={size} fontSize={fontSize} />;
}

/* ── Мини-кольцо рядом с текстом (плитки, подписи) ─────────────────────── */

function Mini({ fill, size = 16 }: { fill: string; size?: number }) {
  return (
    <span aria-hidden style={{ position: "relative", width: size, height: size, flex: "none", display: "inline-block", verticalAlign: "-3px" }}>
      <span style={{ ...mask(Math.max(3, Math.round(size / 4.5))), background: fill }} />
    </span>
  );
}

const chip: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 5, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };

/** Мини-кольцо заказа + время: эстафета, пунктир «ход за покупателем» или зелёное «✓ выкуплен». */
export function SplitChip({ split, size }: { split: WaitSplit; size?: number }) {
  if (split.state === "none") return null;
  const k = colorOf(split);
  const grey = 100 - split.oursShare;
  const fill = split.state === "done" ? DONE
    : split.state === "client" ? `repeating-conic-gradient(${CLIENT} 0 30deg, transparent 30deg 45deg)`
      : `conic-gradient(${CLIENT} 0 ${grey}%, ${k} ${grey}% 100%)`;
  const text = split.state === "done" ? (split.oursMs !== null ? `✓ ${fmtSpan(split.oursMs)}` : "✓ выкуплен")
    : split.state === "client" ? fmtSpan(split.clientMs) : fmtSpan(split.oursMs ?? 0);
  return <span style={chip}><Mini fill={fill} size={size} /><b style={{ color: split.state === "client" ? "#b4aec2" : k, fontWeight: 650 }}>{text}</b></span>;
}

/** Мини-«сутки» + «5ч». `color` у текста — цвет срочности. */
export function SpanChip({ since, now, size }: { since: string | null | undefined; now?: number; size?: number }) {
  const v = spanView(since, now);
  if (!v) return <span>—</span>;
  const k = hexOf(v.tone);
  return <span style={chip}><Mini fill={arcFill(k, v.share)} size={size} /><b style={{ color: k, fontWeight: 650 }}>{fmtSpan(v.ms)}</b></span>;
}

/** Мини-пунктир «ход за покупателем» + «2д». */
export function WaitChip({ since, now, size }: { since: string | null | undefined; now?: number; size?: number }) {
  const v = spanView(since, now);
  if (!v) return <span>—</span>;
  return <span style={chip}><Mini fill={`repeating-conic-gradient(${CLIENT} 0 30deg, transparent 30deg 45deg)`} size={size} /><b style={{ color: "#b4aec2", fontWeight: 650 }}>{fmtSpan(v.ms)}</b></span>;
}

/** Мини-отсчёт + «54м» / «−2ч». */
export function CountdownChip({ due, start, now, size }: { due: string | null | undefined; start?: string | null; now?: number; size?: number }) {
  const v: CountdownView | null = countdownView(due, start, now);
  if (!v) return null;
  const k = hexOf(v.tone);
  return <span style={chip}><Mini fill={arcFill(k, v.share)} size={size} /><b style={{ color: k, fontWeight: 650 }}>{fmtLeft(v.leftMs)}</b></span>;
}
