/** Общий клиент внешних сервисов: предел по времени, безопасный повтор, замер. */
import { http } from "../http";
import * as stats from "../service-stats";

const reply = (status: number) => new Response("{}", { status });
const netError = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });
const GET = "https://games.roblox.com/v1/games";

let fetchMock: jest.SpyInstance;
let counted: jest.SpyInstance;
beforeEach(() => {
  fetchMock = jest.spyOn(global, "fetch");
  counted = jest.spyOn(stats, "countCall").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

/** Ответы по очереди: код или ошибка сети. */
const answers = (...list: Array<number | Error>) => {
  for (const a of list) if (typeof a === "number") fetchMock.mockResolvedValueOnce(reply(a)); else fetchMock.mockRejectedValueOnce(a);
};
const outcome = () => counted.mock.calls.map(([service, , ok]) => [service, ok]);

describe("повтор", () => {
  it("чтение повторяем при 502–504 и обрыве, в замер идёт один вызов", async () => {
    answers(503, netError("ECONNRESET"), 200);
    expect((await http(GET)).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(outcome()).toEqual([["Roblox", true]]);
  });

  it("запись не повторяем: сервис мог её выполнить", async () => {
    answers(netError("ECONNRESET"));
    await expect(http("https://securepay.tinkoff.ru/v2/Init", { method: "POST" })).rejects.toThrow("fetch failed");
    answers(502);
    expect((await http("https://securepay.tinkoff.ru/v2/Init", { method: "POST" })).status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(outcome()).toEqual([["Т-Банк", false], ["Т-Банк", false]]);
  });

  it("запись, которая точно не ушла, повторяем; `retry: false` — никогда", async () => {
    answers(netError("ECONNREFUSED"), 200);
    expect((await http("https://api.telegram.org/botX/sendMessage", { method: "POST" })).status).toBe(200);
    answers(netError("ECONNREFUSED"));
    await expect(http(GET, { retry: false })).rejects.toThrow("fetch failed");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("обычный отказ — ответ, а не повод спросить ещё раз", async () => {
    answers(404);
    expect((await http(GET)).status).toBe(404);
    answers(429);
    await http(GET);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // 429 — сервис нас не пустил: в сбоях он виден.
    expect(outcome()).toEqual([["Roblox", true], ["Roblox", false]]);
  });
});

describe("предел", () => {
  const hang = () => fetchMock.mockImplementation((_url, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason));
  }));

  it("сервис молчит — ждём не дольше предела, повторы в него же", async () => {
    hang();
    const at = Date.now();
    await expect(http(GET, { timeoutMs: 80 })).rejects.toMatchObject({ name: "TimeoutError" });
    expect(Date.now() - at).toBeLessThan(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(outcome()).toEqual([["Roblox", false]]);
  });

  it("на паузу времени не осталось — отдаём что есть", async () => {
    answers(503);
    expect((await http(GET, { timeoutMs: 250 })).status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("прервал сам вызывающий — сервису это в минус не пишем", async () => {
    hang();
    const abort = new AbortController();
    const call = http(GET, { signal: abort.signal });
    abort.abort();
    await expect(call).rejects.toMatchObject({ name: "AbortError" });
    expect(counted).not.toHaveBeenCalled();
  });
});
