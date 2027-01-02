"use client";
import { CircleCheck, CircleAlert } from "lucide-react";
import { C } from "../theme";
import { useEffect, useState, useCallback } from "react";
import { haptic } from "../haptics";
import { firstJobs, fmtMs, jobNote, serviceNote, type SystemLists } from "@/lib/system-view";
import { spanShort } from "../../../../../bots/shared/span";

interface ServiceCheck { name: string; icon: string; ok: boolean; ms: number }

/** Сервер в Москве (VDSina) и в Амстердаме: до какого дня оплачен (`bots/shared/hosting-billing.ts`). */
interface ServerProvider {
  provider: string;
  balance?: number; currency?: string;
  /** Дней до прогноза отключения (МСК); 0 — сегодня. */
  daysLeft?: number;
  /** YYYY-MM-DD — до какого дня хватит денег. */
  forecast?: string;
  checkedAt?: string;
  /** Последняя проверка не удалась: auth | network | bad_response. */
  error?: string;
}

interface DbStats {
  sizeMB: number; orderCount: number; unusedCodes: number; activeConnections: number;
}

interface SystemData extends SystemLists {
  services: ServiceCheck[];
  providers: ServerProvider[];
  db: DbStats | null;
  lastOrderMinAgo: number | null;
}

function SectionHeader({ title }: { title: string }) {
  return (
    <div style={{ fontSize: 14, fontWeight: 600, color: C.textSecondary, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 10, paddingLeft: 4 }}>
      {title}
    </div>
  );
}

function Pulse({ ok }: { ok: boolean }) {
  return (
    <div style={{ position: "relative", width: 10, height: 10, flexShrink: 0 }}>
      <div style={{
        position: "absolute", inset: 0, borderRadius: "50%",
        background: ok ? C.green : C.red,
        animation: ok ? "pulse-green 2s infinite" : "pulse-red 1.5s infinite",
      }} />
    </div>
  );
}

function ServiceRow({ svc, last }: { svc: ServiceCheck; last: boolean }) {
  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 12,
      padding: "13px 16px",
      borderBottom: last ? "none" : `1px solid ${C.border}`,
    }}>
      <Pulse ok={svc.ok} />
      <span style={{ fontSize: 15, color: "#e5e5ea", flex: 1 }}>{{"Web":"Сайт","Guide":"Гид","VK Bot":"ВКонтакте","TG Bot":"Telegram"}[svc.name] ?? svc.name}</span>
      <span style={{ fontSize: 14, color: svc.ok ? C.green : C.red, fontVariantNumeric: "tabular-nums" }}>
        {svc.ok ? `${svc.ms}ms` : "offline"}
      </span>
    </div>
  );
}

