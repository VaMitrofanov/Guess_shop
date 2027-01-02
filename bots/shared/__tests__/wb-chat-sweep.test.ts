/** Проход ИИ по чатам WB: кому, где и чем он отвечает. */
jest.mock("../db", () => ({ db: {} }));
jest.mock("../support-ai", () => ({ ...jest.requireActual("../support-ai"), supportChannelMode: jest.fn(async () => "on") }));
jest.mock("../support-ai-decide", () => ({ askWorker: jest.fn() }));
jest.mock("../support-ai-context", () => ({ loadSupportCustomer: jest.fn() }));
jest.mock("../support-ai-log", () => ({ aiLogCard: jest.fn(), aiLogRecord: jest.fn() }));
jest.mock("../wb-dbs-thread", () => ({ dbsRef: jest.fn(async () => ({ code: "ABC1234" })) }));
jest.mock("../buyer-identity", () => ({ identityLinesFor: jest.fn(async () => []) }));
jest.mock("../wb-chat-notify", () => ({ notifyBuyerViaWbChat: jest.fn(async () => ({ sent: true })) }));
jest.mock("../wb-delivery-admin-notify", () => ({ notifyDbsAiEscalation: jest.fn(), notifyDbsBuyerMessage: jest.fn() }));
jest.mock("../wb-ai-cards", () => ({
  closeAiCards: jest.fn(async () => undefined), manualMode: jest.fn(async () => null), manualRow: () => [],
  sendAiEscalationCard: jest.fn(async () => [{ c: "g", m: 1 }]),
}));
jest.mock("../notify", () => ({
  ...jest.requireActual("../notify"), tgSend: jest.fn(async () => ({ ok: true })), vkSend: jest.fn(async () => true), vkCanReceive: jest.fn(async () => true),
}));

import { tgSend } from "../notify";
import { askWorker } from "../support-ai-decide";
import { loadSupportCustomer } from "../support-ai-context";
import { aiLogRecord } from "../support-ai-log";
import { notifyBuyerViaWbChat } from "../wb-chat-notify";
import { notifyDbsBuyerMessage } from "../wb-delivery-admin-notify";
import { sendAiEscalationCard } from "../wb-ai-cards";
import { runWbChatAiSweep } from "../wb-chat-ai";
import { WB_ANSWERED_IN_BOT_TEXT } from "../wb-chat-key";

const NOW = Date.parse("2026-12-25T10:00:00Z");
const minutesAgo = (m: number) => new Date(NOW - m * 60_000);
const ask = jest.mocked(askWorker);
const toWb = jest.mocked(notifyBuyerViaWbChat);
const toTg = jest.mocked(tgSend);
const suggested = jest.mocked(sendAiEscalationCard);

const decision = (over: object = {}) => ({ action: "reply", category: "order_status", reply: "Заказ в очереди.", summary: "", draft: "", ...over }) as never;

