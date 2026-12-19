import { buildWebOrderCardText } from "@/lib/admin-card";
import { telegramAdminRecipients } from "@/lib/telegram";

describe("web one-tap admin card", () => {
  const realEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...realEnv };
  });

  it("makes a week-old order impossible to miss", () => {
    const text = buildWebOrderCardText({
      id: "order-1",
      amount: 1200,
      gamepassUrl: "https://www.roblox.com/game-pass/1910524659",
      platform: "TG",
      wbCode: "WYH9S21",
      userDisplay: "Alena",
      creatorName: "Victoria_vu35",
      createdAt: new Date("2026-07-11T10:00:00.000Z"),
    }, new Date("2026-07-18T14:00:00.000Z"));

    expect(text).toContain("ONE-TAP С САЙТА");
    expect(text).toContain("⏳ 🔴 7 дней 4 ч · недельный");
    expect(text).toContain("🎫 <code>1910524659</code>");
    // Источник — «(сайт)»: карточка собрана на сайте, а не в боте.
    expect(text).toContain("📱 TG (сайт)");
  });

  it("отличает ручную ссылку от one-tap, чтобы менеджер знал про скрытый плейс", () => {
    const text = buildWebOrderCardText({
      id: "order-2",
      amount: 1000,
      gamepassUrl: "https://www.roblox.com/game-pass/1784555857",
      platform: "VK",
      wbCode: "QARJR71",
      userDisplay: "Данил",
      creatorName: "lokomotiv_2018",
      createdAt: new Date("2026-08-24T10:00:00.000Z"),
      manualLink: true,
    }, new Date("2026-08-24T10:20:00.000Z"));

    // С 12.12.2026 текст общий с ботами: «ССЫЛКА ВРУЧНУЮ», а «с сайта» — в строке источника.
    expect(text).toContain("ССЫЛКА ВРУЧНУЮ");
    expect(text).toContain("📘 VK (сайт)");
    expect(text).not.toContain("ONE-TAP С САЙТА");
  });

  it("маркирует заказ, где пасс создал наш бот по API-ключу", () => {
    // Владельцу это нужно ДО выкупа: цену и «в продаже» выставляли мы, значит и
    // спрашивать за них с нас. Маркер вытесняет 🌐/🔗 — источник тут не главное.
    const text = buildWebOrderCardText({
      id: "order-3",
      amount: 2000,
      gamepassUrl: "https://www.roblox.com/game-pass/1963665231",
      platform: "TG",
      wbCode: "84CR7UZ",
      userDisplay: "@buyer",
      creatorName: "mono262910",
      createdAt: new Date("2026-09-06T10:00:00.000Z"),
      viaKey: true,
      splitParts: [
        { gamepassId: "1963665231", amount: 1500 },
        { gamepassId: "1970321037", amount: 500 },
      ],
    }, new Date("2026-09-06T10:05:00.000Z"));

    expect(text).toContain("ПАСС СОЗДАН ПО API-КЛЮЧУ");
    expect(text).not.toContain("ONE-TAP С САЙТА");
    // Разбивка 2000 остаётся на месте: два пасса, оба ID видны админу.
    expect(text).toContain("1963665231");
    expect(text).toContain("1970321037");
    // Номиналы частей разные — цены видны сразу.
    expect(text).toContain("2143 + 715 R$");
  });

  it("deduplicates and trims configured admin chat IDs", () => {
    process.env = { ...realEnv, ADMIN_IDS: " 111,222,111,, 222 ", TG_CHAT_ID: "333" };
    expect(telegramAdminRecipients()).toEqual(["111", "222"]);
  });
});

describe("карточка «ждёт выкупа» — одна на ботов и сайт", () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require("fs") as typeof import("fs");
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const path = require("path") as typeof import("path");
  const read = (file: string) => fs.readFileSync(path.join(__dirname, "..", "..", file), "utf8");

  it("сайт и боты собирают текст одной функцией, копий нет", () => {
    expect(read("src/lib/admin-card.ts")).toContain("buildAdminOrderCardText");
    expect(read("bots/shared/admin.ts")).toContain("buildAdminOrderCardText");
    expect(read("src/lib/admin-card.ts")).not.toContain("formatAdminNotice");
    expect(read("src/lib/order-age.ts")).toContain('from "../../bots/shared/order-age"');
  });
});
