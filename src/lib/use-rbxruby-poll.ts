"use client";

import { useEffect } from "react";

/**
 * Опрос автовыкупа — одно правило для всех плашек сайта и TWA (27.12.2026).
 *
 * `idle` — режим выключен и в работе пусто (`rbxrubyIdle`): меняться нечему, хватает
 * запроса при открытии. До этого девять таймеров спрашивали сервер круглосуточно, и
 * выключенный автовыкуп занимал половину времени ответов API.
 * Скрытая вкладка не спрашивает, при возврате на неё — один запрос сразу.
 */
export function useRbxrubyPoll(load: () => unknown, ms: number, { idle, enabled = true }: { idle: boolean; enabled?: boolean }) {
  useEffect(() => {
    if (!enabled) return;
    void load();
    const onReturn = () => { if (!document.hidden) void load(); };
    document.addEventListener("visibilitychange", onReturn);
    return () => document.removeEventListener("visibilitychange", onReturn);
  }, [enabled, load]);
  useEffect(() => {
    if (!enabled || idle) return;
    const t = setInterval(() => { if (!document.hidden) void load(); }, ms);
    return () => clearInterval(t);
  }, [enabled, idle, load, ms]);
}