type Row = { id: string; type: string; marketplaceOrderId: string; idempotencyKey: string; createdAt: Date; payload: unknown };
/** Переписка и журнал событий заказа — как в базе; `say` дописывает реплику. */
function chat(user: { tgId?: string; vkId?: string } | null, orderStatus = "PENDING") {
  const events: Array<Record<string, unknown>> = [];
  const rows: Row[] = [];
  const add = (data: Omit<Row, "id" | "createdAt">) => {
    if (rows.some((r) => r.idempotencyKey === data.idempotencyKey)) throw new Error("P2002");
    rows.push({ id: `r${rows.length}`, createdAt: new Date(NOW), ...data });
  };
  const match = (w: { type?: unknown; createdAt?: { gte?: Date } }) => rows.filter((r) =>
    (typeof w.type !== "string" || r.type === w.type) && (!w.createdAt?.gte || r.createdAt >= w.createdAt.gte));
  jest.mocked(loadSupportCustomer).mockResolvedValue({ context: "Заказ ABC1234", orders: [{ wbCode: "ABC1234", amount: 500, status: orderStatus }], ownedCodes: [], codeOrders: [] } as never);
  const db = {
    wbBuyerChatEvent: { findMany: async () => events },
    wbMarketplaceEvent: {
      findUnique: async ({ where }: { where: { idempotencyKey: string } }) => rows.find((r) => r.idempotencyKey === where.idempotencyKey) ?? null,
      findFirst: async ({ where }: { where: never }) => match(where).at(-1) ?? null,
      findMany: async ({ where }: { where: never }) => match(where),
      create: async ({ data }: { data: never }) => add(data),
      upsert: async ({ create }: { create: never }) => { if (!rows.some((r) => r.idempotencyKey === (create as Row).idempotencyKey)) add(create); },
      update: async () => undefined,
    },
    wbMarketplaceOrder: { findUnique: async () => ({ id: "m1", wbOrderId: "1", nmId: 1, wbCodeId: "c1", cancelledAt: null, claimOpenedAt: null, buyerName: "Анна", isTest: false }) },
    aiSupportLog: { findMany: async () => [] },
    wbOrder: { findFirst: async () => ({ user: user ? { tgId: null, vkId: null, ...user } : null }) },
  };
  let n = 0;
  return {
    rows, types: () => rows.map((r) => r.type),
    say: (sender: "client" | "seller", text: string, min: number) => {
      events.push({ id: `e${++n}`, wbEventId: `wb${n}`, chatId: "c", sender, textRedacted: text, containsDeliveryCode: false, sentAt: minutesAgo(min), marketplaceOrderId: "m1", attachmentsMeta: null });
    },
    note: (type: string, min: number) => { rows.push({ id: "n", type, marketplaceOrderId: "m1", idempotencyKey: `${type}:${min}`, createdAt: minutesAgo(min), payload: {} }); },
    sweep: () => runWbChatAiSweep(db, NOW),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  ask.mockResolvedValue(decision());
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("у покупателя есть бот", () => {
  it("первый ответ — в боте и по существу, в чат WB — отсылка; пишет снова — отвечаем в WB", async () => {
    const c = chat({ tgId: "5" });
    c.say("client", "Когда выкупите заказ?", 9);
    await c.sweep();
    expect(ask.mock.calls[0][0]).toMatchObject({ channel: "tg_bot", orderCode: "ABC1234", writableCodes: ["ABC1234"] });
    expect(toTg.mock.calls[0][0]).toBe("5");
    expect(toTg.mock.calls[0][1]).toMatch(/Когда выкупите заказ\?[\s\S]*Заказ в очереди\./);
    expect(toWb.mock.calls.map((x) => x[2])).toEqual([WB_ANSWERED_IN_BOT_TEXT]);
    // Бот продолжит с этого места: запись — в его журнале.
    expect(jest.mocked(aiLogRecord).mock.calls[0][1]).toMatchObject({ channel: "tg_bot", peerKey: "tg:5", action: "reply" });

    c.say("seller", WB_ANSWERED_IN_BOT_TEXT, 8);
    c.say("client", "Это где?", 3);
    ask.mockResolvedValue(decision({ reply: "Отвечаем здесь: заказ в очереди." }));
    await c.sweep();
    expect(ask.mock.calls[1][0].channel).toBe("wb_chat");
    expect(ask.mock.calls[1][0].notes!.join(" ")).toMatch(/ответили этому человеку в чате бота: «Заказ в очереди\.»/);
    expect(toWb.mock.calls.at(-1)![2]).toBe("Отвечаем здесь: заказ в очереди.");
    expect(toTg).toHaveBeenCalledTimes(1);
    expect(c.types()).toEqual(["WB_TO_BOT", "AI_CHAT_TO_BOT", "AI_CHAT_REPLIED"]);
  });

  it("«спасибо» — никуда не зовём", async () => {
    const c = chat({ tgId: "5" });
    c.say("client", "Да, спасибо, увидели", 9);
    ask.mockResolvedValue(decision({ action: "ignore", reply: "" }));
    await c.sweep();
    expect(toTg).not.toHaveBeenCalled();
    expect(toWb).not.toHaveBeenCalled();
    expect(c.types()).toEqual(["AI_CHAT_IGNORED"]);
  });

  it("бот не доставил — на следующем проходе отвечаем в WB", async () => {
    const c = chat({ tgId: "5" });
    c.say("client", "Когда выкупите заказ?", 9);
    toTg.mockResolvedValueOnce({ ok: false, description: "Forbidden: bot was blocked by the user" });
    await c.sweep();
    expect(toWb).not.toHaveBeenCalled();
    await c.sweep();
    expect(toWb.mock.calls.map((x) => x[2])).toEqual(["Заказ в очереди."]);
  });

  it("нужен человек — карточка по заказу WB, ссылку для бота в черновик не кладём", async () => {
    const c = chat({ vkId: "7" });
    c.say("client", "Робуксы ушли на чужой ник", 9);
    ask.mockResolvedValue(decision({ action: "escalate", reply: "", summary: "спор", draft: "Откройте https://robloxbank.ru/guide" }));
    await c.sweep();
    expect(ask.mock.calls[0][0].channel).toBe("vk_bot");
    expect(suggested.mock.calls[0][2]).toMatchObject({ summary: "спор", draft: "" });
    expect(jest.mocked(aiLogRecord).mock.calls[0][1]).toMatchObject({ channel: "wb_chat", peerKey: "wb:ABC1234" });
  });
});

describe("чат ведёт человек", () => {
  it("оператор ответил в кабинете — в чат и в бот не пишем, ответ предлагаем", async () => {
    const c = chat({ tgId: "5" });
    c.say("client", "Можно отменить?", 40);
    c.say("seller", "Вы всегда можете составить заявку на возврат", 30);
    c.say("client", "А как, если нет фото товара?", 5);
    await c.sweep();
    expect(ask.mock.calls[0][0]).toMatchObject({ channel: "wb_chat", humanLeads: true, writableCodes: [] });
    expect(toTg).not.toHaveBeenCalled();
    expect(toWb).not.toHaveBeenCalled();
    expect(suggested.mock.calls[0][2]).toMatchObject({ draft: "Заказ в очереди." });
  });

  it.each(["Чат с покупателем по товару 967446616", "Напоминаем: ваши 1 000 R$ ждут получения. Код вашего заказа: •••••••"])(
    "«%s» — не человек: отвечаем сами", async (auto) => {
      const c = chat(null);
      c.say("seller", auto, 30);
      c.say("client", "Как создать геймпасс?", 5);
      await c.sweep();
      expect(ask.mock.calls[0][0]).toMatchObject({ humanLeads: false, writableCodes: ["ABC1234"] });
      expect(toWb.mock.calls.map((x) => x[2])).toEqual(["Заказ в очереди."]);
      expect(suggested).not.toHaveBeenCalled();
    });
});

describe("«где робуксы?» по выкупленному заказу", () => {
  it("автоответ уже ушёл — второй раз не отвечаем", async () => {
    const c = chat(null, "COMPLETED");
    c.say("client", "Робуксы так и не пришли", 3);
    c.note("ROBUX_ETA_ANSWERED", 2);
    await c.sweep();
    expect(ask).not.toHaveBeenCalled();
  });
  it("автоответ промолчал — отвечает ИИ", async () => {
    const c = chat(null, "COMPLETED");
    c.note("ROBUX_ETA_ANSWERED", 60);
    c.say("client", "Робуксы так и не пришли", 3);
    await c.sweep();
    expect(toWb).toHaveBeenCalledTimes(1);
  });
});

it("модель не ответила — сообщение покупателя уходит админам", async () => {
  const c = chat({ tgId: "5" });
  c.say("client", "Как создать геймпасс?", 5);
  ask.mockResolvedValue("out_of_money");
  await c.sweep();
  expect(notifyDbsBuyerMessage).toHaveBeenCalledTimes(1);
  expect(toTg).not.toHaveBeenCalled();
  expect(c.types()).toEqual(["AI_CHAT_FAILED"]);
});
