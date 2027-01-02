"use client";

import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { C } from "./theme";
import { copyText } from "./clipboard";
import { haptic } from "./haptics";
import { toast } from "./Toast";
import { GAMEPASS_WRITE, UNIVERSE_WRITE } from "../../../../bots/shared/key-scopes";
import type { OrderKeyView } from "../../../../bots/shared/order-key-view";

/* ─────────────────────────────────────────────────────────────────────────────
   🔑 «Ключ» в карточке заказа (13.12.2026, холст пути клиента, этап 8 —
   вопрос владельца «какой ключ у клиента и что им создано»).

   Чей, права галочками, где прислан, что создано, все попытки — одним блоком.
   Ключ — по кнопке «Показать» (ключ не секрет, решение владельца 12.12),
   «Перепроверить» спрашивает Roblox о правах заново. Данные — `/api/twa/order-key`.
   ───────────────────────────────────────────────────────────────────────── */

const auth = (token: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

/** «14:02» сегодня, иначе «12.12 14:02» — по Москве. */
function mskShort(iso: string | null): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const d = new Date(t + 3 * 3600_000).toISOString();
  const today = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
  return d.slice(0, 10) === today ? d.slice(11, 16) : `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)}`;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "92px 1fr", gap: 10, padding: "9px 0", borderTop: `1px solid ${C.hairline}` }}>
      <span style={{ fontSize: 14, color: C.textSecondary }}>{label}</span>
      <div style={{ fontSize: 15, color: C.textPrimary, display: "flex", flexDirection: "column", gap: 3, minWidth: 0, overflowWrap: "anywhere" }}>{children}</div>
    </div>
  );
}

const Tick = ({ ok, text }: { ok: boolean; text: string }) => (
  <span style={{ color: ok ? C.green : C.red }}>{ok ? "✓" : "✗"} <span style={{ color: C.textPrimary }}>{text}</span></span>
);

export default function OrderKeyPanel({ code, token }: { code: string; token: string }) {
  const [view, setView] = useState<OrderKeyView | null>(null);
  const [busy, setBusy] = useState<"reveal" | "recheck" | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    fetch(`/api/twa/order-key?code=${encodeURIComponent(code)}`, { headers: auth(token), cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setView(d?.view ?? null); })
      .catch(() => { if (alive) setView(null); });
    return () => { alive = false; };
  }, [code, token, reload]);

  if (!view || view.empty) return null;

  async function act(action: "reveal" | "recheck") {
    setBusy(action);
    try {
      const r = await fetch("/api/twa/order-key", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...auth(token) },
        body: JSON.stringify({ code, action }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast(d?.error ?? "Не вышло", "error"); haptic.notify("error"); return; }
      if (action === "reveal" && d.key) {
        setShown(d.key);
        copyText(d.key);
        toast("Ключ скопирован", "success");
      } else {
        toast("Права обновлены", "success");
        setReload((n) => n + 1);
      }
      haptic.notify("success");
    } finally {
      setBusy(null);
    }
  }

  const tone = view.state === "работает" ? C.green : view.state === "ждёт права" ? C.orange : C.textSecondary;
  const btn = { flex: 1, minHeight: 40, borderRadius: 12, fontSize: 15, fontWeight: 650, border: `1px solid ${C.border}`, background: C.elevated, color: C.textPrimary } as const;

  return (
    <section aria-label="Ключ Roblox по заказу" style={{
      margin: "12px 0", borderRadius: 20, padding: 16, display: "flex", flexDirection: "column",
      background: "linear-gradient(180deg, rgba(167,139,250,0.12), rgba(167,139,250,0.04))", border: "1px solid rgba(167,139,250,0.30)",
    }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, paddingBottom: 10 }}>
        <span style={{ width: 36, height: 36, borderRadius: 12, background: "rgba(167,139,250,0.18)", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <KeyRound size={19} color={C.accent} aria-hidden="true" />
        </span>
        <strong style={{ fontSize: 17, color: C.textPrimary, flex: 1 }}>Ключ</strong>
        <span style={{ fontSize: 14, fontWeight: 700, color: tone, background: `${tone}1f`, border: `1px solid ${tone}55`, borderRadius: 999, padding: "4px 12px" }}>{view.state}</span>
      </div>

      <Row label="Чей">
        <span>{view.owner ?? "—"}{view.matchesOrderNick === true ? " · совпал с ником" : view.matchesOrderNick === false ? " · другой ник!" : ""}</span>
      </Row>
      {view.rights && (
        <Row label="Права">
          <Tick ok={view.rights.gamePass} text={GAMEPASS_WRITE} />
          <Tick ok={view.rights.universe} text={UNIVERSE_WRITE} />
          {view.rights.other.length > 0 && <span style={{ fontSize: 14, color: C.textSecondary }}>ещё: {view.rights.other.join(", ")}</span>}
          <span style={{ fontSize: 14, color: C.textTertiary }}>Roblox, {mskShort(view.rights.checkedAt)}</span>
        </Row>
      )}
      {view.how && <Row label="Сделан"><span>{view.how}</span></Row>}
      <Row label="Прислан">
        <span>{[view.sent.via, mskShort(view.sent.at), view.sent.saved ? "сохранён" : "не сохранён"].filter(Boolean).join(" · ")}</span>
      </Row>
      {view.created.length > 0 && (
        <Row label="Создано">
          {view.created.map((c) => (
            <span key={c.gamepassId}>
              геймпасс {c.price ? `${c.price.toLocaleString("ru-RU")} R$ · ` : ""}{c.gamepassId} · {mskShort(c.at)}
              {c.universeId ? <span style={{ color: C.textSecondary }}> · игра {c.universeId}</span> : null}
            </span>
          ))}
        </Row>
      )}
      {view.attempts.length > 0 && (
        <Row label="Попытки">
          {view.attempts.map((a, i) => (
            <span key={`${a.at}-${i}`} style={{ color: a.ok ? C.green : C.textPrimary }}>
              <span style={{ color: C.textSecondary, fontVariantNumeric: "tabular-nums" }}>{mskShort(a.at)}</span> {a.result} <span style={{ color: C.textTertiary }}>· {a.via}</span>
            </span>
          ))}
        </Row>
      )}

      {shown && (
        <code style={{ marginTop: 10, padding: "10px 12px", borderRadius: 12, background: "rgba(0,0,0,0.3)", color: C.textPrimary, fontSize: 14, wordBreak: "break-all" }}>{shown}</code>
      )}
      {view.keyId && (
        <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
          <button type="button" style={btn} disabled={busy !== null} onClick={() => act("reveal")}>
            {busy === "reveal" ? "…" : shown ? "Скопировать снова" : "Показать ключ"}
          </button>
          <button type="button" style={btn} disabled={busy !== null} onClick={() => act("recheck")}>
            {busy === "recheck" ? "Спрашиваем Roblox…" : "Перепроверить"}
          </button>
        </div>
      )}
    </section>
  );
}
