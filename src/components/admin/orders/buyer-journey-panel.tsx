"use client";

/* ─────────────────────────────────────────────────────────────────────────────
   🧭 «Путь покупателя» в досье сайта (28.10.2026, макет «Карточка заказа v2»).

   Слева: чего ждём и сколько, три последних касания и «Следующий шаг».
   Справа: «Вся история» — линия с точками (сутки / всё) и лента по шагам,
   точка и строка подсвечивают друг друга. На десктопе места хватает, поэтому
   раскрывать ничего не надо. Правило — общий `@/lib/buyer-journey`.
   ───────────────────────────────────────────────────────────────────────── */

import { useEffect, useState } from "react";
import {
  journeySinceText,
  type BuyerJourney,
  type JourneyItem,
  type JourneyNext,
  type JourneyStep,
  type JourneyTimer,
  type JourneyTone,
  type JourneyWho,
} from "@/lib/buyer-journey";
import { fmtSpan } from "@/lib/order-presentation";
import { CountdownRing, SpanRing, StepRing } from "@/components/wait-ring";
import { ADMIN_TIME_ZONE } from "@/lib/admin-time";

const TONE: Record<JourneyTone, string> = {
  wait: "var(--o-orange)", us: "var(--o-blue)", bad: "var(--o-red)", done: "var(--o-green)", muted: "var(--o-muted)",
};
const WHO: Record<JourneyWho, string> = { buyer: "var(--o-green)", us: "var(--o-blue)", problem: "var(--o-orange)" };
const WHO_WORD: Record<JourneyWho, string> = { buyer: "он", us: "мы", problem: "бот" };

/* Время — по Москве, как в TWA, в «У клиента сейчас» и во всей админке
   (`ADMIN_TIME_ZONE`); до 14.12.2026 здесь было время браузера, и в одном досье
   соседние строки расходились на 4 часа. */
