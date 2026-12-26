/**
 * Карточка «ждёт выкупа» сама идёт за заказом (`order-card-live.ts`, 25.12.2026).
 * База — в памяти, подменён только Telegram.
 */
const send = jest.fn();
const edit = jest.fn();
jest.mock("../notify", () => ({
  ...jest.requireActual("../notify"),
  tgSend: (...args: unknown[]) => send(...args),
  tgEdit: (...args: unknown[]) => edit(...args),
}));
jest.mock("../buyer-snapshot", () => ({ loadSnapshotNoticeLine: jest.fn(async () => "🧾 2 пасса в продаже") }));
const refreshDbs = jest.fn<Promise<void>, unknown[]>(async () => undefined);
jest.mock("../wb-dbs-thread", () => ({ refreshDbsCardByCode: (...args: unknown[]) => refreshDbs(...args) }));

import { registerAdminRouteDb, resetAdminRouteCache } from "../admin-route";
import { CARD_DONE_EVENT, CARD_LIVE_EVENT, cardNow, deliverOrderCard, sweepOrderCards, type CardOrder, type OrderCard } from "../order-card-live";
import { BUYOUT_QUEUE_STATUSES } from "../order-status";
import { telegramHtmlErrors } from "../testing/notice";

type Event = { id: string; orderId: string; type: string; idempotencyKey: string; payload: Record<string, never>; createdAt: Date };

const ORDER: CardOrder & { selectedGamepassId?: string } = {
  userId: "u1", status: "PENDING", amount: 1000, gamepassUrl: "https://www.roblox.com/game-pass/555", robloxUsername: "lox23_limon",
  heldAt: null, heldReason: null, rejectionReason: null, rebuyAt: null, rebuyReason: null, completedAt: null, splitGamepasses: [],
};
const CARD: OrderCard = {
  id: "o1", amount: 1000, gamepassUrl: "https://www.roblox.com/game-pass/555", platform: "TG", wbCode: "VTJV24S",
  userDisplay: "@buyer", createdAt: new Date("2026-12-25T10:00:00Z"),
};

let orders: Record<string, CardOrder>;
let events: Event[];
let dbs: { wbOrderId: string; adminCardMessages: Record<string, number> | null } | null;

const byKey = (key: string) => events.find((e) => e.idempotencyKey === key);
const db = {
  wbSyncCursor: { findUnique: async () => ({ cursor: "-1001", metadata: { topics: { action: 10, feed: 11, direct: 12 } } }) },
  wbMarketplaceOrder: { findFirst: async () => dbs },
  wbCode: { findUnique: async () => ({ selectedGamepassId: null }) },
  wbOrder: { findUnique: async ({ where }: { where: { id: string } }) => orders[where.id] ?? null, count: async () => 0 },
  orderEvent: {
    count: async ({ where }: { where: { orderId: string; type: string } }) => events.filter((e) => e.orderId === where.orderId && e.type === where.type).length,
    findUnique: async ({ where }: { where: { idempotencyKey: string } }) => structuredClone(byKey(where.idempotencyKey)) ?? null,
    findFirst: async ({ where }: { where: { type: string; orderId?: string } }) => events.filter((e) => e.type === where.type && (!where.orderId || e.orderId === where.orderId)).at(-1) ?? null,
    findMany: async () => events
      .filter((e) => e.type === CARD_LIVE_EVENT || (e.type === CARD_DONE_EVENT && (BUYOUT_QUEUE_STATUSES as string[]).includes(orders[e.orderId].status)))
      .map((e) => ({ ...structuredClone(e), order: orders[e.orderId] })),
    upsert: async ({ where, create, update }: { where: { idempotencyKey: string }; create: Omit<Event, "id" | "createdAt">; update: Partial<Event> }) => {
      const row = byKey(where.idempotencyKey);
      if (row) Object.assign(row, update);
      else events.push({ id: `e${events.length + 1}`, createdAt: new Date(), ...create });
    },
    updateMany: async ({ where, data }: { where: { id: string; payload: { equals: string } }; data: Partial<Event> }) => {
      const row = events.find((e) => e.id === where.id && (e.payload as { hash?: string }).hash === where.payload.equals);
      if (row) Object.assign(row, data);
      return { count: row ? 1 : 0 };
    },
  },
} as never;

