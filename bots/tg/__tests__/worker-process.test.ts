import { EventEmitter } from "node:events";
import { WorkerProcess } from "../worker-process";

class FakeChild extends EventEmitter {
  signals: string[] = [];
  kill(signal: string) { this.signals.push(signal); return true; }
}

function setup() {
  const children: FakeChild[] = [];
  const trouble = jest.fn();
  const worker = new WorkerProcess(trouble, () => { const c = new FakeChild(); children.push(c); return c as never; });
  return { children, trouble, worker };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

it("упал — поднимаем, каждый раз с большей паузой; третье падение подряд — зовём людей один раз", async () => {
  const { children, trouble, worker } = setup();
  worker.start();
  for (const wait of [2_000, 5_000, 15_000, 60_000]) {
    children.at(-1)!.emit("exit", 1, null);
    const alive = children.length;
    await jest.advanceTimersByTimeAsync(wait - 1);
    expect(children).toHaveLength(alive);
    await jest.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(alive + 1);
  }
  expect(trouble.mock.calls).toEqual([[3, "код 1"]]);
});

it("прожил десять минут — старые падения не в счёт", async () => {
  const { children, trouble, worker } = setup();
  worker.start();
  for (let i = 0; i < 4; i++) {
    children.at(-1)!.emit("exit", null, "SIGKILL");
    await jest.advanceTimersByTimeAsync(11 * 60_000);
  }
  expect(children).toHaveLength(5);
  expect(trouble).not.toHaveBeenCalled();
});

it("не запустился совсем (error без exit) — тоже повторяем", async () => {
  const { children, worker } = setup();
  worker.start();
  children[0].emit("error", new Error("spawn EAGAIN"));
  await jest.advanceTimersByTimeAsync(2_000);
  expect(children).toHaveLength(2);
});

it("остановка: просим закончить, ждём, больше не поднимаем", async () => {
  const { children, worker } = setup();
  worker.start();
  const stopped = worker.stop(20_000);
  expect(children[0].signals).toEqual(["SIGTERM"]);
  children[0].emit("exit", 0, null);
  await stopped;
  await jest.advanceTimersByTimeAsync(120_000);
  expect(children).toHaveLength(1);
  expect(children[0].signals).toEqual(["SIGTERM"]);
});

it("не закрылся за срок — закрываем силой", async () => {
  const { children, worker } = setup();
  worker.start();
  const stopped = worker.stop(20_000);
  await jest.advanceTimersByTimeAsync(20_000);
  await stopped;
  expect(children[0].signals).toEqual(["SIGTERM", "SIGKILL"]);
});
