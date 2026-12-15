import { readFileSync } from "fs";
import { join } from "path";
import {
  parseGamepassCard,
  readGamepassCard,
  readUserById,
  readUserByName,
  type RobloxHttp,
} from "../roblox-reads";

/**
 * Один клиент чтений Roblox для сайта и ботов (находка №7 ультра-ревью 12.12).
 * Транспорты разные (бюджет ожидания), адреса и разбор — здесь одни.
 */
function fakeHttp(routes: Record<string, unknown>, calls: string[] = []): RobloxHttp {
  const answer = async (url: string) => {
    calls.push(url);
    const hit = Object.keys(routes).find((key) => url.includes(key));
    return hit ? { ok: true, status: 200, body: routes[hit] } : { ok: false, status: 404, body: null };
  };
  return { getJson: answer, postJson: (url) => answer(url) };
}

describe("roblox-reads", () => {
  test("карточка пасса: цена, продажа, владелец из product-info", async () => {
    const calls: string[] = [];
    const http = fakeHttp({
      "/product-info": {
        TargetId: 1955617429,
        Name: "Joost",
        Creator: { Id: 2548828272, Name: "kiiruxaa" },
        PriceInRobux: 1715,
        IsForSale: true,
      },
    }, calls);
    await expect(readGamepassCard(http, "1955617429")).resolves.toEqual({
      id: "1955617429",
      name: "Joost",
      price: 1715,
      creatorId: 2548828272,
      creatorName: "kiiruxaa",
      isActive: true,
    });
    expect(calls).toEqual(["https://apis.roblox.com/game-passes/v1/game-passes/1955617429/product-info"]);
  });

  test("снятый с продажи: цена null → 0 и isActive=false", () => {
    expect(parseGamepassCard({ TargetId: 1, PriceInRobux: null, IsForSale: false })).toMatchObject({
      price: 0,
      isActive: false,
    });
    expect(parseGamepassCard({ errors: [] })).toBeNull();
  });

  test("мусорный id не уходит в Roblox", async () => {
    const calls: string[] = [];
    await expect(readGamepassCard(fakeHttp({}, calls), "12a")).resolves.toBeNull();
    expect(calls).toEqual([]);
  });

  test("ник и id: каноническое имя и молчание сети = null", async () => {
    const http = fakeHttp({
      "usernames/users": { data: [{ id: 7, name: "Momiksy", displayName: "M", requestedName: "momiksy" }] },
      "/v1/users/7": { id: 7, name: "Momiksy", displayName: "M", description: "hi", created: "2020-01-01" },
    });
    await expect(readUserByName(http, " momiksy ")).resolves.toEqual({
      id: 7, name: "Momiksy", displayName: "M", requestedName: "momiksy",
    });
    await expect(readUserById(http, 7)).resolves.toMatchObject({ name: "Momiksy", description: "hi" });
    const dead: RobloxHttp = { getJson: async () => null, postJson: async () => null };
    await expect(readUserByName(dead, "x")).resolves.toBeNull();
    await expect(readUserById(dead, 7)).resolves.toBeNull();
  });

  test("сайт не держит своих адресов карточки пасса и профиля — только общий модуль", () => {
    const site = readFileSync(join(__dirname, "../../../src/lib/roblox.ts"), "utf8");
    expect(site).toContain("roblox-reads");
    expect(site).not.toMatch(/game-passes\/\$\{gamepassId\}\/product-info/);
    expect(site).not.toContain("users.roblox.com/v1/usernames/users");
    expect(site).not.toContain("avatar-headshot");
  });
});

test("не подтверждаем другой пасс, неизвестную продажу или отсутствующую цену", () => {
  const pass = { TargetId: 7, PriceInRobux: 715, IsForSale: true };
  expect(parseGamepassCard(pass, "8")).toBeNull();
  expect(parseGamepassCard({ ...pass, IsForSale: undefined }, "7")).toBeNull();
  expect(parseGamepassCard({ ...pass, PriceInRobux: null }, "7")).toBeNull();
});
