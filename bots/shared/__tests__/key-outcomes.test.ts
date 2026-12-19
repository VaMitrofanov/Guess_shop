import { applyKeyOutcome, summarizeKeyOutcomes } from "../key-outcomes";

describe("учёт исходов ключа", () => {
  const now = new Date("2026-11-15T09:00:00Z");
  it("копит по дням и причинам, свежие сверху, ключа в записи нет", () => {
    let s = applyKeyOutcome(null, { via: "tg-bot", result: "ok", nick: "a" }, now);
    s = applyKeyOutcome(s, { via: "site", result: "bad_scope", nick: "b" }, now);
    s = applyKeyOutcome(s, { via: "vk-bot", result: "bad_scope", nick: "c" }, now);
    expect(s.days["2026-11-15"]).toEqual({ ok: 1, bad_scope: 2 });
    expect(s.recent[0]).toMatchObject({ via: "vk-bot", result: "bad_scope", nick: "c" });
    const sum = summarizeKeyOutcomes(s, 7, now);
    expect(sum).toEqual({ total: 3, ok: 1, failures: [["bad_scope", 2]] });
  });
  it("за пределами окна не считает", () => {
    const old = applyKeyOutcome(null, { via: "site", result: "no_universe" }, new Date("2026-10-01T09:00:00Z"));
    expect(summarizeKeyOutcomes(old, 7, now).total).toBe(0);
  });
});

describe("исходы ключа — строка на попытку (12.12.2026)", () => {
  const { mergeKeyOutcomes, recordKeyOutcome } = jest.requireActual("../key-outcomes") as typeof import("../key-outcomes");
  it("запись — одна вставка без чтения: гонка двух ботов не теряет исход", async () => {
    const rows: unknown[] = [];
    const db = { robloxKeyOutcome: { create: async (args: { data: unknown }) => { rows.push(args.data); } } };
    await Promise.all([
      recordKeyOutcome(db, { via: "tg-bot", result: "ok", nick: "a" }),
      recordKeyOutcome(db, { via: "vk-bot", result: "bad_scope", nick: "b", code: "ABC1234" }),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toEqual({ via: "vk-bot", result: "bad_scope", nick: "b", code: "ABC1234" });
  });
  it("старый JSON и новые строки складываются в прежнюю сводку", () => {
    const now = new Date("2026-12-12T09:00:00Z");
    const legacy = applyKeyOutcome(null, { via: "site", result: "ok", nick: "x" }, now);
    const merged = mergeKeyOutcomes(legacy, [
      { via: "tg-bot", result: "no_universe", nick: "y", code: null, createdAt: new Date("2026-12-12T10:00:00Z") },
    ]);
    expect(merged.days["2026-12-12"]).toEqual({ ok: 1, no_universe: 1 });
    expect(merged.recent[0]).toMatchObject({ via: "tg-bot", result: "no_universe" });
    expect(summarizeKeyOutcomes(merged, 7, now)).toEqual({ total: 2, ok: 1, failures: [["no_universe", 1]] });
  });
});
