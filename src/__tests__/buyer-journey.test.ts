import { buyerJourney, journeySinceText, journeyTimer, trimJourneyPayload, GUIDE_OPENED_EVENT } from "@/lib/buyer-journey";

const T0 = Date.parse("2026-10-28T10:00:00Z");
const at = (h: number) => new Date(T0 + h * 3_600_000).toISOString();

const base = {
  status: "AWAITING_GAMEPASS",
  wbCode: "7HQK2PZ",
  createdAt: at(0),
  robloxUsername: null,
  probableNick: null,
  channel: "tg" as const,
};

describe("путь покупателя", () => {
  it("ждём то, что последним отправили, и говорим, открыл ли инструкцию", () => {
    const j = buyerJourney(base, [
      { type: "BUYER_STEP_SENT", payload: { kind: "key", channel: "tg", by: "Вадим" }, createdAt: at(1) },
      { type: GUIDE_OPENED_EVENT, payload: { stage: "key", device: "mobile" }, createdAt: at(1.1) },
    ], null, T0 + 3 * 3_600_000);
    expect(j.now.text).toBe("⏳ Ждём ключ");
    expect(j.now.detail).toBe("инструкцию открыл");
    expect(journeySinceText(j, T0 + 3 * 3_600_000)).toBe("2 ч");
    expect(j.touches[0].text).toContain("Открыл инструкцию по ключу");
    // Кто отправил — только в истории, не в тексте касания.
    expect(j.touches[1].text).toBe("📨 Отправили: Ключ");
    expect(j.touches[1].by).toBe("Вадим");
  });

  it("не открыл инструкцию за 6 ч — предлагаем написать лично", () => {
    const j = buyerJourney(base, [
      { type: "BUYER_STEP_SENT", payload: { kind: "key", channel: "tg" }, createdAt: at(1) },
    ], null, T0 + 8 * 3_600_000);
    expect(j.next?.kind).toBe("contact");
    expect(j.now.detail).toBe("инструкцию не открыл");
  });

  it("бот не понял — даём ту часть, где застрял", () => {
    const j = buyerJourney({ ...base, probableNick: "mikha" }, [
      { type: "BOT_DEAD_END", payload: { reason: "link_format" }, createdAt: at(1) },
    ], null, T0 + 2 * 3_600_000);
    expect(j.now.text).toBe("😵 Бот не понял");
    expect(j.next).toMatchObject({ kind: "step", step: "passid" });
  });

  it("ник известен, ничего не ломалось — проверить пассы ника", () => {
    const j = buyerJourney({ ...base, robloxUsername: "lox23" }, [], null, T0 + 3_600_000);
    expect(j.next?.kind).toBe("nick-passes");
    expect(j.steps.map((s) => s.state)).toEqual(["done", "done", "current", "todo", "todo"]);
  });

  it("цена пасса не та — «Продажа и цена»; в ERROR отправить нельзя, только написать", () => {
    const withPass = { ...base, status: "PENDING", robloxUsername: "lox23", gamepassId: "1" };
    const j = buyerJourney(withPass, [], { priceMismatch: true, livePrice: 1100, expected: 1143 }, T0);
    expect(j.now.text).toBe(`⚠️ Пасс за ${(1100).toLocaleString("ru-RU")} — нужно ${(1143).toLocaleString("ru-RU")}`);
    expect(j.next).toMatchObject({ kind: "step", step: "sale" });
    const err = buyerJourney({ ...withPass, status: "ERROR" }, [], { isForSale: false }, T0);
    expect(err.next?.kind).toBe("contact");
  });

  it("готов к выкупу — «Выкупить пасс» без кнопок; выкуплен — подсказки нет", () => {
    const ready = buyerJourney({ ...base, status: "PENDING", robloxUsername: "lox23", gamepassId: "1", amount: 1000 }, [], { isForSale: true, livePrice: 1429, priceMismatch: false }, T0);
    expect(ready.now.text).toBe("🛒 Готов к выкупу");
    expect(ready.next).toMatchObject({ kind: "buyout", title: "Выкупить пасс 1\u00a0429 R$" });
    const split = buyerJourney({ ...base, status: "IN_PROGRESS", robloxUsername: "lox23", splitCount: 2, amount: 2000 }, [], null, T0);
    expect(split.next).toMatchObject({ kind: "buyout", title: "Выкупается 2 пасса" });
    // Пасс снят с продажи — это не «выкупить», а «продажа и цена».
    const bad = buyerJourney({ ...base, status: "PENDING", robloxUsername: "lox23", gamepassId: "1" }, [], { isForSale: false }, T0);
    expect(bad.next?.kind).toBe("step");
    const done = buyerJourney({ ...base, status: "COMPLETED", robloxUsername: "lox23", gamepassId: "1", completedAt: at(5) }, [], null, T0);
    expect(done.steps.every((s) => s.state === "done")).toBe(true);
    expect(done.next).toBeNull();
  });

  it("моменты шагов: когда пройден, с какого момента идёт и откуда", () => {
    const j = buyerJourney({ ...base, status: "COMPLETED", robloxUsername: "kira_mur", gamepassId: "1", readyAt: at(3), completedAt: at(4), orderSource: "WB_DBS" }, [
      { type: "AUDIT_NICK_ENTERED", payload: { nick: "kira_mur", via: "nick-search" }, createdAt: at(0.1) },
      { type: "AUDIT_GAMEPASS_AUTOCREATED", payload: { gamepassId: "1", via: "bot-api-key" }, createdAt: at(2.9) },
    ], null, T0 + 5 * 3_600_000);
    const step = (k: string) => j.steps.find((s) => s.key === k)!;
    expect(step("code")).toMatchObject({ at: at(0), since: at(0), sub: "WB DBS" });
    expect(step("nick")).toMatchObject({ at: at(0.1), since: at(0), sub: "бот" });
    // Шаг «Пасс» кончается, когда заказ стал выкупаемым (`readyAt`), а не когда пришло событие.
    expect(step("pass")).toMatchObject({ at: at(3), since: at(0.1), sub: "ключом" });
    expect(step("buyout")).toMatchObject({ at: at(4), since: at(3) });
    expect(step("robux")).toMatchObject({ at: null, since: at(4), sub: "в Pending" });
  });

  it("ждём покупателя: шаг «Пасс» идёт с ника, без момента", () => {
    const j = buyerJourney({ ...base, robloxUsername: "kira_mur" }, [
      { type: "AUDIT_NICK_ENTERED", payload: { nick: "kira_mur", via: "site-search" }, createdAt: at(0.5) },
    ], null, T0 + 3_600_000);
    expect(j.steps[2]).toMatchObject({ key: "pass", state: "current", at: null, since: at(0.5) });
  });

  it("кольцо «Следующего шага»: напоминание бота голубое, мяч у нас — сутки", () => {
    const now = T0 + 3_600_000; // 13:00 МСК
    const waiting = { ...base, remindersSent: 0 };
    const j = buyerJourney(waiting, [], null, now);
    const t = journeyTimer(waiting, j, now)!;
    expect(t.kind).toBe("reminder");
    expect(t.text).toBe("бот сам напомнит через 2 ч · 1 из 4");
    // Писать некуда — бот не напомнит, кольца нет.
    const mute = { ...base, channel: null, orderSource: "WB" };
    expect(journeyTimer(mute, buyerJourney(mute, [], null, now), now)).toBeNull();
    // Мяч у нас — кольцо «сутки» от момента, когда пасс принят.
    const ready = { ...base, status: "PENDING", robloxUsername: "lox23", gamepassId: "1", readyAt: at(0.5) };
    const r = journeyTimer(ready, buyerJourney(ready, [], null, now), now)!;
    expect(r).toMatchObject({ kind: "span", since: at(0.5), text: "ждёт нас 30 мин" });
  });

  it("прямой заказ начинается с оплаты", () => {
    const j = buyerJourney({ ...base, isDirectOrder: true, status: "AWAITING_PAYMENT" }, [], null, T0);
    expect(j.steps[0]).toMatchObject({ label: "Оплата", state: "current" });
    expect(j.now.text).toBe("⏳ Ждём оплату");
  });

  it("в ленту не уезжает лишнее из payload", () => {
    expect(trimJourneyPayload({ kind: "key", secret: "x", nick: "a".repeat(500) })).toEqual({ kind: "key", nick: "a".repeat(160) });
  });
});
