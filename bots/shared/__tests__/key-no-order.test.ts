import { readFileSync } from "fs";
import { join } from "path";
import { keyNoOrderAdminText, keyNoOrderBuyerText, NO_ORDER_PARK_REASON } from "../key-no-order";
import { keyWorthParking } from "../parked-key";

/** vk.com/id816434737, 12.12.2026: ключ без заказа больше не выбрасываем. */
describe("ключ без заказа", () => {
  test("ключ без заказа годится для отложенного применения", () => {
    expect(keyWorthParking(NO_ORDER_PARK_REASON)).toBe(true);
  });

  test("клиенту: просим код WB, ключ второй раз не нужен; без «удалите»", () => {
    const t = keyNoOrderBuyerText({ nick: "kid123", saved: true });
    expect(t).toContain("kid123");
    expect(t).toContain("код с карточки WB");
    expect(t).toContain("второй раз ключ присылать не нужно");
    expect(t).not.toMatch(/удалите|нет заказа, который ждёт/i);
    expect(keyNoOrderBuyerText({ nick: null, saved: false })).toContain("а потом ключ ещё раз");
  });

  test("менеджеру: ник, сохранён ли ключ и сам ключ, HTML без голых < >", () => {
    const t = keyNoOrderAdminText({ via: "vk-bot", buyer: "vk.com/id1", nick: "a<b", key: "KEY+/=", saved: true });
    expect(t).toContain("a&lt;b");
    expect(t).toContain("<code>KEY+/=</code>");
    expect(t).toContain("пасс создастся сам");
  });

  test("оба бота: при менеджере — тихо и карточка, без менеджера — просьба кода", () => {
    for (const [file, fn] of [["../../tg/handlers.ts", "handleKeyWithoutOrder"], ["../../vk/handlers.ts", "handleVkKeyWithoutOrder"]] as const) {
      const src = readFileSync(join(__dirname, file), "utf8");
      const body = src.slice(src.indexOf(`async function ${fn}`), src.indexOf(`async function ${fn}`) + 1500);
      expect(body).toContain("parkRobloxKey(");
      expect(body).toContain("NO_ORDER_PARK_REASON");
      expect(body).toContain("quietKeyBuyerText(");
      expect(body).toContain("keyNoOrderAdminText(");
      expect(body).toContain("keyNoOrderBuyerText(");
      expect(src).not.toContain("нет заказа, который ждёт геймпасс");
      expect(src).not.toMatch(/Удалите, пожалуйста, своё сообщение с ключом/);
    }
  });

  test("ВК: «менеджер на связи» переживает рестарт (пауза из БД)", () => {
    const vk = readFileSync(join(__dirname, "../../vk/handlers.ts"), "utf8");
    expect(vk).toContain("humanWroteAtStore(");
    expect(vk).not.toContain("managerWroteAt(vkUserId)");
  });
});
