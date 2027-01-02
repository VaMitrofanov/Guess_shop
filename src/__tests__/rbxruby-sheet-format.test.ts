/**
 * 📒 Таблица выкупов RBXRUBY (30.11.2026): лист на неделю (пн–вс по Москве), колонки A–J,
 * соцсеть залита цветом канала (TG голубой, ВК сиреневый, нет — без заливки).
 */
import { appendRowsRequest, isDefaultSheetTitle, mskDateTime, newWeekRequests, sheetRow, sheetWeekOf, socialOf } from "@/lib/rbxruby-sheet-format";

describe("sheetWeekOf", () => {
  it("неделя с понедельника по Москве", () => {
    // Пн 30.11.2026 00:30 МСК = вс 29.11 21:30 UTC.
    expect(sheetWeekOf(new Date("2026-11-29T21:30:00Z"))).toMatchObject({ title: "30.11–06.12", sheetId: 20261130 });
    // Вс 29.11 23:30 МСК — ещё прошлая неделя.
    expect(sheetWeekOf(new Date("2026-11-29T20:30:00Z"))).toMatchObject({ title: "23.11–29.11", sheetId: 20261123 });
    expect(sheetWeekOf(new Date("2026-12-30T10:00:00Z")).title).toBe("28.12–03.01");
  });
});

describe("socialOf", () => {
  it("TG главнее, у ВК — имя, без каналов — пусто", () => {
    expect(socialOf({ tgId: "1", vkId: "2", username: "nick", name: "Имя" })).toEqual({ text: "@nick", channel: "TG" });
    expect(socialOf({ tgId: null, vkId: "2", username: null, name: "Ника Петрова" })).toEqual({ text: "Ника Петрова", channel: "VK" });
    expect(socialOf({ tgId: null, vkId: null })).toEqual({ text: "", channel: null });
  });
});

describe("sheetRow", () => {
  const base = {
    wbCode: "456N64M", deliveryCode: "003792", extCode: "14811553", robloxNick: "Element_Namber1",
    amount: 500, at: new Date("2026-11-29T20:16:28Z"), rate: 2.9, usd: 2.073, seller: "Cwinjs",
  };
  it("A–J по порядку, код доставки с нулём впереди, время по Москве", () => {
    const r = sheetRow({ ...base, social: { text: "@nick", channel: "TG" } });
    expect(r.values).toHaveLength(10);
    expect(r.values[0]).toEqual({ userEnteredValue: { stringValue: "456N64M" } });
    expect(r.values[1]).toEqual({ userEnteredValue: { stringValue: "003792" } });
    expect(r.values[5]).toMatchObject({ userEnteredValue: { numberValue: 500 } });
    expect(r.values[6]).toEqual({ userEnteredValue: { stringValue: "29.11.2026 23:16" } });
    expect(r.values[7]).toMatchObject({ userEnteredValue: { numberValue: 2.9 } });
    expect(r.values[9]).toEqual({ userEnteredValue: { stringValue: "Cwinjs" } });
    expect(r.values[4]).toMatchObject({ userEnteredFormat: { backgroundColor: expect.any(Object) } });
  });
  it("разные цвета у TG и ВК, без соцсети — без заливки и пусто", () => {
    const tg = sheetRow({ ...base, social: { text: "@a", channel: "TG" } }).values[4];
    const vk = sheetRow({ ...base, social: { text: "Аня", channel: "VK" } }).values[4];
    const none = sheetRow({ ...base, deliveryCode: null, social: { text: "", channel: null } });
    expect(tg.userEnteredFormat).not.toEqual(vk.userEnteredFormat);
    expect(none.values[4]).toEqual({});
    expect(none.values[1]).toEqual({});
  });
});

describe("запросы", () => {
  it("новый лист — первым, с шапкой и закреплённой строкой; строки — appendCells", () => {
    const week = sheetWeekOf(new Date("2026-11-30T10:00:00Z"));
    const reqs = newWeekRequests(week);
    expect(reqs[0]).toMatchObject({ addSheet: { properties: { sheetId: 20261130, title: "30.11–06.12", index: 0, gridProperties: { frozenRowCount: 1 } } } });
    expect(JSON.stringify(reqs[1])).toContain("Код доставки");
    expect(appendRowsRequest(20261130, [])).toMatchObject({ appendCells: { sheetId: 20261130 } });
  });
  it("пустой лист новой таблицы узнаём по имени", () => {
    expect(isDefaultSheetTitle("Лист1")).toBe(true);
    expect(isDefaultSheetTitle("Sheet1")).toBe(true);
    expect(isDefaultSheetTitle("30.11–06.12")).toBe(false);
  });
  it("время — по Москве", () => {
    expect(mskDateTime(new Date("2026-11-30T05:04:00Z"))).toBe("30.11.2026 08:04");
  });
});
