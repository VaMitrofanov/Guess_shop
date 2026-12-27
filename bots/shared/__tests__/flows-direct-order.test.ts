/** @jest-environment node */
/**
 * Прямой заказ и его оплата — одни экраны на TG и ВК (27.12.2026).
 *
 * Держим здесь то, на чём спотыкались: кнопка обязана вести к своему
 * обработчику в обоих ботах, отказ оплаты — к действию, а не по кругу, и ни
 * одна внутренняя ошибка не должна попасть к клиенту («❌ Payment API HTTP 502»).
 */
import fs from "node:fs";
import path from "node:path";

jest.mock("../db", () => ({ db: {} }));

import { CB } from "../admin";
import { BotPaymentApiError } from "../bot-payment-api";
import { directBonusScreen, directNickScreen, directPacksScreen, directStepLine, directSummaryScreen } from "../flows/direct-order";
import { paymentFailedScreen, paymentReadyScreen } from "../flows/direct-pay";
import { FLOW, vkPayloadFor, vkRows, type FlowScreen } from "../flows/screen";
import { directPrice, fmtRub } from "../retail-pricing";
import { plainText, screenPlain } from "../screen-look";

const read = (file: string): string => fs.readFileSync(path.join(__dirname, "..", "..", "..", file), "utf8");
const labels = (screen: FlowScreen): string[] => (screen.rows ?? []).flat().map((b) => b.label);

describe("кнопки ведут к своим обработчикам", () => {
  it("callback'и экранов — те же, что ловит Telegram-бот", () => {
    expect([
      FLOW.startDirect, FLOW.startDirectAnyway, FLOW.directPack(500), FLOW.directCatalog, FLOW.directCompact, FLOW.directCustom, FLOW.directBonus, FLOW.directNoBonus,
      FLOW.directNickOk, FLOW.directNickNew, FLOW.directSubmit, FLOW.directBack, FLOW.directCancel,
      FLOW.directPaySite("i1"), FLOW.directPayCard("i1"), FLOW.directPayTransfer("i1"), FLOW.directCancelIntent("i1"),
    ]).toEqual([
      CB.startDirect, CB.startDirectAnyway, CB.directPack(500), CB.directCatalog, CB.directCompact, CB.customDirect, CB.confirmDirect, CB.confirmDirectNb,
      CB.directNickOk, CB.directNickNew, CB.directSubmit, CB.directBack, CB.directCancel,
      CB.directPaySite("i1"), CB.directPayBank("i1"), CB.directPayManual("i1"), CB.userCancelIntent("i1"),
    ]);
  });

  it("каждая команда для ВК есть в разборе бота ВК", () => {
    const source = read("bots/vk/handlers.ts");
    const ids = [
      FLOW.startDirectAnyway, FLOW.directPack(500), FLOW.directCatalog, FLOW.directCustom, FLOW.directBonus, FLOW.directNoBonus, FLOW.directNickOk, FLOW.directNickNew,
      FLOW.directSubmit, FLOW.directBack, FLOW.directCancel, FLOW.directPaySite("i1"), FLOW.directCancelIntent("i1"),
    ];
    for (const id of ids) expect(source).toContain(`command === "${vkPayloadFor(id).command}"`);
  });

  it("сумма, способ и заказ доезжают до ВК", () => {
    expect(vkPayloadFor("dp:1500")).toEqual({ command: "direct_pack", amount: 1500 });
    expect(vkPayloadFor("dps:abc")).toEqual({ command: "direct_pay", method: "SITE", intentId: "abc" });
    expect(vkPayloadFor("dpb:abc")).toEqual({ command: "direct_pay", method: "BOT_ACQUIRING", intentId: "abc" });
    expect(vkPayloadFor("dpm:abc")).toEqual({ command: "direct_pay", method: "MANUAL_TRANSFER", intentId: "abc" });
    expect(vkPayloadFor("uci:abc")).toEqual({ command: "direct_cancel_intent", intentId: "abc" });
  });
});

describe("сколько робуксов", () => {
  it("цена на кнопке — уже со скидкой, прошлая сумма — первой и зелёной", () => {
    const screen = directPacksScreen({ platform: "TG", bonus: 0, rubleDiscount: 50, lastAmount: 800 });
    expect(screen.rows?.[0][0]).toMatchObject({ id: "dp:800", label: `🔄 800 R$ — ${fmtRub(directPrice(800) - 50)}`, tone: "positive" });
    expect(screen.text).toContain("Ваша скидка <b>50 ₽</b> уже в ценах");
  });

  it("полный список: в Telegram десять сумм, в ВК восемь — больше десяти кнопок он не примет", () => {
    const count = (platform: "TG" | "VK") => (directPacksScreen({ platform, bonus: 0, rubleDiscount: 0, catalog: true }).rows ?? []).flat().filter((b) => /^dp:\d+$/.test(b.id)).length;
    expect(count("TG")).toBe(10);
    expect(count("VK")).toBe(8);
    expect((directPacksScreen({ platform: "VK", bonus: 0, rubleDiscount: 0, catalog: true }).rows ?? []).flat()).toHaveLength(10);
  });
});

