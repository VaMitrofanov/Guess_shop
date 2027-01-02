"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { rbxrubyIdle, type RbxrubyOverviewView, type RbxrubySettingsView } from "@/lib/rbxruby-view";
import { useRbxrubyPoll } from "@/lib/use-rbxruby-poll";

/**
 * 🤖 Раздел «Автовыкуп» (29.11.2026) — данные и действия, общие для сайта и TWA.
 *
 * • данные: `GET {api}?view=board` раз в `pollMs` (режим выключен — один раз, `useRbxrubyPoll`),
 *   после действия — `&fresh=1` (мимо кэша);
 * • «Выкупить…» — `send-many` пачками по 10: каждая отправка ходит в Roblox, и 30 заказов
 *   одним запросом упирались бы в таймаут; прогресс виден в `progress`;
 * • «Поднять» = `set-priority` в роуте заказов — тот же признак, что у всей экосистемы;
 * • порядок поднятых — `reorder` (переставляет метки `priorityAt`).
 */
export function useRbxrubyBoard(opts: {
  api: string;
  ordersApi: string;
  headers?: Record<string, string>;
  onToast: (text: string, error?: boolean) => void;
  pollMs?: number;
  /** false — не грузить и не опрашивать (карточки «ноют» на главной монтируют хук всегда, 30.11.2026). */
  enabled?: boolean;
}) {
  const { api, ordersApi, pollMs = 12_000, enabled = true } = opts;
  const headersRef = useRef(opts.headers ?? {});
  const toastRef = useRef(opts.onToast);
  useEffect(() => {
    headersRef.current = opts.headers ?? {};
    toastRef.current = opts.onToast;
  });

  const [data, setData] = useState<RbxrubyOverviewView | null>(null);
  const [failed, setFailed] = useState(false);
  const [sending, setSending] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (fresh = false) => {
    try {
      const res = await fetch(`${api}?view=board${fresh ? "&fresh=1" : ""}`, { headers: headersRef.current, cache: "no-store" });
      if (!res.ok) { setFailed(true); return; }
      setData(await res.json());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [api]);

  useRbxrubyPoll(load, pollMs, { idle: rbxrubyIdle(data), enabled });

  const post = useCallback(async (url: string, body: Record<string, unknown>) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headersRef.current },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, ...(json as Record<string, unknown>) } as { ok: boolean; error?: string; message?: string; [k: string]: unknown };
  }, []);

  /** Отправить в RBXRUBY: по порядку, пачками по 10. `rate` — свой потолок на эту отправку. */
  const send = useCallback(async (ids: string[], rate?: number) => {
    const list = [...new Set(ids)];
    if (!list.length) return;
    setSending((s) => new Set([...s, ...list]));
    setProgress({ done: 0, total: list.length });
    let sent = 0;
    const fails: string[] = [];
    try {
      for (let i = 0; i < list.length; i += 10) {
        const chunk = list.slice(i, i + 10);
        const r = await post(api, { action: "send-many", orderIds: chunk, ...(rate ? { rate } : {}) });
        const results = (r.results as Array<{ code?: string; ok: boolean; message: string }> | undefined) ?? [];
        if (!results.length && r.error) { fails.push(String(r.error)); break; }
        sent += results.filter((x) => x.ok).length;
        for (const x of results) if (!x.ok) fails.push(`${x.code ?? "?"}: ${x.message}`);
        setProgress({ done: Math.min(list.length, i + chunk.length), total: list.length });
      }
    } finally {
      setSending((s) => { const n = new Set(s); list.forEach((id) => n.delete(id)); return n; });
      setProgress(null);
    }
    const head = list.length === 1 ? (sent ? "Отправлен в RBXRUBY" : "Не ушёл") : `Отправлено ${sent} из ${list.length}`;
    toastRef.current(fails.length ? `${head}. ${fails.slice(0, 2).join(" · ")}${fails.length > 2 ? ` · ещё ${fails.length - 2}` : ""}` : head, sent === 0);
    await load(true);
  }, [api, post, load]);

  /** ⚡ «Поднять» / «Опустить» — общий признак `priorityAt`. */
  const priority = useCallback(async (orderId: string, on: boolean) => {
    setBusy(true);
    const r = await post(ordersApi, { action: "set-priority", orderId, priority: on });
    setBusy(false);
    toastRef.current(r.ok ? (on ? "Поднят — уйдёт первым" : "Вернули в общую очередь") : r.error ?? "Не получилось", !r.ok);
    await load(true);
  }, [ordersApi, post, load]);

  /** Поднять пачку (выбранные): по одному, тем же действием. */
  const priorityMany = useCallback(async (ids: string[]) => {
    setBusy(true);
    let ok = 0;
    for (const id of ids) if ((await post(ordersApi, { action: "set-priority", orderId: id, priority: true })).ok) ok++;
    setBusy(false);
    toastRef.current(`Поднято ${ok} из ${ids.length}`, ok === 0);
    await load(true);
  }, [ordersApi, post, load]);

  /** Сдвинуть поднятый на шаг вверх/вниз. */
  const move = useCallback(async (orderId: string, dir: -1 | 1) => {
    const ids = (data?.board?.pinned ?? []).map((c) => c.id);
    const i = ids.indexOf(orderId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    // Сразу на экране, сервер — следом.
    setData((d) => {
      if (!d?.board) return d;
      const byId = new Map(d.board.pinned.map((c) => [c.id, c]));
      return { ...d, board: { ...d.board, pinned: ids.map((id) => byId.get(id)!).filter(Boolean) } };
    });
    const r = await post(api, { action: "reorder", orderIds: ids });
    if (!r.ok) toastRef.current(r.error ?? "Порядок не сохранился", true);
    await load(true);
  }, [api, data, post, load]);

  const settings = useCallback(async (patch: Partial<RbxrubySettingsView>) => {
    if (!data) return;
    const next = { ...data.settings, ...patch };
    setData({ ...data, settings: next });
    const r = await post(api, { action: "settings", settings: next });
    if (!r.ok) toastRef.current(r.error ?? "Правила не сохранились", true);
    await load(true);
  }, [api, data, post, load]);

  const mode = useCallback(async (m: "on" | "dry" | "off") => {
    setBusy(true);
    const r = await post(api, { action: "mode", mode: m });
    setBusy(false);
    toastRef.current(r.ok ? (m === "on" ? "Автовыкуп включён" : m === "dry" ? "Пробный прогон: выкупать не будет" : "Автовыкуп на паузе") : r.error ?? "Не получилось", !r.ok);
    await load(true);
  }, [api, post, load]);

  return { data, failed, sending, progress, busy, load, send, priority, priorityMany, move, settings, mode };
}

export type RbxrubyBoardApi = ReturnType<typeof useRbxrubyBoard>;
