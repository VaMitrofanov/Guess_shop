/**
 * Оплаченный код ждёт выдачи — напоминаем (27.12.2026). Раньше сигнал был один,
 * в момент оплаты: 8 кодов из 18 ждали больше пяти часов.
 */
import { Prisma } from "@prisma/client";

const findMany = jest.fn();
const create = jest.fn();
const notify = jest.fn();
jest.mock("@/lib/prisma", () => ({ prisma: { codeOrder: { findMany: (a: unknown) => findMany(a) }, codeOrderEvent: { create: (a: unknown) => create(a) } } }));
jest.mock("@/lib/codes/admin-notify", () => ({
  elapsedRu: jest.requireActual("@/lib/codes/admin-notify").elapsedRu,
  notifyCodeAdmins: (a: unknown) => notify(a),
}));

import { remindWaitingCodes, waitingStep, waitingTitle } from "@/lib/codes/waiting";

const msk = (text: string) => new Date(`${text}:00+03:00`);
const own = { paidAt: msk("2026-12-28T10:00"), giftSendAt: null };
const gift = { paidAt: msk("2026-12-28T10:00"), giftSendAt: msk("2026-12-31T23:55") };

describe("когда напоминать", () => {
  it.each([
    ["2026-12-28T10:00", null],
    ["2026-12-28T10:59", null],
    ["2026-12-28T11:00", 1],
    ["2026-12-28T13:30", 3],
    ["2026-12-28T18:00", 8],
    ["2026-12-29T09:59", 8],
    ["2026-12-29T10:00", 24],
    ["2026-12-31T11:00", 72],
  ])("свой код, оплачен в 10:00: в %s — ступень %s", (now, step) => {
    expect(waitingStep(own, msk(now))).toBe(step);
  });

  it.each([
    ["2026-12-28T10:00", null],
    ["2026-12-30T23:00", null],
    ["2026-12-30T23:55", -24],
    ["2026-12-31T18:00", -6],
    ["2026-12-31T22:55", -1],
    ["2027-01-01T09:00", 8],
  ])("открытка на 31 декабря, 23:55: в %s — ступень %s", (now, step) => {
    expect(waitingStep(gift, msk(now))).toBe(step);
  });

  it("открытку оплатили за пять часов до праздника — сразу после первого сигнала молчим", () => {
    const late = { paidAt: msk("2026-12-31T19:00"), giftSendAt: gift.giftSendAt };
    expect(waitingStep(late, msk("2026-12-31T19:01"))).toBeNull();
    expect(waitingStep(late, msk("2026-12-31T22:55"))).toBe(-1);
  });
});

describe("что пишем", () => {
  it("сколько ждут и к какому часу обещали", () => {
    expect(waitingTitle(own, msk("2026-12-28T13:05"))).toBe("покупатель ждёт 3 ч 5 мин");
    expect(waitingTitle(gift, msk("2026-12-31T17:55"))).toMatch(/^открытка — 31 декабря (в|,) ?23:55, осталось 6 ч 0 мин, а кода нет$/);
    expect(waitingTitle(gift, msk("2027-01-01T09:00"))).toMatch(/^открытку ждали 31 декабря (в|,) ?23:55, а кода нет$/);
  });
});

describe("тик", () => {
  const row = { id: "o1", publicId: "CODE-TEST0001", denomination: 800, finalAmountKopecks: 99900, ...own };
  beforeEach(() => { jest.clearAllMocks(); findMany.mockResolvedValue([row]); create.mockResolvedValue({}); });

  it("напоминает один раз на ступень — ответом на первый алерт и с кнопкой", async () => {
    expect(await remindWaitingCodes(msk("2026-12-28T13:00"))).toBe(1);
    expect(create.mock.calls[0][0].data).toMatchObject({ orderId: "o1", idempotencyKey: "code-wait:o1:3" });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ orderPublicId: "CODE-TEST0001", issueButton: true, again: true, title: "покупатель ждёт 3 ч 0 мин" }));
    create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "t" }));
    expect(await remindWaitingCodes(msk("2026-12-28T13:01"))).toBe(0);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("ночью молчит, утром напоминает", async () => {
    expect(await remindWaitingCodes(msk("2026-12-29T03:00"))).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
    expect(await remindWaitingCodes(msk("2026-12-29T09:00"))).toBe(1);
  });

  it("берёт только оплаченные и не возвращённые", async () => {
    await remindWaitingCodes(msk("2026-12-28T13:00"));
    expect(findMany.mock.calls[0][0].where).toEqual({ status: "PAID", refundedAt: null, paidAt: { not: null } });
  });
});
