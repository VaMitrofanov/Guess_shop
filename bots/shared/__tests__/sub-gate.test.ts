jest.mock("../gamepass-search", () => ({ searchGamepassesByNick: jest.fn() }));

import { gateCheckSummary } from "../gamepass-quest";
import { planFromOwned } from "../gamepass-plan";
import { SUB_GATE_WHY, subGateOrderText } from "../sub-gate";

/**
 * Экран подписки (13.12.2026): честная причина, без «бот точнее находит», и
 * итог проверки аккаунта до подписки, если ник известен.
 */
describe("экран подписки", () => {
  it("причина честная и одинаковая в TG и VK", () => {
    const tg = subGateOrderText({ code: "ABC1234", denomination: 1000, channel: "tg" });
    const vk = subGateOrderText({ code: "ABC1234", denomination: 1000, channel: "vk", groupUrl: "https://vk.com/club1" });
    for (const t of [tg, vk]) {
      expect(t).toContain(SUB_GATE_WHY);
      expect(t).not.toMatch(/точнее находит/);
    }
    expect(vk).toContain("https://vk.com/club1");
    expect(vk).toContain("«✅ Я вступил»");
  });

  it("пока проверяем — строка «Проверяем аккаунт», потом итог", () => {
    expect(subGateOrderText({ code: "A", denomination: 1000, nick: "Kid_1", check: "checking", channel: "tg" })).toContain("Проверяем аккаунт <b>Kid_1</b>…");
    const done = subGateOrderText({ code: "A", denomination: 1000, nick: "Kid_1", check: ["🔎 <b>Проверили аккаунт Kid_1</b>", "✓ Аккаунт найден"], channel: "tg" });
    expect(done).toContain("Проверили аккаунт Kid_1");
    expect(done).not.toContain("Проверяем");
  });

  it("итог для подписки: что сделаем за клиента", () => {
    const lines = gateCheckSummary({ nick: "Kid_1", amount: 1000, plan: planFromOwned(1000, []), owned: [], gamesVisibility: "ok", keyEnabled: true });
    expect(lines.join("\n").replace(/ /g, " ")).toContain("👉 Нужен геймпасс за 1 429 R$ — сделаем его за вас");
    const ready = gateCheckSummary({
      nick: "Kid_1", amount: 1000, owned: [{ gamepassId: "1", name: "VIP", price: 1429, isForSale: true }],
      plan: planFromOwned(1000, [{ gamepassId: "1", name: "VIP", price: 1429, isForSale: true }]), gamesVisibility: "ok", keyEnabled: true,
    });
    expect(ready.join("\n")).toContain("Подходящий геймпасс уже есть");
  });
});
