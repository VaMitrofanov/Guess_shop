/* ─────────────────────────────────────────────────────────────────────────────
   Шаг ключа — один сценарий на TG и ВК (волна 2, 15.12.2026).

   Что защищается:
     - не ключ: тупик в заказ, ИИ (если канал его даёт), повтор о последней
       просьбе, второй промах подряд — живой человек;
     - ключ обрезан или распознан с картинки: говорим это, не спрашивая Roblox и
       ИИ; слова вокруг целого ключа отрезаем;
     - ключ ждёт ссылку на игру — ссылка уходит с тем же ключом;
     - создаём эталонный набор; создавать нечего — шаг закрыт, «проверим заново»;
     - пасс создан: след в базу до ответа, «Геймпасс готов», план → подтверждение;
     - не создан: годный ключ отложен, чужой ключ — вопрос про владельца, ключ
       ждёт ссылку, менеджер на связи — тихий ответ и карточка в беседу;
     - сохранённый ключ и смена владельца — те же правила;
     - ник или ссылка вместо ключа — в свой шаг, а не «это не похоже на ключ».
   ───────────────────────────────────────────────────────────────────────── */

jest.mock("../admin", () => ({ ROBLOX_NICK_RE: /^[A-Za-z0-9_]{3,20}$/ }));
jest.mock("../admin-notice", () => ({ sendAdminNotice: jest.fn(async () => 1) }));
jest.mock("../notify", () => ({
  tgSend: jest.fn(async () => ({ ok: true })),
  escapeHtml: (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
}));
jest.mock("../gamepass-autocreate", () => ({
  createPassesByKey: jest.fn(),
  createPassesWithStoredKey: jest.fn(),
  looksLikeApiKey: (raw: string) => raw.trim().length >= 100 && !/\s/.test(raw.trim()) && !/^https?:/i.test(raw.trim()),
  recordAutocreateTrace: jest.fn(async () => undefined),
}));
jest.mock("../gamepass-autocreate-flag", () => ({ gamepassAutocreateEnabled: jest.fn(() => true) }));
jest.mock("../parked-key", () => ({ parkRobloxKey: jest.fn(async () => false) }));
jest.mock("../roblox", () => ({ keyOwnerName: jest.fn(async () => null) }));
jest.mock("../roblox-api-key-store", () => ({ loadRobloxApiKeyForUser: jest.fn(async () => null) }));
jest.mock("../nick", () => ({ noteProbableNick: jest.fn(async () => undefined) }));
jest.mock("../buyer-step", () => ({
  ...jest.requireActual("../buyer-step"),
  recordBuyerDeadEnd: jest.fn(async () => undefined),
}));
jest.mock("../gamepass-search", () => {
  const actual = jest.requireActual("../gamepass-search");
  return { ...actual, searchGamepassesByNick: jest.fn() };
});

import { KEY_FORM_URL } from "../key-steps";
import { finishKeyCreated, handleKeyInput, routeOffKey, runStoredKey, switchKeyOwner, type KeyStepChannel } from "../flows/key-step";
import { createHeldApiKeyStore, createKeyOwnerSwitchStore } from "../held-api-key";
import { createKeyAskStore, KEY_WAIT_MAX_MISSES } from "../key-wait";
import { createPassesByKey, createPassesWithStoredKey, recordAutocreateTrace } from "../gamepass-autocreate";
import { parkRobloxKey } from "../parked-key";
import { keyOwnerName } from "../roblox";
import { loadRobloxApiKeyForUser } from "../roblox-api-key-store";
import { recordBuyerDeadEnd } from "../buyer-step";
import { searchGamepassesByNick } from "../gamepass-search";
import { planFromOwned } from "../gamepass-plan";
import { sendAdminNotice } from "../admin-notice";
import { fakeKey, seenFromPhoto } from "../testing/fake-key";
import { noticeText } from "../testing/notice";
import type { FlowBubble, FlowScreen } from "../flows/screen";
import type { QuestScreen } from "../gamepass-quest";
import type { StoredQuestPlan } from "../quest-steps";

const createMock = createPassesByKey as jest.Mock;
const storedMock = createPassesWithStoredKey as jest.Mock;
const traceMock = recordAutocreateTrace as jest.Mock;
const parkMock = parkRobloxKey as jest.Mock;
const ownerMock = keyOwnerName as jest.Mock;
const loadKeyMock = loadRobloxApiKeyForUser as jest.Mock;
const deadEndMock = recordBuyerDeadEnd as jest.Mock;
const searchMock = searchGamepassesByNick as jest.Mock;
const adminMock = sendAdminNotice as jest.Mock;

const KEY = "k".repeat(120);
const DB = {} as never;
/** База с заказом, который этот ключ уже закрыл, и с замком. */
const dbWith = (opts: { served?: boolean; busy?: boolean }) => ({
  wbSyncCursor: { upsert: async () => ({}), updateMany: async () => ({ count: opts.busy ? 0 : 1 }), deleteMany: async () => ({ count: 1 }) },
  wbOrder: { findFirst: async () => (opts.served ? { id: "o1", status: "PENDING", gamepassUrl: "u" } : null) },
  robloxApiKey: { findFirst: async () => (opts.served ? { id: "k1" } : null) },
}) as never;
const PENDING = { wbCode: "ABC1234", denomination: 500, nick: "Nick1" };

function quest(over: Partial<StoredQuestPlan> = {}): StoredQuestPlan {
  return { wbCode: "ABC1234", denomination: 500, nick: "Nick1", plan: planFromOwned(500, []), owned: [], gamesVisibility: null, ...over };
}

type Said = { kind: "say"; text: string } | { kind: "quest"; screen: QuestScreen };

function channel(over: Partial<KeyStepChannel> = {}, opts: { quest?: StoredQuestPlan | undefined; keyStep?: typeof PENDING } = {}) {
  const log: string[] = [];
  const shown: FlowScreen[] = [];
  const bubbles: Said[] = [];
  let misses = 0;
  let plan: StoredQuestPlan | undefined = "quest" in opts ? opts.quest : quest();
  let step: typeof PENDING | undefined = opts.keyStep;
  const bubble: FlowBubble = {
    say: async (text) => { bubbles.push({ kind: "say", text }); },
    quest: async (screen) => { bubbles.push({ kind: "quest", screen }); },
  };
  const ch: KeyStepChannel = {
    platform: "TG",
    via: "tg-bot",
    id: 42,
    buyer: "@buyer (ID: 42)",
    held: createHeldApiKeyStore(),
    asks: createKeyAskStore(),
    ownerSwitch: createKeyOwnerSwitchStore(),
    misses: { note: () => ++misses, reset: () => { misses = 0; log.push("misses:reset"); } },
    quest: () => plan,
    rememberPlan: (p) => { plan = p; log.push(`plan:${p.nick}:${p.plan.kind}`); },
    keyStep: () => step,
    awaitKey: (s) => { step = s; log.push(`awaitKey:${s.nick}`); },
    leaveKeyStep: () => { step = undefined; log.push("leaveKey"); },
    show: async (screen) => { shown.push(screen); },
    working: async (html) => { log.push(`working:${html}`); return bubble; },
    dbUserId: async () => "u1",
    confirm: async () => { log.push("confirm"); },
    showPlan: async (input) => { log.push(`showPlan:${input.nick}`); },
    showFork: async () => { log.push("fork"); },
    placeHelp: async (verdict) => { log.push(`placeHelp:${verdict}`); },
    managerOnLine: async () => false,
    handOffStuck: async (raw) => { log.push(`handOff:${raw}`); },
    submitPass: async (_raw, passId) => { log.push(`pass:${passId}`); },
    enterNick: async (nick) => { log.push(`nick:${nick}`); },
    ...over,
  };
  return { ch, log, shown, bubbles, bubble };
}

beforeEach(() => {
  jest.clearAllMocks();
  parkMock.mockResolvedValue(false);
  ownerMock.mockResolvedValue(null);
  loadKeyMock.mockResolvedValue(null);
});

describe("ввод ключа: не ключ", () => {
  test("тупик в заказ и повтор о последней просьбе, с запасными путями", async () => {
    const { ch, shown, log } = channel();
    await handleKeyInput(DB, ch, "привет, а где ключ взять", PENDING);
    expect(deadEndMock).toHaveBeenCalledWith(DB, expect.objectContaining({ wbCode: "ABC1234", via: "tg-bot", reason: "key_format" }));
    expect(shown).toHaveLength(1);
    expect(shown[0].text).toContain("Это не похоже на ключ");
    const ids = (shown[0].rows ?? []).flat().map((b) => b.id);
    expect(ids).toEqual(["url", "copy", "quest_key_album", "quest_fork"]);
    expect(shown[0].rows?.[0][0]).toMatchObject({ url: KEY_FORM_URL });
    expect(log).not.toContain("handOff:привет, а где ключ взять");
  });

  test("после отказа по праву повтор — новый ключ по форме и проверка сохранённого", async () => {
    const { ch, shown } = channel();
    ch.asks.remember(42, { title: "Нет права", placeHelp: "scope_wrong_universe", saved: true });
    await handleKeyInput(DB, ch, "не понял", PENDING);
    expect(shown[0].text).toContain("Ждём ключ со всеми галочками");
    expect((shown[0].rows ?? []).flat().map((b) => b.id)).toEqual(["url", "copy", "quest_key_album", "quest_key_saved", "quest_fork"]);
  });

  test("ИИ ответил — повтора нет", async () => {
    const askAi = jest.fn(async () => true);
    const { ch, shown } = channel({ askAi });
    await handleKeyInput(DB, ch, "а зачем вам ключ?", PENDING);
    expect(askAi).toHaveBeenCalledWith("а зачем вам ключ?");
    expect(shown).toHaveLength(0);
  });

  test(`промах №${KEY_WAIT_MAX_MISSES} подряд — живой человек, счётчик сброшен`, async () => {
    const { ch, shown, log } = channel();
    await handleKeyInput(DB, ch, "раз", PENDING);
    await handleKeyInput(DB, ch, "два", PENDING);
    expect(shown).toHaveLength(1);
    expect(log).toContain("handOff:два");
    expect(log).toContain("misses:reset");
  });
});

describe("ввод ключа: ключ не целый", () => {
  const REAL = fakeKey();
  const CUT = `${REAL.slice(0, 255)}…`;

  test.each([
    ["обрезан", CUT, "не целиком"],
    ["распознан с картинки", seenFromPhoto(REAL), "с фото или скриншота"],
  ])("%s — говорим это, с запасными путями; Roblox и ИИ не спрашиваем", async (_label, raw, expected) => {
    const askAi = jest.fn(async () => true);
    const { ch, shown } = channel({ askAi });
    await handleKeyInput(DB, ch, raw, PENDING);
    expect(shown).toHaveLength(1);
    expect(shown[0].text).toContain(expected);
    expect((shown[0].rows ?? []).flat().map((b) => b.id)).toEqual(["url", "copy", "quest_key_album", "quest_fork"]);
    expect(deadEndMock).toHaveBeenCalledWith(DB, expect.objectContaining({ reason: "key_broken" }));
    expect(createMock).not.toHaveBeenCalled();
    expect(askAi).not.toHaveBeenCalled();
  });

  test("второй раз подряд — живой человек", async () => {
    const { ch, shown, log } = channel();
    await handleKeyInput(DB, ch, CUT, PENDING);
    await handleKeyInput(DB, ch, CUT, PENDING);
    expect(shown).toHaveLength(1);
    expect(log).toContain(`handOff:${CUT}`);
  });

  test("менеджер на связи — клиенту без вердикта, причина — менеджеру", async () => {
    const { ch, shown, log } = channel({ managerOnLine: async () => true });
    await handleKeyInput(DB, ch, CUT, PENDING);
    await new Promise((r) => setImmediate(r));
    expect(shown).toEqual([{ text: expect.stringContaining("на связи менеджер") }]);
    expect(noticeText(adminMock.mock.calls[0] as never)).toContain("Ключ прислан не целиком");
    expect(log).toEqual([]);
  });

  test("слова вокруг ключа — в Roblox уходит ровно ключ", async () => {
    createMock.mockResolvedValue({ created: [{ gamePassId: 777, name: "P", priceInRobux: 715 }], error: null });
    const { ch } = channel();
    await handleKeyInput(DB, ch, `Вот мой ключ: ${REAL} спасибо!`, PENDING);
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: REAL }));
  });
});

