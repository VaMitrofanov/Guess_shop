import { homeBackground, homeTodo, rateCalc } from "@/lib/home-sections";
import type { FirstInLine, FirstInLineOrder } from "@/types/first-in-line";
import type { RbxrubyOverviewView } from "@/lib/rbxruby-view";

const row = (id: string, reason: FirstInLineOrder["reason"], extra: Partial<FirstInLineOrder> = {}): FirstInLineOrder => ({
  id, wbCode: id.toUpperCase(), robloxUsername: null, amount: 1000, gross: 1429, lane: "WB", status: "PENDING",
  since: "2026-11-27T10:00:00Z", createdAt: "2026-11-27T10:00:00Z", gamepassId: "1", gamepassIds: ["1"], note: null, reason, ...extra,
});
const first: FirstInLine = {
  rows: [row("a", "rush", { rush: { count: 6, channels: ["WB"], lastAt: "2026-11-29T05:00:00Z", quote: null, via: "chat" } }), row("b", "rush"), row("c", "direct"), row("d", "asks")],
  total: 4, pinned: 0, direct: 1, rush: 2, asks: 1, rebuy: 0, gross: 0,
};

describe("главная «Сейчас» — полосы", () => {
  it("«Сделать»: коды и прямые всегда, пустые группы прячем, RBXRUBY-кнопка — только по готовым", () => {
    const todo = homeTodo({ first, codes: { toIssue: [], toIssueTotal: 0, awaitingPayment: 0 }, rbx: null, buyable: (ids) => ids.filter((id) => id === "a") });
    expect(todo.map((s) => s.id)).toEqual(["codes", "rush", "direct"]);
    expect(todo.find((s) => s.id === "rush")?.line).toContain("A — 6 сообщений");
    expect(todo.find((s) => s.id === "rush")?.rbxIds).toEqual(["a"]);
    expect(todo.find((s) => s.id === "codes")?.hot).toBe(false);
  });
  it("«В фоне»: скрытые игры с долей написанных", () => {
    const rbx = { hidden: { count: 32, robux: 31400, nudged: 8 } } as unknown as RbxrubyOverviewView;
    const bg = homeBackground({ first, codes: null, rbx, wbClaims: 2, awaitingPass: { orders: 75, stale: 41 } });
    expect(bg.map((s) => s.id)).toEqual(["hidden", "asks", "wbReturns", "awaitingPass"]);
    expect(bg[0].progress).toBeCloseTo(0.25);
  });
  it("расчёт по цене: стоимость и покрытие баланса", () => {
    const rbx = { audit: { ready: { pass: 71037 } }, balance: 38.42, offers: [{ rate: 2.9, robux: 22, maxOne: 8 }], maxRate: 3 } as unknown as RbxrubyOverviewView;
    expect(rateCalc(rbx, 3).usd).toBe(213.11);
    expect(rateCalc(rbx, 3.3).usd).toBe(234.42);
    expect(rateCalc(rbx, 3).cover).toBe(18);
  });
});
