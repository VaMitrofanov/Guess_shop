"use client";

import { useEffect, useState } from "react";
import { ScanSearch } from "lucide-react";
import { C } from "./theme";
import type { BuyerSnapshot, SnapshotTone } from "../../../../bots/shared/buyer-snapshot";

/* ─────────────────────────────────────────────────────────────────────────────
   🧾 «У клиента сейчас» (13.12.2026, холст «Ревью ботов», страница 3).

   Шесть фактов — ник, аккаунт, игра, пасс, ключ, связь — одним блоком, чтобы
   не собирать их по ленте, ключу и контактам. Цвет — состояние: зелёный (есть
   и годится), оранжевый (мешает), фиолетовый (сделали мы), серый (нет / не
   знаем). Свёрнуто — одна строка, та же, что 🧾 в уведах. Одна панель на TWA
   и досье сайта: `/api/twa/order-snapshot` принимает и токен TWA, и сессию.
   ───────────────────────────────────────────────────────────────────────── */

const TONE: Record<SnapshotTone, string> = {
  ok: C.green,
  warn: C.orange,
  ours: C.accent,
  none: C.textSecondary,
};

const auth = (token: string): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

export default function BuyerSnapshotPanel({ code, token, defaultOpen = false }: { code: string; token: string; defaultOpen?: boolean }) {
  const [snapshot, setSnapshot] = useState<BuyerSnapshot | null>(null);
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    let alive = true;
    fetch(`/api/twa/order-snapshot?code=${encodeURIComponent(code)}`, { headers: auth(token), cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive) setSnapshot(d?.snapshot ?? null); })
      .catch(() => { if (alive) setSnapshot(null); });
    return () => { alive = false; };
  }, [code, token]);

  if (!snapshot) return null;

  const warn = snapshot.problem;
  return (
    <section aria-label="У клиента сейчас" style={{
      margin: "12px 0", borderRadius: 20, padding: 16, display: "flex", flexDirection: "column",
      background: warn ? "linear-gradient(180deg, rgba(255,159,10,0.12), rgba(255,159,10,0.04))" : C.card,
      border: `1px solid ${warn ? "rgba(255,159,10,0.32)" : C.hairline}`,
    }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        style={{ display: "flex", alignItems: "center", gap: 10, background: "none", border: 0, padding: 0, color: "inherit", textAlign: "left", cursor: "pointer", minHeight: 40 }}
      >
        <span style={{ width: 36, height: 36, borderRadius: 12, background: warn ? "rgba(255,159,10,0.18)" : "rgba(167,139,250,0.16)", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
          <ScanSearch size={19} color={warn ? C.orange : C.accent} aria-hidden="true" />
        </span>
        <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, flex: 1 }}>
          <strong style={{ fontSize: 17, color: C.textPrimary }}>У клиента сейчас</strong>
          {!open && <span style={{ fontSize: 14, color: warn ? C.orange : C.textSecondary, overflowWrap: "anywhere" }}>{snapshot.line}</span>}
        </span>
        <span aria-hidden="true" style={{ fontSize: 15, color: C.textSecondary }}>{open ? "▴" : "▾"}</span>
      </button>

      {open && snapshot.rows.map((row) => (
        <div key={row.key} style={{ display: "grid", gridTemplateColumns: "86px minmax(0, 1fr) auto", gap: 10, alignItems: "center", padding: "10px 0", borderTop: `1px solid ${C.hairline}`, marginTop: row.key === "nick" ? 10 : 0 }}>
          <span style={{ fontSize: 14, color: C.textSecondary }}>{row.label}</span>
          <span style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0, overflowWrap: "anywhere" }}>
            <span style={{ fontSize: 15, fontWeight: 600, color: row.value ? C.textPrimary : C.textSecondary }}>{row.value ?? "—"}</span>
            {row.note && <span style={{ fontSize: 14, color: C.textSecondary }}>{row.note}</span>}
          </span>
          <span style={{ fontSize: 14, fontWeight: 650, color: TONE[row.tone], background: `${TONE[row.tone]}1f`, border: `1px solid ${TONE[row.tone]}55`, borderRadius: 999, padding: "4px 10px", whiteSpace: "nowrap" }}>{row.chip}</span>
        </div>
      ))}
    </section>
  );
}
