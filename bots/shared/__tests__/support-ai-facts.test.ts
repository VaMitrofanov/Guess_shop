jest.mock("../db", () => ({ db: {} }));
import { describePass, orderProblemRu } from "../support-ai-facts";
import { guardDecision, unknownFacts } from "../pa-ai-support";
import { isNightMsk } from "../quiet-hours";
import { holdingText, isHoldingText } from "../wb-chat-ai";
import { Bursts, unansweredLast } from "../support-ai";

describe("сверка фактов в ответе ИИ (27.11.2026)", () => {
  const ctx = "• Заказ TSTWLMY: 500 R$, в очереди на выкуп; ник Roblox: kid";
  it("код и сумма из данных — чисто", () => {
    expect(unknownFacts("Заказ TSTWLMY на 500 R$ в очереди. Пасс за 715 R$.", ctx)).toEqual([]);
    expect(unknownFacts("Заказ на 1 000 R$", "Заказ X: 1000 R$")).toEqual([]);
  });
  it("выдуманный код и сумма — ловит", () => {
    expect(unknownFacts("Заказ ABC1234 на 3700 R$", ctx)).toEqual(["ABC1234", "3700 R$"]);
  });
  it("guard уводит выдумку человеку", () => {
    const d = guardDecision({ action: "reply", category: "order_status", reply: "Заказ QQQ9999 выкуплен.", summary: "", draft: "" }, "где заказ", "vk_bot", { known: ctx });
    expect(d.action).toBe("escalate");
  });
});

describe("проверка пасса и причины для покупателя", () => {
  const ok = { price: 715, forSale: true, managed: false, regional: false, privateGame: false, ageRestricted: false, notFound: false };
  it("всё в порядке", () => expect(describePass("1", 715, ok)).toMatch(/всё в порядке/));
  it("цена, продажа, регион", () => {
    const t = describePass("1", 715, { ...ok, price: 700, forSale: false, regional: true });
    expect(t).toMatch(/700 R\$ вместо нужных 715/);
    expect(t).toMatch(/Item for sale/);
    expect(t).toMatch(/Regional pricing/);
  });
  it("заморозка по отзыву — причину называем покупателю (владелец 29.11.2026)", () => {
    const t = orderProblemRu({ status: "PENDING", heldAt: new Date(), heldReason: "плохой отзыв WB (Евгений, ★1)" });
    expect(t).toMatch(/отзыва ★1 на Wildberries/);
    expect(t).not.toContain("Евгений");
    expect(orderProblemRu({ status: "PENDING", heldAt: new Date(), heldReason: "плохой отзыв WB (Раиса, ★1, 2026-11-27) — выкуп запрещён до ручной проверки" })).toMatch(/★1 на Wildberries от 27\.11\.2026/);
    expect(orderProblemRu({ status: "ERROR", adminNote: "x\n[ЦЕНА-СТОП] 700 вместо 715" })).toMatch(/цена пасса/);
  });
});

describe("заглушка WB и серии сообщений", () => {
  it("ночь по МСК", () => {
    expect(isNightMsk(new Date("2026-11-27T21:00:00Z"))).toBe(true); // 00:00 МСК
    expect(isNightMsk(new Date("2026-11-27T10:00:00Z"))).toBe(false); // 13:00 МСК
    expect(holdingText(new Date("2026-11-27T21:00:00Z"))).toMatch(/утром/);
    expect(isHoldingText(holdingText())).toBe(true);
  });
  it("что покупатель дописал, пока ИИ отвечал, — в конце переписки", () => {
    const user = (text: string) => ({ role: "user" as const, text });
    const ours = { role: "assistant" as const, text: "Заказ в очереди" };
    expect(unansweredLast([user("где заказ"), user("и ник не тот"), ours], [user("и ник не тот")])).toEqual([user("где заказ"), ours, user("и ник не тот")]);
    // Скриншот в памяти бота и в переписке Telegram подписан по-разному.
    expect(unansweredLast([user("[фото/файл]"), ours], [user("[прислал скриншот]")])).toEqual([ours, user("[прислал скриншот]")]);
    expect(unansweredLast([], [user("привет")])).toEqual([user("привет")]);
  });

  describe("серия сообщений", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());
    const setup = () => {
      const answered: string[][] = [];
      return { answered, bursts: new Bursts<string>(100), answer: async (said: string[]) => { answered.push(said); } };
    };
    it("один ответ на всю серию — после последнего сообщения", async () => {
      const { answered, bursts, answer } = setup();
      bursts.add("k", "здравствуйте", answer);
      await jest.advanceTimersByTimeAsync(80);
      bursts.add("k", "где робуксы", answer);
      bursts.add("другой", "а мой заказ?", answer);
      await jest.advanceTimersByTimeAsync(80);
      expect(answered).toEqual([]);
      await jest.advanceTimersByTimeAsync(40);
      expect(answered).toEqual([["здравствуйте", "где робуксы"], ["а мой заказ?"]]);
    });
    it("ответил менеджер — серия снята и вернулась", async () => {
      const { answered, bursts, answer } = setup();
      bursts.add("k", "где робуксы", answer);
      expect(bursts.cancel("k")).toEqual(["где робуксы"]);
      expect(bursts.cancel("k")).toEqual([]);
      await jest.advanceTimersByTimeAsync(500);
      expect(answered).toEqual([]);
    });
    it("процесс останавливают — отвечаем сразу и один раз", async () => {
      const { answered, bursts, answer } = setup();
      bursts.add("a", "1", answer);
      bursts.add("b", "2", async () => { throw new Error("сеть"); });
      await bursts.flush();
      await jest.advanceTimersByTimeAsync(500);
      expect(answered).toEqual([["1"]]);
    });
  });
});

import { examplesBlock, exampleWorthKeeping } from "../support-ai-learn";
describe("примеры операторов для ИИ", () => {
  it("секреты и мусор не храним", () => {
    expect(exampleWorthKeeping("где робуксы?", "Заказ в очереди, выкупим и напишем.")).toBe(true);
    expect(exampleWorthKeeping("вот ключ", "Спасибо, ключ rbx-abcdef получили")).toBe(false);
    // Ключ Open Cloud без «rbx-» (30.11.2026 такой лёг в библиотеку).
    expect(exampleWorthKeeping(`Получилось\nТам длинный ключ\n11Ja2NikV0Sb3pEKCi2ODkdXq+b+eEk3JNXrYYLNiElKZAkdZXlKaGJHY2lPaUpTVXpJMU5p`, "Ключ приняли, но у вас нет плейса, видимо новый аккаунт")).toBe(false);
    expect(exampleWorthKeeping("[прислал данные для входа — скрыто]", "Спасибо, получили! Менеджер зайдёт и всё настроит.")).toBe(false);
    expect(exampleWorthKeeping("код", "Код 123456 принят, спасибо")).toBe(false);
    expect(exampleWorthKeeping("ок", "Спасибо!")).toBe(false);
  });
  it("блок промпта", () => {
    expect(examplesBlock([])).toBe("");
    expect(examplesBlock([{ channel: "wb_chat", question: "где?", answer: "В очереди.", by: "a", at: "" }])).toMatch(/Ответ: «В очереди\.»/);
  });
});
