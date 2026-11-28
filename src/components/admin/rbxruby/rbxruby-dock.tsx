"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { RBXRUBY_MODE_LABEL, fmtUsd, secondsTo, type RbxrubyOverviewView } from "@/lib/rbxruby-view";
import styles from "./rbxruby.module.css";

const API = "/api/admin/rbxruby";

/**
 * Пульт RBXRUBY внизу каждого экрана админки (вариант C, 29.11.2026): режим, курс,
 * баланс, сегодня, экономия, «в работе», отсчёт до прохода, вкл/пауза в одно касание.
 * Полный экран — раздел «Автовыкуп».
 */
export default function RbxrubyDock() {
  const path = usePathname();
  const [data, setData] = useState<RbxrubyOverviewView | null>(null);
  const [arm, setArm] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const load = useCallback(() => {
    fetch(API, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((d) => d && setData(d)).catch(() => {});
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(t); clearInterval(c); };
  }, [load]);
  // Высота пульта → `--rbx-dock` на <html>: панель пачки, тосты и панель выкупа
  // поднимаются над ним, а не прячутся под него (29.11.2026).
  const shown = Boolean(data?.configured) && !path?.startsWith("/admin/rbxruby");
  useEffect(() => {
    const root = document.documentElement;
    if (!shown) { root.style.removeProperty("--rbx-dock"); return; }
    const el = document.querySelector<HTMLElement>("[data-rbx-dock]");
    const set = () => root.style.setProperty("--rbx-dock", `${(el?.offsetHeight ?? 56) + 12}px`);
    set();
    const ro = el ? new ResizeObserver(set) : null;
    if (el && ro) ro.observe(el);
    return () => { ro?.disconnect(); root.style.removeProperty("--rbx-dock"); };
  }, [shown]);
  useEffect(() => {
    if (!arm) return;
    const t = setTimeout(() => setArm(false), 4000);
    return () => clearTimeout(t);
  }, [arm]);

  if (!data || !data.configured || path?.startsWith("/admin/rbxruby")) return null;
  const live = data.mode === "on" && !data.envOff;
  const left = secondsTo(data.nextTickAt, now);

  const toggle = async () => {
    const mode = live ? "off" : "on";
    if (mode === "on" && !arm) { setArm(true); return; }
    setArm(false);
    const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "mode", mode }) });
    const d = await res.json().catch(() => ({}));
    if (d?.overview) setData(d.overview);
  };

  return (
    <>
      <div className={styles.dockSpacer} aria-hidden="true" />
      <div className={styles.dock} role="region" aria-label="Пульт RBXRUBY" data-rbx-dock="">
        {live && <span className={styles.liveDot} aria-hidden="true" />}
        <b>RBXRUBY</b>
        <span className={cn(styles.mode, live ? styles.modeOn : data.mode === "dry" ? styles.modeDry : styles.modeOff)}>
          {data.envOff ? "ВЫКЛ" : RBXRUBY_MODE_LABEL[data.mode]} · до {data.settings.maxRate}
        </span>
        <span className={cn(styles.dockMuted, styles.dockMain)}>
          {data.active.length > 0 && <span style={{ color: "#8fb2ff" }}><span className={styles.spinner} aria-hidden="true" /> {data.active.length} · </span>}
          {fmtUsd(data.balance)} · сегодня {data.today.robux.toLocaleString("ru-RU")} R$ · <span className={styles.ok}>−${data.today.saved.toFixed(2)}</span>
        </span>
        {live && data.active.length === 0 && <span className={cn(styles.dockMuted, styles.dockHideMobile)}>проход через {left ?? "—"} с</span>}
        <Link className={styles.dockLink} href="/admin/rbxruby">Автовыкуп →</Link>
        {!data.envOff && (
          <button type="button" onClick={() => void toggle()}
            className={cn(styles.btn, live ? styles.danger : styles.primary, arm && styles.armed)}>
            {live ? "Пауза" : arm ? "Ещё раз — включить" : "Включить"}
          </button>
        )}
      </div>
    </>
  );
}