const fmt = (value: string) => {
  const d = new Date(value);
  const day = (x: Date) => x.toLocaleDateString("ru-RU", { timeZone: ADMIN_TIME_ZONE });
  return day(d) === day(new Date())
    ? d.toLocaleTimeString("ru-RU", { timeZone: ADMIN_TIME_ZONE, hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString("ru-RU", { timeZone: ADMIN_TIME_ZONE, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "");
};

const box: React.CSSProperties = {
  border: "1px solid var(--o-line)", background: "var(--o-surface)", borderRadius: 12, padding: 12,
  display: "flex", flexDirection: "column", gap: 10, minWidth: 0,
};

/** Сколько шаг занял (пройден) или идёт (сейчас); не начат или не знаем — «—». */
function stepSpan(step: JourneyStep, nowMs: number): string {
  if (!step.since) return step.state === "done" ? "✓" : "—";
  const from = Date.parse(step.since);
  if (step.state === "done") {
    // Код WB вводят в момент заказа — «меньше минуты» там не время, а шум: ✓.
    const took = step.at ? Date.parse(step.at) - from : 0;
    return took >= 60_000 ? fmtSpan(took) : "✓";
  }
  if (step.state === "current" || step.state === "bad") return fmtSpan(Math.max(0, nowMs - from));
  return "—";
}

/** Пять колец-шагов в шапке досье (14.12.2026, карточка с кольцами — вместо
 * полосы): в кольце — сколько шаг занял или идёт, под ним — когда пройден и
 * откуда, у текущего — чего ждём. Цвета — те же дольки, что у кольца TWA. */
export function JourneySteps({ journey }: { journey: BuyerJourney }) {
  // Текущее время — раз в минуту, не на каждой перерисовке (правило чистоты рендера).
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  const nowWords = journey.now.text.replace(/^\P{L}+/u, "");
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 8 }} aria-label={`Путь: ${journey.now.text}`}>
      {journey.steps.map(step => {
        const span = stepSpan(step, nowMs);
        const live = step.state === "current" || step.state === "bad";
        const sub = step.state === "done"
          ? [step.at ? fmt(step.at) : null, step.sub].filter(Boolean).join(" · ") || "пройден"
          : live ? nowWords.toLowerCase() : "—";
        return (
          <div key={step.key} style={{ display: "flex", gap: 8, alignItems: "center", minWidth: 0 }}>
            <StepRing state={step.state} text={span} size={44}
              label={`${step.label}: ${step.state === "done" ? `пройден за ${span}` : live ? `идёт ${span}` : "ещё не дошёл"}`} />
            <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
              <b style={{ fontSize: 13, color: step.state === "todo" ? "var(--o-muted)" : step.state === "bad" ? "var(--o-red)" : "inherit" }}>{step.label}</b>
              <small style={{ fontSize: 12, color: step.state === "bad" ? "var(--o-red)" : "var(--o-muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sub}</small>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function BuyerJourneyPanel({ journey, onNext, onOther, timer, nextNote }: {
  journey: BuyerJourney;
  onNext: (next: JourneyNext) => void;
  onOther?: () => void;
  /** Кольцо «Следующего шага» (14.12.2026): голубое — бот сам напомнит, цветное — сколько ждёт нас. */
  timer?: JourneyTimer | null;
  /** Кто выкупает — «🤖 RBXRUBY сам · …». */
  nextNote?: string | null;
}) {
  const [zoom, setZoom] = useState<"day" | "all">("all");
  const [cur, setCur] = useState<number | null>(null);
  const color = TONE[journey.now.tone];
  const since = journeySinceText(journey);
  const live = journey.now.tone !== "done" && journey.now.tone !== "muted";

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12, alignItems: "start" }}>
      <div style={box}>
        <b style={{ fontSize: 14 }}>🧭 Путь покупателя</b>
        <div style={{ display: "flex", gap: 10, alignItems: "center", padding: 10, borderRadius: 10, background: "var(--o-surface-2)" }}>
          {live && since && <div style={{ minWidth: 50, textAlign: "center", fontSize: 19, fontWeight: 800, color }}>{since}</div>}
          <div style={{ fontSize: 13.5, lineHeight: 1.35 }}>
            <b style={{ color }}>{journey.now.text}</b>
            {journey.now.detail && <span style={{ color: "var(--o-muted)" }}> · {journey.now.detail}</span>}
          </div>
        </div>
        {journey.touches.length > 0 && (
          <div>
            {journey.touches.map((t, i) => (
              <div key={`${t.at}-${i}`} style={{
                display: "grid", gridTemplateColumns: "28px 1fr auto", gap: 8, alignItems: "center", fontSize: 13,
                padding: "6px 0", borderTop: i === 0 ? "none" : "1px solid var(--o-line)",
              }}>
                <span style={{ fontSize: 11, fontWeight: 700, textAlign: "center", borderRadius: 6, padding: "2px 0", color: WHO[t.who], background: "var(--o-surface-2)" }}>{WHO_WORD[t.who]}</span>
                <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {t.text}{t.sub ? <span style={{ color: "var(--o-muted)" }}> · {t.sub}</span> : null}
                </span>
                <span style={{ fontVariantNumeric: "tabular-nums", fontSize: 12, color: "var(--o-muted)" }}>{fmt(t.at)}</span>
              </div>
            ))}
          </div>
        )}
        {journey.next && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, borderRadius: 10, padding: 10, border: "1px solid rgba(167,139,250,.35)", background: "rgba(167,139,250,.08)" }}>
            <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
              {timer && (timer.kind === "reminder"
                ? <CountdownRing due={timer.dueAt} start={timer.startAt} service size={44} />
                : <SpanRing since={timer.since} size={44} />)}
              <div style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
                <span style={{ fontSize: 11, letterSpacing: ".06em", textTransform: "uppercase", color: "var(--o-muted)", fontWeight: 700 }}>Следующий шаг</span>
                <b style={{ fontSize: 14 }}>{journey.next.title}</b>
                {timer && <span style={{ fontSize: 13, color: timer.kind === "reminder" ? "#9db2ff" : "var(--o-muted)" }}>{timer.text}</span>}
              </div>
            </div>
            <span style={{ fontSize: 13, color: "var(--o-muted)" }}>{journey.next.reason}</span>
            {nextNote && <span style={{ fontSize: 13, color: "var(--o-muted)" }}>{nextNote}</span>}
            {/* Выкуп — кнопки «Выкуплено» и ID пасса уже в шапке досье. */}
            {(journey.next.kind !== "buyout" || onOther) && <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
              {journey.next.kind !== "buyout" && <button type="button" onClick={() => onNext(journey.next!)} style={{
                flex: 1, border: "none", borderRadius: 9, padding: "8px 10px", cursor: "pointer",
                background: "var(--o-accent)", color: "#120f1c", fontWeight: 700, fontSize: 13, fontFamily: "inherit",
              }}>
                {journey.next.kind === "nick-passes" ? "Проверить" : journey.next.kind === "contact" ? "Написать" : "Открыть"}
              </button>}
              {onOther && (
                <button type="button" onClick={onOther} style={{
                  border: "1px solid var(--o-line-2)", borderRadius: 9, padding: "8px 10px", cursor: "pointer",
                  background: "transparent", color: "inherit", fontSize: 13, fontFamily: "inherit",
                }}>Другое ›</button>
              )}
            </div>}
          </div>
        )}
      </div>

      <div style={box}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
          <b style={{ fontSize: 14 }}>Вся история <span style={{ color: "var(--o-muted)", fontWeight: 500 }}>· {journey.history.length}</span></b>
          <div role="group" aria-label="Масштаб" style={{ display: "flex", gap: 3, background: "var(--o-surface-2)", borderRadius: 8, padding: 3 }}>
            {(["day", "all"] as const).map(z => (
              <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)} style={{
                border: "none", borderRadius: 6, padding: "3px 9px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
                background: zoom === z ? "rgba(255,255,255,.1)" : "transparent", color: zoom === z ? "inherit" : "var(--o-muted)",
              }}>{z === "day" ? "Сутки" : "Всё"}</button>
            ))}
          </div>
        </div>
        <Axis items={journey.history} zoom={zoom} cur={cur} onPick={setCur} />
        <List items={journey.history} cur={cur} onPick={setCur} />
      </div>
    </div>
  );
}