const live = (id = "o1") => byKey(`admin-card-live:${id}`)!;
/** Последняя правка: текст и подписи кнопок. */
const shown = () => {
  const [, messageId, text, extra] = edit.mock.calls.at(-1) as [string, number, string, { reply_markup?: { inline_keyboard: { text: string }[][] } }];
  return { messageId, text, buttons: (extra.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.text) };
};

const quiet = process.env.ADMIN_QUIET_HOURS;
beforeEach(() => {
  process.env.ADMIN_QUIET_HOURS = "off";
  orders = { o1: { ...ORDER } };
  events = [];
  dbs = null;
  let id = 100;
  send.mockReset().mockImplementation(async () => ({ ok: true, result: { message_id: ++id } }));
  edit.mockReset().mockResolvedValue(true);
  refreshDbs.mockClear();
  registerAdminRouteDb(db);
  resetAdminRouteCache();
});
afterAll(() => { process.env.ADMIN_QUIET_HOURS = quiet; registerAdminRouteDb(null); });

describe("что показывает карточка", () => {
  const card = { heldReason: null };
  const parts = (...bought: boolean[]) => bought.map((b, i) => ({ gamepassId: String(i), amount: 1000, purchasedAt: b ? new Date() : null }));
  const now = (order: Partial<CardOrder>, who: string | null = null) => cardNow({ ...ORDER, ...order }, card, who);

  it.each<[string, Partial<CardOrder>, object | null]>([
    ["ждёт выкупа — карточка как была", {}, null],
    ["выкуплен", { status: "COMPLETED", completedAt: new Date("2026-12-25T15:55:00Z") }, { marker: "done", stage: "closed", title: "выкуплен · 25.12 18:55" }],
    ["отклонён", { status: "REJECTED", rejectionReason: "дубль" }, { marker: "cancelled", stage: "closed", note: "дубль" }],
    ["заморожен", { heldAt: new Date() }, { marker: "waiting", stage: "paused", title: "заморожен" }],
    ["ждём новый пасс", { status: "AWAITING_GAMEPASS" }, { marker: "waiting", stage: "paused" }],
    ["выкупается", { status: "IN_PROGRESS" }, { marker: "progress", stage: "paused" }],
    ["ошибка", { status: "ERROR" }, { marker: "action", stage: "paused" }],
    ["куплена часть", { splitGamepasses: parts(true, false) }, { marker: "action", stage: "open", title: "ждёт выкупа · куплено 1 из 2" }],
    ["выкупить снова", { rebuyAt: new Date(), rebuyReason: "не дошло" }, { marker: "action", stage: "open", title: "выкупить снова", note: "не дошло" }],
  ])("%s", (_name, order, expected) => {
    if (expected) expect(now(order)).toMatchObject(expected);
    else expect(now(order)).toBeNull();
  });

  it("кто выкупил — рядом со временем", () => {
    expect(now({ status: "COMPLETED", completedAt: new Date("2026-12-25T15:55:00Z") }, "Demid")?.title).toBe("выкуплен · 25.12 18:55 · Demid");
  });

  it("пасс прислали на уже замороженный заказ — это дело человека, карточка остаётся 🟠", () => {
    expect(cardNow({ ...ORDER, heldAt: new Date() }, { heldReason: "возврат" })).toBeNull();
  });
});

