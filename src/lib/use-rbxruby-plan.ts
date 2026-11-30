"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { canBuyNowRow, type RbxrubyPlanView } from "@/lib/rbxruby-view";

/**
 * «Что можно закрыть через RBXRUBY прямо сейчас» для строк «Первым делом» — общий
 * для сайта (`/api/admin/rbxruby`, сессия) и TWA (`/api/twa/rbxruby`, Bearer).
 * Курс-чипы меняют сохранённый потолок (`settings.maxRate`) — тот же, что у авто.
 */
export function useRbxrubyPlan(orderIds: string[], api: string, headers: Record<string, string> = {}) {
  const [plan, setPlan] = useState<RbxrubyPlanView | null>(null);
  const [sending, setSending] = useState<Set<string>>(new Set());
  const key = orderIds.join(",");
  const hdr = useRef(headers);
  hdr.current = headers;

  const post = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch(api, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...hdr.current },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  }, [api]);

  const load = useCallback(async () => {
    if (!key) { setPlan(null); return; }
    const r = await post({ action: "plan", orderIds: key.split(",") }).catch(() => null);
    if (r?.ok && r.data && typeof r.data === "object" && "rows" in r.data) setPlan(r.data as RbxrubyPlanView);
  }, [key, post]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 20_000);
    return () => clearInterval(t);
  }, [load]);

  /** Курс-чип: сохраняет потолок и сразу пересчитывает план. */
  const setRate = useCallback(async (rate: number) => {
    setPlan((p) => (p ? { ...p, rate } : p));
    await post({ action: "settings", settings: { maxRate: rate } });
    await load();
  }, [post, load]);

  /** Отправить пачку. Возвращает сводку для тоста. */
  const buy = useCallback(async (ids: string[]) => {
    if (!ids.length) return { sent: 0, failed: [] as Array<{ code?: string; message: string }> };
    setSending((s) => new Set([...s, ...ids]));
    const r = await post({ action: "send-many", orderIds: ids });
    setSending((s) => { const n = new Set(s); ids.forEach((id) => n.delete(id)); return n; });
    await load();
    const results = (r.data?.results ?? []) as Array<{ orderId: string; code?: string; ok: boolean; message: string }>;
    return {
      sent: results.filter((x) => x.ok).length,
      failed: results.filter((x) => !x.ok).map((x) => ({ code: x.code, message: x.message })),
      error: r.data?.error as string | undefined,
    };
  }, [post, load]);

  /** Какие из ids сейчас можно закрыть (в их порядке): продавец есть И хватает денег (30.11.2026). */
  const buyable = useCallback((ids: string[]) => ids.filter((id) => canBuyNowRow(plan?.rows[id])), [plan]);
  const sum = useCallback((ids: string[]) => Math.round(ids.reduce((s, id) => s + (plan?.rows[id]?.usd ?? 0), 0) * 100) / 100, [plan]);

  return { plan, sending, setRate, buy, buyable, sum, reload: load };
}