function Axis({ items, zoom, cur, onPick }: { items: JourneyItem[]; zoom: "day" | "all"; cur: number | null; onPick: (i: number) => void }) {
  const nowMs = Date.now();
  const firstMs = items.length ? new Date(items[0].at).getTime() : nowMs - 3_600_000;
  const start = zoom === "day" ? nowMs - 24 * 3_600_000 : Math.min(firstMs, nowMs - 3_600_000);
  const span = Math.max(1, nowMs - start);
  const pos = (t: number) => Math.max(1.5, Math.min(97, ((t - start) / span) * 100));
  return (
    <div style={{ position: "relative", height: 54, margin: "0 8px" }} aria-label="Касания на шкале времени">
      <div style={{ position: "absolute", left: 0, right: 0, top: 18, height: 2, background: "var(--o-line-2)" }} />
      <div style={{ position: "absolute", right: -2, top: 4, height: 30, width: 2, background: "var(--o-orange)" }} />
      <span style={{ position: "absolute", left: 0, top: 34, fontSize: 11, color: "var(--o-muted)", fontVariantNumeric: "tabular-nums" }}>
        {zoom === "day" ? "−24 ч" : fmt(new Date(start).toISOString())}
      </span>
      <span style={{ position: "absolute", right: 0, top: 34, fontSize: 11, color: "var(--o-orange)" }}>сейчас</span>
      {items.map((item, i) => {
        const t = new Date(item.at).getTime();
        if (t < start) return null;
        return (
          <button key={`${item.at}-${i}`} type="button" aria-label={item.text} aria-pressed={cur === i} onClick={() => onPick(i)} style={{
            position: "absolute", top: 11, left: `${pos(t)}%`, width: 16, height: 16, padding: 0, borderRadius: "50%",
            transform: `translateX(-50%)${cur === i ? " scale(1.2)" : ""}`, border: "3px solid #121016",
            background: WHO[item.who], cursor: "pointer", boxShadow: cur === i ? "0 0 0 3px rgba(255,255,255,.3)" : "none",
          }} />
        );
      })}
    </div>
  );
}

function List({ items, cur, onPick }: { items: JourneyItem[]; cur: number | null; onPick: (i: number) => void }) {
  let group = "";
  return (
    <div style={{ display: "flex", flexDirection: "column", maxHeight: 340, overflowY: "auto" }}>
      {items.map((item, i) => {
        const head = item.group !== group ? item.group : null;
        group = item.group;
        return (
          <div key={`${item.at}-${i}`}>
            {head && <div style={{ fontSize: 11, letterSpacing: ".06em", textTransform: "uppercase", color: "var(--o-muted)", fontWeight: 700, padding: "8px 0 3px 24px" }}>{head}</div>}
            <button type="button" aria-current={cur === i} onClick={() => onPick(i)} style={{
              display: "grid", gridTemplateColumns: "16px 1fr auto", gap: 8, alignItems: "start", width: "100%",
              padding: "5px 6px 5px 0", border: "none", borderRadius: 8, cursor: "pointer", textAlign: "left",
              background: cur === i ? "var(--o-surface-2)" : "transparent", color: "inherit", fontFamily: "inherit",
            }}>
              <span style={{ width: 10, height: 10, borderRadius: "50%", margin: "4px 3px 0", background: WHO[item.who] }} />
              <span style={{ fontSize: 13, lineHeight: 1.35, minWidth: 0 }}>
                {item.text}
                {(item.sub || item.by) && <span style={{ display: "block", fontSize: 12, color: "var(--o-muted)" }}>{[item.sub, item.by].filter(Boolean).join(" · ")}</span>}
              </span>
              <span style={{ fontSize: 11.5, color: "var(--o-muted)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>{fmt(item.at)}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}
