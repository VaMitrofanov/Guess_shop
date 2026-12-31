/** Пропущенный пасс из чата WB: воркер находит его и создаёт заказ (01.01.2027, ESVPTWB). */
jest.mock("../db", () => ({ db: {} }));
jest.mock("../wb-dbs-thread", () => ({ dbsRef: jest.fn(async () => ({ wbOrderId: "1", code: "ESVPTWB" })) }));
jest.mock("../wb-chat-gamepass", () => ({
  ...jest.requireActual("../wb-chat-gamepass"), tryAttachGamepassFromChat: jest.fn(), loadSplitParts: jest.fn(async () => []),
}));

import { loadSplitParts, tryAttachGamepassFromChat } from "../wb-chat-gamepass";
import { pickUpChatPasses } from "../wb-chat-pass-pickup";

const NOW = Date.parse("2026-12-31T22:00:00Z");
const HOUR = 3600_000;
const attach = jest.mocked(tryAttachGamepassFromChat);
const LINK = "https://create.roblox.com/dashboard/creations/experiences/9455753650/passes/2136021137/configure";

function chat(messages: Array<{ sender?: string; text: string }>, orders: string[] = []) {
  const keys = new Set<string>();
  const db = {
    wbBuyerChatEvent: {
      findMany: jest.fn(async () => messages.map((m, i) => ({
        wbEventId: `e${i}`, sender: m.sender ?? "client", textRedacted: m.text, marketplaceOrderId: "m1",
        marketplaceOrder: { wbOrderId: "1", nmId: 967446616, wbCode: { code: "ESVPTWB" } },
      }))),
    },
    wbOrder: { findMany: jest.fn(async () => orders.map((wbCode) => ({ wbCode }))) },
    wbMarketplaceEvent: {
      findUnique: jest.fn(async ({ where }: { where: { idempotencyKey: string } }) => (keys.has(where.idempotencyKey) ? { id: "x" } : null)),
      create: jest.fn(async ({ data }: { data: { idempotencyKey: string } }) => {
        if (keys.has(data.idempotencyKey)) throw new Error("P2002");
        keys.add(data.idempotencyKey);
      }),
    },
  };
  return db;
}

beforeEach(() => {
  attach.mockReset().mockResolvedValue({ kind: "attached", gamepassId: "2136021137", price: 715, nick: "DYPA_1234640", wbCode: "ESVPTWB" });
  jest.mocked(loadSplitParts).mockReset().mockResolvedValue([]);
});

test("пасс прислали, потом «да, оформляйте» и наше напоминание — заказ создаётся один раз", async () => {
  const db = chat([{ sender: "seller", text: "Напоминаем: ваши 500 R$" }, { text: "Да,это он,оформляйте" }, { sender: "seller", text: "2136021137" }, { text: `Tyilin ${LINK}` }]);
  expect(await pickUpChatPasses(db, NOW)).toEqual({ created: 1, refused: 0 });
  expect(attach).toHaveBeenCalledWith(db, expect.objectContaining({ wbCode: "ESVPTWB", text: `Tyilin ${LINK}`, nmId: 967446616 }));
  await pickUpChatPasses(db, NOW + 2 * HOUR);
  expect(attach).toHaveBeenCalledTimes(1);
});

test("заказ по коду уже есть — не трогаем", async () => {
  expect(await pickUpChatPasses(chat([{ text: LINK }], ["ESVPTWB"]), NOW)).toEqual({ created: 0, refused: 0 });
  expect(attach).not.toHaveBeenCalled();
});

test("пасс назвал только продавец или это номер нашего товара — не пасс покупателя", async () => {
  await pickUpChatPasses(chat([{ sender: "seller", text: "2136021137" }, { text: "967446616" }]), NOW);
  expect(attach).not.toHaveBeenCalled();
});

test("Roblox не ответил — повторяем раз в час, а не каждую минуту", async () => {
  attach.mockResolvedValue({ kind: "skipped" });
  const db = chat([{ text: LINK }]);
  await pickUpChatPasses(db, NOW);
  await pickUpChatPasses(db, NOW + 60_000);
  expect(attach).toHaveBeenCalledTimes(1);
  await pickUpChatPasses(db, NOW + HOUR);
  expect(attach).toHaveBeenCalledTimes(2);
});

test("отказ (не та цена) — оператору один раз", async () => {
  attach.mockResolvedValue({ kind: "rejected", gamepassId: "2136021137", reason: "цена" });
  const db = chat([{ text: LINK }]);
  expect(await pickUpChatPasses(db, NOW)).toEqual({ created: 0, refused: 1 });
  await pickUpChatPasses(db, NOW + 2 * HOUR);
  expect(attach).toHaveBeenCalledTimes(1);
});

test("набор уже копится — ждём недостающий пасс, старые не пересылаем", async () => {
  jest.mocked(loadSplitParts).mockResolvedValue([{ gamepassId: "1", amount: 1500, price: 2143, creator: "a" }]);
  await pickUpChatPasses(chat([{ text: LINK }]), NOW);
  expect(attach).not.toHaveBeenCalled();
});
