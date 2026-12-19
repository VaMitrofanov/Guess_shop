const patch = jest.fn(async () => true);
const universeOf = jest.fn(async (): Promise<string | null> => null);
const details = jest.fn(async () => ({ id: "1", name: "P", price: 1429, creatorId: 1, isActive: true }));
jest.mock("../roblox", () => ({
  patchGamePassOnSaleDirect: (...a: unknown[]) => (patch as (...x: unknown[]) => unknown)(...a),
  getGamepassDetails: (...a: unknown[]) => (details as (...x: unknown[]) => unknown)(...a),
  getGamepassUniverseId: (...a: unknown[]) => (universeOf as (...x: unknown[]) => unknown)(...a),
}));
const keys: Record<string, string | null> = {};
jest.mock("../roblox-api-key-store", () => ({
  loadRobloxApiKeyForUser: async (_db: unknown, userId: string) => (keys[userId] ? { key: keys[userId] } : null),
  loadRobloxApiKey: async () => null,
}));

import { healPassByKey, passBrokenText } from "../pass-self-heal";

const noWait = { sleep: async () => undefined };
const db = (universeId: string | null) => ({
  orderEvent: { findUnique: async () => (universeId ? { payload: { universeId } } : null) },
}) as never;

describe("чиним сами", () => {
  beforeEach(() => { patch.mockClear(); universeOf.mockReset(); universeOf.mockResolvedValue(null); keys.u1 = "KEY"; });

  it("ключ есть, пасс создавали мы — PATCH и проверка", async () => {
    expect(await healPassByKey(db("777"), { orderId: "o", userId: "u1", nick: "Kid", gamepassId: "123", price: 1429 }, noWait)).toBe("healed");
    expect(patch).toHaveBeenCalledWith("KEY", "777", 123, 1429);
  });

  it("ключа нет — не трогаем Roblox", async () => {
    keys.u1 = null;
    expect(await healPassByKey(db("777"), { orderId: "o", userId: "u1", nick: "Kid", gamepassId: "123", price: 1429 }, noWait)).toBe("no_key");
    expect(patch).not.toHaveBeenCalled();
  });

  it("пасс делал клиент — игру спрашиваем у Roblox и чиним тем же ключом", async () => {
    universeOf.mockResolvedValueOnce("555");
    expect(await healPassByKey(db(null), { orderId: "o", userId: "u1", nick: "Kid", gamepassId: "123", price: 1429 }, noWait)).toBe("healed");
    expect(patch).toHaveBeenCalledWith("KEY", "555", 123, 1429);
  });

  it("игру пасса не узнать — no_universe, Roblox не трогаем", async () => {
    expect(await healPassByKey(db(null), { orderId: "o", userId: "u1", nick: "Kid", gamepassId: "123", price: 1429 }, noWait)).toBe("no_universe");
    expect(patch).not.toHaveBeenCalled();
  });

  it("Roblox сначала отдаёт старое из кэша — ждём и проверяем ещё раз", async () => {
    details.mockResolvedValueOnce({ id: "1", name: "P", price: 1000, creatorId: 1, isActive: false });
    expect(await healPassByKey(db("777"), { orderId: "o", userId: "u1", nick: "Kid", gamepassId: "123", price: 1429 }, noWait)).toBe("healed");
  });

  it("Roblox принял PATCH, а цена всё равно другая — failed", async () => {
    details.mockResolvedValue({ id: "1", name: "P", price: 1000, creatorId: 1, isActive: true });
    expect(await healPassByKey(db("777"), { orderId: "o", userId: "u1", nick: "Kid", gamepassId: "123", price: 1429 }, noWait)).toBe("failed");
  });

  it("текст клиенту без ключа: без сроков, без номеров заказа", () => {
    details.mockResolvedValue({ id: "1", name: "P", price: 1429, creatorId: 1, isActive: true });
    expect(passBrokenText("price", { price: 1429, was: 1000 })).toMatch(/сейчас 1\s000 R\$, а нужна <b>1\s429 R\$<\/b>/u);
    const broken = passBrokenText("off_sale", { price: 1429 });
    expect(broken).toContain("включите продажу");
    expect(broken).not.toMatch(/дн|час|сутк/);
  });
});
