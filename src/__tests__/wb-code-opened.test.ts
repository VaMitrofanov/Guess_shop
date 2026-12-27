/**
 * Код уже открыт — не ошибка, а возвращение: человек набрал его второй раз.
 *
 * До 27.12.2026 страница отвечала «Этот код уже был активирован ранее» и
 * оставляла его ни с чем: причину сервер знал, но до страницы она не доходила.
 */
const findCode = jest.fn();
const findOrder = jest.fn();
const updateCode = jest.fn();
const tx = { wbCode: { findFirst: findCode, update: updateCode }, wbOrder: { findFirst: findOrder } };

jest.mock("@/lib/prisma", () => ({
  prisma: { $transaction: (run: (t: unknown) => unknown) => run(tx), wbCode: { update: jest.fn() } },
}));
jest.mock("@/lib/vk-reach", () => ({ checkVkReachableFresh: jest.fn() }));
jest.mock("@/lib/capture-nick", () => ({ noteProbableNickByCode: jest.fn() }));

import { POST } from "@/app/api/wb-code/route";

let visitor = 0;
const open = async () => {
  const res = await POST(new Request("http://localhost/api/wb-code", {
    method: "POST",
    headers: { "x-forwarded-for": `10.0.0.${++visitor}` },
    body: JSON.stringify({ code: "ABC1234", sessionId: "s" }),
  }));
  return { status: res.status, body: await res.json() };
};
const code = { id: "c1", code: "ABC1234", denomination: 500, status: "CLAIMED", isUsed: false, userId: "u1" };
const order = { wbCode: "ABC1234", amount: 500, status: "AWAITING_GAMEPASS", platform: "TG", createdAt: new Date(), isDirectOrder: false, heldAt: null, robloxUsername: "Lisa_2015" };

beforeEach(() => {
  jest.clearAllMocks();
  findCode.mockResolvedValue(code);
  findOrder.mockResolvedValue(order);
});

describe("POST /api/wb-code — код уже открыт", () => {
  it("говорит, что с заказом и где его начали, а бронь не трогает", async () => {
    const { status, body } = await open();
    expect(status).toBe(409);
    expect(body.opened).toEqual({ amount: 500, platform: "TG", status: "Ждём геймпасс." });
    expect(updateCode).not.toHaveBeenCalled();
  });

  it("чужого ника не показывает: код мог набрать и не хозяин", async () => {
    const { body } = await open();
    expect(JSON.stringify(body)).not.toContain("Lisa_2015");
  });

  it.each([
    ["COMPLETED", {}, "Робуксы уже в Roblox — в статусе Pending."],
    ["IN_PROGRESS", {}, "Выкупаем ваш геймпасс."],
    ["REJECTED", {}, "В заказе нужно кое-что поправить."],
    ["PENDING", { heldAt: new Date() }, "Заказ на проверке у менеджера."],
  ])("%s — одной фразой, без разметки", async (status, extra, line) => {
    findCode.mockResolvedValue({ ...code, status: "USED", isUsed: true });
    findOrder.mockResolvedValue({ ...order, status, ...extra });
    expect((await open()).body.opened.status).toBe(line);
  });

  it("заказа ещё нет или начали его в чате Wildberries — мессенджер выбирает человек", async () => {
    findOrder.mockResolvedValue(null);
    expect((await open()).body.opened).toEqual({ amount: 500, platform: null, status: null });
    findOrder.mockResolvedValue({ ...order, platform: "DBS" });
    expect((await open()).body.opened.platform).toBeNull();
  });

  it("свежий код бронирует, как раньше", async () => {
    findCode.mockResolvedValue({ ...code, status: "AVAILABLE", userId: null });
    updateCode.mockResolvedValue({ ...code, status: "RESERVED" });
    const { status, body } = await open();
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, denomination: 500 });
  });
});
