jest.mock("../../shared/admin", () => ({ ADMIN_IDS: ["1"] }));
jest.mock("../../shared/db", () => ({ db: { wbMarketplaceEvent: {
  findUnique: jest.fn(), findFirst: jest.fn(), updateMany: jest.fn(),
} } }));
jest.mock("../../shared/wb-chat-reply", () => ({ sendWbChatReply: jest.fn() }));
jest.mock("../../shared/wb-delivery-admin-notify", () => ({}));
jest.mock("../../shared/wb-chat-ai", () => ({}));
jest.mock("../../shared/support-ai-learn", () => ({}));
import { db } from "../../shared/db";
import { sendWbChatReply } from "../../shared/wb-chat-reply";
import { registerWbReply } from "../wb-reply";

describe("закрытие обращения WB", () => {
  const events = db.wbMarketplaceEvent as unknown as Record<string, jest.Mock>;
  const editMessageText = jest.fn();
  const click = async (id = 1) => {
    const data = "wbaid:event";
    let run: () => Promise<unknown> = async () => { throw Error("нет обработчика"); };
    registerWbReply({
      telegram: { editMessageText }, on: jest.fn(),
      action(pattern: RegExp | string, handle: (ctx: unknown) => Promise<unknown>) {
        if (pattern instanceof RegExp && pattern.test(data)) run = () => handle({
          match: data.match(pattern), from: { id }, answerCbQuery: async () => undefined,
          callbackQuery: { message: { chat: { id: 7 }, message_id: 2 } },
        });
      },
    } as never);
    await run();
  };
  beforeEach(() => {
    jest.clearAllMocks();
    events.findUnique.mockResolvedValue({ id: "e", type: "AI_CHAT_ESCALATED", marketplaceOrderId: "o",
      payload: { cards: [{ c: "7", m: 2 }], draft: "черновик" } });
    events.findFirst.mockResolvedValue(null);
    events.updateMany.mockResolvedValue({ count: 1 });
  });
  it("закрывает только выбранное событие и не пишет клиенту", async () => {
    await click();
    expect(events.updateMany.mock.calls[0][0].where.id).toBe("e");
    expect(events.updateMany.mock.calls[0][0].data.payload.closed).toContain("Решено");
    expect(editMessageText).toHaveBeenCalledTimes(1);
    expect(sendWbChatReply).not.toHaveBeenCalled();
  });
  it("чужая кнопка и устаревшая карточка не меняют состояние", async () => {
    await click(9);
    expect(events.findUnique).not.toHaveBeenCalled();
    events.findFirst.mockResolvedValue({ id: "new" });
    await click();
    expect(events.updateMany).not.toHaveBeenCalled();
    expect(editMessageText).not.toHaveBeenCalled();
  });
});