describe("ввод ключа: создание", () => {
  test("создавать нечего — шаг закрыт, «проверим аккаунт заново»", async () => {
    const { ch, shown, log } = channel({}, { quest: undefined });
    await handleKeyInput(DB, ch, KEY, PENDING);
    expect(log).toContain("leaveKey");
    expect(shown[0].text).toContain("Проверим аккаунт ещё раз");
    expect(shown[0].rows?.[0][0].id).toBe("find_gp_retry");
    expect(createMock).not.toHaveBeenCalled();
  });

  test("пасс создан: эталонный набор, след до ответа, «Геймпасс готов», план → подтверждение", async () => {
    createMock.mockResolvedValue({ created: [{ gamePassId: 777, name: "P", priceInRobux: 715 }], error: null, keyScopes: ["universe:write"] });
    const { ch, log, bubbles } = channel();
    ch.held.hold(42, "old");
    await handleKeyInput(DB, ch, KEY, PENDING);
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: KEY, nick: "Nick1", targets: [715], wbCode: "ABC1234" }));
    expect(traceMock).toHaveBeenCalledWith(DB, expect.objectContaining({ wbCode: "ABC1234", apiKey: KEY, partial: false }));
    expect(log).toContain("working:🔑 Ключ принят. Создаём геймпасс…");
    expect(bubbles[0]).toEqual({ kind: "say", text: expect.stringContaining("Геймпасс готов") });
    expect(ch.held.get(42)).toBeNull();
    expect(log).toEqual(expect.arrayContaining(["leaveKey", "plan:Nick1:ready", "confirm"]));
  });

  test("ключ ждёт ссылку на игру: ссылка уходит с тем же ключом", async () => {
    createMock.mockResolvedValue({ created: [{ gamePassId: 1, priceInRobux: 715 }], error: null });
    const { ch } = channel();
    ch.held.hold(42, KEY);
    await handleKeyInput(DB, ch, "https://www.roblox.com/games/123456789/My-Game", PENDING);
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: KEY, game: { placeId: "123456789" } }));
  });

  test("годный ключ упёрся в Roblox — отложен, экран отказа в пузырь", async () => {
    createMock.mockResolvedValue({ created: [], error: "network", keyScopes: null });
    parkMock.mockResolvedValue(true);
    const { ch, bubbles } = channel();
    await handleKeyInput(DB, ch, KEY, PENDING);
    expect(parkMock).toHaveBeenCalledWith(DB, expect.objectContaining({ key: KEY, nick: "Nick1", tgId: 42, wbCode: "ABC1234" }));
    expect(bubbles.at(-1)?.kind).toBe("quest");
    expect(ch.asks.get(42)).not.toBeNull();
  });

  test("ВК откладывает ключ на vkId", async () => {
    createMock.mockResolvedValue({ created: [], error: "network", keyScopes: null });
    const { ch } = channel({ platform: "VK", via: "vk-bot", id: 7 });
    await handleKeyInput(DB, ch, KEY, PENDING);
    expect(parkMock).toHaveBeenCalledWith(DB, expect.objectContaining({ vkId: 7 }));
  });

  test("ключ с другого аккаунта — вопрос про владельца, ключ ждёт кнопку", async () => {
    createMock.mockResolvedValue({ created: [], error: "key_other_account" });
    ownerMock.mockResolvedValue("OtherOwner");
    const { ch } = channel();
    await handleKeyInput(DB, ch, KEY, PENDING);
    expect(ch.ownerSwitch.take(42)).toEqual({ key: KEY, owner: "OtherOwner" });
  });

  test("игры не видны — ключ держим до ссылки, помощь по плейсу", async () => {
    createMock.mockResolvedValue({ created: [], error: "games_hidden" });
    const { ch, log } = channel();
    await handleKeyInput(DB, ch, KEY, PENDING);
    expect(ch.held.get(42)).toBe(KEY);
    expect(log).toContain("placeHelp:games_hidden");
  });

  test("менеджер на связи — клиенту «ключ получили», причина в беседу, экрана отказа нет", async () => {
    createMock.mockResolvedValue({ created: [], error: "bad_scope" });
    const { ch, bubbles } = channel({ managerOnLine: async () => true });
    await handleKeyInput(DB, ch, KEY, PENDING);
    await new Promise((r) => setImmediate(r));
    expect(bubbles).toEqual([{ kind: "say", text: expect.stringContaining("Ключ получили") }]);
    expect(adminMock).toHaveBeenCalledWith(expect.objectContaining({ marker: "action", title: "ключ не сработал — ответьте клиенту" }), expect.objectContaining({ code: "ABC1234" }));
  });
});

