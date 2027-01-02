/* ─────────────────────────────────────────────────────────────────────────────
   Ключ вне шага и «игры нет» — один сценарий на TG и ВК (волна 2).

   Что защищается:
     - заказ берётся из базы; несколько — выбор; нет — ключ ложится на клиента;
     - ник — из заказа, иначе из самого ключа; нет нигде — шаг «ждём ник»;
     - аккаунта нет — снова ник; Roblox молчит — «пришлите через минуту»;
     - создавать нечего — план, есть что — обычный приём ключа;
     - менеджер на связи — клиенту «ключ получили», разбор — менеджеру;
     - слова вокруг ключа отрезаны; обрезанный и распознанный с картинки —
       понятный ответ сразу, Roblox не спрашиваем;
     - заказ, по которому вернулись деньги, ключ не берёт;
     - «игры нет» — ждём тот же ключ, не перезаписывая уже идущий шаг.
   ───────────────────────────────────────────────────────────────────────── */

import { readFileSync } from "node:fs";
import { join } from "node:path";

jest.mock("../notify", () => ({
  tgSend: jest.fn(async () => ({ ok: true })),
  escapeHtml: (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
}));
jest.mock("../admin-route", () => ({ ...jest.requireActual("../admin-route"), chronicleInChat: jest.fn(() => true) }));
jest.mock("../admin-notice", () => ({ sendAdminNotice: jest.fn(async () => 1) }));
jest.mock("../roblox", () => ({
  keyOwnerName: jest.fn(async () => null),
  verifyGamePassKeyBridgeFirst: jest.fn(async () => ({ ok: true })),
}));
jest.mock("../gamepass-search", () => {
  const actual = jest.requireActual("../gamepass-search");
  return { ...actual, searchGamepassesByNick: jest.fn() };
});
jest.mock("../parked-key", () => ({ parkRobloxKey: jest.fn(async () => true) }));
jest.mock("../gamepass-autocreate-flag", () => ({ gamepassAutocreateEnabled: jest.fn(() => true) }));
jest.mock("../no-place-notice", () => ({
  placeHelpNotice: jest.fn(() => ({ marker: "waiting", zone: "ПОДДЕРЖКА", title: "застрял на плейсе" })),
  recordPlaceHelp: jest.fn(async () => undefined),
  shouldNotifyPlaceHelp: jest.fn(() => true),
}));

import { handleStrayKey, type StrayKeyChannel, type StrayKeyOrder } from "../flows/stray-key";
import { sendPlaceHelp, type PlaceHelpChannel } from "../flows/place-help";
import { searchGamepassesByNick } from "../gamepass-search";
import { keyOwnerName } from "../roblox";
import { parkRobloxKey } from "../parked-key";
import { sendAdminNotice } from "../admin-notice";
import { recordPlaceHelp } from "../no-place-notice";
import { fakeKey, seenFromPhoto } from "../testing/fake-key";
import { noticeText } from "../testing/notice";
import { KEY_FORM_URL } from "../key-steps";
import type { FlowScreen } from "../flows/screen";

const searchMock = searchGamepassesByNick as jest.Mock;
const ownerMock = keyOwnerName as jest.Mock;
const parkMock = parkRobloxKey as jest.Mock;
const adminMock = sendAdminNotice as jest.Mock;

const KEY = "k".repeat(120);

function order(over: Partial<StrayKeyOrder> = {}): StrayKeyOrder {
  return { id: "o1", wbCode: "ABC1234", amount: 500, robloxUsername: "Nick1", probableNick: null, ...over };
}

function fakeDb(input: { user?: { id: string; robloxUsername: string | null } | null; orders?: StrayKeyOrder[] }) {
  const events: unknown[] = [];
  return {
    db: {
      user: { findUnique: async () => (input.user === undefined ? { id: "u1", robloxUsername: null } : input.user) },
      wbOrder: {
        findMany: async () => input.orders ?? [],
        findFirst: async () => null,
      },
      orderEvent: { create: async (args: unknown) => { events.push(args); return {}; } },
    } as never,
    events,
  };
}

function channel(over: Partial<StrayKeyChannel> = {}) {
  const log: string[] = [];
  const shown: FlowScreen[] = [];
  const ch: StrayKeyChannel = {
    platform: "TG",
    via: "tg-bot",
    id: 42,
    buyer: "@p (ID: 42)",
    show: async (s) => { shown.push(s); },
    pinnedWbCode: () => undefined,
    showOrderPicker: async (orders) => { log.push(`picker:${orders.length}`); },
    awaitNick: (s) => { log.push(`nick:${s.wbCode}`); },
    progress: async () => { log.push("progress"); return async () => { log.push("progress-done"); }; },
    rememberPlan: (p) => { log.push(`plan:${p.nick}`); },
    showPlan: async (p) => { log.push(`show-plan:${p.nick}`); },
    acceptKey: async (_raw, p) => { log.push(`key:${p.wbCode}:${p.nick}`); },
    ensureBuyer: async () => { log.push("ensure"); },
    managerOnLine: async () => false,
    ...over,
  };
  return { ch, log, shown };
}

beforeEach(() => {
  searchMock.mockReset();
  ownerMock.mockReset();
  ownerMock.mockResolvedValue(null);
  parkMock.mockClear();
  adminMock.mockClear();
});

describe("ключ вне шага", () => {
  it("один заказ, ник из заказа, создавать есть что — обычный приём ключа", async () => {
    searchMock.mockResolvedValue({ status: "no_gamepasses", nick: "Nick1", expectedPrice: 715, userId: 1 });
    const { db } = fakeDb({ orders: [order()] });
    const { ch, log } = channel();
    await handleStrayKey(db, ch, KEY);
    expect(searchMock).toHaveBeenCalledWith("Nick1", 715);
    expect(log).toEqual(["progress", "progress-done", "plan:Nick1", "key:ABC1234:Nick1"]);
  });

  it("на аккаунте уже есть подходящий пасс — показываем план, ключ не трогаем", async () => {
    searchMock.mockResolvedValue({
      status: "ok", nick: "Nick1", expectedPrice: 715, userId: 1,
      all: [{ gamepassId: 555, name: "P", robux: 715 }], matches: [], nonMatches: [],
    });
    const { db } = fakeDb({ orders: [order()] });
    const { ch, log } = channel();
    await handleStrayKey(db, ch, KEY);
    expect(log).toContain("show-plan:Nick1");
    expect(log.some((l) => l.startsWith("key:"))).toBe(false);
  });

  it("несколько заказов и шаг не указывает — выбор заказа", async () => {
    const { db } = fakeDb({ orders: [order(), order({ id: "o2", wbCode: "XYZ9876" })] });
    const { ch, log, shown } = channel();
    await handleStrayKey(db, ch, KEY);
    expect(log).toEqual(["picker:2"]);
    expect(shown[0].text).toContain("Для какого заказа этот ключ?");
  });

  it("несколько заказов, но человек на шаге одного — берём его", async () => {
    searchMock.mockResolvedValue({ status: "no_gamepasses", nick: "Nick2", expectedPrice: 715, userId: 1 });
    const { db } = fakeDb({ orders: [order(), order({ id: "o2", wbCode: "XYZ9876", robloxUsername: "Nick2" })] });
    const { ch, log } = channel({ pinnedWbCode: () => "XYZ9876", progress: undefined });
    await handleStrayKey(db, ch, KEY);
    expect(log).toEqual(["plan:Nick2", "key:XYZ9876:Nick2"]);
  });

  it("ника нет ни в заказе, ни в ключе — шаг «ждём ник», тупик в ленту заказа", async () => {
    const { db, events } = fakeDb({ orders: [order({ robloxUsername: null })] });
    const { ch, log, shown } = channel();
    await handleStrayKey(db, ch, KEY);
    expect(log).toEqual(["nick:ABC1234"]);
    expect(shown[0].text).toContain("ник в Roblox");
    await new Promise((r) => setImmediate(r));
    expect(events).toHaveLength(1);
  });

  it("ник из самого ключа, если в заказе его нет", async () => {
    ownerMock.mockResolvedValue("KeyOwner");
    searchMock.mockResolvedValue({ status: "no_gamepasses", nick: "KeyOwner", expectedPrice: 715, userId: 1 });
    const { db } = fakeDb({ orders: [order({ robloxUsername: null })] });
    const { ch, log } = channel({ progress: undefined });
    await handleStrayKey(db, ch, KEY);
    expect(log).toEqual(["plan:KeyOwner", "key:ABC1234:KeyOwner"]);
  });

  it("аккаунта нет на Roblox — снова ник; Roblox молчит — «через минуту»", async () => {
    searchMock.mockResolvedValueOnce({ status: "user_not_found", nick: "Nick1", expectedPrice: 715 });
    const first = channel();
    await handleStrayKey(fakeDb({ orders: [order()] }).db, first.ch, KEY);
    expect(first.log).toEqual(["progress", "nick:ABC1234", "progress-done"]);
    expect(first.shown[0].text).toContain("Ника Nick1 в Roblox нет");

    searchMock.mockRejectedValueOnce(new Error("timeout"));
    const second = channel();
    await handleStrayKey(fakeDb({ orders: [order()] }).db, second.ch, KEY);
    expect(second.shown[0].text).toContain("Roblox сейчас не отвечает");
    expect(second.log).toEqual(["progress", "progress-done"]);
  });

  it("заказа нет — ключ ложится на клиента, права проверены, под ответом «купить напрямую»", async () => {
    ownerMock.mockResolvedValue("KeyOwner");
    const { db } = fakeDb({ user: null });
    const { ch, log, shown } = channel({ platform: "VK", via: "vk-bot", id: 7 });
    await handleStrayKey(db, ch, KEY);
    expect(log).toEqual(["ensure"]);
    expect(parkMock).toHaveBeenCalledWith(db, expect.objectContaining({ nick: "KeyOwner", vkId: 7 }));
    expect(shown[0].rows?.flat().map((b) => b.id)).toEqual(["start_direct"]);
    expect(shown[0].text).toContain("Ключ подходит");
  });

  it("заказа нет, менеджер на связи — клиенту «ключ получили», разбор — менеджеру", async () => {
    ownerMock.mockResolvedValue("KeyOwner");
    const { db } = fakeDb({ user: null });
    const { ch, shown } = channel({ managerOnLine: async () => true });
    await handleStrayKey(db, ch, KEY);
    await new Promise((r) => setImmediate(r));
    expect(shown[0].text).toContain("на связи менеджер");
    expect(adminMock).toHaveBeenCalledTimes(1);
    expect(adminMock.mock.calls[0][0].title).toBe("ключ без заказа");
  });
});

describe("ключ, присланный как попало", () => {
  const REAL = fakeKey();

  it("слова вокруг ключа в приём не уходят", async () => {
    searchMock.mockResolvedValue({ status: "no_gamepasses", nick: "Nick1", expectedPrice: 715, userId: 1 });
    const keys: string[] = [];
    const { ch } = channel({ acceptKey: async (raw) => { keys.push(raw); } });
    await handleStrayKey(fakeDb({ orders: [order()] }).db, ch, `Status\nActive Key\n${REAL}\nCopy Key To Clipboard`);
    expect(keys).toEqual([REAL]);
  });

  it.each([
    ["обрезанный", `${REAL.slice(0, 255)}…`, "не целиком"],
    ["распознанный с картинки", seenFromPhoto(REAL), "с фото или скриншота"],
  ])("%s — говорим, что не так, и ничего не сохраняем", async (_label, raw, expected) => {
    const { ch, log, shown } = channel();
    await handleStrayKey(fakeDb({ orders: [order()] }).db, ch, raw);
    expect(shown).toHaveLength(1);
    expect(shown[0].text).toContain(expected);
    expect(shown[0].text).toContain("Copy Key To Clipboard");
    expect(shown[0].rows?.[0][0].url).toBe(KEY_FORM_URL);
    expect(log).toEqual([]);
    expect(ownerMock).not.toHaveBeenCalled();
    expect(parkMock).not.toHaveBeenCalled();
  });

  it("обрезанный при менеджере — клиенту без вердикта, причина — менеджеру", async () => {
    const { ch, shown } = channel({ managerOnLine: async () => true });
    await handleStrayKey(fakeDb({ orders: [order()] }).db, ch, `${REAL.slice(0, 255)}…`);
    await new Promise((r) => setImmediate(r));
    expect(shown).toHaveLength(1);
    expect(shown[0].text).toContain("на связи менеджер");
    expect(shown[0].text).not.toContain("не целиком");
    expect(adminMock).toHaveBeenCalledTimes(1);
    expect(noticeText(adminMock.mock.calls[0] as never)).toContain("Ключ прислан не целиком");
  });

  it("деньги за заказ вернулись — ключ ему не отдаём, сохраняем на клиента", async () => {
    ownerMock.mockResolvedValue("KeyOwner");
    const refunded = order({ heldBy: "wb-sync", heldReason: "Заказ WB #1 отменён — деньги вернулись покупателю, код аннулирован" });
    const { ch, log, shown } = channel();
    await handleStrayKey(fakeDb({ orders: [refunded] }).db, ch, REAL);
    expect(log).toEqual(["ensure"]);
    expect(parkMock).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ key: REAL, error: "no_order" }));
    expect(shown[0].text).toContain("Остался заказ");
  });
});

