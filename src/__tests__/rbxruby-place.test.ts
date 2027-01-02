/**
 * Плейс игры по universe (29.11.2026, FSMYG5V): `games/v1/games` прячет открытую игру без анкеты
 * возраста как «[TITLE UNAVAILABLE]» (rootPlaceId 0), а RBXRUBY пасс на ней видит. Берём плейс из
 * develop API (privacyType + rootPlaceId); закрытая игра — по-прежнему «скрыта».
 */
jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("@/lib/prisma", () => ({ prisma: {} }));

import { rootPlaceOf } from "@/lib/rbxruby-buyout";

const reply = (body: unknown, ok = true) => Promise.resolve({ ok, json: async () => body } as Response);
let routes: Record<string, () => Promise<Response>> = {};
beforeEach(() => {
  routes = {};
  global.fetch = jest.fn((url: string | URL | Request) => {
    const u = String(url);
    const key = Object.keys(routes).find((k) => u.includes(k));
    return key ? routes[key]() : Promise.reject(new Error(`no route ${u}`));
  }) as unknown as typeof fetch;
});

describe("rootPlaceOf", () => {
  it("открытая игра, которую v1 прячет, — плейс из develop API", async () => {
    routes["develop.roblox.com"] = () => reply({ rootPlaceId: 14375764626, privacyType: "Public", isActive: true });
    routes["games.roblox.com"] = () => reply({ data: [{ rootPlaceId: 0, name: "[TITLE UNAVAILABLE]" }] });
    expect(await rootPlaceOf("4968487472")).toBe(14375764626);
  });
  // 11.12.2026: закрытая игра RBXRUBY не мешает — 38 из 59 выкупов API были с
  // закрытых плейсов. До этого здесь было null («RBXRUBY не купит») без проверки.
  it("закрытая игра — тоже плейс, v1 не спрашиваем", async () => {
    let v1 = false;
    routes["develop.roblox.com"] = () => reply({ rootPlaceId: 7, privacyType: "Private", isActive: false });
    routes["games.roblox.com"] = () => { v1 = true; return reply({ data: [{ rootPlaceId: 0 }] }); };
    expect(await rootPlaceOf("1")).toBe(7);
    expect(v1).toBe(false);
  });
  it("develop не ответил — запасной v1; там 0 — null", async () => {
    routes["develop.roblox.com"] = () => reply({}, false);
    routes["games.roblox.com"] = () => reply({ data: [{ rootPlaceId: 0 }] });
    expect(await rootPlaceOf("2")).toBeNull();
    routes["games.roblox.com"] = () => reply({ data: [{ rootPlaceId: 55 }] });
    expect(await rootPlaceOf("2")).toBe(55);
  });
});