/** Строка списка: слева название и подпись, справа — сколько длится. */
function StatRow({ title, note, value, color, last }: { title: string; note: string; value: string; color?: string; last: boolean }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", borderBottom: last ? "none" : `1px solid ${C.border}` }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 15, color: C.textPrimary }}>{title}</div>
        <div style={{ fontSize: 14, color: color ?? C.textSecondary, marginTop: 2, overflowWrap: "anywhere" }}>{note}</div>
      </div>
      <span style={{ fontSize: 14, color: C.textSecondary, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{value}</span>
    </div>
  );
}

function JobsCard({ jobs }: { jobs: SystemLists["jobs"] }) {
  const [all, setAll] = useState(false);
  const shown = all ? jobs : firstJobs(jobs);
  return (
    <div style={{ background: C.card, borderRadius: 14, overflow: "hidden" }}>
      {shown.map((job, i) => (
        <StatRow
          key={job.name} title={job.title} note={jobNote(job)}
          color={job.state === "stuck" ? C.red : job.state === "failed" ? C.orange : undefined}
          value={fmtMs(job.avgMs)}
          last={i === jobs.length - 1}
        />
      ))}
      {shown.length < jobs.length && (
        <button
          className="twa-press-sm" onClick={() => { haptic.impact("light"); setAll(true); }}
          style={{ width: "100%", minHeight: 46, background: "none", border: "none", color: C.accent, fontSize: 15, fontWeight: 600, cursor: "pointer" }}
        >Все задачи · {jobs.length}</button>
      )}
    </div>
  );
}

function ExternalCard({ rows }: { rows: SystemLists["external"] }) {
  return (
    <div style={{ background: C.card, borderRadius: 14, overflow: "hidden" }}>
      {rows.map((row, i) => (
        <StatRow
          key={row.service} title={row.service} note={serviceNote(row)}
          color={row.shaky ? C.orange : undefined}
          value={fmtMs(row.avgMs)} last={i === rows.length - 1}
        />
      ))}
    </div>
  );
}

const SERVER: Record<string, { flag: string; name: string; until: string }> = {
  vdsina: { flag: "🇷🇺", name: "Москва · VDSina", until: "хватит до" },
  ams: { flag: "🇳🇱", name: "Амстердам", until: "счёт до" },
};

function ServerCard({ provider }: { provider: ServerProvider }) {
  const { flag, name, until: untilText } = SERVER[provider.provider] ?? { flag: "🖥", name: provider.provider, until: "до" };
  const warn = (provider.daysLeft ?? 99) <= 5;
  const until = provider.forecast ? `${provider.forecast.slice(8, 10)}.${provider.forecast.slice(5, 7)}` : null;
  return (
    <div style={{ background: C.card, borderRadius: 14, padding: "14px 16px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 15 }}>{flag}</span>
          <span style={{ fontSize: 15, fontWeight: 600, color: "#e5e5ea" }}>{name}</span>
        </div>
        <div style={{ textAlign: "right" }}>
          {provider.balance != null && (
            <div style={{ fontSize: 18, fontWeight: 700, color: warn ? C.orange : "#e5e5ea" }}>
              {Math.round(provider.balance).toLocaleString("ru-RU")} {provider.currency}
            </div>
          )}
          {until != null && provider.daysLeft != null && (
            <div style={{ fontSize: 14, color: warn ? C.orange : C.textSecondary }}>
              {untilText} {until} · {provider.daysLeft} дн.{warn ? " ⚠️" : ""}
            </div>
          )}
          {provider.error && (
            <div style={{ fontSize: 14, color: C.orange }}>
              {provider.error === "auth" ? "токен не принят" : "нет ответа"}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DbCard({ db }: { db: DbStats }) {
  const sizeStr = db.sizeMB >= 1024 ? `${(db.sizeMB / 1024).toFixed(2)} GB` : `${db.sizeMB.toFixed(0)} MB`;
  return (
    <div style={{ background: C.card, borderRadius: 14, overflow: "hidden" }}>
      <div style={{ padding: "13px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: `1px solid ${C.border}` }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 15 }}>🐘</span>
          <span style={{ fontSize: 15, fontWeight: 600, color: "#e5e5ea" }}>Postgres</span>
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 0 }}>
        {[
          { label: "Размер", value: sizeStr },
          { label: "Заказов", value: String(db.orderCount) },
          { label: "Кодов", value: String(db.unusedCodes) },
          { label: "Конн.", value: String(db.activeConnections) },
        ].map((m, i) => (
          <div key={i} style={{ padding: "12px 8px", textAlign: "center", borderRight: i < 3 ? `1px solid ${C.border}` : "none" }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: "#e5e5ea" }}>{m.value}</div>
            <div style={{ fontSize: 14, color: C.textSecondary, marginTop: 3 }}>{m.label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function SystemScreen({ token }: { token: string }) {
  const [data, setData] = useState<SystemData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    try {
      const r = await fetch("/api/twa/system", { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) { setError("Ошибка загрузки"); return; }
      setData(await r.json());
      setError("");
    } catch { setError("Нет соединения"); }
    finally { setLoading(false); setRefreshing(false); }
  }, [token]);

  useEffect(() => { load(); }, [load]);

  if (loading) return <Skeleton />;
  if (error) return <ErrorState msg={error} onRetry={() => load()} />;
  if (!data) return null;

  const allOk = data.services.every(s => s.ok) && data.jobs.every((job) => job.state !== "stuck");

  return (
    <div className="rb-system" style={{ padding: "16px 16px 32px", display: "flex", flexDirection: "column", gap: 20, overflowY: "auto", height: "100%" }}>
      <style>{`
        @keyframes pulse-green { 0%,100%{opacity:1} 50%{opacity:0.5} }
        @keyframes pulse-red   { 0%,100%{opacity:1} 50%{opacity:0.3} }
      `}</style>

      {/* Header status pill */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between",
        background: allOk ? "rgba(48,209,88,0.08)" : "rgba(255,69,58,0.08)",
        border: `1px solid ${allOk ? "rgba(48,209,88,0.2)" : "rgba(255,69,58,0.2)"}`,
        borderRadius: 14, padding: "12px 16px",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {allOk ? <CircleCheck color={C.green}/> : <CircleAlert color={C.red}/>}
          <div>
            <div style={{ fontSize: 15, fontWeight: 600, color: allOk ? C.green : C.red }}>
              {allOk ? "Все системы работают" : "Есть проблемы"}
            </div>
            {data.lastOrderMinAgo != null && (
              <div style={{ fontSize: 14, color: C.textSecondary, marginTop: 2 }}>
                Последний заказ: {spanShort(data.lastOrderMinAgo * 60_000)} назад
              </div>
            )}
          </div>
        </div>
        <button
          className="twa-press-sm"
          onClick={() => { if (!refreshing) { haptic.impact("light"); load(true); } }} disabled={refreshing}
          style={{
            background: "none", border: "none", fontSize: 20, cursor: "pointer",
            color: refreshing ? C.muted : C.accent,
            transform: refreshing ? "rotate(180deg)" : "none",
            transition: "transform 0.3s",
          }}
        >↻</button>
      </div>

      {/* Services */}
      <section>
        <SectionHeader title="Сервисы" />
        <div style={{ background: C.card, borderRadius: 14, overflow: "hidden" }}>
          {data.services.map((svc, i) => (
            <ServiceRow key={svc.name} svc={svc} last={i === data.services.length - 1} />
          ))}
        </div>
      </section>

      {data.jobs.length > 0 && (
        <section>
          <SectionHeader title="Фоновые задачи" />
          <JobsCard jobs={data.jobs} />
        </section>
      )}

      {data.external.length > 0 && (
        <section>
          <SectionHeader title="Внешние сервисы за сутки" />
          <ExternalCard rows={data.external} />
        </section>
      )}

      {/* Servers */}
      {data.providers.length > 0 && (
        <section>
          <SectionHeader title="Серверы" />
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {data.providers.map(p => <ServerCard key={p.provider} provider={p} />)}
          </div>
        </section>
      )}

      {/* Database */}
      {data.db && (
        <section>
          <SectionHeader title="База данных" />
          <DbCard db={data.db} />
        </section>
      )}
    </div>
  );
}

function Skeleton() {
  return (
    <div style={{ padding: "16px 16px", display: "flex", flexDirection: "column", gap: 16 }}>
      {[72, 160, 100, 80].map((h, i) => (
        <div key={i} style={{
          background: C.card, borderRadius: 14, height: h,
          animation: "pulse 1.5s ease-in-out infinite",
        }} />
      ))}
      <style>{`@keyframes pulse{0%,100%{opacity:1}50%{opacity:0.4}}`}</style>
    </div>
  );
}

function ErrorState({ msg, onRetry }: { msg: string; onRetry: () => void }) {
  return (
    <div style={{ padding: 48, textAlign: "center", color: C.textSecondary }}>
      <div style={{ fontSize: 28, marginBottom: 10 }}>⚠️</div>
      <div style={{ fontSize: 14, marginBottom: 16 }}>{msg}</div>
      <button
        onClick={onRetry}
        style={{
          background: C.accent, border: "none", borderRadius: 10,
          color: "#fff", fontSize: 14, fontWeight: 600, padding: "10px 20px", cursor: "pointer",
        }}
      >Повторить</button>
    </div>
  );
}
