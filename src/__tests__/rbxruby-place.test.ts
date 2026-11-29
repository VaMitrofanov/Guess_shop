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
  it("закрытая игра — null (RBXRUBY не купит), v1 не спрашиваем", async () => {
    routes["develop.roblox.com"] = () => reply({ rootPlaceId: 1, privacyType: "Private", isActive: true });
    routes["games.roblox.com"] = () => reply({ data: [{ rootPlaceId: 1 }] });
    expect(await rootPlaceOf("1")).toBeNull();
  });
  it("develop не ответил — запасной v1; там 0 — null", async () => {
    routes["develop.roblox.com"] = () => reply({}, false);
    routes["games.roblox.com"] = () => reply({ data: [{ rootPlaceId: 0 }] });
    expect(await rootPlaceOf("2")).toBeNull();
    routes["games.roblox.com"] = () => reply({ data: [{ rootPlaceId: 55 }] });
    expect(await rootPlaceOf("2")).toBe(55);
  });
});
