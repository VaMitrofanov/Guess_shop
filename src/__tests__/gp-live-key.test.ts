/**
 * 12.12.2026 (заказ на 1000): живая проверка пасса запоминалась по номеру заказа.
 * Админ заменил пасс 429 R$ на 1429 R$, а карточка до перезапуска TWA так и
 * показывала «⚠ цена пасса 429 R$ ≠ 1 429 R$». Ключ — заказ вместе с пассом.
 */
import { readFileSync } from "fs";
import path from "path";
import { gpLiveKey } from "@/lib/gp-live-key";

describe("gpLiveKey", () => {
  it("смена пасса меняет ключ — проверка спрашивается заново", () => {
    const before = gpLiveKey({ id: "o1", gamepassUrl: "https://www.roblox.com/game-pass/864469445" });
    const after = gpLiveKey({ id: "o1", gamepassUrl: "https://www.roblox.com/game-pass/2118218513" });
    expect(before).not.toBe(after);
  });
  it("снятие разбивки и покупка части меняют ключ", () => {
    const url = "https://www.roblox.com/game-pass/1";
    const split = gpLiveKey({ id: "o1", gamepassUrl: url, splitGamepasses: [{ gamepassId: "1" }, { gamepassId: "2" }] });
    const cleared = gpLiveKey({ id: "o1", gamepassUrl: url, splitGamepasses: [] });
    const bought = gpLiveKey({ id: "o1", gamepassUrl: url, splitGamepasses: [{ gamepassId: "1", purchasedAt: new Date() }, { gamepassId: "2" }] });
    expect(new Set([split, cleared, bought]).size).toBe(3);
  });
  it("строки «Первым делом» — по списку пассов", () => {
    expect(gpLiveKey({ id: "o1", gamepassIds: ["1"] })).not.toBe(gpLiveKey({ id: "o1", gamepassIds: ["2"] }));
  });
  it("тот же заказ с тем же пассом — тот же ключ (лишних запросов нет)", () => {
    const o = { id: "o1", gamepassUrl: "https://www.roblox.com/game-pass/1" };
    expect(gpLiveKey(o)).toBe(gpLiveKey({ ...o }));
  });
});

describe("экраны админки берут живую проверку по ключу заказ+пасс", () => {
  const read = (rel: string) => readFileSync(path.join(__dirname, "..", rel), "utf8");
  for (const rel of [
    "app/twa/_components/screens/OrdersScreen.tsx",
    "app/twa/_components/FirstInLineBlock.tsx",
    "components/admin/first-in-line/first-in-line-panel.tsx",
    "components/admin/orders/orders-workspace.tsx",
  ]) {
    it(rel, () => {
      const src = read(rel);
      expect(src).toContain('import { gpLiveKey } from "@/lib/gp-live-key"');
      // по одному номеру заказа живую проверку больше не читаем
      expect(src).not.toMatch(/live(Map)?\[(order|openOrder|allOrders\[0\]|o)\.id\]/);
      expect(src).not.toMatch(/\(order\.id in live\)|!\(row\.id in live\)/);
    });
  }
});

it("номинал заказа и части входит в ключ", () => {
  const key = (amount: number, part: number) => gpLiveKey({ id: "o", amount, splitGamepasses: [{ gamepassId: "1", amount: part }] });
  expect(new Set([key(500, 500), key(1000, 500), key(1000, 300)]).size).toBe(3);
});
