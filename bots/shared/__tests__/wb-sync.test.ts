/** Синхронизация с Wildberries: пишем только новое, сбойное событие не держит остальные (27.12.2026). */
jest.mock("../db", () => ({ db: {} }));
jest.mock("../wb-delivery-api", () => {
  const real = jest.requireActual("../wb-delivery-api");
  return { ...real, fetchBuyerChats: jest.fn(), fetchBuyerChatEvents: jest.fn(), sendBuyerChatMessage: jest.fn() };
});
jest.mock("../wb-delivery-admin-notify", () => ({
  ...jest.requireActual("../wb-delivery-admin-notify"),
  notifyDbsChatEventSkipped: jest.fn(),
  notifyDbsBuyerMessage: jest.fn(),
}));

jest.mock("../admin-notice", () => ({ ...jest.requireActual("../admin-notice"), sendAdminNotice: jest.fn() }));

import { sendAdminNotice } from "../admin-notice";
import { fetchBuyerChatEvents, fetchBuyerChats, sendBuyerChatMessage } from "../wb-delivery-api";
import { notifyDbsChatEventSkipped } from "../wb-delivery-admin-notify";
import { encryptWbSecret } from "../wb-delivery-crypto";
import type { WbDbsOrder } from "../wb-delivery-contract";
import { sweepPendingHolds } from "../order-hold";
import { emptyResult, keepLease } from "../wb-sync/core";
import { syncChatDirectory, syncChatEvents } from "../wb-sync/chats";
import { changedFields, upsertMarketplaceOrder } from "../wb-sync/orders";
import { remindUnopenedGates } from "../wb-sync/reminders";

const chatsApi = fetchBuyerChats as jest.Mock;
const eventsApi = fetchBuyerChatEvents as jest.Mock;
const send = sendBuyerChatMessage as jest.Mock;
const skipped = notifyDbsChatEventSkipped as jest.Mock;
const env = process.env;

beforeEach(() => {
  jest.clearAllMocks();
  process.env = { ...env, WB_DELIVERY_ENCRYPTION_KEY: "a".repeat(64) };
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  process.env = env;
  jest.restoreAllMocks();
});

describe("справочник чатов", () => {
  const chat = (n: number, sign = `sign-${n}`) => ({ chatID: `chat-${n}`, replySign: sign, goodCard: { rid: `rid-${n}` } });
  function db(stored: number[], signs: Record<number, string> = {}) {
    const upsert = jest.fn();
    const orders = jest.fn().mockResolvedValue([1, 2, 3].map((n) => ({ id: `o-${n}`, rid: `rid-${n}`, buyerName: "Имя", chatState: "READY" })));
    const chats = jest.fn().mockResolvedValue(stored.map((n) => ({
      chatId: `chat-${n}`, marketplaceOrderId: `o-${n}`, replySignEncrypted: encryptWbSecret(signs[n] ?? `sign-${n}`, "reply-sign"),
    })));
    return { upsert, orders, chats, client: {
      wbMarketplaceOrder: { findMany: orders, update: jest.fn() },
      wbBuyerChat: { findMany: chats, upsert },
      wbSyncCursor: { upsert: jest.fn() },
    } as never };
  }

  it("ничего не поменялось: два чтения на весь список и ни одной записи", async () => {
    chatsApi.mockResolvedValue({ result: [chat(1), chat(2), chat(3)] });
    const { client, upsert, orders, chats } = db([1, 2, 3]);
    const out = emptyResult();
    await syncChatDirectory(client, out);
    expect(upsert).not.toHaveBeenCalled();
    expect(orders).toHaveBeenCalledTimes(1);
    expect(chats).toHaveBeenCalledTimes(1);
    expect(out.chats).toBe(3);
  });

  it("пишет новый чат и чат с новой подписью", async () => {
    chatsApi.mockResolvedValue({ result: [chat(1), chat(2, "новая"), chat(3)] });
    const { client, upsert } = db([1, 2]);
    await syncChatDirectory(client, emptyResult());
    expect(upsert.mock.calls.map(([arg]) => arg.where.chatId)).toEqual(["chat-2", "chat-3"]);
  });
});