describe("отправка", () => {
  it("уходит в «Сделать» с «📋» и TWA, запоминается и становится корнем ветки", async () => {
    await expect(deliverOrderCard(db, CARD)).resolves.toBe(1);
    const [chat, text, extra] = send.mock.calls[0];
    expect(chat).toBe("-1001");
    expect(text).toMatch(/^🟠 <b>WB · ждёт выкупа<\/b>/);
    expect(text).toContain("🧾 2 пасса в продаже");
    expect(telegramHtmlErrors(text)).toEqual([]);
    expect(extra.message_thread_id).toBe(10);
    expect(extra.reply_markup.inline_keyboard).toEqual([
      [{ text: "📋 555", copy_text: { text: "555" } }],
      [expect.objectContaining({ text: "📱 Открыть в TWA", style: "primary" })],
    ]);
    expect(live()).toMatchObject({ type: CARD_LIVE_EVENT, payload: { messages: { "-1001#10": 101 } } });
    expect(byKey("admin-card-root:o1")?.payload).toEqual({ "-1001#10": 101 });
  });

  it("прямой заказ — в «Прямые»; DBS — ответом на живую карточку и сама её обновляет", async () => {
    await deliverOrderCard(db, { ...CARD, orderSource: "DIRECT" });
    expect(send.mock.calls[0][2].message_thread_id).toBe(12);
    dbs = { wbOrderId: "5674129925", adminCardMessages: { "-1001#10": 77 } };
    await deliverOrderCard(db, CARD);
    expect(send.mock.calls[1][1]).toMatch(/^🟠 <b>DBS · ждёт выкупа/);
    expect(send.mock.calls[1][2].reply_to_message_id).toBe(77);
    expect(refreshDbs).toHaveBeenCalledWith(db, "VTJV24S");
  });

  it("части заказа берёт из базы, даже если вызывающий их не назвал", async () => {
    orders.o1 = { ...ORDER, amount: 2000, splitGamepasses: [
      { gamepassId: "555", amount: 1500, purchasedAt: null }, { gamepassId: "777", amount: 500, purchasedAt: null },
    ] };
    await deliverOrderCard(db, { ...CARD, amount: 2000 });
    expect(send.mock.calls[0][1]).toContain("🧩 2 части");
    expect(send.mock.calls[0][2].reply_markup.inline_keyboard[0].map((b: { text: string }) => b.text)).toEqual(["📋 2143 R$", "📋 715 R$"]);
  });

  it("не дошла — 0 и ничего не запоминаем", async () => {
    send.mockResolvedValue({ ok: false });
    await expect(deliverOrderCard(db, CARD)).resolves.toBe(0);
    expect(events).toHaveLength(0);
  });

  it("новая карточка закрывает прежнюю: покупать по ней уже нечего", async () => {
    await deliverOrderCard(db, CARD);
    orders.o1.gamepassUrl = "https://www.roblox.com/game-pass/999";
    await deliverOrderCard(db, { ...CARD, gamepassUrl: orders.o1.gamepassUrl, replacedGamepassUrl: CARD.gamepassUrl });
    expect(shown()).toMatchObject({ messageId: 101, buttons: ["📱 Открыть в TWA"] });
    expect(shown().text).toMatch(/^⚪️ <b>WB · пасс заменён — карточка ниже/);
    expect(live().payload).toMatchObject({ messages: { "-1001#10": 102 } });
  });
});

