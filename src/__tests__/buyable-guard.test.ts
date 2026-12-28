/**
 * Проблемный заказ невозможно выкупить (24.10.2026).
 *
 * Случай JR7HTSW: покупатель открыл возврат на WB, алерт пришёл, а заказ
 * остался в очереди выкупа — автобай отличить его от обычного не мог.
 * Тест сторожит две вещи:
 *  1. каждое событие «деньги уходят от нас» ставит заморозку;
 *  2. каждый путь, который тратит робуксы или отмечает выкуп, проверяет
 *     `assertOrderBuyable` ДО траты.
 */

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import {
  assertOrderBuyable,
  findHardProblem,
  holdForProblem,
  problemHoldReason,
} from "@/lib/order-hold";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

/** Кусок файла от `start` до следующего `end` (или до конца). */
function block(src: string, start: string, end?: string): string {
  const from = src.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  const to = end ? src.indexOf(end, from + start.length) : -1;
  return src.slice(from, to > -1 ? to : undefined);
}

function expectGuardBefore(src: string, spend: string, guard = "assertOrderBuyable") {
  const g = src.indexOf(guard);
  const s = src.indexOf(spend);
  expect(g).toBeGreaterThan(-1);
  expect(s).toBeGreaterThan(-1);
  expect(g).toBeLessThan(s);
}

describe("пути выкупа под гардом", () => {
  const buyout = read("bots/shared/commands/buyout.ts");
  const passes = read("bots/shared/commands/passes.ts");
  const key = read("src/app/api/twa/orders/_actions/key.ts");

  it("гард один на «Выкуплено» и на отметку части", () => {
    expect(block(buyout, "async function buyoutRefusal(", "const asSeen")).toContain("assertOrderBuyable(db, order.id)");
  });

  it("«Выкуплено»: и админка, и кнопка в Telegram зовут команду под гардом", () => {
    expectGuardBefore(block(buyout, "export async function completeOrder(", "export async function markOrderPart("), "closeBought(db, order", "await buyoutRefusal(db, order)");
    expect(read("src/app/api/twa/orders/_actions/commands.ts")).toContain("await completeOrder(prisma, { orderId, by })");
    expect(block(read("bots/tg/handlers.ts"), 'if (data.startsWith("admin_ok:"))').slice(0, 3000)).toContain("await completeOrder(db, { orderId, by })");
  });

  it("отметка части набора", () => {
    expectGuardBefore(block(buyout, "export async function markOrderPart("), "db.wbOrderGamepass.update(", "await buyoutRefusal(db, order)");
  });

  it("перенос в «Готово» — тоже под гардом", () => {
    expectGuardBefore(block(read("bots/shared/commands/place.ts"), 'if (to === "COMPLETED") {'), "closeBought(db, order");
  });

  it("привязка пасса и создание по ключу (ставят в очередь)", () => {
    expect(block(passes, "async function passRefusal(", "export async function attachGamepass(")).toContain("assertOrderBuyable(db, order.id");
    expectGuardBefore(block(passes, "export async function attachGamepass("), "putPassesOnOrder(", "await passRefusal(db, order)");
    expectGuardBefore(block(key, "const createByKey"), "createPassesWithKey({", "await keyRefusal(order)");
    expect(block(key, "async function keyRefusal(", "async function nickByKey(")).toContain("assertOrderBuyable(prisma, order.id");
  });

  it("автовыкуп RBXRUBY — единственный, кто тратит робуксы сам", () => {
    const engine = read("src/lib/rbxruby-buyout.ts");
    // Гард стоит в `prepare` первым делом; отправка идёт только с тем, что он вернул.
    expectGuardBefore(block(engine, "async function prepare("), "await checkPass(c)");
    const sends = engine.match(/(?<!function )\bsubmit\((?:c|[a-z]+), [^)]*/g) ?? [];
    expect(sends.length).toBeGreaterThan(0);
    for (const call of sends) expect(call).toContain("prep.pass");
  });

  it("своей покупки пасса в проекте нет — ни с cookie донора, ни через браузер", () => {
    // Выкуп через донора удалён 28.12.2026: тратил робуксы раньше, чем писал об этом
    // в базу. Вернуться он может только новым решением владельца и новым стражем здесь.
    const files = ["src", "bots"].flatMap((dir) =>
      (readdirSync(join(process.cwd(), dir), { recursive: true }) as string[])
        .filter((f) => /\.tsx?$/.test(f) && !f.includes("node_modules") && !f.includes("__tests__"))
        .map((f) => join(dir, f)));
    expect(files.length).toBeGreaterThan(500);
    const spenders = files.filter((f) => /v1\/purchases|purchaseGamepass|robloxCookie|drainCookie/.test(read(f)));
    expect(spenders).toEqual([]);
  });
});