describe("сохранённый ключ", () => {
  test("проверка устарела — проверить ещё раз одной кнопкой", async () => {
    const { ch, shown } = channel({}, { quest: undefined });
    await runStoredKey(DB, ch);
    expect(shown[0].text).toContain("Проверим аккаунт ещё раз");
    expect(shown[0].rows?.[0][0].id).toBe("find_gp_retry");
  });

  test("после ввода ника — «создаём сами» в тот же пузырь", async () => {
    storedMock.mockResolvedValue({ created: [{ gamePassId: 5, priceInRobux: 715 }], error: null });
    const { ch, bubbles, bubble, log } = channel();
    await runStoredKey(DB, ch, { bubble });
    expect(log.some((l) => l.startsWith("working:"))).toBe(false);
    expect(bubbles[0]).toEqual({ kind: "say", text: expect.stringContaining("уже у нас — создаём") });
    expect(storedMock).toHaveBeenCalledWith(DB, { userId: "u1", nick: "Nick1", targets: [715], wbCode: "ABC1234" });
    expect(log).toContain("confirm");
  });

  test("ключа больше нет — развилка", async () => {
    storedMock.mockResolvedValue(null);
    const { ch, log, bubbles } = channel();
    await runStoredKey(DB, ch);
    expect(bubbles[0]).toEqual({ kind: "say", text: expect.stringContaining("Прошлого ключа у нас уже нет") });
    expect(log).toContain("fork");
  });

  test("отказ: ждём следующий ключ, не перезаписывая идущий шаг; игры не видны — ключ держим", async () => {
    storedMock.mockResolvedValue({ created: [], error: "games_hidden" });
    loadKeyMock.mockResolvedValue({ key: KEY });
    const { ch, log, bubbles } = channel({}, { keyStep: { ...PENDING, nick: "Other" } });
    await runStoredKey(DB, ch);
    expect(log.filter((l) => l.startsWith("awaitKey"))).toEqual(["awaitKey:Nick1"]);
    expect(ch.held.get(42)).toBe(KEY);
    expect(bubbles.at(-1)?.kind).toBe("quest");
    expect(log).toContain("placeHelp:games_hidden");
  });

  test("отказ без шага — шаг ключа ставится", async () => {
    storedMock.mockResolvedValue({ created: [], error: "bad_scope" });
    const { ch, log } = channel();
    await runStoredKey(DB, ch);
    expect(log).toContain("awaitKey:Nick1");
  });
});

