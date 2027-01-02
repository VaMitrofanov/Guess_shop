import { stripHtml, plainNotice, tgSend } from "../notify";
import { formatAdminNotice, liveTime, mskDayTime, passRef } from "../notify-format";
import { orderAgeMark } from "../order-age";
import { telegramHtmlErrors } from "../testing/notice";

const at = new Date("2026-12-25T15:55:30Z");
const DAY = 86_400_000;

describe("живое время", () => {
  it("«5 минут назад» считает Telegram, а запасной текст — дата: она не устаревает", () => {
    expect(liveTime(at)).toBe(`<tg-time unix="${Math.floor(at.getTime() / 1000)}" format="r">25.12 18:55</tg-time>`);
    expect(liveTime(at.toISOString())).toBe(liveTime(at));
    expect(telegramHtmlErrors(liveTime(at))).toEqual([]);
  });

  it("дата — московская, даже когда по Гринвичу ещё вчера", () => {
    expect(mskDayTime(new Date("2026-12-25T22:30:00Z"))).toBe("26.12 01:30");
  });

  it("давность: свежим ничего, 🟠 от трёх дней, 🔴 от недели", () => {
    const ago = (days: number) => orderAgeMark(at, at.getTime() + days * DAY);
    expect([0, 2.9, 3, 6.9, 7, 40].map(ago)).toEqual(["", "", "🟠 ", "🟠 ", "🔴 ", "🔴 "]);
  });
});

describe("пасс", () => {
  it("номер открывает пасс на Roblox", () => {
    expect(passRef("1907029789")).toBe('🎫 <a href="https://www.roblox.com/game-pass/1907029789">1907029789</a>');
    expect(passRef(555)).toContain(">555</a>");
  });

  it("номера нет или пришёл мусор — без битой ссылки", () => {
    expect(passRef(null)).toBe("🎫 —");
    expect(passRef(`"><b>`)).toBe("🎫 —");
  });
});

describe("строка 👉", () => {
  it("есть только у срочных: факт остальных обязан лежать в lines", () => {
    const text = (marker: "action" | "urgent") => formatAdminNotice({ marker, zone: "WB", title: "т", lines: ["факт", null, false], next: "сделать" });
    expect(text("urgent")).toBe("🔴 <b>WB · т</b>\nфакт\n👉 сделать");
    expect(text("action")).toBe("🟠 <b>WB · т</b>\nфакт");
  });
});

describe("Telegram не разобрал разметку", () => {
  const realFetch = global.fetch;
  const bodies: { text: string; parse_mode?: string }[] = [];
  const answer = (reply: (n: number) => unknown) => {
    bodies.length = 0;
    global.fetch = jest.fn(async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => reply(bodies.length) };
    }) as never;
  };

  beforeEach(() => { delete process.env.VALIDATOR_SOURCE_URL; jest.spyOn(console, "error").mockImplementation(() => undefined); });
  afterEach(() => { global.fetch = realFetch; jest.restoreAllMocks(); });

  it("увед всё равно доходит — текстом без разметки", async () => {
    answer((n) => (n === 1
      ? { ok: false, error_code: 400, description: "Bad Request: can't parse entities: Unsupported start tag" }
      : { ok: true, result: { message_id: 7 } }));
    const reply = await tgSend("-100", "🔴 <b>DBS · возврат</b>\nАня <3 &amp; Ко\n<code>ZZF7T5B</code>", { message_thread_id: 7 });
    expect(reply).toMatchObject({ ok: true });
    expect(bodies).toHaveLength(2);
    expect(telegramHtmlErrors(bodies[1].text)).toEqual([]);
    expect(bodies[1].text).toContain("DBS · возврат");
    expect(bodies[1].text).toContain("ZZF7T5B");
    expect(bodies[1]).toMatchObject({ message_thread_id: 7 });
  });

  it("другой отказ не повторяем: клиент закрыл бота — второй раз не поможет", async () => {
    answer(() => ({ ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }));
    await tgSend("1", "текст");
    expect(bodies).toHaveLength(1);
  });

  it("запасной текст не двоит экранирование", () => {
    expect(plainNotice("<b>Аня &lt;3</b> &amp; Ко")).toBe("Аня &lt;3 &amp; Ко");
    expect(stripHtml("<b>x</b>")).toBe("x");
  });
});
