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

import { passBrokenScreen } from "../client-notices";
import { healPassByKey } from "../pass-self-heal";
import { plainText } from "../screen-look";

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
    const price = plainText(passBrokenScreen({ kind: "price", code: "ABC1234", price: 1429, was: 1000 }).text);
    expect(price).toMatch(/Сейчас 1\s000 R\$, а для заказа нужно 1\s429 R\$/u);
    const broken = plainText(passBrokenScreen({ kind: "off_sale", code: "ABC1234", price: 1429 }).text);
    expect(broken).toContain("Включите Item for sale");
    expect(broken).toContain("увидим сами");
    expect(broken).not.toMatch(/дн|час|сутк/);
  });
});
