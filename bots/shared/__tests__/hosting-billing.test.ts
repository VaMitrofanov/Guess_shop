import { readFileSync } from "fs";
import { join } from "path";
import {
  daysUntilForecast,
  fetchVdsinaForecast,
  hostingAlertPlan,
  hostingBillingView,
  moscowDay,
  nextHostingState,
  vdsinaPayNotice,
  type VdsinaCheck,
  type VdsinaForecast,
} from "../hosting-billing";
import { formatAdminNotice } from "../notify-format";

/** Ответы API VDSina — по документации (public_api.pdf): status/status_msg/data. */
function fakeFetch(routes: Record<string, { status: number; body: unknown }>) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const impl = async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, headers: init.headers });
    const path = url.replace("https://userapi.vdsina.ru", "");
    const r = routes[path] ?? { status: 404, body: { status: "error" } };
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  };
  return { impl, calls };
}

const ok = (data: unknown) => ({ status: 200, body: { status: "ok", status_msg: "", data } });

/** 13.12.2026, владелец: «надо сделать увед» — хостинг РФ не должен выключиться молча. */
describe("оплата хостинга РФ (VDSina)", () => {
  test("без токена — молчим и никуда не ходим", async () => {
    const f = fakeFetch({});
    expect(await fetchVdsinaForecast("", f.impl)).toEqual({ ok: false, reason: "no_token" });
    expect(f.calls).toHaveLength(0);
  });

  test("прогноз и баланс; токен — как есть, без Bearer", async () => {
    const f = fakeFetch({
      "/v1/account": ok({ account: { id: 7, name: "a7" }, created: "2014-11-19 15:28:42", forecast: "2026-12-18", can: {} }),
      "/v1/account.balance": ok({ real: 2818, bonus: "1240", partner: 790 }),
    });
    const r = await fetchVdsinaForecast("tok123", f.impl);
    expect(r).toEqual({ ok: true, data: { forecast: "2026-12-18", real: 2818, bonus: 1240 } });
    expect(f.calls.every((c) => c.headers.Authorization === "tok123")).toBe(true);
  });

  test("токен не принят — auth; нет прогноза (нет услуг) — не ошибка", async () => {
    const denied = fakeFetch({ "/v1/account": { status: 401, body: { status: "error" } } });
    expect(await fetchVdsinaForecast("old", denied.impl)).toEqual({ ok: false, reason: "auth" });
    const noServices = fakeFetch({ "/v1/account": ok({ forecast: null }), "/v1/account.balance": ok({}) });
    expect(await fetchVdsinaForecast("t", noServices.impl)).toEqual({ ok: true, data: { forecast: null, real: null, bonus: null } });
  });

  test("дни считаются по Москве: 00:30 МСК — уже новый день", () => {
    const now = new Date("2026-12-13T21:30:00Z"); // 14.12 00:30 МСК
    expect(moscowDay(now)).toBe("2026-12-14");
    expect(daysUntilForecast("2026-12-18", now)).toBe(4);
    expect(daysUntilForecast("2026-12-14", now)).toBe(0);
  });

  const at = (iso: string) => new Date(iso);
  const check = (forecast: string): VdsinaCheck => ({ ok: true, data: { forecast, real: 950, bonus: 0 } });

  test("≤ 5 дней — увед в «Сделать», раз в сутки и не ночью", () => {
    const noon = at("2026-12-13T09:00:00Z"); // 12:00 МСК
    const plan = hostingAlertPlan(check("2026-12-18"), {}, noon);
    expect(plan?.kind).toBe("pay");
    expect(plan?.opts.topic).toBe("action");
    expect(formatAdminNotice(plan!.notice)).toMatch(/^🟠 [\s\S]*осталось 5 дн\.[\s\S]*Баланс: 950 ₽/);
    expect(plan?.opts.rows?.[0][0].url).toBe("https://cp.vdsina.ru");
    // Уже звали сегодня — не повторяем; ночью (до 10:00 МСК) — ждём утра.
    expect(hostingAlertPlan(check("2026-12-18"), { lastAlertDay: "2026-12-13" }, noon)).toBeNull();
    expect(hostingAlertPlan(check("2026-12-18"), {}, at("2026-12-13T05:00:00Z"))).toBeNull();
    // Денег больше чем на 5 дней — тихо.
    expect(hostingAlertPlan(check("2026-12-25"), {}, noon)).toBeNull();
    expect(hostingAlertPlan(check("2026-12-25"), {}, noon, 14)?.kind).toBe("pay");
  });

  test("сегодня, завтра и «уже прошло» — разными словами", () => {
    const d = { forecast: "2026-12-13", real: null, bonus: null };
    const text = (data: VdsinaForecast, days: number) => formatAdminNotice(vdsinaPayNotice(data, days));
    expect(text(d, 0)).toMatch(/^🔴 [\s\S]*только на сегодня/);
    expect(text({ ...d, forecast: "2026-12-14" }, 1)).toContain("до завтра (14.12)");
    expect(text(d, -2)).toContain("может быть уже выключен");
    // HTML для Telegram: только наши теги, без голых < >.
    expect(text(d, 3).replace(/<\/?b>/g, "")).not.toMatch(/[<>]/);
  });

  test("не смогли спросить — раз в сутки тихо в «Систему»; без токена — ничего", () => {
    const noon = at("2026-12-13T09:00:00Z");
    const plan = hostingAlertPlan({ ok: false, reason: "auth" }, {}, noon);
    // Тему и тишину даёт сам увед: «СИСТЕМА» без 🟠/🔴.
    expect(plan?.notice).toMatchObject({ zone: "СИСТЕМА", marker: "waiting" });
    expect(formatAdminNotice(plan!.notice)).toContain("Токен для доступа через публичный API");
    expect(hostingAlertPlan({ ok: false, reason: "auth" }, { lastFailDay: "2026-12-13" }, noon)).toBeNull();
    expect(hostingAlertPlan({ ok: false, reason: "no_token" }, {}, noon)).toBeNull();
  });

  test("состояние: день уведа помечаем, только если увед ушёл; экран «Система» читает прогноз", () => {
    const now = at("2026-12-13T09:00:00Z");
    const c = check("2026-12-18");
    const plan = hostingAlertPlan(c, {}, now);
    const sent = nextHostingState({}, c, plan, now);
    expect(sent.lastAlertDay).toBe("2026-12-13");
    expect(sent.vdsina?.forecast).toBe("2026-12-18");
    expect(nextHostingState({}, c, null, now).lastAlertDay).toBeUndefined();
    const failed = nextHostingState(sent, { ok: false, reason: "network" }, null, now);
    expect(failed.lastError?.reason).toBe("network");
    expect(failed.vdsina?.forecast).toBe("2026-12-18");

    expect(hostingBillingView(sent, now)).toMatchObject({ provider: "vdsina", balance: 950, daysLeft: 5, forecast: "2026-12-18" });
    expect(hostingBillingView(null, now)).toBeNull();
  });

  test("монитор TG-бота не ходит в мёртвые API (Hetzner 401, старый вход VDSina 403)", () => {
    const hub = readFileSync(join(__dirname, "../../tg/admin/hub-system.ts"), "utf8");
    expect(hub).not.toContain("api.hetzner.cloud");
    expect(hub).not.toContain("api2.vdsina.ru");
    expect(hub).toContain("fetchVdsinaForecast(");
    const route = readFileSync(join(__dirname, "../../../src/app/api/twa/system/route.ts"), "utf8");
    expect(route).not.toContain("api.hetzner.cloud");
    expect(route).not.toContain("VDSINA_PASSWORD");
    expect(route).toContain("hostingBillingView(");
  });
});
