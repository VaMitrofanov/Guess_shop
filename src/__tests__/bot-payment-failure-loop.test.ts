/* Отказ подготовить оплату в боте (05.11.2026, VK).
   Покупательница прислала email — бот ответил «пасс уже выкуплен» и снова
   показал кнопки способов оплаты. Каждая вела к тому же email и тому же
   отказу. Неповторяемый отказ обязан вести к новому заказу, а email — не
   спрашиваться второй раз.

   Что видит человек — `bots/shared/__tests__/flows-direct-order.test.ts`; здесь
   — договор кодов между сервером и ботами. */
import fs from "node:fs";
import path from "node:path";
import { BotPaymentApiError, isTerminalBotPaymentError } from "../../bots/shared/bot-payment-api";

const read = (file: string) => fs.readFileSync(path.join(__dirname, "..", "..", file), "utf8");

describe("отказ оплаты в боте", () => {
  it("пасс/срок/бонус/уже закрыт — неповторяемые, сеть и реквизиты — повторяемые", () => {
    for (const code of ["GAMEPASS_CHANGED", "EXPIRED", "BENEFITS_CHANGED", "NOT_FOUND", "ALREADY_PROCESSED"]) {
      expect(isTerminalBotPaymentError(new BotPaymentApiError("x", code))).toBe(true);
    }
    for (const code of ["CONFIGURATION", "PAYMENT_OPENING", "MANUAL_CHOSEN", "TBANK_CHOSEN", null]) {
      expect(isTerminalBotPaymentError(new BotPaymentApiError("x", code))).toBe(false);
    }
    expect(isTerminalBotPaymentError(new Error("fetch failed"))).toBe(false);
  });

  it("API бота передаёт код отказа, который отдаёт сервер", () => {
    const route = read("src/app/api/internal/bot-payments/route.ts");
    expect(route).toContain("{ error: error.message, code: error.code }");
    expect(route).toContain('code: "MANUAL_CHOSEN"');
    expect(route).toContain('code: "TBANK_CHOSEN"');
    expect(read("bots/shared/bot-payment-api.ts")).toContain("new BotPaymentApiError(");
  });

  it.each([
    ["bots/vk/handlers.ts", "vkReceiptEmails"],
    ["bots/tg/handlers.ts", "tgReceiptEmails"],
  ])("%s: email второй раз не спрашивается", (file, cache) => {
    const src = read(file);
    expect(src).toContain(`${cache}.set(`);
    expect(src).toContain(`${cache}.get(`);
  });
});
