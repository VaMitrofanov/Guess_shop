/* Пасс выбран на сайте — один сценарий на TG и ВК (волна 2, 14.12.2026). */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { offerPreselectedPass } from "../flows/preselected-pass";
import { vkPayloadFor, type FlowScreen } from "../flows/screen";
import { plainText } from "../screen-look";

function fakeDb(selected: string | null, status: string | null) {
  return {
    wbCode: { findFirst: async () => (selected === null ? null : { selectedGamepassId: selected }) },
    wbOrder: { findFirst: async () => (status === null ? null : { id: "o1", status }) },
  } as never;
}

function channel() {
  const shown: FlowScreen[] = [];
  return { shown, ch: { platform: "VK" as const, show: async (s: FlowScreen) => { shown.push(s); } } };
}

const INPUT = { code: "ABC1234", amount: 500, guideUrl: "https://robloxbank.ru/guide" };

describe("пасс выбран на сайте", () => {
  it("пасса нет или id битый — показывать нечего", async () => {
    for (const selected of [null, "", "12"]) {
      const { ch, shown } = channel();
      expect(await offerPreselectedPass(fakeDb(selected, null), ch, INPUT)).toBe(false);
      expect(shown).toHaveLength(0);
    }
  });

  it("заказ уже оформлен — «заказ оформлен», кнопки статуса и прямой покупки", async () => {
    const { ch, shown } = channel();
    expect(await offerPreselectedPass(fakeDb("123456", "PENDING"), ch, INPUT)).toBe(true);
    expect(plainText(shown[0].text)).toMatch(/уже/);
    expect(plainText(shown[0].text)).toContain("ABC1234");
    expect(shown[0].rows?.flat().map((b) => vkPayloadFor(b.id).command)).toEqual(["status", "start_direct"]);
  });

  it("заказ ждёт пасс — «выкупаем?» одной кнопкой в обычный приём пасса", async () => {
    for (const status of [null, "AWAITING_GAMEPASS", "REJECTED"]) {
      const { ch, shown } = channel();
      expect(await offerPreselectedPass(fakeDb("123456", status), ch, INPUT)).toBe(true);
      const ids = shown[0].rows?.flat() ?? [];
      expect(vkPayloadFor(ids[0].id)).toEqual({ command: "gp_pick", passId: "123456" });
      expect(vkPayloadFor(ids[1].id)).toEqual({ command: "find_gp_start" });
      expect(ids[2].url).toBe(INPUT.guideUrl);
      expect(plainText(shown[0].text)).toContain("Выкупаем его за 715 R$?");
    }
  });

  it("заказ больше 1500 — один пасс его не закроет: не обещаем выкупить, а проверяем набор", async () => {
    const { ch, shown } = channel();
    expect(await offerPreselectedPass(fakeDb("123456", null), ch, { ...INPUT, amount: 2000 })).toBe(true);
    expect(plainText(shown[0].text).replace(/\u00a0/g, " ")).toContain("Проверим, хватит ли его на заказ в 2 000 R$?");
    expect(plainText(shown[0].text)).not.toContain("2858");
    expect(shown[0].rows?.[0][0].label).toBe("✅ Да, проверить");
  });

  it("упали — false, бот покажет обычное приветствие", async () => {
    const db = { wbCode: { findFirst: async () => { throw new Error("db down"); } }, wbOrder: { findFirst: async () => null } } as never;
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await offerPreselectedPass(db, channel().ch, INPUT)).toBe(false);
    spy.mockRestore();
  });

  it.each(["bots/tg/handlers.ts", "bots/vk/handlers.ts"])("%s зовёт общий сценарий", (file) => {
    const src = readFileSync(join(__dirname, "../../..", file), "utf8");
    expect(src).toContain('from "../shared/flows/preselected-pass"');
    expect(src).not.toContain("Вы уже выбрали геймпасс на сайте");
  });
});