describe("догоняет заказ", () => {
  beforeEach(async () => { await deliverOrderCard(db, CARD); });

  it("ничего не поменялось — не трогаем", async () => {
    await expect(sweepOrderCards(db)).resolves.toBe(0);
    expect(edit).not.toHaveBeenCalled();
  });

  it("выкупили в TWA — 🟢 со временем и именем, «📋» пропадает, больше не следим", async () => {
    Object.assign(orders.o1, { status: "COMPLETED", completedAt: new Date("2026-12-25T15:55:00Z") });
    events.push({ id: "s", orderId: "o1", type: "ORDER_STATUS_CHANGED", idempotencyKey: "s", createdAt: new Date(), payload: { to: "COMPLETED", actor: "admin:Demid" } as never });
    await expect(sweepOrderCards(db)).resolves.toBe(1);
    expect(shown()).toMatchObject({ messageId: 101, buttons: ["📱 Открыть в TWA"] });
    expect(shown().text).toMatch(/^🟢 <b>WB · выкуплен · 25\.12 18:55 · Demid/);
    // Возраст закрытому заказу ни к чему.
    expect(shown().text).not.toContain("⏳");
    expect(telegramHtmlErrors(shown().text)).toEqual([]);
    expect(live().type).toBe(CARD_DONE_EVENT);
    await expect(sweepOrderCards(db)).resolves.toBe(0);
  });

  it("заморозили — 🟡 с причиной и без «📋»; разморозили — снова 🟠", async () => {
    Object.assign(orders.o1, { heldAt: new Date(), heldReason: "возврат <WB>" });
    await sweepOrderCards(db);
    expect(shown().text).toMatch(/^🟡 <b>WB · заморожен/);
    expect(shown().text).toContain("❄️ возврат &lt;WB&gt;");
    expect(shown().text.match(/заморожен/gi)).toHaveLength(1);
    expect(shown().buttons).toEqual(["📱 Открыть в TWA"]);
    Object.assign(orders.o1, { heldAt: null, heldReason: null });
    await sweepOrderCards(db);
    expect(shown().text).toMatch(/^🟠 <b>WB · ждёт выкупа/);
    expect(shown().buttons).toEqual(["📋 555", "📱 Открыть в TWA"]);
  });

  it("выкупленный вернули в очередь — карточка снова открыта", async () => {
    Object.assign(orders.o1, { status: "COMPLETED", completedAt: new Date() });
    await sweepOrderCards(db);
    Object.assign(orders.o1, { status: "PENDING", completedAt: null, rebuyAt: new Date(), rebuyReason: "робуксы не дошли" });
    await sweepOrderCards(db);
    expect(shown().text).toMatch(/^🟠 <b>WB · выкупить снова/);
    expect(shown().text).toContain("робуксы не дошли");
    expect(shown().buttons).toContain("📋 555");
    expect(live().type).toBe(CARD_LIVE_EVENT);
  });

  it("куплена часть набора — «📋» только у оставшейся", async () => {
    Object.assign(orders.o1, { amount: 2000, splitGamepasses: [
      { gamepassId: "555", amount: 1500, purchasedAt: new Date() }, { gamepassId: "777", amount: 500, purchasedAt: null },
    ] });
    await sweepOrderCards(db);
    expect(shown().text).toContain("куплено 1 из 2");
    expect(shown().text).toContain("✅ <code>555</code>");
    expect(shown().buttons).toEqual(["📋 715 R$", "📱 Открыть в TWA"]);
  });

  it("сообщение удалили — пять попыток с растущей паузой, потом забываем", async () => {
    edit.mockResolvedValue(false);
    orders.o1.status = "COMPLETED";
    let at = new Date("2026-12-26T10:00:00Z");
    for (let i = 1; i <= 5; i++) {
      await expect(sweepOrderCards(db, at)).resolves.toBe(0);
      expect(edit).toHaveBeenCalledTimes(i);
      // Раньше срока не повторяем.
      await sweepOrderCards(db, new Date(at.getTime() + 60_000));
      expect(edit).toHaveBeenCalledTimes(i);
      at = new Date(at.getTime() + (i + 1) * 10 * 60_000);
    }
    expect(live().type).toBe(CARD_DONE_EVENT);
    await sweepOrderCards(db, new Date("2027-01-01T00:00:00Z"));
    expect(edit).toHaveBeenCalledTimes(5);
  });

  it("пока правили, пришла новая карточка — её память не затираем", async () => {
    orders.o1.status = "COMPLETED";
    edit.mockImplementationOnce(async () => { live().payload = { hash: "новая", messages: { "-1001#10": 555 } } as never; return true; });
    await sweepOrderCards(db);
    expect(live().payload).toMatchObject({ hash: "новая", messages: { "-1001#10": 555 } });
  });

  it("за проход — не больше десяти правок: у беседы 20 сообщений в минуту", async () => {
    for (let i = 2; i <= 15; i++) {
      orders[`o${i}`] = { ...ORDER };
      await deliverOrderCard(db, { ...CARD, id: `o${i}`, wbCode: `CODE${i}` });
    }
    for (const order of Object.values(orders)) order.status = "COMPLETED";
    await expect(sweepOrderCards(db)).resolves.toBe(10);
    await expect(sweepOrderCards(db)).resolves.toBe(5);
  });
});
