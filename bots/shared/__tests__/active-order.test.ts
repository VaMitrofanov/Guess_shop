import fs from "fs";
import path from "path";
import {
  ACTIVE_ORDER_STATUSES,
  CHANGEABLE_ORDER_STATUSES,
  STALE_PAYMENT_MS,
  findLiveOrders,
  findRelevantOrder,
  isLiveOrder,
  orderPickerLabel,
  pickRelevantLiveOrder,
} from "../active-order";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms);
const H = 60 * 60 * 1000;

type Row = { id: string; userId: string; status: string; createdAt: Date };
type Where = { userId: string; status?: string | { in: string[] } };

function fakeDb(rows: Row[]) {
  const match = (row: Row, where: Where) =>
    row.userId === where.userId &&
    (where.status === undefined ||
      (typeof where.status === "string" ? row.status === where.status : where.status.in.includes(row.status)));
  const byFresh = (a: Row, b: Row) => b.createdAt.getTime() - a.createdAt.getTime();
  return {
    wbOrder: {
      findMany: async ({ where }: { where: Where }) => rows.filter((r) => match(r, where)).sort(byFresh),
      findFirst: async ({ where }: { where: Where }) => rows.filter((r) => match(r, where)).sort(byFresh)[0] ?? null,
    },
  };
}

describe("живой заказ — одно правило для ботов и сайта", () => {
  it("брошенная оплата старше 2 ч — не живая, свежая — живая", () => {
    expect(isLiveOrder({ status: "PAYMENT_PENDING", createdAt: ago(STALE_PAYMENT_MS + 1000) }, NOW)).toBe(false);
    expect(isLiveOrder({ status: "AWAITING_PAYMENT", createdAt: ago(10 * 60 * 1000) }, NOW)).toBe(true);
    // Заказ, который ждёт геймпасс, живой сколько угодно долго.
    expect(isLiveOrder({ status: "AWAITING_GAMEPASS", createdAt: ago(30 * 24 * H) }, NOW)).toBe(true);
    expect(isLiveOrder({ status: "COMPLETED", createdAt: ago(1000) }, NOW)).toBe(false);
  });

  it("брошенная прямая оплата не закрывает собой заказ WB, который ждёт геймпасс", async () => {
    const db = fakeDb([
      { id: "wb", userId: "u", status: "AWAITING_GAMEPASS", createdAt: ago(5 * H) },
      { id: "dir", userId: "u", status: "PAYMENT_PENDING", createdAt: ago(3 * H) },
    ]);
    expect((await findRelevantOrder(db, "u", NOW))?.id).toBe("wb");
    expect((await findLiveOrders(db, "u", NOW)).map((o) => o.id)).toEqual(["wb"]);
  });

  it("сначала заказ, который ждёт действия покупателя, потом тот, что в работе", () => {
    const picked = pickRelevantLiveOrder(
      [
        { id: "new-pending", status: "PENDING", createdAt: ago(1 * H) },
        { id: "old-awaiting", status: "AWAITING_GAMEPASS", createdAt: ago(9 * H) },
      ],
      NOW,
    );
    expect(picked?.id).toBe("old-awaiting");
  });

  it("живых нет — последний выкупленный, иначе просто последний", async () => {
    const db = fakeDb([
      { id: "done", userId: "u", status: "COMPLETED", createdAt: ago(48 * H) },
      { id: "rej", userId: "u", status: "REJECTED", createdAt: ago(1 * H) },
    ]);
    expect((await findRelevantOrder(db, "u", NOW))?.id).toBe("done");
    const onlyRejected = fakeDb([{ id: "rej", userId: "u", status: "REJECTED", createdAt: ago(1 * H) }]);
    expect((await findRelevantOrder(onlyRejected, "u", NOW))?.id).toBe("rej");
  });

  it("после отказа пасс можно сменить, после выкупа — нет", () => {
    expect(CHANGEABLE_ORDER_STATUSES).toContain("REJECTED");
    expect(CHANGEABLE_ORDER_STATUSES).not.toContain("COMPLETED");
    expect(ACTIVE_ORDER_STATUSES).not.toContain("REJECTED");
  });

  it("подпись в списке выбора", () => {
    expect(orderPickerLabel({ wbCode: "ABC1234", amount: 1000, robloxUsername: "Player_2014" })).toBe("ABC1234 · 1000 R$ · Player_2014");
    expect(orderPickerLabel({ wbCode: "DIR-XYZ", amount: 500, probableNick: "kid" })).toBe("Прямой · 500 R$ · kid");
    expect(orderPickerLabel({ wbCode: "ABC1234", amount: 800 })).toBe("ABC1234 · 800 R$ · ник не указан");
  });

  it("сторож: боты и сайт не заводят свою копию правила", () => {
    const root = path.join(__dirname, "..", "..", "..");
    const tg = fs.readFileSync(path.join(root, "bots/tg/handlers.ts"), "utf8");
    const vk = fs.readFileSync(path.join(root, "bots/vk/handlers.ts"), "utf8");
    const site = fs.readFileSync(path.join(root, "src/lib/active-order.ts"), "utf8");
    for (const src of [tg, vk]) {
      expect(src).toContain('from "../shared/active-order"');
      expect(src).not.toMatch(/const (VK_)?ACTIVE_STATUSES\s*:/);
      expect(src).not.toMatch(/const (VK_)?CHANGEABLE_ORDER_STATUSES\s*:/);
    }
    expect(site).toContain('from "../../bots/shared/active-order"');
    expect(site).not.toMatch(/2 \* 60 \* 60 \* 1000/);
  });
});
