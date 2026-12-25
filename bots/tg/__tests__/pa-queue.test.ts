import { inChatOrder } from "../pa-queue";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

it("в одном чате — строго по порядку, другой чат не ждёт", async () => {
  const log: string[] = [];
  const work = (name: string, ms: number) => async () => { await wait(ms); log.push(name); };
  await Promise.all([inChatOrder(1, work("1-первое", 30)), inChatOrder(1, work("1-второе", 1)), inChatOrder(2, work("2", 5))]);
  expect(log).toEqual(["2", "1-первое", "1-второе"]);
});

it("ошибка — в журнал, следующее сообщение всё равно разбираем", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const next = jest.fn(async () => undefined);
  await Promise.all([inChatOrder(1, async () => { throw new Error("сеть"); }), inChatOrder(1, next)]);
  expect(next).toHaveBeenCalled();
  expect(warn.mock.calls[0][0]).toContain("сеть");
  warn.mockRestore();
});

it("зависший запрос держит чат не дольше пяти минут", async () => {
  jest.useFakeTimers();
  const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const next = jest.fn(async () => undefined);
  void inChatOrder(1, () => new Promise(() => undefined));
  void inChatOrder(1, next);
  await jest.advanceTimersByTimeAsync(4 * 60_000);
  expect(next).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(61_000);
  expect(next).toHaveBeenCalled();
  warn.mockRestore();
  jest.useRealTimers();
});
