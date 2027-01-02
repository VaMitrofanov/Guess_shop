/**
 * 27.12.2026 база и бот Telegram два часа были без сети, и никто не написал: все
 * тревоги шли через тот же сервер. Теперь площадки сторожат друг друга.
 */
jest.mock("../db", () => ({ db: {} }));
import { outageText, vkOutageAlarm } from "../../vk/outage-vk";
import { JobRunner, type JobStore } from "../jobs";
import { OutageAlarm, type Outage } from "../outage-alarm";
import { spanRu, spanShort } from "../span";

const MIN = 60_000;
const HOUR = 60 * MIN;

describe("когда говорим", () => {
  const told: Outage[] = [];
  let reaches = true;
  const alarm = () => new OutageAlarm(async (outage) => { if (reaches) told.push(outage); return reaches; });
  beforeEach(() => { told.length = 0; reaches = true; });

  it("заминка и выкатка — не авария; три минуты тишины — тревога, потом реже", async () => {
    const a = alarm();
    for (let at = 0; at <= 9 * HOUR; at += 30_000) await a.tick(at);
    expect(told.map((t) => t.silentMs / MIN)).toEqual([3, 60, 180, 480]);
  });

  it("связь вернулась — говорим один раз, сколько её не было; о заминке молчим", async () => {
    const a = alarm();
    await a.tick(2 * MIN);
    await a.tick(0);
    expect(told).toEqual([]);
    await a.tick(134 * MIN);
    await a.tick(10_000);
    await a.tick(20_000);
    expect(told).toEqual([{ down: true, silentMs: 134 * MIN }, { down: false, silentMs: 134 * MIN }]);
    await a.tick(3 * MIN);
    expect(told).toHaveLength(3);
  });

  it("сообщение не ушло — повторяем на следующем шаге", async () => {
    const a = alarm();
    reaches = false;
    await a.tick(3 * MIN);
    reaches = true;
    await a.tick(4 * MIN);
    expect(told).toEqual([{ down: true, silentMs: 4 * MIN }]);
  });
});

describe("ВК-бот пишет руководителям сообщества сам: ни базы, ни Telegram", () => {
  const call = jest.fn();
  const send = jest.fn();
  const vk = { api: { call, messages: { send } } } as never;
  beforeEach(() => { jest.clearAllMocks(); call.mockResolvedValue({ items: [{ id: 5, role: "creator" }, { id: 6, role: "editor" }] }); });

  it("всем, кому можно; хватает одного адресата", async () => {
    send.mockResolvedValueOnce(1).mockRejectedValueOnce(new Error("901"));
    await vkOutageAlarm(vk, 777).tick(3 * MIN);
    expect(call).toHaveBeenCalledWith("groups.getMembers", { group_id: 777, filter: "managers" });
    expect(send.mock.calls.map(([m]) => m.peer_id)).toEqual([5, 6]);
    expect(send.mock.calls[0][0].message).toMatch(/База не отвечает уже 3 мин[\s\S]*Амстердам/);
  });

  it("не дошло никому — попробуем снова", async () => {
    const alarm = vkOutageAlarm(vk, 777);
    send.mockRejectedValue(new Error("сеть"));
    await alarm.tick(3 * MIN);
    send.mockResolvedValue(1);
    await alarm.tick(4 * MIN);
    expect(send).toHaveBeenCalledTimes(4);
    expect(outageText({ down: false, silentMs: 134 * MIN })).toBe("✅ База снова отвечает. Связи не было 2 ч 14 мин.");
  });
});

it("исполнитель задач знает, сколько молчит база", async () => {
  jest.useFakeTimers();
  let alive = true;
  const store = {
    register: async () => ({ avgMs: null }), retire: async () => undefined, renew: async () => undefined, finish: async () => undefined, release: async () => undefined,
    claim: async () => { if (!alive) throw new Error("connect ETIMEDOUT"); return { taken: true as const }; },
  } satisfies JobStore;
  const silent: number[] = [];
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const runner = new JobRunner(store, { host: "vk", onStore: (ms) => silent.push(ms) })
    .add([{ name: "every-minute", title: "Задача", everyMs: MIN, firstMs: 0, run: async () => null }]);
  runner.start();
  await jest.advanceTimersByTimeAsync(10 * MIN);
  expect(Math.max(...silent)).toBeLessThanOrEqual(MIN);
  alive = false;
  await jest.advanceTimersByTimeAsync(5 * MIN);
  expect(Math.max(...silent)).toBeGreaterThan(4 * MIN);
  alive = true;
  await jest.advanceTimersByTimeAsync(MIN);
  expect(silent.at(-1)).toBeLessThanOrEqual(MIN);
  await runner.stop(0);
  const before = silent.length;
  await jest.advanceTimersByTimeAsync(5 * MIN);
  expect(silent).toHaveLength(before);
  jest.useRealTimers();
});

it("сколько прошло — двумя формами", () => {
  expect([0, 5 * MIN, HOUR, 134 * MIN, 26 * HOUR, 48 * HOUR].map(spanRu)).toEqual(["0 мин", "5 мин", "1 ч", "2 ч 14 мин", "1 дн 2 ч", "2 дн"]);
  expect([30_000, 59 * MIN, 134 * MIN, 47.9 * HOUR, 49 * HOUR].map(spanShort)).toEqual(["0 мин", "59 мин", "2 ч", "47 ч", "2 дн"]);
});
