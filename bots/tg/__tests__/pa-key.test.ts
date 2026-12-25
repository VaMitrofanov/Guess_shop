/** Ключ Roblox, присланный в @RobloxBank_PA. */
const mockApply = jest.fn();
const mockOwner = jest.fn();
const mockVerify = jest.fn();
const mockKnown = jest.fn();
const mockPark = jest.fn();
const mockManager = jest.fn();
const mockCard = jest.fn();
let orders: object[] = [];

jest.mock("../../shared/db", () => ({ db: {
  user: { findUnique: async () => ({ id: "u1" }) },
  wbOrder: { findMany: async () => orders },
} }));
jest.mock("../../shared/gamepass-autocreate-flag", () => ({ gamepassAutocreateEnabled: () => true }));
jest.mock("../../shared/roblox", () => ({ keyOwnerName: (...a: unknown[]) => mockOwner(...a), verifyGamePassKeyBridgeFirst: (...a: unknown[]) => mockVerify(...a) }));
jest.mock("../../shared/roblox-api-key-store", () => ({ robloxApiKeyKnown: (...a: unknown[]) => mockKnown(...a) }));
jest.mock("../../shared/parked-key", () => ({ ...jest.requireActual("../../shared/parked-key"), parkRobloxKey: (...a: unknown[]) => mockPark(...a) }));
jest.mock("../../shared/wb-chat-key", () => ({ ...jest.requireActual("../../shared/wb-chat-key"), applyKeyInChat: (...a: unknown[]) => mockApply(...a), alertKeyAdmins: jest.fn() }));
jest.mock("../manager-on-line", () => ({ managerActiveTg: () => mockManager() }));
jest.mock("../pa-ai", () => ({ card: (...a: unknown[]) => mockCard(...a) }));
jest.mock("../pa-desk-worker", () => ({ pinPaOrdersNow: jest.fn(async () => undefined) }));

import { alertKeyAdmins } from "../../shared/wb-chat-key";
import { quietKeyBuyerText } from "../../shared/key-quiet";
import { fakeKey } from "../../shared/testing/fake-key";
import { acceptKeyFromSupport } from "../pa-key";

const KEY = fakeKey();
const api = jest.fn<Promise<unknown>, [method: string, payload: Record<string, unknown>]>(async () => ({}));
const send = (text: string) => acceptKeyFromSupport({} as never, api, { connId: "c", chatId: 5, messageId: 1, fromId: 5, fromName: "Анна", text });
const order = (over: object = {}) => ({
  id: "o1", wbCode: "ABC1234", amount: 500, status: "AWAITING_GAMEPASS", gamepassUrl: null, isDirectOrder: false, paidAt: null, heldAt: null, heldReason: null,
  heldBy: null, robloxUsername: "kid", probableNick: null, userId: "u1", createdAt: new Date(), user: { tgId: "5", vkId: null, robloxUsername: null }, ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  orders = [];
  mockOwner.mockResolvedValue("kid");
  mockVerify.mockResolvedValue({ ok: true });
  mockKnown.mockResolvedValue(false);
  mockPark.mockResolvedValue(true);
  mockManager.mockResolvedValue(false);
  mockCard.mockResolvedValue(undefined);
  mockApply.mockResolvedValue({ outcome: "applied", text: "🔑 Ключ сработал — напишем сюда." });
  jest.spyOn(console, "log").mockImplementation(() => undefined);
});

it("обычное сообщение не трогаем", async () => {
  expect(await send("как получить ключ?")).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

it("заказ ждёт пасс — создаём и отвечаем в чате; сам ключ в ответ не попадает", async () => {
  orders = [order()];
  const text = await send(`вот ключ ${KEY}`);
  expect(mockApply.mock.calls[0][1]).toMatchObject({ keys: [KEY], nick: "kid", noteTag: "КЛЮЧ-ПОДДЕРЖКА" });
  // В чате поддержки о выкупе не пишем — это делает бот.
  expect(text).toBe("🔑 Ключ сработал — напишем.");
  expect(api).toHaveBeenCalledWith("sendMessage", expect.objectContaining({ chat_id: 5, business_connection_id: "c" }));
  expect(JSON.stringify(api.mock.calls)).not.toContain(KEY);
});

it("два заказа, один — на другом нике: пасс только для своего", async () => {
  orders = [order({ id: "o1", robloxUsername: "other" }), order({ id: "o2", robloxUsername: "KID" })];
  await send(KEY);
  expect(mockApply.mock.calls.map((c) => c[1].order.id)).toEqual(["o2"]);
});

describe("ключ не сработал", () => {
  beforeEach(() => {
    orders = [order()];
    mockApply.mockImplementation(async (_db, _input, deps) => {
      await deps.alertAdmins("отказ", "failed");
      return { outcome: "failed", error: "bad_scope", text: "🔑 Не хватает права" };
    });
  });
  it("менеджера нет — клиенту, что поправить", async () => {
    expect(await send(KEY)).toBe("🔑 Не хватает права");
    expect(alertKeyAdmins).toHaveBeenCalledTimes(1);
    expect(mockCard).not.toHaveBeenCalled();
  });
  it("ведёт менеджер — клиенту коротко, менеджеру разбор, и одной карточкой", async () => {
    mockManager.mockResolvedValue(true);
    expect(await send(KEY)).toBe(quietKeyBuyerText("pa"));
    expect(mockCard.mock.calls[0][1]).toMatch(/ABC1234[\s\S]*Не хватает права/);
    expect(alertKeyAdmins).not.toHaveBeenCalled();
  });
});

it("заказа нет — ключ сохранён на клиента, просим код", async () => {
  const text = await send(KEY);
  expect(mockPark.mock.calls[0][1]).toMatchObject({ key: KEY, nick: "kid", userId: "u1" });
  expect(text).toMatch(/Ключ сохранили \(аккаунт kid\) — права в порядке[\s\S]*пришлите сюда код с карточки/);
  expect(text).not.toContain("в меню");
});

it("пасс уже стоит — ключ бережём, но уже известный не переписываем", async () => {
  orders = [order({ status: "PENDING", gamepassUrl: "x" })];
  await send(KEY);
  expect(mockPark).toHaveBeenCalledTimes(1);
  mockKnown.mockResolvedValue(true);
  await send(KEY);
  expect(mockPark).toHaveBeenCalledTimes(1);
  expect(mockApply).not.toHaveBeenCalled();
});

it("ключ скопирован не целиком — так и говорим, в Roblox не ходим", async () => {
  orders = [order()];
  const text = await send(KEY.slice(0, 200));
  expect(text).toMatch(/не целиком|не полностью|обрез|часть/i);
  expect(mockApply).not.toHaveBeenCalled();
});