describe("смена владельца ключа", () => {
  test("ключа уже нет — «пришлите ещё раз» и другой способ", async () => {
    const { ch, shown } = channel({}, { keyStep: PENDING });
    await switchKeyOwner(DB, ch);
    expect(shown[0].text).toContain("Прошлого ключа у нас уже нет");
    expect(shown[0].rows?.[0][0].id).toBe("quest_fork");
  });

  test("Roblox молчит — ключ возвращается под кнопку", async () => {
    searchMock.mockRejectedValue(new Error("down"));
    const { ch, shown } = channel({}, { keyStep: PENDING });
    ch.ownerSwitch.hold(42, { key: KEY, owner: "Owner2" });
    await switchKeyOwner(DB, ch);
    expect(shown[0].text).toContain("Roblox сейчас не отвечает");
    expect(ch.ownerSwitch.take(42)).toEqual({ key: KEY, owner: "Owner2" });
  });

  test("на аккаунте владельца уже есть пассы — шаг закрыт, итог", async () => {
    searchMock.mockResolvedValue({
      status: "ok",
      all: [{ gamepassId: 900, name: "Full", robux: 715 }],
      account: null,
      games: { visibility: "public", count: 1 },
    });
    const { ch, log } = channel({}, { keyStep: PENDING });
    ch.ownerSwitch.hold(42, { key: KEY, owner: "Owner2" });
    await switchKeyOwner(DB, ch);
    expect(log).toEqual(expect.arrayContaining(["plan:Owner2:ready", "leaveKey", "showPlan:Owner2"]));
    expect(createMock).not.toHaveBeenCalled();
  });

  test("создавать есть что — тот же ключ на аккаунт владельца", async () => {
    searchMock.mockResolvedValue({ status: "no_gamepasses", account: null, games: { visibility: "public", count: 1 } });
    createMock.mockResolvedValue({ created: [{ gamePassId: 1, priceInRobux: 715 }], error: null });
    const { ch, log } = channel({}, { keyStep: PENDING });
    ch.ownerSwitch.hold(42, { key: KEY, owner: "Owner2" });
    await switchKeyOwner(DB, ch);
    expect(log).toContain("awaitKey:Owner2");
    expect(createMock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: KEY, nick: "Owner2" }));
  });
});

