import { onShutdown, settle } from "../shutdown";

let exit: jest.SpyInstance;
beforeEach(() => {
  jest.useFakeTimers();
  for (const method of ["log", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
  exit = jest.spyOn(process, "exit").mockImplementation((() => undefined) as never);
});
afterEach(() => {
  process.removeAllListeners("SIGTERM");
  process.removeAllListeners("SIGINT");
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("заканчивает начатое и выходит сам; второй сигнал ничего не повторяет", async () => {
  let finish = () => {};
  const work = jest.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  onShutdown("TG", work);
  process.emit("SIGTERM");
  process.emit("SIGTERM");
  await jest.advanceTimersByTimeAsync(3_000);
  expect(exit).not.toHaveBeenCalled();
  finish();
  await jest.advanceTimersByTimeAsync(0);
  expect(work).toHaveBeenCalledTimes(1);
  expect(exit.mock.calls).toEqual([[0]]);
});

it("не уложился в срок — выходит как есть", async () => {
  onShutdown("TG", () => new Promise(() => undefined), 25_000);
  process.emit("SIGTERM");
  await jest.advanceTimersByTimeAsync(24_999);
  expect(exit).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(exit).toHaveBeenCalledWith(1);
});

it("остановка из кода — со своим кодом выхода, даже если доделать не вышло", async () => {
  onShutdown("worker", async () => { throw new Error("база не ответила"); })("зависла задача", 1);
  await jest.advanceTimersByTimeAsync(0);
  expect(exit.mock.calls).toEqual([[1]]);
});

it("settle ждёт не дольше срока и не бросает", async () => {
  expect(await settle("готово", Promise.resolve(), 1_000)).toBe(true);
  expect(await settle("сорвалось", Promise.reject(new Error("x")), 1_000)).toBe(false);
  const slow = settle("долго", new Promise(() => undefined), 1_000);
  await jest.advanceTimersByTimeAsync(1_000);
  expect(await slow).toBe(false);
});
