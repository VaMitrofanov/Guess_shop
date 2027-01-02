/** Пока автовыкуп выключен, минутная проверка не ходит на сайт и к поставщику (27.12.2026). */
import { IDLE_SNAPSHOT_MS, rbxrubyOpenCount, rbxrubyTickDue } from "../rbxruby-tick";

const NOW = Date.parse("2026-12-27T10:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
type Ev = { type: string; payload: unknown };

function db(metadata: Record<string, unknown> | null, events: Ev[] = []) {
  const findMany = jest.fn().mockResolvedValue(events);
  return {
    findMany,
    client: { wbSyncCursor: { findUnique: jest.fn().mockResolvedValue(metadata && { metadata }) }, orderEvent: { findMany } } as never,
  };
}
const fresh = { at: ago(60_000) };

describe("rbxrubyTickDue", () => {
  it("выключен, снимок свежий, у поставщика пусто — проверка не нужна", async () => {
    const { client } = db({ mode: "off", snapshot: fresh }, [
      { type: "RBXRUBY_SUBMIT", payload: { extId: "rb-1" } },
      { type: "RBXRUBY_RESULT", payload: { extId: "rb-1" } },
    ]);
    expect(await rbxrubyTickDue(client, { now: NOW })).toBe(false);
  });

  it("включён или тест — каждую минуту, и базу событий не читает", async () => {
    for (const mode of ["on", "dry"]) {
      const { client, findMany } = db({ mode, snapshot: fresh });
      expect(await rbxrubyTickDue(client, { now: NOW })).toBe(true);
      expect(findMany).not.toHaveBeenCalled();
    }
  });

  it("на паузе доводит отправленное, предзаказ и снимок раз в 10 минут", async () => {
    const open = db({ mode: "off", snapshot: fresh }, [{ type: "RBXRUBY_SUBMIT", payload: { extId: "rb-2" } }]);
    expect(await rbxrubyTickDue(open.client, { now: NOW })).toBe(true);
    const preorder = db({ mode: "off", snapshot: fresh, preorder: { count: 1 } });
    expect(await rbxrubyTickDue(preorder.client, { now: NOW })).toBe(true);
    const old = db({ mode: "off", snapshot: { at: ago(IDLE_SNAPSHOT_MS) } });
    expect(await rbxrubyTickDue(old.client, { now: NOW })).toBe(true);
  });

  it("нет настроек, снимка или дата испорчена — проверяем", async () => {
    for (const meta of [null, { mode: "off" }, { mode: "off", snapshot: { at: "вчера" } }]) {
      expect(await rbxrubyTickDue(db(meta).client, { now: NOW })).toBe(true);
    }
  });

  it("рубильник сайта сильнее кнопки", async () => {
    const { client } = db({ mode: "on", snapshot: fresh });
    expect(await rbxrubyTickDue(client, { mode: "off", now: NOW })).toBe(false);
  });
});

it("открытыми считаются отправки без итога", async () => {
  const { client } = db(null, [
    { type: "RBXRUBY_SUBMIT", payload: { extId: "rb-1" } },
    { type: "RBXRUBY_SUBMIT", payload: { extId: "rb-1-2" } },
    { type: "RBXRUBY_RESULT", payload: { extId: "rb-1" } },
  ]);
  expect(await rbxrubyOpenCount(client, NOW)).toBe(1);
});