describe("ник или ссылка вместо ключа", () => {
  test("ссылка на пасс — в приём пасса, ключ больше не ждёт игру", async () => {
    const { ch, log } = channel();
    ch.held.hold(42, KEY);
    expect(await routeOffKey(ch, PENDING, "https://www.roblox.com/game-pass/1234567/Pass")).toBe(true);
    expect(log).toContain("pass:1234567");
    expect(ch.held.get(42)).toBeNull();
  });

  test("ник — в поиск по нику", async () => {
    const { ch, log } = channel();
    expect(await routeOffKey(ch, PENDING, "@Some_Nick")).toBe(true);
    expect(log).toContain("nick:Some_Nick");
  });

  test("ключ ждёт ссылку на игру — слово не считаем ником", async () => {
    const { ch, log } = channel();
    ch.held.hold(42, KEY);
    expect(await routeOffKey(ch, PENDING, "Somename")).toBe(false);
    expect(log).toHaveLength(0);
  });
});

test("пасс готов, но плана не хватило — показываем итог, а не подтверждение", async () => {
  const { ch, log, bubble } = channel();
  await finishKeyCreated(ch, quest({ denomination: 2000 }), [{ gamePassId: 1, priceInRobux: 100 }], bubble);
  expect(log).toContain("showPlan:Nick1");
  expect(log).not.toContain("confirm");
});

