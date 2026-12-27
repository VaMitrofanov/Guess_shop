export {};

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { wrongPriceScreen, type WrongPrice } from "../flows/gamepass-answers";
import { screenPlain } from "../screen-look";

/**
 * Порядок причин несовпадения цены — замечание владельца от 18.10.2026:
 * «Бот пишет что причина чаще всего в рег цене, но чаще всего она в том, что
 * цена реально не та, которая нужна. А потом уже в рег цене».
 *
 * До правки оба бота в этой ветке первой причиной называли Managed pricing,
 * причём TG попадал в неё ровно тогда, когда product-info сказал «выключен»,
 * а VK не спрашивал product-info вовсе.
 */
const said = (o: Partial<WrongPrice>): string => screenPlain(wrongPriceScreen({ wbCode: "ABC1234", expected: 715, actual: 500, ...o }));

describe("wrongPriceScreen", () => {
  it("без подтверждённого Managed pricing первой причиной называет саму цену", () => {
    const text = said({});
    const wrongPrice = text.indexOf("Цена 500 R$, а нужно 715 R$");
    expect(wrongPrice).toBeGreaterThan(-1);
    expect(text.indexOf("Managed pricing")).toBeGreaterThan(wrongPrice);
    // В самом сообщении его нет: он в запасной строке «ставили 715, а цена другая?».
    expect(wrongPriceScreen({ wbCode: "ABC1234", expected: 715, actual: 500 }).text).not.toContain("Managed pricing");
  });

  it("цену велит сохранить (Save Changes) раньше, чем искать другую причину", () => {
    const text = said({});
    const save = text.indexOf("Save Changes");
    expect(save).toBeGreaterThan(text.indexOf("Цена 500 R$"));
    expect(save).toBeLessThan(text.indexOf("Managed pricing"));
  });

  it("с подтверждённым Managed pricing показывает цены, а не догадку", () => {
    const text = said({ actual: 1430, managed: true, basePrice: 715 });
    expect(text).toContain("Roblox сам меняет цену вашего геймпасса");
    expect(text).toContain("Вы поставили 715 R$, а сейчас он стоит 1430 R$");
    expect(text).toContain("Managed pricing");
    expect(text).not.toContain("поправить цену");
  });

  it("для набора называет цену части, а не всего заказа", () => {
    const text = said({ expected: 2143, actual: 1000, part: true });
    expect(text).toContain("нужно 2143 R$ — это одна часть заказа");
  });

  it("не предлагает «скорее всего» — только проверяемые шаги", () => {
    expect(said({})).not.toMatch(/чаще всего|скорее всего/i);
  });
});

/** Слова про цену живут в одном месте — иначе боты разъедутся снова. */
describe("оба бота зовут общий текст", () => {
  const ROOT = join(__dirname, "..", "..", "..");
  const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");

  // С 14.12.2026 приём пасса — общий сценарий (`flows/gamepass-submit.ts`, волна 2).
  it("общий сценарий приёма пасса показывает wrongPriceScreen", () => {
    expect(read("bots/shared/flows/gamepass-submit.ts")).toContain("wrongPriceScreen(");
  });

  it.each(["bots/tg/handlers.ts", "bots/vk/handlers.ts"])("%s принимает пасс общим сценарием", (file) => {
    expect(read(file)).toContain('from "../shared/flows/gamepass-submit"');
  });

  it.each(["bots/tg/handlers.ts", "bots/vk/handlers.ts"])("%s не называет Managed pricing самой частой причиной", (file) => {
    expect(read(file)).not.toContain("Чаще всего причина — включённый");
  });

  it("product-info спрашиваем перед тем, как винить Managed pricing (оба бота)", () => {
    const flow = read("bots/shared/flows/gamepass-submit.ts");
    const asked = flow.indexOf("getGamepassProductInfo(passId)");
    const call = flow.indexOf("wrongPriceScreen(");
    expect(asked).toBeGreaterThan(-1);
    expect(asked).toBeLessThan(call);
    // Виноват Managed pricing или нет — только по ответу product-info.
    expect(flow.slice(asked, call)).toContain("const isManaged = prodInfo?.isManagedPricing ?? false;");
    expect(flow.slice(call, call + 160)).toContain("managed: isManaged");
  });
});