describe("строка заказа", () => {
  const order = { id: "100", rid: "rid", nmId: 5, article: "robux-500", supplierStatus: "receive", wbStatus: "sold" } as unknown as WbDbsOrder;
  const cards = [{ nmID: 5, vendorCode: "robux-500", denomination: 500 }];
  const closedAt = new Date("2026-12-20T10:00:00Z");
  const update = jest.fn(async ({ data }) => ({ id: "row", wbOrderId: "100", ...data }));
  const upsertEvent = jest.fn();
  const db = { wbMarketplaceOrder: { update, upsert: jest.fn() }, wbMarketplaceEvent: { upsert: upsertEvent } } as never;

  async function storedRow() {
    await upsertMarketplaceOrder({ wbMarketplaceOrder: { upsert: jest.fn(async ({ create }) => ({ id: "row", ...create })) }, wbMarketplaceEvent: { upsert: jest.fn() } } as never, order, cards, null, undefined, "completed")
      .then((row) => Object.assign(base, row, { completedAt: closedAt }));
    return { ...base } as never;
  }
  const base: Record<string, unknown> = {};

  it("та же самая — не пишем вовсе", async () => {
    const stored = await storedRow();
    await upsertMarketplaceOrder(db, order, cards, stored, undefined, "completed");
    expect(update).not.toHaveBeenCalled();
    expect(upsertEvent).not.toHaveBeenCalled();
  });

  it("поменялось поле — пишем его, а момент закрытия остаётся первым", async () => {
    const stored = await storedRow();
    await upsertMarketplaceOrder(db, { ...order, wbStatus: "canceled" } as WbDbsOrder, cards, { ...(stored as object), wbStatus: "sold" } as never, undefined, "completed");
    const data = update.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.wbStatus).toBe("canceled");
    expect(data).not.toHaveProperty("nmId");
    expect(data).not.toHaveProperty("rid");
  });

  it("номер карточки длиннее int4 пишем как есть, а карточка кодов не будит админов", async () => {
    const upsert = jest.fn(async ({ create }) => ({ id: "row", ...create }));
    const fresh = { wbMarketplaceOrder: { upsert }, wbMarketplaceEvent: { upsert: jest.fn() } } as never;
    await upsertMarketplaceOrder(fresh, { ...order, nmId: 2401144806, article: "1000code" } as WbDbsOrder, cards, null);
    expect(upsert.mock.calls[0][0].create).toMatchObject({ nmId: 2401144806, denominationSnapshot: null });
    await upsertMarketplaceOrder(fresh, order, cards, null);
    expect(sendAdminNotice).not.toHaveBeenCalled();
  });

  it("первый заказ с незнакомой карточки — один раз админам", async () => {
    const fresh = { wbMarketplaceOrder: { upsert: jest.fn(async ({ create }) => ({ id: "row", ...create })) }, wbMarketplaceEvent: { upsert: jest.fn() } } as never;
    const unknown = { ...order, nmId: 3_000_000_001, article: "robux-9000" } as WbDbsOrder;
    await upsertMarketplaceOrder(fresh, unknown, cards, null);
    await upsertMarketplaceOrder(fresh, { ...unknown, id: "101" } as WbDbsOrder, cards, null);
    expect(sendAdminNotice).toHaveBeenCalledTimes(1);
    expect((sendAdminNotice as jest.Mock).mock.calls[0][0].title).toBe("заказ с новой карточки");
  });

  it("даты и списки сравниваются по значению", () => {
    const at = new Date(1000);
    expect(changedFields({ a: at, b: ["x"], c: null, d: 1 }, { a: new Date(1000), b: ["x"], c: undefined, d: 2 })).toEqual({ d: 2 });
    expect(changedFields({ a: null }, { a: null })).toEqual({});
  });
});

describe("события чатов", () => {
  const event = (n: number, text: string) => ({
    eventID: `e-${n}`, chatID: `chat-${n}`, eventType: "message", sender: "client", isNewChat: false,
    addTimestamp: 1_766_000_000_000 + n, message: { text },
  });
  /** `broken` — номер чата, чья запись события падает. */
  function db(broken: number | null, error: unknown = Object.assign(new Error("плохое значение"), { code: "P2009" })) {
    const rows: string[] = [];
    const cursors: Array<Record<string, unknown>> = [];
    const audit = jest.fn();
    return { rows, cursors, audit, client: {
      wbSyncCursor: {
        findUnique: jest.fn().mockResolvedValue({ cursor: "10" }),
        upsert: jest.fn(async ({ update }) => { cursors.push(update); }),
      },
      wbBuyerChat: {
        findUnique: jest.fn(async ({ select }) => (select ? { marketplaceOrder: { id: "o-1", wbOrderId: "100" } } : null)),
        upsert: jest.fn(),
      },
      wbMarketplaceOrder: { findUnique: jest.fn().mockResolvedValue(null) },
      wbMarketplaceEvent: { upsert: audit },
      wbBuyerChatEvent: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(async ({ data }) => {
          if (data.chatId === `chat-${broken}`) throw error;
          rows.push(data.wbEventId);
        }),
      },
    } as never };
  }

  it("сбой на одном событии не держит остальные; три прохода — и курсор идёт дальше", async () => {
    eventsApi.mockResolvedValue({ result: { next: "20", events: [event(1, "текст один"), event(2, "текст два"), event(3, "текст три")] } });
    const { client, rows, cursors, audit } = db(2);
    const out = emptyResult();

    await syncChatEvents(client, out);
    expect(rows).toEqual(["e-1", "e-3"]);
    expect(cursors.at(-1)).not.toHaveProperty("cursor");
    expect(cursors.at(-1)).toMatchObject({ lastErrorCode: "DB_P2009" });

    await syncChatEvents(client, out);
    expect(cursors.at(-1)).not.toHaveProperty("cursor");
    expect(skipped).not.toHaveBeenCalled();

    await syncChatEvents(client, out);
    expect(cursors.at(-1)).toMatchObject({ cursor: "20", lastErrorCode: null });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ where: { idempotencyKey: "chat-event-skipped:e-2" } }));
    expect(skipped).toHaveBeenCalledTimes(1);
    expect(skipped.mock.calls[0][1]).toBe("текст два");
  });

  it("база недоступна — вся пачка повторится с того же места", async () => {
    eventsApi.mockResolvedValue({ result: { next: "20", events: [event(4, "текст")] } });
    const { client, cursors } = db(4, Object.assign(new Error("нет связи"), { code: "P1001" }));
    await expect(syncChatEvents(client, emptyResult())).rejects.toThrow("нет связи");
    expect(cursors).toEqual([]);
    expect(skipped).not.toHaveBeenCalled();
  });
});

