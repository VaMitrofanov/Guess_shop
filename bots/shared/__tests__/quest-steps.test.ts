import type { DurableDb } from "../durable-map";
import { QUEST_STEP_TTL_MS, durableNickSteps, durableQuestPlans, parseNickStep, parseQuestPlan, type StoredQuestPlan } from "../quest-steps";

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
  return { db: db as unknown as DurableDb, table };
}

const nick = { wbCode: "AYCJDZJ", denomination: 1000 };
const plan: StoredQuestPlan = {
  wbCode: "AYCJDZJ",
  denomination: 1000,
  nick: "Ariannach11",
  plan: {
    kind: "build",
    parts: [{ gamepassId: "1234567", name: "Pass 715", price: 715, image: null, amount: 500, repeat: false }],
    create: { price: 715, amount: 500 },
  },
  owned: [
    { gamepassId: "1234567", name: "Pass 715", price: 715, isForSale: true },
    { gamepassId: "7654321", name: "Off sale", price: null as unknown as number, isForSale: false },
  ],
  gamesVisibility: "ok",
};

describe("ник и план переживают выкат (Волна 2, ветка 2)", () => {
  it("TG: показанный план и шаг ника поднимаются после рестарта", async () => {
    const { db, table } = fakeDb();
    const before = { nick: durableNickSteps("tg").attach(db), plans: durableQuestPlans("tg").attach(db) };
    before.nick.set(42, { ...nick, viaManualLink: true });
    before.plans.set(42, plan);
    await Promise.all([before.nick.flush(), before.plans.flush()]);
    expect([...table.keys()].sort()).toEqual(["nick-step:tg:42", "quest-plan:tg:42"]);

    // Новый процесс после выката — пустые карты, подъём из базы.
    const after = { nick: durableNickSteps("tg"), plans: durableQuestPlans("tg") };
    expect(await after.nick.hydrate(db)).toBe(1);
    expect(await after.plans.hydrate(db)).toBe(1);
    expect(after.nick.get(42)).toEqual({ ...nick, viaManualLink: true });
    expect(after.plans.get(42)).toEqual(plan);
  });

  it("план удалили (заказ уехал дальше) — после рестарта его нет", async () => {
    const { db } = fakeDb();
    const plans = durableQuestPlans("vk").attach(db);
    plans.set(7, plan);
    plans.delete(7);
    await plans.flush();
    const after = durableQuestPlans("vk");
    expect(await after.hydrate(db)).toBe(0);
    expect(after.has(7)).toBe(false);
  });

  it("просроченное и битое при подъёме удаляется", async () => {
    const now = Date.now();
    const { db, table } = fakeDb([
      { stream: "quest-plan:tg:1", metadata: { v: plan, at: now - QUEST_STEP_TTL_MS - 1 } },
      { stream: "quest-plan:tg:2", metadata: { v: { ...plan, plan: { kind: "magic" } }, at: now } },
      { stream: "nick-step:tg:3", metadata: { v: { wbCode: "x", denomination: 5 }, at: now } },
      { stream: "nick-step:tg:4", metadata: { v: nick, at: now } },
    ]);
    const plans = durableQuestPlans("tg");
    const nicks = durableNickSteps("tg");
    expect(await plans.hydrate(db)).toBe(0);
    expect(await nicks.hydrate(db)).toBe(1);
    expect([...table.keys()]).toEqual(["nick-step:tg:4"]);
  });

  it("форма шага ника: лишнее отбрасываем, мусор не проходит", () => {
    expect(parseNickStep({ ...nick, viaManualLink: true, key: "secret" })).toEqual({ ...nick, viaManualLink: true });
    expect(parseNickStep({ ...nick, viaManualLink: "yes" })).toEqual(nick);
    expect(parseNickStep({ ...nick, denomination: 0 })).toBeNull();
    expect(parseNickStep({ ...nick, wbCode: "<b>" })).toBeNull();
    expect(parseNickStep([nick])).toBeNull();
  });

  it("форма плана: все четыре вида, битые — null", () => {
    expect(parseQuestPlan(plan)).toEqual(plan);
    const ready = { ...plan, plan: { kind: "ready", parts: plan.plan.kind === "build" ? plan.plan.parts : [] } };
    expect(parseQuestPlan(ready)?.plan.kind).toBe("ready");
    expect(parseQuestPlan({ ...plan, plan: { kind: "empty", create: [{ price: 1429, amount: 1000 }] }, owned: [] })?.plan.kind).toBe("empty");
    expect(parseQuestPlan({ ...plan, plan: { kind: "ready", parts: [] } })).toBeNull();
    expect(parseQuestPlan({ ...plan, plan: { kind: "empty", create: [] } })).toBeNull();
    expect(parseQuestPlan({ ...plan, plan: { kind: "build", parts: [], create: { price: 0, amount: 0 } } })).toBeNull();
    expect(parseQuestPlan({ ...plan, owned: "много" })).toBeNull();
    expect(parseQuestPlan({ ...plan, nick: "" })).toBeNull();
    expect(parseQuestPlan({ ...plan, gamesVisibility: "weird" })).not.toHaveProperty("gamesVisibility");
    expect(parseQuestPlan({ ...plan, gamesVisibility: null })?.gamesVisibility).toBeNull();
  });
});

describe("ВК: шаг из базы возвращается в машину состояний", () => {
  beforeEach(() => jest.resetModules());

  it("ник поднимается шагом AWAITING_ROBLOX_NICK, ключ важнее ника, план — по getQuestPlan", async () => {
    const now = Date.now();
    const { db, table } = fakeDb([
      { stream: "nick-step:vk:10", metadata: { v: nick, at: now } },
      { stream: "nick-step:vk:11", metadata: { v: nick, at: now } },
      { stream: "key-step:vk:11", metadata: { v: { ...nick, nick: "Kid_1" }, at: now } },
      { stream: "quest-plan:vk:10", metadata: { v: plan, at: now } },
    ]);
    const session = await import("../../vk/session");
    const restored = await session.restoreSteps(db);
    expect(restored).toMatchObject({ steps: 1, nicks: 1, plans: 1 });
    expect(session.getState(10)).toEqual({ type: "AWAITING_ROBLOX_NICK", wbCode: "AYCJDZJ", denomination: 1000 });
    expect(session.getState(11)?.type).toBe("AWAITING_API_KEY");
    expect(session.getQuestPlan(10)?.nick).toBe("Ariannach11");
    // Лишняя копия ника у того, кто на шаге ключа, ушла из базы.
    await new Promise((r) => setTimeout(r, 0));
    expect(table.has("nick-step:vk:11")).toBe(false);

    // Ник введён — шаг сменился: копия ника удаляется, новая не появляется.
    session.setState(10, { type: "AWAITING_LINK", wbCode: "AYCJDZJ", denomination: 1000 });
    await new Promise((r) => setTimeout(r, 0));
    expect(table.has("nick-step:vk:10")).toBe(false);
  });
});
