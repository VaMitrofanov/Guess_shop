/**
 * Доставка WB зовёт человека, только когда он нужен (правило владельца «увед = задача»).
 *
 * 26.12.2026, прод за 60 дней: 193 из 196 отмен WB не требовали ничего, а с 18.12
 * 179 из 209 заказов заводили живую карточку в «Ленте», и 115 из них повторяли
 * карточку «ждёт выкупа». Здесь — что молчит, что зовёт и какими словами.
 */
const sent: NoticeArgs[] = [];
jest.mock("../admin-notice", () => ({ sendAdminNotice: jest.fn(async (...args: NoticeArgs) => { sent.push(args); return 1; }) }));
jest.mock("../db", () => ({ db: {} }));

import type { NoticeArgs } from "../admin-notice";
import { noticeText } from "../testing/notice";
import * as dbs from "../wb-delivery-admin-notify";

const ref = { wbOrderId: "5638591741", code: "ZZF7T5B", denomination: 1000, buyerName: "Анастасия", cardMessages: { "-100#7": 2902 } };
const at = new Date("2026-12-25T15:55:00Z");

/** Что ушло: тексты по порядку. */
const texts = () => sent.map((args) => noticeText(args));

beforeEach(() => { sent.length = 0; delete process.env.ADMIN_CHRONICLE; });
afterAll(() => { delete process.env.ADMIN_CHRONICLE; });

describe("заказ отменён на WB", () => {
  it.each(["rejected", "already_rejected", "no_internal_order"] as const)("%s: код аннулирован — делать нечего, молчим", (outcome) => {
    dbs.notifyDbsOrderCancelled(ref, "canceled_by_client", "PENDING", outcome, { revoked: true });
    expect(sent).toEqual([]);
  });

  it("хронику можно вернуть флагом", () => {
    process.env.ADMIN_CHRONICLE = "on";
    dbs.notifyDbsOrderCancelled(ref, "canceled_by_client", "PENDING", "rejected", { revoked: true });
    expect(texts()[0]).toContain("⚫️ <b>DBS · заказ отменён на WB</b>");
    expect(texts()[0]).toContain("Выкуп закрыт сам, был: в очереди на выкуп");
    expect(texts()[0]).toContain("Код аннулирован");
  });

  it("код остался рабочим — зовём: им ещё можно забрать робуксы", () => {
    dbs.notifyDbsOrderCancelled(ref, "canceled_by_client", null, "no_internal_order", { revoked: false });
    expect(sent[0][0].marker).toBe("action");
    expect(texts()[0]).toContain("заказ отменён на WB, а код остался рабочим");
    expect(texts()[0]).toContain("Код не аннулировался — аннулировать в консоли DBS");
  });

  it("кода не было вовсе — аннулировать нечего", () => {
    dbs.notifyDbsOrderCancelled({ ...ref, code: null }, "canceled_by_client", null, "no_internal_order", {});
    expect(sent).toEqual([]);
  });

  it("робуксы уже выданы — срочно, с суммой и временем выкупа", () => {
    dbs.notifyDbsOrderCancelled(ref, "canceled_by_client", "COMPLETED", "already_delivered", { amount: 1000, completedAt: at });
    expect(sent[0][0].marker).toBe("urgent");
    expect(texts()[0]).toContain("👉 <b>робуксы уже выданы</b> (1000 R$, выкуп 18:55) — деньги вернулись покупателю");
  });

  it("выкуп шёл в эту секунду — срочно, разбирать руками", () => {
    dbs.notifyDbsOrderCancelled(ref, "canceled", "IN_PROGRESS", "needs_human");
    expect(sent[0][0].marker).toBe("urgent");
    expect(texts()[0]).toContain("👉 <b>разобрать вручную</b>: выкуп — <b>выкупается</b>, робуксы могли уйти");
  });
});

describe("заявка на возврат", () => {
  it("решена в нашу пользу — молчим, в пользу покупателя — срочно", () => {
    dbs.notifyWbClaimResolved({ ...ref, refunded: false });
    expect(sent).toEqual([]);
    dbs.notifyWbClaimResolved({ ...ref, refunded: true });
    expect(sent[0][0].marker).toBe("urgent");
    expect(texts()[0]).toContain("заявка решена в пользу покупателя");
  });
});