describe("игры нет — помощь по плейсу", () => {
  function placeChannel(awaiting: boolean) {
    const awaited: unknown[] = [];
    const ch: PlaceHelpChannel = {
      via: "vk-bot",
      userKey: "vk:7",
      buyer: "vk.com/id7",
      awaitingKey: () => awaiting,
      awaitKey: (p) => { awaited.push(p); },
    };
    return { ch, awaited };
  }

  it("запись в ленту и ожидание того же ключа", async () => {
    const { ch, awaited } = placeChannel(false);
    await sendPlaceHelp({} as never, ch, "no_place", { wbCode: "ABC1234", denomination: 500, nick: "Nick1" });
    expect(recordPlaceHelp).toHaveBeenCalled();
    expect(adminMock).toHaveBeenCalledWith(expect.objectContaining({ title: "застрял на плейсе" }), expect.objectContaining({ code: "ABC1234" }));
    expect(awaited).toEqual([{ wbCode: "ABC1234", denomination: 500, nick: "Nick1" }]);
  });

  it("шаг ключа уже идёт или заказа нет — шаг не трогаем", async () => {
    const busy = placeChannel(true);
    await sendPlaceHelp({} as never, busy.ch, "no_place", { wbCode: "ABC1234", denomination: 500, nick: "Nick1" });
    expect(busy.awaited).toHaveLength(0);
    const direct = placeChannel(false);
    await sendPlaceHelp({} as never, direct.ch, "no_place", { wbCode: null, denomination: null, nick: "Nick1" });
    expect(direct.awaited).toHaveLength(0);
  });
});

describe("боты зовут сценарий, своих копий нет", () => {
  const ROOT = join(__dirname, "../../..");
  it.each(["bots/tg/handlers.ts", "bots/vk/handlers.ts"])("%s", (file) => {
    const src = readFileSync(join(ROOT, file), "utf8");
    expect(src).toContain('from "../shared/flows/stray-key"');
    expect(src).toContain('from "../shared/flows/place-help"');
    expect(src).not.toContain("checkKeyWithoutOrder(");
    expect(src).not.toContain("STRAY_KEY_STATUSES");
    expect(src).not.toMatch(/function (vk)?[oO]wnedFromSearch/);
  });
});
