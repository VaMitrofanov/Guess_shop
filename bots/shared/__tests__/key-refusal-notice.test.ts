jest.mock("../notify", () => {
  const actual = jest.requireActual("../notify");
  return { ...actual, tgSend: jest.fn(async () => ({ ok: true })) };
});
jest.mock("../admin-route", () => {
  const actual = jest.requireActual("../admin-route");
  return { ...actual, adminTargets: jest.fn(async () => [{ chatId: "-100", key: "-100#7", extra: {} }]) };
});
jest.mock("../order-thread", () => ({ orderThreadRoots: jest.fn(async () => null) }));

import { tgSend } from "../notify";
import { KEY_REFUSAL_STREAK, keyRefusalNotice, refusalStreak, watchKeyRefusals } from "../key-refusal-notice";
import { noticeText, telegramHtmlErrors } from "../testing/notice";

const at = (min: number) => new Date(Date.UTC(2026, 11, 13, 15, min));
const row = (result: string, min: number) => ({ result, createdAt: at(min) });

describe("серия одинаковых отказов ключа", () => {
  it("третий одинаковый подряд — серия", () => {
    const s = refusalStreak([row("scope_wrong_universe", 40), row("scope_wrong_universe", 20), row("scope_wrong_universe", 0)]);
    expect(s).toMatchObject({ result: "scope_wrong_universe" });
    expect(s!.last.getTime() - s!.first.getTime()).toBe(40 * 60_000);
  });

  it("четвёртый такой же — уже сказали, молчим", () => {
    expect(refusalStreak([
      row("scope_wrong_universe", 50), row("scope_wrong_universe", 40),
      row("scope_wrong_universe", 20), row("scope_wrong_universe", 0),
    ])).toBeNull();
  });

  it("перед серией другой исход — серия новая", () => {
    expect(refusalStreak([row("bad_key", 50), row("bad_key", 40), row("bad_key", 20), row("no_universe", 0)])).not.toBeNull();
  });

  it("разные отказы, удача и сбои Roblox — не серия", () => {
    expect(refusalStreak([row("bad_key", 3), row("no_universe", 2), row("bad_key", 1)])).toBeNull();
    expect(refusalStreak([row("network", 3), row("network", 2), row("network", 1)])).toBeNull();
    expect(refusalStreak([row("ok", 3), row("ok", 2), row("ok", 1)])).toBeNull();
    expect(refusalStreak([row("bad_key", 2), row("bad_key", 1)])).toBeNull();
  });

  it("увед: задача в «Нужно действие», понятная причина, без голых <>", () => {
    const text = noticeText([keyRefusalNotice({
      via: "vk-bot", code: "RPYW7XB", denomination: 500, nick: "Maca<3456790>",
      streak: { result: "scope_wrong_universe", first: at(0), last: at(44) },
      snapshotLine: "🧾 Maca3456790 ✓ → игры нет → пасса нет → ключ 1/2 → ВК",
    })]);
    expect(telegramHtmlErrors(text)).toEqual([]);
    expect(text).toContain("ключ не выходит");
    expect(text).toContain("не та строка universe");
    expect(text).toContain("44 мин");
    expect(text).toContain(`${KEY_REFUSAL_STREAK} раза подряд`);
    expect(text).toContain("🧾");
    expect(text).toContain("Maca&lt;3456790&gt;");
  });
});

describe("watchKeyRefusals", () => {
  const send = tgSend as jest.Mock;
  beforeEach(() => send.mockClear());

  const dbWith = (rows: { result: string; createdAt: Date }[]) => ({
    robloxKeyOutcome: { findMany: jest.fn(async () => rows) },
    wbOrder: { findFirst: jest.fn(async () => ({ amount: 500 })) },
  });

  it("на третьем одинаковом отказе шлёт один увед с кнопкой TWA", async () => {
    const db = dbWith([row("scope_wrong_universe", 44), row("scope_wrong_universe", 20), row("scope_wrong_universe", 0)]);
    const sent = await watchKeyRefusals(db as never, { via: "vk-bot", result: "scope_wrong_universe", nick: "Maca3456790", code: "RPYW7XB" });
    expect(sent).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const [chatId, text, extra] = send.mock.calls[0];
    expect(chatId).toBe("-100");
    expect(text).toContain("RPYW7XB");
    expect(JSON.stringify(extra)).toContain("startapp=RPYW7XB");
    // Ищем и по нику (без регистра), и по коду.
    const where = (db.robloxKeyOutcome.findMany as jest.Mock).mock.calls[0][0].where;
    expect(where.OR).toEqual([{ nick: { equals: "Maca3456790", mode: "insensitive" } }, { code: "RPYW7XB" }]);
  });

  it("удача и сбой Roblox базу не трогают", async () => {
    const db = dbWith([]);
    expect(await watchKeyRefusals(db as never, { via: "tg-bot", result: "ok", nick: "a" })).toBe(false);
    expect(await watchKeyRefusals(db as never, { via: "tg-bot", result: "network", nick: "a" })).toBe(false);
    expect(db.robloxKeyOutcome.findMany).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("ошибка базы не ломает поток клиента", async () => {
    const db = { robloxKeyOutcome: { findMany: jest.fn(async () => { throw new Error("down"); }) }, wbOrder: { findFirst: jest.fn() } };
    await expect(watchKeyRefusals(db as never, { via: "site", result: "bad_key", nick: "a" })).resolves.toBe(false);
  });
});
