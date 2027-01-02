"use client";

import { useEffect, useState } from "react";
import { gpLiveKey, type GpLiveKeyed } from "./gp-live-key";

// Открытие не бронирует выкуп. Ответ ленты не подменяет свежий ответ карточки.
export function useOrderPrice<T>(order: GpLiveKeyed, open: boolean, listPrice?: T, token?: string) {
  const key = open ? gpLiveKey(order) : null;
  const id = order.id;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; attempt: number; price?: T }>();
  // После закрытия или смены пасса старый ответ больше не пригоден, даже при возврате.
  if (result && result.key !== key) setResult(undefined);
  const retry = () => setAttempt(n => n + 1);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const resume = () => { if (!document.hidden) retry(); };
    const timer = window.setInterval(resume, 90_000);
    document.addEventListener("visibilitychange", resume);
    void (async () => {
      let price: T | undefined;
      try {
        const response = await fetch(token === undefined ? "/api/admin/orders" : "/api/twa/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          signal: controller.signal,
          body: JSON.stringify({ action: "gp-live-check", orderIds: [id], intent: "inspect" }),
        });
        const row = response.ok ? (await response.json()).results?.[id] : null;
        if (row?.key === key) price = row;
      } catch { /* Без ответа предлагаем повтор. */ }
      if (!controller.signal.aborted) setResult({ key, attempt, price });
    })();
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [id, key, attempt, token]);
  const current = result?.key === key && result.attempt === attempt;
  return { live: !key ? listPrice : current ? result.price : undefined, checking: !!key && !current, retry };
}
