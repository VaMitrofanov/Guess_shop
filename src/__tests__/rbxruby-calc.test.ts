/** 📐 «Расчёт RBXRUBY» (30.11.2026): сколько заказов можно отдать и сколько денег по каждому курсу. */
import { rbxrubyTheory } from "@/lib/home-sections";
import type { RbxrubyOverviewView } from "@/lib/rbxruby-view";

const overview = (balance: number) => ({
  balance,
  settings: { maxRate: 3.2 },
  offers: [{ rate: 2.9, robux: 3000, sellers: 2, maxOne: 2000, usable: true }, { rate: 3.6, robux: 9000, sellers: 1, maxOne: 9000, usable: false }],
  maxRate: 3.2,
  audit: { at: "2026-11-30T07:00:00Z", ms: 1, rate: 3.2, total: 79, ready: { count: 10, robux: 6000, pass: 8575, usd: 27.44 }, reasons: [{ why: "игра скрыта", count: 25, robux: 1 }], rows: [] },
}) as unknown as RbxrubyOverviewView;

describe("rbxrubyTheory", () => {
  it("курсы: стандартные, 4 и потолок; деньги = пассы × курс; сколько докинуть", () => {
    const t = rbxrubyTheory(overview(10))!;
    expect(t.rates.map((r) => r.rate)).toEqual([3, 3.2, 3.3, 3.5, 3.8, 4]);
    const r3 = t.rates.find((r) => r.rate === 3)!;
    expect(r3.usd).toBe(25.73);
    expect(r3.lack).toBe(15.73);
    expect(r3.stock).toBe(3000);
    expect(t.rates.find((r) => r.rate === 3.2)!.current).toBe(true);
    expect(t.count).toBe(10);
    expect(t.total).toBe(79);
  });

  it("баланса хватает — докидывать нечего", () => {
    expect(rbxrubyTheory(overview(100))!.rates.every((r) => r.lack === 0)).toBe(true);
  });

  it("проверки очереди нет — блока нет", () => {
    expect(rbxrubyTheory({ ...overview(1), audit: null } as unknown as RbxrubyOverviewView)).toBeNull();
  });
});
