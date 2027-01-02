import { buildAdminOrderCardText, orderCardCopies, type AdminOrderCardInput } from "../../bots/shared/admin-order-card";
import { telegramHtmlErrors } from "../../bots/shared/testing/notice";

/** Карточка «ждёт выкупа» с сайта: текст общий с ботами (`admin-order-card.ts`). */
const card = (order: Partial<AdminOrderCardInput>, now: string) => buildAdminOrderCardText({
  amount: 1000, gamepassUrl: "https://www.roblox.com/game-pass/1784555857", platform: "TG", wbCode: "QARJR71",
  userDisplay: "Данил", fromSite: true, viaWebOneTap: true, ...order,
}, { wbOrderId: null, orderSource: "WB", now: new Date(now) });

describe("web one-tap admin card", () => {
  it("makes a week-old order impossible to miss", () => {
    const text = card({
      amount: 1200, gamepassUrl: "https://www.roblox.com/game-pass/1910524659", wbCode: "WYH9S21",
      userDisplay: "Alena", creatorName: "Victoria_vu35", createdAt: new Date("2026-07-11T10:00:00.000Z"),
    }, "2026-07-18T14:00:00.000Z");

    expect(text).toContain("ONE-TAP С САЙТА");
    // Возраст считает сам Telegram у каждого, кто смотрит; 🔴 — недельный.
    const at = Date.parse("2026-07-11T10:00:00.000Z") / 1000;
    expect(text).toContain(`⏳ 🔴 <tg-time unix="${at}" format="r">`);
    expect(text).toContain("🎫 <code>1910524659</code>");
    // Источник — «(сайт)»: карточка собрана на сайте, а не в боте.
    expect(text).toContain("📱 TG (сайт)");
    expect(telegramHtmlErrors(text)).toEqual([]);
  });

  it("отличает ручную ссылку от one-tap, чтобы менеджер знал про скрытый плейс", () => {
    const text = card({ platform: "VK", createdAt: new Date("2026-08-24T10:00:00.000Z"), viaManualLink: true }, "2026-08-24T10:20:00.000Z");
    // С 12.12.2026 текст общий с ботами: «ССЫЛКА ВРУЧНУЮ», а «с сайта» — в строке источника.
    expect(text).toContain("ССЫЛКА ВРУЧНУЮ");
    expect(text).toContain("📘 VK (сайт)");
    expect(text).not.toContain("ONE-TAP С САЙТА");
  });

  it("маркирует заказ, где пасс создал наш бот по API-ключу", () => {
    // Владельцу это нужно ДО выкупа: цену и «в продаже» выставляли мы, значит и
    // спрашивать за них с нас. Маркер вытесняет 🌐/🔗 — источник тут не главное.
    const order = {
      amount: 2000, gamepassUrl: "https://www.roblox.com/game-pass/1963665231", wbCode: "84CR7UZ", userDisplay: "@buyer",
      creatorName: "mono262910", createdAt: new Date("2026-09-06T10:00:00.000Z"), viaKey: true,
      splitParts: [{ gamepassId: "1963665231", amount: 1500 }, { gamepassId: "1970321037", amount: 500 }],
    };
    const text = card(order, "2026-09-06T10:05:00.000Z");

    expect(text).toContain("ПАСС СОЗДАН ПО API-КЛЮЧУ");
    expect(text).not.toContain("ONE-TAP С САЙТА");
    // Разбивка 2000 остаётся на месте: два пасса, оба ID видны админу.
    expect(text).toContain("1963665231");
    expect(text).toContain("1970321037");
    // Номиналы частей разные — цены видны сразу.
    expect(text).toContain("2143 + 715 R$");
    // И у каждой части своя кнопка «📋»: покупают их по очереди, с разных аккаунтов.
    expect(orderCardCopies(order)).toEqual([
      { text: "📋 2143 R$", copy_text: { text: "1963665231" } },
      { text: "📋 715 R$", copy_text: { text: "1970321037" } },
    ]);
  });
});

describe("карточка «ждёт выкупа» — одна на ботов и сайт", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("fs") as typeof import("fs");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require("path") as typeof import("path");
  const read = (file: string) => fs.readFileSync(path.join(__dirname, "..", "..", file), "utf8");

  it("сайт и боты отправляют её одной функцией, копий нет", () => {
    for (const file of ["src/lib/admin-card.ts", "bots/shared/admin.ts"]) {
      expect(read(file)).toContain("deliverOrderCard");
      expect(read(file)).not.toContain("buildAdminOrderCardText");
    }
    expect(read("src/lib/admin-card.ts")).not.toContain("formatAdminNotice");
    expect(read("src/lib/order-age.ts")).toContain('from "../../bots/shared/order-age"');
  });
});
