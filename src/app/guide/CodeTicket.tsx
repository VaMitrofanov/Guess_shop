"use client";

import { useEffect, useRef, useState } from "react";
import { StepsRing, type StepState } from "@/components/wait-ring";
import { JOURNEY_STEPS, journeySteps } from "@/lib/client-path-view";

/* ─────────────────────────────────────────────────────────────────────────────
   🎫 Билет и «Это ваш аккаунт?» на странице кода (13.12.2026, холст пути
   клиента, этап 3 — утверждено владельцем).

   • Билет — тот же, что клиент получит в конце («выкуплено»): путь начинается
     и кончается им. Кольцо из пяти долек — тот же знак, что в TWA: клиент и
     команда смотрят на один прогресс.
   • Ввёл ник — сразу аватар, год создания и игры: родитель узнаёт персонажа
     ребёнка быстрее, чем ник, и чужих ников становится меньше. Проверка — тот
     же поиск, что и у бота (`/api/roblox/gamepasses`), он же метит вероятный
     ник на заказе.
   ───────────────────────────────────────────────────────────────────────── */

/** Цвета долек под тему сайта (светлая и тёмная — через переменные страницы). */
const SITE_STEPS: Partial<Record<StepState, string>> = {
  done: "#45d6aa",
  current: "#7556e8",
  todo: "color-mix(in srgb, var(--rb-text, #111) 14%, transparent)",
};

export default function CodeTicket({ code, denomination, accountDone }: {
  code: string; denomination: number; accountDone: boolean;
}) {
  const steps = journeySteps(accountDone);
  const doneCount = steps.filter((s) => s === "done").length;
  return (
    <div className="wbg-ticket" role="group" aria-label={`Код ${code} принят, ${denomination} R$`}>
      <StepsRing steps={steps} palette={SITE_STEPS} size={62} fontSize={15} color="var(--rb-text)"
        text={`${doneCount}/5`} label={`Пройдено ${doneCount} из 5 шагов`} />
      <div className="wbg-ticket-main">
        <small>Код принят</small>
        <strong>{denomination.toLocaleString("ru-RU")} R$</strong>
        <span>{code}</span>
      </div>
      <ol className="wbg-ticket-steps" aria-label="Шаги заказа">
        {JOURNEY_STEPS.map((label, i) => (
          <li key={label} className={`is-${steps[i]}`}>{steps[i] === "done" ? `${label} ✓` : label}</li>
        ))}
      </ol>
    </div>
  );
}

type Found = {
  username: string;
  avatarUrl: string | null;
  created: string | null;
  gamesCount: number | null;
  gamesVisibility: "ok" | "hidden" | "none" | null;
};

/** Итог поиска — всегда для конкретного ника `query`: старый ответ под новым ником не рисуем. */
type Lookup = { query: string } & (
  | { state: "loading" }
  | { state: "missing" }
  | { state: "error" }
  | { state: "found"; account: Found }
);

const plural = (n: number, one: string, few: string, many: string) => {
  const m10 = n % 10, m100 = n % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};

function factsLine(a: Found): string {
  const parts = [a.username];
  const year = a.created ? new Date(a.created).getFullYear() : NaN;
  if (Number.isFinite(year)) parts.push(`с ${year}`);
  if (a.gamesVisibility === "ok" && a.gamesCount) parts.push(`${a.gamesCount} ${plural(a.gamesCount, "игра", "игры", "игр")}`);
  else if (a.gamesVisibility === "hidden") parts.push("игры скрыты");
  else if (a.gamesVisibility === "none") parts.push("игр пока нет");
  return parts.join(" · ");
}

/** Карточка под полем ника: ищет аккаунт и спрашивает «Это ваш аккаунт?». */
export function AccountConfirm({ nick, code, confirmed, onConfirm, onReject }: {
  nick: string;
  code: string;
  confirmed: boolean;
  onConfirm: (username: string) => void;
  onReject: () => void;
}) {
  const [result, setLookup] = useState<Lookup | null>(null);
  const seq = useRef(0);
  const q = nick.trim();

  useEffect(() => {
    // Подтверждённый ник не перепроверяем: «Да, это он» лишь поправил написание.
    if (q.length < 3 || confirmed) return;
    const my = ++seq.current;
    const timer = window.setTimeout(async () => {
      setLookup({ query: q, state: "loading" });
      try {
        const params = new URLSearchParams({ query: q, ...(code.length === 7 ? { code } : {}) });
        const res = await fetch(`/api/roblox/gamepasses?${params}`);
        const data = await res.json().catch(() => ({}));
        if (my !== seq.current) return;
        if (!res.ok) { setLookup({ query: q, state: "error" }); return; }
        if (data.userExists === false) { setLookup({ query: q, state: "missing" }); return; }
        const account = data.account as { username?: string; avatarUrl?: string | null; created?: string | null } | null;
        setLookup({
          query: q,
          state: "found",
          account: {
            username: account?.username ?? data.detectedUsername ?? q,
            avatarUrl: account?.avatarUrl ?? null,
            created: account?.created ?? null,
            gamesCount: typeof data.gamesCount === "number" ? data.gamesCount : null,
            gamesVisibility: data.gamesVisibility ?? null,
          },
        });
      } catch {
        if (my === seq.current) setLookup({ query: q, state: "error" });
      }
    }, 700);
    return () => window.clearTimeout(timer);
  }, [q, code, confirmed]);

  // «Да, это он» подставляет точное написание ника из Roblox — карточка остаётся.
  const lookup = result && (result.query === q || (confirmed && result.state === "found" && result.account.username === q)) ? result : null;
  if (q.length < 3 || !lookup) return null;
  if (lookup.state === "loading") return <div className="wbg-acc wbg-acc-muted" aria-live="polite"><span className="wbg-spin" />Ищем аккаунт в Roblox…</div>;
  if (lookup.state === "missing") return <div className="wbg-acc wbg-acc-warn" aria-live="polite">Такого ника в Roblox нет — проверьте написание.</div>;
  // Roblox не ответил — не мешаем: ник уйдёт боту, он проверит сам.
  if (lookup.state === "error") return null;

  const a = lookup.account;
  return (
    <div className={`wbg-acc${confirmed ? " wbg-acc-ok" : ""}`} aria-live="polite">
      {a.avatarUrl
        // eslint-disable-next-line @next/next/no-img-element -- аватар с CDN Roblox, размер известен
        ? <img src={a.avatarUrl} alt="" width={52} height={52} className="wbg-acc-ava" />
        : <span className="wbg-acc-ava" aria-hidden />}
      <div className="wbg-acc-body">
        <b>{confirmed ? "✓ Ваш аккаунт" : "Это ваш аккаунт?"}</b>
        <span>{factsLine(a)}</span>
        {!confirmed && (
          <div className="wbg-acc-btns">
            <button type="button" className="wbg-acc-yes" onClick={() => onConfirm(a.username)}>Да, это он</button>
            <button type="button" className="wbg-acc-no" onClick={onReject}>Другой ник</button>
          </div>
        )}
      </div>
    </div>
  );
}