/* 25.12.2026: исправленный ключ раз в минуту ищет воркер (`runFreshKeyWatch`). */
describe("ключ уже сработал без человека", () => {
  test("прислал ключ после воркера — «всё уже готово», шаг снят, второй набор не создаём", async () => {
    const { ch, shown, log } = channel();
    await handleKeyInput(dbWith({ served: true }), ch, KEY, PENDING);
    expect(createMock).not.toHaveBeenCalled();
    expect(shown[0].text).toContain("Всё уже готово");
    expect(log).toContain("leaveKey");
  });

  test("вопрос словами — сначала ИИ, а не «жду ключ»", async () => {
    const askAi = jest.fn(async () => true);
    const { ch, shown } = channel({ askAi } as Partial<KeyStepChannel>);
    await handleKeyInput(dbWith({ served: true }), ch, "а что с заказом?", PENDING);
    expect(askAi).toHaveBeenCalled();
    expect(shown).toHaveLength(0);
  });

  test("нажал «Готово — проверить» в ту же секунду — ждём одну попытку", async () => {
    loadKeyMock.mockResolvedValue({ id: "k1", key: KEY });
    const { ch, bubbles } = channel();
    await runStoredKey(dbWith({ busy: true }), ch);
    expect(storedMock).not.toHaveBeenCalled();
    expect(JSON.stringify(bubbles)).toContain("Уже создаём геймпасс");
  });
});