describe("события «деньги уходят» ставят заморозку", () => {
  const sync = read("bots/shared/wb-sync/claims.ts");
  const orders = read("bots/shared/wb-sync/orders.ts");

  it("заявка на возврат на WB", () => {
    const claims = block(sync, "async function syncBuyerClaims", "function claimSearchLines");
    expectGuardBefore(claims, "notifyWbBuyerClaim(", "claimHold(");
    expect(sync).toContain('holdForProblem(db, { wbCode: code, kind: refunded ? "WB_CLAIM_REFUNDED" : kind');
  });

  it("отказ в возврате заморозку не снимает", () => {
    const claims = block(sync, "async function syncBuyerClaims", "function claimSearchLines");
    expect(claims).not.toContain("releaseByCode");
  });

  it("отмена на WB — на всех исходах, кроме выкупленного", () => {
    const cancel = block(orders, "async function propagateCancellation", "async function syncStatuses");
    expect(cancel).toContain('kind: "WB_CANCELLED"');
    expect(cancel).toContain('outcome !== "already_delivered"');
  });

  it("возврат платежа Т-Банка: webhook и ручная кнопка", () => {
    const webhook = read("src/lib/payment-apply.ts");
    expect(webhook).toContain("PAYMENT_PARTIAL_REFUND");
    expect(webhook).toContain("holdForProblem(");
    const refund = read("src/app/api/twa/payments/refund/route.ts");
    expectGuardBefore(refund, "cancelCanonicalTinkoffPayment({", "holdForProblem(");
  });
});

/* ── Логика на подставной базе ──────────────────────────────────────────── */

type Row = Record<string, any>;

function fakeDb(state: {
  order?: Row | null;
  hold?: Row | null;
  code?: Row | null;
  dbs?: Row | null;
  payments?: Row[];
}) {
  const calls: { holds: Row[] } = { holds: [] };
  const db: any = {
    wbOrder: {
      findUnique: async ({ where }: any) => {
        if (!state.order) return null;
        if (where.id && where.id !== state.order.id) return null;
        if (where.wbCode && where.wbCode !== state.order.wbCode) return null;
        return state.order;
      },
      update: async ({ data }: any) => {
        Object.assign(state.order!, data);
        return state.order;
      },
    },
    orderHold: {
      findUnique: async () => state.hold ?? null,
      upsert: async ({ create }: any) => {
        calls.holds.push(create);
        state.hold = { ...create, releasedAt: null };
        return state.hold;
      },
    },
    wbCode: { findUnique: async () => state.code ?? null },
    wbMarketplaceOrder: { findFirst: async () => state.dbs ?? null },
    paymentAttempt: { findMany: async () => state.payments ?? [] },
  };
  return { db, calls, state };
}

const baseOrder = () => ({ id: "o1", wbCode: "JR7HTSW", status: "PENDING", adminNote: null, heldAt: null, heldReason: null });