describe("напоминания о неоткрытом коде", () => {
  const HOUR = 60 * 60_000;
  function db(rows: Array<Record<string, unknown>>) {
    const findMany = jest.fn().mockResolvedValue(rows);
    return { findMany, client: {
      orderHold: { findMany: jest.fn().mockResolvedValue([{ wbCode: "FROZEN1" }]) },
      wbMarketplaceOrder: { findMany, updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
      wbOrder: { findUnique: jest.fn().mockResolvedValue(null) },
      wbMarketplaceEvent: { upsert: jest.fn() },
    } as never };
  }
  beforeEach(() => Object.assign(process.env, { WB_DBS_GATE_REMINDERS: "true", WB_CHAT_SEND_ENABLED: "true" }));

  it("сначала старые, замороженных и тех, кому рано, в выборке нет", async () => {
    const { client, findMany } = db([]);
    await remindUnopenedGates(client, emptyResult());
    const query = findMany.mock.calls[0][0];
    expect(query.orderBy).toEqual({ gateSentAt: "asc" });
    expect(query.where.wbCode).toEqual({ code: { notIn: ["FROZEN1"] } });
    const now = Date.now();
    expect(query.where.OR.map((step: { gateReminderLevel: number; gateSentAt: { lt: Date } }) =>
      [step.gateReminderLevel, Math.round((now - step.gateSentAt.lt.getTime()) / HOUR)])).toEqual([[0, 3], [1, 24], [2, 168]]);
  });

  it("за проход уходит не больше двадцати", async () => {
    const chat = { chatId: "c", replySignEncrypted: encryptWbSecret("s", "reply-sign") };
    const { client } = db(Array.from({ length: 25 }, (_, n) => ({
      id: `o-${n}`, wbOrderId: String(n), orderUid: null, isTest: false, gateSentAt: new Date(Date.now() - 5 * HOUR),
      gateReminderLevel: 0, denominationSnapshot: 500, wbCode: { code: `CODE${n}` }, chats: [chat],
    })));
    const out = emptyResult();
    await remindUnopenedGates(client, out);
    expect(send).toHaveBeenCalledTimes(20);
    expect(out.gateReminders).toBe(20);
  });
});

it("замок цикла продлевается, пока цикл идёт, и отпускается", () => {
  jest.useFakeTimers();
  const updateMany = jest.fn().mockResolvedValue({ count: 1 });
  const stop = keepLease({ wbSyncCursor: { updateMany } } as never, "lease");
  jest.advanceTimersByTime(60_000);
  expect(updateMany).toHaveBeenCalledTimes(4);
  expect(updateMany.mock.calls[0][0].where).toMatchObject({ leaseId: "lease" });
  stop();
  jest.advanceTimersByTime(60_000);
  expect(updateMany).toHaveBeenCalledTimes(4);
  jest.useRealTimers();
});

it("проверка заморозок — один запрос к заказам на все коды", async () => {
  const findMany = jest.fn().mockResolvedValue([{ id: "o-7", wbCode: "C7", adminNote: null }]);
  const update = jest.fn();
  const holds = Array.from({ length: 40 }, (_, n) => ({ wbCode: `C${n}`, reason: `причина ${n}`, createdBy: "Кто" }));
  const db = {
    orderHold: { findMany: jest.fn(async ({ where }) => (where.releasedAt === null ? holds : [])) },
    wbOrder: { findMany, update, updateMany: update },
    orderEvent: { create: jest.fn() },
  };
  expect(await sweepPendingHolds(db)).toBe(1);
  expect(findMany).toHaveBeenCalledTimes(1);
  expect(findMany.mock.calls[0][0].where).toMatchObject({ heldAt: null, wbCode: { in: holds.map((h) => h.wbCode) } });
  // Причина — своей заморозки, а не соседней.
  expect(update.mock.calls[0][0]).toMatchObject({ where: { id: "o-7" }, data: { heldReason: "причина 7" } });
});
