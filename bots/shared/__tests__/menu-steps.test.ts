import { saveDurable, type DurableDb } from "../durable-map";
import {
  MENU_STEP_TTL_MS,
  durableDirectFlows,
  parseDirectFlow,
  parseDirectKeyStep,
  parseNickEdit,
  parseReceiptEmailStep,
  parseVkMenuStep,
  type DirectFlowState,
} from "../menu-steps";

type Row = { stream: string; metadata: unknown };

/** База из одной таблицы `WbSyncCursor` в памяти. */
function fakeDb(rows: Row[] = []) {
  const table = new Map(rows.map((r) => [r.stream, r.metadata]));
  const db = {
    wbSyncCursor: {
      upsert: jest.fn(async (args: { where: { stream: string }; create: { metadata: unknown } }) => {
        table.set(args.where.stream, args.create.metadata);
      }),
      deleteMany: jest.fn(async (args: { where: { stream: string | { in: string[] } } }) => {
        const list = typeof args.where.stream === "string" ? [args.where.stream] : args.where.stream.in;
        for (const s of list) table.delete(s);
      }),
      findMany: jest.fn(async (args: { where: { stream: { startsWith: string } } }) =>
        [...table.entries()]
          .filter(([stream]) => stream.startsWith(args.where.stream.startsWith))
          .map(([stream, metadata]) => ({ stream, metadata }))),
    },
  };
  return { db: db as unknown as DurableDb, table, upsert: db.wbSyncCursor.upsert };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const valueOf = (table: Map<string, unknown>, stream: string) => (table.get(stream) as { v: unknown } | undefined)?.v;

/** Итог прямого заказа на 2000: пара пассов, найденные пассы, пересчёт. */
const summary: DirectFlowState = {
  step: "summary",
  hasBonusStep: true,
  amount: 2000,
  bonus: 0,
  totalAmount: 2000,
  passPrice: 2858,
  rublePrice: 1990,
  rubleDiscount: 0,
  robloxUsername: "Kid_1",
  gamepassId: "1234567",
  gamepassUrl: "https://www.roblox.com/game-pass/1234567",
  gamepassName: "Pass 2143",
  gamepassRobux: 2143,
  parts: [
    { gamepassId: "1234567", name: "Pass 2143", price: 2143, image: null, amount: 1500, repeat: false },
    { gamepassId: "7654321", name: "Pass 715", price: 715, image: null, amount: 500, repeat: false },
  ],
  owned: [{ gamepassId: "1234567", name: "Pass 2143", price: 2143, isForSale: true }],
  gamesVisibility: "hidden",
};

describe("шаги меню переживают выкат (Волна 2, ветка 3)", () => {
  it("правка шага «на месте» уходит в базу на sync, без правки — не пишется", async () => {
    const { db, table, upsert } = fakeDb();
    const flows = durableDirectFlows().attach(db);
    flows.set(5, { step: "amount" });
    await flows.flush();
    expect(upsert).toHaveBeenCalledTimes(1);

    // Роутер правит объект, не вызывая set: так делает мастер прямого заказа.
    const flow = flows.get(5)!;
    Object.assign(flow, summary);
    expect(valueOf(table, "direct-flow:tg:5")).toEqual({ step: "amount" });
    expect(flows.sync()).toBe(1);
    await flows.flush();
    expect(valueOf(table, "direct-flow:tg:5")).toEqual(summary);

    // Ничего не поменялось — повторной записи нет.
    expect(flows.sync()).toBe(0);
    expect(upsert).toHaveBeenCalledTimes(2);

    // Новый процесс после выката поднимает итог целиком.
    const after = durableDirectFlows();
    expect(await after.hydrate(db)).toBe(1);
    expect(after.get(5)).toEqual(summary);
    // Поднятое без правок не переписывается.
    expect(after.sync()).toBe(0);
  });

  it("запись в базу — снимком: правка после set без sync в строку не попадает", async () => {
    const { db, table } = fakeDb();
    const flows = durableDirectFlows().attach(db);
    const flow: DirectFlowState = { step: "nick" };
    flows.set(9, flow);
    flow.step = "gamepass";
    await flows.flush();
    expect(valueOf(table, "direct-flow:tg:9")).toEqual({ step: "nick" });
    await saveDurable([flows]);
    expect(valueOf(table, "direct-flow:tg:9")).toEqual({ step: "gamepass" });
  });

  it("прямой заказ старше 6 часов и битый шаг при подъёме удаляются", async () => {
    const now = Date.now();
    const { db, table } = fakeDb([
      { stream: "direct-flow:tg:1", metadata: { v: summary, at: now - MENU_STEP_TTL_MS - 1 } },
      { stream: "direct-flow:tg:2", metadata: { v: { ...summary, step: "pay_now" }, at: now } },
      { stream: "direct-flow:tg:3", metadata: { v: { step: "nick", amount: 1000 }, at: now } },
    ]);
    const flows = durableDirectFlows();
    expect(await flows.hydrate(db)).toBe(1);
    expect([...table.keys()]).toEqual(["direct-flow:tg:3"]);
  });

  it("форма мастера прямого заказа: знакомые шаги и поля, мусор — null", () => {
    expect(parseDirectFlow({ step: "amount" })).toEqual({ step: "amount" });
    expect(parseDirectFlow(summary)).toEqual(summary);
    expect(parseDirectFlow({ ...summary, requote: { totalAmount: 2200, amount: 2200, passPrice: 3143, rublePrice: 2190 } })).not.toBeNull();
    expect(parseDirectFlow({ ...summary, gamesVisibility: null })).not.toBeNull();
    expect(parseDirectFlow({ ...summary, step: "pay" })).toBeNull();
    expect(parseDirectFlow({ ...summary, amount: -5 })).toBeNull();
    expect(parseDirectFlow({ ...summary, gamepassId: "abc" })).toBeNull();
    expect(parseDirectFlow({ ...summary, parts: [{ gamepassId: "1", price: 10 }] })).toBeNull();
    expect(parseDirectFlow({ ...summary, requote: { amount: 1 } })).toBeNull();
    expect(parseDirectFlow({ ...summary, gamesVisibility: "weird" })).toBeNull();
    expect(parseDirectFlow([summary])).toBeNull();
  });

  it("форма ключа прямого заказа, почты для чека и «Сменить ник»", () => {
    expect(parseDirectKeyStep({ nick: "Kid_1", targets: [2143, 715] })).toEqual({ nick: "Kid_1", targets: [2143, 715] });
    expect(parseDirectKeyStep({ nick: "Kid_1", targets: [] })).toBeNull();
    expect(parseDirectKeyStep({ nick: "", targets: [715] })).toBeNull();
    expect(parseReceiptEmailStep({ intentId: "cmj1abc", method: "BOT_ACQUIRING", extra: 1 })).toEqual({ intentId: "cmj1abc", method: "BOT_ACQUIRING" });
    expect(parseReceiptEmailStep({ intentId: "cmj1abc", method: "CASH" })).toBeNull();
    expect(parseReceiptEmailStep({ intentId: "", method: "SITE" })).toBeNull();
    expect(parseNickEdit(true)).toBe(true);
    expect(parseNickEdit("true")).toBeNull();
  });

  it("форма шага меню ВК: каждый тип со своими полями", () => {
    const data = { amount: 1000, totalAmount: 1000, bonus: 0, rubleDiscount: 0, rublePrice: 990, hasBonusStep: false };
    expect(parseVkMenuStep({ type: "AWAITING_DIRECT_AMOUNT" })).not.toBeNull();
    expect(parseVkMenuStep({ type: "AWAITING_NICK_EDIT" })).not.toBeNull();
    expect(parseVkMenuStep({ type: "AWAITING_DIRECT_CONFIRM", ...data })).not.toBeNull();
    expect(parseVkMenuStep({ type: "AWAITING_DIRECT_CONFIRM", ...data, hasBonusStep: "no" })).toBeNull();
    expect(parseVkMenuStep({ type: "AWAITING_DIRECT_GAMEPASS", ...data })).toBeNull();
    expect(parseVkMenuStep({
      type: "AWAITING_DIRECT_SUMMARY", ...data, robloxUsername: "Kid_1",
      gamepassId: "1234567", gamepassUrl: "https://www.roblox.com/game-pass/1234567", gamepassName: "Pass", gamepassRobux: 1429,
    })).not.toBeNull();
    expect(parseVkMenuStep({ type: "AWAITING_DIRECT_RECEIPT", intentId: "cmj1abc", method: "SITE" })).not.toBeNull();
    expect(parseVkMenuStep({ type: "AWAITING_DIRECT_PAYMENT", orderId: "cmj1order" })).not.toBeNull();
    expect(parseVkMenuStep({ type: "AWAITING_DIRECT_API_KEY", ...data, robloxUsername: "Kid_1", targets: [1429] })).not.toBeNull();
    expect(parseVkMenuStep({ type: "AWAITING_LINK", wbCode: "AYCJDZJ", denomination: 1000 })).toBeNull();
    expect(parseVkMenuStep({ type: "AWAITING_API_KEY" })).toBeNull();
  });
});

describe("TG: шаги меню из базы на старте", () => {
  beforeEach(() => jest.resetModules());

  it("мастер, ключ, почта и смена ника поднимаются; правка мастера дописывается syncSteps", async () => {
    const now = Date.now();
    const { db, table } = fakeDb([
      { stream: "direct-flow:tg:5", metadata: { v: { step: "nick", amount: 1000, totalAmount: 1000, rublePrice: 990 }, at: now } },
      { stream: "direct-key:tg:6", metadata: { v: { nick: "Kid_1", targets: [1429] }, at: now } },
      { stream: "receipt-email:tg:7", metadata: { v: { intentId: "cmj1abc", method: "SITE" }, at: now } },
      { stream: "nick-edit:tg:8", metadata: { v: true, at: now } },
    ]);
    const session = await import("../../tg/session");
    const restored = await session.restoreSteps(db);
    expect(restored.menu).toBe(4);
    expect(session.pendingDirectFlow.get(5)?.step).toBe("nick");
    expect(session.pendingDirectKey.get(6)).toEqual({ nick: "Kid_1", targets: [1429] });
    expect(session.pendingDirectPaymentEmail.get(7)).toEqual({ intentId: "cmj1abc", method: "SITE" });
    expect(session.pendingNickEdit.get(8)).toBe(true);

    // Ник введён — роутер правит шаг на месте; syncSteps дописывает его в базу.
    const flow = session.pendingDirectFlow.get(5)!;
    flow.robloxUsername = "Kid_1";
    flow.step = "gamepass";
    expect(session.syncSteps()).toBe(1);
    await session.saveSteps();
    expect(valueOf(table, "direct-flow:tg:5")).toMatchObject({ step: "gamepass", robloxUsername: "Kid_1" });

    // Почта принята — шаг удалён и из базы.
    session.pendingDirectPaymentEmail.delete(7);
    await session.saveSteps();
    expect(table.has("receipt-email:tg:7")).toBe(false);
  });
});

describe("ВК: шаг меню из базы возвращается в машину состояний", () => {
  beforeEach(() => jest.resetModules());

  it("итог прямого заказа поднимается; ключ важнее меню; смена шага убирает копию", async () => {
    const now = Date.now();
    const data = { amount: 1000, totalAmount: 1000, bonus: 0, rubleDiscount: 0, rublePrice: 990, hasBonusStep: false };
    const vkSummary = {
      type: "AWAITING_DIRECT_SUMMARY", ...data, robloxUsername: "Kid_1",
      gamepassId: "1234567", gamepassUrl: "https://www.roblox.com/game-pass/1234567", gamepassName: "Pass", gamepassRobux: 1429,
    };
    const { db, table } = fakeDb([
      { stream: "menu-step:vk:20", metadata: { v: vkSummary, at: now } },
      { stream: "menu-step:vk:21", metadata: { v: { type: "AWAITING_NICK_EDIT" }, at: now } },
      { stream: "key-step:vk:21", metadata: { v: { wbCode: "AYCJDZJ", denomination: 1000, nick: "Kid_2" }, at: now } },
    ]);
    const session = await import("../../vk/session");
    const restored = await session.restoreSteps(db);
    expect(restored).toMatchObject({ steps: 1, menu: 1 });
    expect(session.getState(20)).toEqual(vkSummary);
    expect(session.getState(21)?.type).toBe("AWAITING_API_KEY");
    await tick();
    expect(table.has("menu-step:vk:21")).toBe(false);

    // Оплата выбрана — новый шаг меню пишется поверх.
    session.setState(20, { type: "AWAITING_DIRECT_RECEIPT", intentId: "cmj1abc", method: "BOT_ACQUIRING" });
    await session.saveSteps();
    expect(valueOf(table, "menu-step:vk:20")).toEqual({ type: "AWAITING_DIRECT_RECEIPT", intentId: "cmj1abc", method: "BOT_ACQUIRING" });

    // Ушёл из меню в квест WB — копия меню удаляется.
    session.setState(20, { type: "AWAITING_LINK", wbCode: "AYCJDZJ", denomination: 1000 });
    await session.saveSteps();
    expect(table.has("menu-step:vk:20")).toBe(false);

    // «Сменить ник» — тоже шаг меню.
    session.setState(22, { type: "AWAITING_NICK_EDIT" });
    await session.saveSteps();
    expect(valueOf(table, "menu-step:vk:22")).toEqual({ type: "AWAITING_NICK_EDIT" });
    session.clearState(22);
    await session.saveSteps();
    expect(table.has("menu-step:vk:22")).toBe(false);
  });
});