describe("шаги", () => {
  it("с бонусом пять, без него четыре", () => {
    expect((["amount", "nick", "gamepass", "summary"] as const).map((phase) => plainText(directStepLine(false, phase))))
      .toEqual(["Шаг 1 из 4", "Шаг 2 из 4", "Шаг 3 из 4", "Шаг 4 из 4"]);
    expect(plainText(directStepLine(true, "bonus"))).toBe("Шаг 2 из 5");
    expect(plainText(directStepLine(true, "summary"))).toBe("Шаг 5 из 5");
  });

  it("бонус: платите столько же, получаете больше", () => {
    const text = plainText(directBonusScreen({ amount: 500, bonus: 100, rublePrice: 440 }).text);
    expect(text).toContain("440 ₽");
    expect(text).toContain("600 R$");
  });

  it("ник из профиля — одной кнопкой, имя с угловыми скобками разметку не ломает", () => {
    expect(labels(directNickScreen({ nick: "Lisa_2015" }))[0]).toBe("✅ Да, на Lisa_2015");
    expect(directNickScreen({ nick: "<b>x" }).text).toContain("&lt;b&gt;x");
  });
});

describe("проверьте заказ", () => {
  const base = { totalAmount: 600, bonus: 100, rubleDiscount: 50, rublePrice: 390, nick: "Lisa_2015", pass: { name: "VIP", price: 858 } };

  it("называет сумму, ник, геймпасс и цену — без курса и столбиков", () => {
    const text = plainText(directSummaryScreen(base).text);
    expect(text).toContain("Придёт: 600 R$, из них 100 — ваш бонус");
    expect(text).toContain("На ник: Lisa_2015");
    expect(text).toContain("Геймпасс: VIP за 858 R$");
    expect(text).toContain("К оплате: 390 ₽, скидка 50 ₽ учтена");
    expect(text).not.toMatch(/₽\/R\$|━|─/);
  });

  it("набор на десятки тысяч не превращается в простыню", () => {
    const parts = Array.from({ length: 60 }, (_, i) => ({ gamepassId: String(i), name: `VIP ${i}`, price: 2143, amount: 1500, repeat: false }));
    const lines = directSummaryScreen({ ...base, totalAmount: 90_000, parts }).folds?.[0].lines ?? [];
    expect(lines).toHaveLength(7);
    expect(lines.at(-1)).toBe("…и ещё 54");
  });
});

describe("оплата не открылась", () => {
  const failed = (error: unknown, afterEmail = false) => paymentFailedScreen(error, { intentId: "i1", afterEmail });

  it.each([
    ["сеть", new Error("fetch failed")],
    ["сайт ответил 502", new BotPaymentApiError("Payment API HTTP 502", null)],
    ["нет ключа подписи", new Error("BOT_PAYMENT_API_SECRET is not configured")],
  ])("%s: внутренняя ошибка клиенту не показывается, способы остаются", (_name, error) => {
    const screen = failed(error, true);
    expect(screenPlain(screen)).not.toMatch(/HTTP|fetch|SECRET|API/i);
    expect(screenPlain(screen)).toContain("Почту запомнили");
    expect(labels(screen)).toContain("🌐 Оплатить на сайте");
  });

  it.each(["GAMEPASS_CHANGED", "EXPIRED", "BENEFITS_CHANGED", "NOT_FOUND", "ALREADY_PROCESSED"])("%s: повтором не чинится — только собрать заново", (code) => {
    const screen = failed(new BotPaymentApiError("Причина словами", code));
    expect(screen.text).toContain("Причина словами.");
    expect((screen.rows ?? []).flat().map((b) => b.id)).toEqual([FLOW.startDirect]);
  });

  it("способ уже выбран: предлагаем открыть его, а не те же кнопки по кругу", () => {
    expect((failed(new BotPaymentApiError("x", "MANUAL_CHOSEN")).rows ?? []).flat().map((b) => b.id)).toEqual([FLOW.directPayTransfer("i1")]);
    expect((failed(new BotPaymentApiError("x", "TBANK_CHOSEN")).rows ?? []).flat().map((b) => b.id)).toEqual([FLOW.directPayCard("i1")]);
  });

  it("оба бота показывают отказ через этот экран — и после почты, и по кнопке способа", () => {
    for (const file of ["bots/tg/handlers.ts", "bots/vk/handlers.ts"]) {
      expect(read(file).split("paymentFailedScreen(error, {").length - 1).toBe(2);
    }
  });
});

it("реквизиты: телефон и сумму в Telegram копируют кнопкой, в ВК таких кнопок нет", () => {
  const screen = paymentReadyScreen({ method: "MANUAL_TRANSFER", amountKopecks: 44_050, statusUrl: "https://robloxbank.ru/s", manual: { bank: "Т‑Банк", recipient: "Иван И.", phone: "+79990000000" } });
  expect((screen.rows ?? []).flat().map((b) => b.copy).filter(Boolean)).toEqual(["+79990000000", "440.5"]);
  expect(vkRows(screen).flat().map((b) => b.label)).toEqual(["📊 Статус заказа"]);
});
