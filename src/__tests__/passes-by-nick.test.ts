/**
 * Пассы ника для листа заказа (28.12.2026). Раньше их искал адрес донорского
 * аккаунта: он видел только каталог продаж и пропускал закрытые игры.
 */
jest.mock("@/lib/prisma", () => ({ prisma: {} }));
jest.mock("@/lib/twa-auth", () => ({ extractTwaUser: jest.fn(async () => ({ id: "1" })) }));
jest.mock("@/lib/roblox", () => ({ getRobloxUserById: jest.fn() }));
jest.mock("@/lib/roblox-gamepass-search", () => ({ searchForSalePassesByNick: jest.fn() }));
jest.mock("../../bots/shared/flows/order-passes", () => ({ liveOrdersOnPasses: jest.fn(async () => new Map()) }));

import { NextRequest } from "next/server";
import { GET } from "@/app/api/twa/passes-by-nick/route";
import { getRobloxUserById } from "@/lib/roblox";
import { searchForSalePassesByNick } from "@/lib/roblox-gamepass-search";
import { extractTwaUser } from "@/lib/twa-auth";
import { liveOrdersOnPasses } from "../../bots/shared/flows/order-passes";

const search = searchForSalePassesByNick as jest.Mock;
const ask = async (nick: string) => {
  const res = await GET(new NextRequest(`http://localhost/api/twa/passes-by-nick?nick=${encodeURIComponent(nick)}`));
  return { status: res.status, body: await res.json() };
};

describe("пассы по нику", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (extractTwaUser as jest.Mock).mockResolvedValue({ id: "1" });
    search.mockResolvedValue({ status: "ok", resolvedName: "Bobik_2155", passes: [{ gamepassId: 11, name: "Пасс", price: 1429 }] });
  });

  it("чужим не отвечает и Roblox не спрашивает", async () => {
    (extractTwaUser as jest.Mock).mockResolvedValue(null);
    expect((await ask("bobik_2155")).status).toBe(401);
    expect(search).not.toHaveBeenCalled();
  });

  it.each(["bobik_2155", "@bobik_2155", "  bobik_2155 "])("понимает «%s»", async (nick) => {
    const { status, body } = await ask(nick);
    expect(status).toBe(200);
    expect(search).toHaveBeenCalledWith("bobik_2155");
    expect(body).toEqual({ username: "Bobik_2155", gamepasses: [{ gamepassId: 11, name: "Пасс", price: 1429, existingOrder: null }] });
  });

  it("понимает ссылку на профиль, в том числе с языком", async () => {
    (getRobloxUserById as jest.Mock).mockResolvedValue({ name: "bobik_2155" });
    expect((await ask("https://www.roblox.com/ru/users/12345/profile")).status).toBe(200);
    expect(getRobloxUserById).toHaveBeenCalledWith("12345");
    expect(search).toHaveBeenCalledWith("bobik_2155");
  });

  it("показывает, в каком живом заказе пасс уже стоит", async () => {
    (liveOrdersOnPasses as jest.Mock).mockResolvedValue(new Map([["11", { wbCode: "TESTA01" }]]));
    expect((await ask("bobik_2155")).body.gamepasses[0].existingOrder).toEqual({ wbCode: "TESTA01" });
  });

  it("«ника нет», «не ник» и «Roblox молчит» — три разных ответа", async () => {
    expect(await ask("не ник")).toMatchObject({ status: 400, body: { error: expect.stringContaining("латинских") } });
    search.mockResolvedValue({ status: "user_not_found" });
    expect(await ask("nobody_here")).toMatchObject({ status: 404, body: { error: expect.stringContaining("не найден") } });
    search.mockResolvedValue({ status: "error" });
    expect(await ask("bobik_2155")).toMatchObject({ status: 502, body: { error: expect.stringContaining("не ответил") } });
  });
});
