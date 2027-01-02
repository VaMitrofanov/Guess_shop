/**
 * ↩ Заявка WB на возврат (01.12.2026): отказ, пропажа и повтор закрывают или
 * открывают пометку «Возврат открыт». Случаи — из живых заказов.
 */
import { ackFlags, flagsOf, openFlags, setFlag, syncClaimFlags } from "../order-flags";
import {
  CLAIM_APPROVED, CLAIM_AUTO_ACK, CLAIM_GONE, CLAIM_PENDING, CLAIM_REJECTED,
  claimFlagAction, claimState, claimStep, pickClaims,
} from "../wb-claim-state";

const now = new Date("2026-12-01T08:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
const open = (openedAt: Date, claimStatus: number | null = CLAIM_PENDING) => ({ claimOpenedAt: openedAt, claimStatus, claimResolvedAt: null });
const ctx = { now, listsNonEmpty: true };

describe("pickClaims", () => {
  it("первая — начало спора, последняя — текущее состояние (AGC77PL: отказ → повтор → одобрено)", () => {
    const p = pickClaims([
      { dt: "2026-11-25T20:10:00", status: 2 },
      { dt: "2026-11-24T16:00:00", status: 1 },
    ])!;
    expect(p.first.status).toBe(1);
    expect(p.last.status).toBe(2);
  });
});

describe("claimStep", () => {
  it("новая заявка — может прийти уже решённой", () => {
    expect(claimStep({ claimOpenedAt: null, claimStatus: null, claimResolvedAt: null }, { status: 0 }, ctx))
      .toEqual({ kind: "new", status: 0, decided: false, refunded: false });
    expect(claimStep({ claimOpenedAt: null, claimStatus: null, claimResolvedAt: null }, { status: 2 }, ctx))
      .toMatchObject({ kind: "new", decided: true, refunded: true });
  });

  it("status 1 — это ОТКАЗ, а не «на рассмотрении» (GVD9W9H, KXFGCDH)", () => {
    expect(claimStep(open(daysAgo(10)), { status: CLAIM_REJECTED }, ctx))
      .toEqual({ kind: "decided", status: CLAIM_REJECTED, refunded: false });
  });

  it("одобрение — деньги уходят", () => {
    expect(claimStep(open(daysAgo(1)), { status: CLAIM_APPROVED }, ctx)).toMatchObject({ kind: "decided", refunded: true });
  });

  it("на рассмотрении — ничего не делаем", () => {
    expect(claimStep(open(daysAgo(1)), { status: CLAIM_PENDING }, ctx)).toEqual({ kind: "none" });
  });

  it("пропала из API — закрыта (8SVDTAE: 13.09, ATP4ML6: отозвана через 6 дней)", () => {
    expect(claimStep(open(daysAgo(79)), undefined, ctx)).toEqual({ kind: "gone" });
    expect(claimStep(open(daysAgo(6)), undefined, ctx)).toEqual({ kind: "gone" });
  });

  it("свежую не закрываем, а пустые списки при свежей заявке считаем сбоем WB", () => {
    expect(claimStep(open(new Date(now.getTime() - 10 * 60_000)), undefined, ctx)).toEqual({ kind: "none" });
    expect(claimStep(open(daysAgo(3)), undefined, { now, listsNonEmpty: false })).toEqual({ kind: "none" });
    expect(claimStep(open(daysAgo(40)), undefined, { now, listsNonEmpty: false })).toEqual({ kind: "gone" });
  });

  it("решённая подана заново — снова открыта; отказ → одобрение — новое решение", () => {
    const rejected = { claimOpenedAt: daysAgo(5), claimStatus: CLAIM_REJECTED, claimResolvedAt: daysAgo(4) };
    expect(claimStep(rejected, { status: CLAIM_PENDING }, ctx)).toEqual({ kind: "reopened" });
    expect(claimStep(rejected, { status: CLAIM_APPROVED }, ctx)).toMatchObject({ kind: "decided", refunded: true });
    expect(claimStep(rejected, { status: CLAIM_REJECTED }, ctx)).toEqual({ kind: "none" });
    expect(claimStep(rejected, undefined, ctx)).toEqual({ kind: "none" });
  });
});

describe("claimFlagAction", () => {
  const at = now.toISOString();
  it("открыта или одобрена — пометка нужна", () => {
    expect(claimFlagAction({ claimStatus: 0, claimResolvedAt: null }, undefined)).toBe("add");
    expect(claimFlagAction({ claimStatus: CLAIM_APPROVED, claimResolvedAt: now }, undefined)).toBe("add");
  });
  it("отказ и пропажа гасят пометку, но не ставят новую", () => {
    expect(claimFlagAction({ claimStatus: CLAIM_REJECTED, claimResolvedAt: now }, { ackAt: null })).toBe("ack-rejected");
    expect(claimFlagAction({ claimStatus: CLAIM_GONE, claimResolvedAt: now }, { ackAt: null })).toBe("ack-gone");
    expect(claimFlagAction({ claimStatus: CLAIM_GONE, claimResolvedAt: now }, undefined)).toBe("none");
  });
  it("выкупленный заказ: открытая заявка — пометка (отклонить, пока не поздно), одобренная — поздно", () => {
    expect(claimFlagAction({ claimStatus: 0, claimResolvedAt: null }, undefined, true)).toBe("add");
    expect(claimFlagAction({ claimStatus: CLAIM_APPROVED, claimResolvedAt: now }, undefined, true)).toBe("none");
    expect(claimFlagAction({ claimStatus: CLAIM_REJECTED, claimResolvedAt: now }, { ackAt: null }, true)).toBe("ack-rejected");
  });
  it("claimState — только живое состояние", () => {
    expect(claimState(null)).toBeNull();
    expect(claimState({ claimOpenedAt: now, claimStatus: 0, claimResolvedAt: null })).toBe("open");
    expect(claimState({ claimOpenedAt: now, claimStatus: CLAIM_APPROVED, claimResolvedAt: now })).toBe("approved");
    expect(claimState({ claimOpenedAt: now, claimStatus: CLAIM_REJECTED, claimResolvedAt: now })).toBeNull();
    expect(claimState({ claimOpenedAt: now, claimStatus: CLAIM_GONE, claimResolvedAt: now })).toBeNull();
  });
  it("вернулась — открываем только погашенную синком, решение человека не трогаем", () => {
    expect(claimFlagAction({ claimStatus: 0, claimResolvedAt: null }, { ackAt: at, ackBy: CLAIM_AUTO_ACK.rejected })).toBe("reopen");
    expect(claimFlagAction({ claimStatus: 0, claimResolvedAt: null }, { ackAt: at, ackBy: "Demid" })).toBe("none");
  });
});

describe("syncClaimFlags", () => {
  function fakeDb(mps: any[], orders: any[]) {
    const byId = new Map(orders.map((o) => [o.id, o]));
    return {
      wbMarketplaceOrder: { findMany: async () => mps },
      wbOrder: {
        findMany: async () => orders,
        findUnique: async ({ where }: any) => (where.id ? byId.get(where.id) : orders.find((o) => o.wbCode === where.wbCode)) ?? null,
        update: async ({ where, data }: any) => Object.assign(byId.get(where.id), data),
      },
    } as any;
  }

  it("снимает ложную «Возврат открыт», ставит настоящую, человеческую не трогает", async () => {
    const at = daysAgo(79).toISOString();
    const orders = [
      { id: "a", wbCode: "8SVDTAE", status: "PENDING", flags: [{ kind: "CLAIM", at, detail: "ужасно просто ужасно" }, { kind: "STALE", at }] },
      { id: "b", wbCode: "GVD9W9H", flags: [{ kind: "CLAIM", at, detail: "Возврат товара" }] },
      { id: "c", wbCode: "NEWCLAI", flags: null },
      { id: "d", wbCode: "KEPTBYH", flags: [{ kind: "CLAIM", at, ackAt: at, ackBy: "Demid" }] },
    ];
    const mps = [
      { claimOpenedAt: daysAgo(79), claimReason: "ужасно просто ужасно", claimStatus: CLAIM_GONE, claimResolvedAt: now, wbCode: { code: "8SVDTAE" } },
      { claimOpenedAt: daysAgo(10), claimReason: "Возврат товара", claimStatus: CLAIM_REJECTED, claimResolvedAt: now, wbCode: { code: "GVD9W9H" } },
      { claimOpenedAt: daysAgo(0.1), claimReason: "верните", claimStatus: 0, claimResolvedAt: null, wbCode: { code: "NEWCLAI" } },
      { claimOpenedAt: daysAgo(3), claimReason: "x", claimStatus: 0, claimResolvedAt: null, wbCode: { code: "KEPTBYH" } },
    ];
    const res = await syncClaimFlags(fakeDb(mps, orders), now);
    expect(res).toEqual({ added: 1, acked: 2, reopened: 0 });
    expect(openFlags(orders[0]).map((f) => f.kind)).toEqual(["STALE"]);
    expect(flagsOf(orders[0]).find((f) => f.kind === "CLAIM")?.ackBy).toBe(CLAIM_AUTO_ACK.gone);
    expect(flagsOf(orders[1])[0].ackBy).toBe(CLAIM_AUTO_ACK.rejected);
    expect(openFlags(orders[2]).map((f) => f.kind)).toEqual(["CLAIM"]);
    expect(flagsOf(orders[3])[0].ackBy).toBe("Demid");

    // Покупатель подал снова — пометка, снятая синком, открывается.
    mps[1].claimStatus = 0;
    mps[1].claimResolvedAt = null;
    expect((await syncClaimFlags(fakeDb(mps, orders), now)).reopened).toBe(1);
    expect(openFlags(orders[1]).map((f) => f.kind)).toEqual(["CLAIM"]);
  });

  it("setFlag/ackFlags по-прежнему совместимы с автоснятием", async () => {
    const order: any = { id: "o", wbCode: "X1", flags: null };
    const db: any = { wbOrder: { findUnique: async () => order, update: async ({ data }: any) => Object.assign(order, data) } };
    await setFlag(db, { wbCode: "X1", kind: "CLAIM", detail: "d" });
    await ackFlags(db, { orderId: "o", actor: CLAIM_AUTO_ACK.rejected, kind: "CLAIM" });
    expect(order.flaggedAt).toBeNull();
  });
});