describe("код доставки получен, а доставка не закрыта", () => {
  it.each(["grace", "wb_not_in_delivery", "cancel_requested", "wb_rejected", "wb_unknown"] as const)("«%s» чинится само или шлёт свой увед — молчим", (skip) => {
    dbs.notifyDbsCodeCaptured(ref, skip);
    expect(sent).toEqual([]);
  });

  it.each([
    ["flag_off", "action", "автозакрытие выключено флагом"],
    ["no_secret", "urgent", "код доставки не сохранился"],
    ["already_closed", "action", "заказ уже закрыт на WB"],
    ["too_many_attempts", "urgent", "WB отклонял код 6 ч"],
    ["order_too_old", "urgent", "заказ старше 4 ч"],
  ] as const)("«%s» — причина видна в самом уведе", (skip, marker, words) => {
    dbs.notifyDbsCodeCaptured(ref, skip);
    expect(sent[0][0].marker).toBe(marker);
    expect(texts()[0]).toContain(words);
    // Причина — один раз: у 🟠 строкой, у 🔴 — после 👉.
    expect(texts()[0].split(words)).toHaveLength(2);
  });

  it("придержанный заказ приходит с самим кодом", () => {
    dbs.notifyDbsCodeCaptured(ref, "order_too_old", { deliveryCode: "123456", ageHours: 121 });
    expect(texts()[0]).toContain("заказу 5 сут");
    expect(texts()[0]).toContain("🔑 <code>123456</code>");
  });
});

describe("повторы с кодом доставки", () => {
  it("повтор назначен и покупателя попросили — молчим", () => {
    dbs.notifyDbsCodeRecheck(ref, true, at);
    expect(sent).toEqual([]);
  });

  it("покупателю не дописались — зовём и говорим когда следующая попытка", () => {
    dbs.notifyDbsCodeRecheck(ref, false, at);
    expect(texts()[0]).toContain("Попросить покупателя перепроверить код <b>не вышло</b>");
    expect(texts()[0]).toContain("Следующая попытка ~<b>18:55</b> МСК");
  });

  it("незнакомый код: первый раз объясняет бот, второй — зовём", () => {
    dbs.notifyDbsUnknownDeliveryCode("@anna", "111111");
    expect(sent).toEqual([]);
    dbs.notifyDbsUnknownDeliveryCode("@anna", "222222");
    expect(texts()[0]).toContain("🔢 <code>222222</code> — в базе нет");
  });
});

describe("доставка стоит", () => {
  it.each([[2.2, "2 ч"], [30, "30 ч"], [121, "5 сут"]])("код у нас %s ч — так и пишем", (hours, words) => {
    dbs.notifyDbsDeliveryStuck(ref, "confirm", new Date(Date.now() - hours * 3_600_000));
    expect(texts()[0]).toContain(`🔴 <b>DBS · доставка не закрыта ${words}</b>`);
  });
});

describe("пасс из чата WB", () => {
  it("номер пасса — ссылкой на Roblox", () => {
    dbs.notifyDbsChatGamepassAttached(ref, { wbCode: "ZZF7T5B", gamepassId: "1907029789", nick: "anna", price: 1429, amount: 1000 });
    dbs.notifyDbsChatGamepassRejected(ref, { gamepassId: "1907029789", reason: "не в продаже", prices: [1429] });
    for (const text of texts()) expect(text).toContain('🎫 <a href="https://www.roblox.com/game-pass/1907029789">1907029789</a>');
    expect(texts()[1]).toContain("нужен геймпасс за <b>1429 R$</b>");
  });

  it("заказ больше 1500 — в уведе цены набора", () => {
    dbs.notifyDbsChatGamepassRejected(ref, { gamepassId: "1907029789", reason: "цена 2858 R$", prices: [2143, 715] });
    expect(texts()[0]).toContain("нужны два геймпасса: за <b>2143 R$</b> и за <b>715 R$</b>");
  });
});

describe("нить заказа и кнопка TWA", () => {
  it("увед уходит ответом на карточку заказа и открывает его в TWA", () => {
    dbs.notifyDbsGateNotIssued(ref);
    expect(sent[0][1]).toMatchObject({ code: "ZZF7T5B", roots: { "-100#7": 2902 } });
  });

  it("кода ещё нет — TWA ищет по номеру WB", () => {
    dbs.notifyDbsGateNotIssued({ ...ref, code: null });
    expect(sent[0][1]).toMatchObject({ code: "5638591741" });
  });
});