describe("assertOrderBuyable", () => {
  it("обычный заказ можно выкупать", async () => {
    const { db } = fakeDb({ order: baseOrder() });
    expect(await assertOrderBuyable(db, "o1")).toEqual({ held: false });
  });

  it("открытая заявка на возврат НЕ блокирует — это пометка (11.11.2026)", async () => {
    const { db, calls } = fakeDb({
      order: baseOrder(),
      dbs: { cancelledAt: null, claimOpenedAt: new Date(), claimResolvedAt: null, claimReason: "прошу вернуть деньги" },
    });
    expect((await assertOrderBuyable(db, "o1")).held).toBe(false);
    expect(calls.holds).toHaveLength(0);
  });

  it("админ разморозил вручную — заявка больше не морозит, деньги ушли ПОСЛЕ — морозят (11.11)", async () => {
    const opened = new Date("2026-11-09T00:00:00Z");
    const releasedAt = new Date("2026-11-09T06:00:00Z");
    const dbs = { cancelledAt: null, claimOpenedAt: opened, claimResolvedAt: null, claimReason: "не приходят рб" };
    const manual = { releasedAt, releasedBy: "Demid", manualReleaseAt: releasedAt };
    const human = fakeDb({ order: baseOrder(), dbs, hold: manual });
    expect((await assertOrderBuyable(human.db, "o1")).held).toBe(false);
    expect(human.calls.holds).toHaveLength(0);
    // Даже заявка, открытая уже после разморозки, решение админа не отменяет.
    const later = fakeDb({ order: baseOrder(), dbs: { ...dbs, claimOpenedAt: new Date("2026-11-10T00:00:00Z") }, hold: manual });
    expect((await assertOrderBuyable(later.db, "o1")).held).toBe(false);
    // Отмена на WB, которую админ уже видел, — его решение.
    const seenCancel = fakeDb({ order: baseOrder(), dbs: { ...dbs, cancelledAt: new Date("2026-11-09T03:00:00Z") }, hold: manual });
    expect((await assertOrderBuyable(seenCancel.db, "o1")).held).toBe(false);
    // Отмена ПОСЛЕ разморозки — деньги ушли, морозим снова.
    const freshCancel = fakeDb({ order: baseOrder(), dbs: { ...dbs, cancelledAt: new Date("2026-11-10T03:00:00Z") }, hold: manual });
    expect((await assertOrderBuyable(freshCancel.db, "o1")).held).toBe(true);
    expect(freshCancel.state.order!.adminNote).toContain("размораживали вручную");
  });

  it("решённая заявка (отказ в возврате) сама по себе не блокирует — решает человек", async () => {
    const { db } = fakeDb({
      order: baseOrder(),
      dbs: { cancelledAt: null, claimOpenedAt: new Date(), claimResolvedAt: new Date(), claimReason: null },
    });
    expect((await assertOrderBuyable(db, "o1")).held).toBe(false);
  });

  it("отмена на WB, аннулированный код, полный возврат платежа", async () => {
    for (const extra of [
      { dbs: { cancelledAt: new Date() } },
      { code: { status: "REVOKED" } },
      { payments: [{ status: "REFUNDED" }] },
    ]) {
      const { db } = fakeDb({ order: baseOrder(), ...extra });
      expect((await assertOrderBuyable(db, "o1")).held).toBe(true);
    }
  });

  it("частичный возврат — мягкая проблема: блокирует только заморозка", async () => {
    const { db } = fakeDb({ order: baseOrder(), payments: [{ status: "PARTIALLY_REFUNDED" }] });
    expect((await assertOrderBuyable(db, "o1")).held).toBe(false);
  });

  it("заморозка блокирует, как и раньше", async () => {
    const { db } = fakeDb({ order: { ...baseOrder(), heldAt: new Date(), heldReason: "1 звезда" } });
    const res = await assertOrderBuyable(db, "o1");
    expect(res.held).toBe(true);
  });

  it("отклонённый заказ не выкупается, но привязка пасса его поднимает", async () => {
    const { db } = fakeDb({ order: { ...baseOrder(), status: "REJECTED" } });
    expect((await assertOrderBuyable(db, "o1")).held).toBe(true);
    expect((await assertOrderBuyable(db, "o1", { allowRejected: true })).held).toBe(false);
  });
});

describe("holdForProblem", () => {
  it("морозит по коду, даже если заказа ещё нет", async () => {
    const { db, calls } = fakeDb({ order: null });
    const res = await holdForProblem(db, { wbCode: "jr7htsw", kind: "WB_CANCELLED" });
    expect(res.ok).toBe(true);
    expect(res.awaitingOrder).toBe(true);
    expect(calls.holds[0].wbCode).toBe("JR7HTSW");
  });

  it("заявка, частичный возврат, просьба об отмене — пометка вместо заморозки", async () => {
    for (const kind of ["WB_CLAIM", "PAYMENT_PARTIAL_REFUND", "BUYER_REFUND_REQUEST"] as const) {
      const { db, calls, state } = fakeDb({ order: baseOrder() });
      const res = await holdForProblem(db, { wbCode: "JR7HTSW", kind, detail: "не приходят рб" });
      expect(res.flagged).toBe(true);
      expect(calls.holds).toHaveLength(0);
      expect(state.order!.heldAt).toBeNull();
      expect(state.order!.flaggedAt).toBeInstanceOf(Date);
    }
  });

  it("выкупленный заказ не морозит — тратить уже нечего", async () => {
    const { db, calls } = fakeDb({ order: { ...baseOrder(), status: "COMPLETED" } });
    const res = await holdForProblem(db, { wbCode: "JR7HTSW", kind: "WB_CLAIM" });
    expect(res.alreadyCompleted).toBe(true);
    expect(calls.holds).toHaveLength(0);
  });

  it("причина читается и не длиннее лимита", () => {
    expect(problemHoldReason("WB_CANCELLED")).toBe("Заказ отменён на WB — деньги вернулись покупателю");
    expect(problemHoldReason("WB_CLAIM", "x".repeat(1000)).length).toBeLessThanOrEqual(300);
  });

  it("findHardProblem не видит проблем у чистого заказа", async () => {
    const { db } = fakeDb({ order: baseOrder() });
    expect(await findHardProblem(db, { id: "o1", wbCode: "JR7HTSW" })).toBeNull();
  });
});
