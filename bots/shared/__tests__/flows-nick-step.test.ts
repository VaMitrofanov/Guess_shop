/* ─────────────────────────────────────────────────────────────────────────────
   Ввод ника, сверка шага с базой, рабочий заказ и этап очереди — общие для
   TG и ВК (волна 2, 15.12.2026).

   Что защищается:
     - ссылка вместо ника — в разбор пасса (голое число остаётся ником);
     - не ник — тупик в заказ и подсказка формата со ссылкой на пасс;
     - сбой Roblox — «поиск недоступен», шаг поиска не теряется;
     - аккаунта нет — экран опечатки; есть — заметка в заказ и план в пузыре;
     - заказ уехал дальше — шаги сняты, честный ответ; код WB — штатно;
     - рабочий заказ: закреплённый → единственный → выбор;
     - этап очереди по времени — одна строка на оба бота.
   ───────────────────────────────────────────────────────────────────────── */

jest.mock("../admin", () => ({ ROBLOX_NICK_RE: /^[A-Za-z0-9_]{3,20}$/ }));
jest.mock("../nick", () => ({ noteProbableNick: jest.fn(async () => undefined) }));
jest.mock("../notify", () => ({
  escapeHtml: (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
}));
jest.mock("../buyer-step", () => ({
  ...jest.requireActual("../buyer-step"),
  recordBuyerDeadEnd: jest.fn(async () => undefined),
}));
jest.mock("../gamepass-search", () => {
  const actual = jest.requireActual("../gamepass-search");
  return { ...actual, searchGamepassesByNick: jest.fn() };
});

import { handleNickInput, type NickStepChannel } from "../flows/nick-step";
import { sweepStaleStep, type StepSweepChannel } from "../flows/step-sweep";
import { resolveWorkingOrder } from "../active-order";
import { pendingStage } from "../order-age";
import { searchGamepassesByNick } from "../gamepass-search";
import { recordBuyerDeadEnd } from "../buyer-step";
import { noteProbableNick } from "../nick";
import type { QuestPlanInput } from "../flows/quest-plan";
import { planFromOwned, type OwnedPass } from "../gamepass-plan";
import type { StoredQuestPlan } from "../quest-steps";
import type { FlowBubble, FlowScreen } from "../flows/screen";
import type { QuestScreen } from "../gamepass-quest";

const searchMock = searchGamepassesByNick as jest.Mock;
const deadEndMock = recordBuyerDeadEnd as jest.Mock;
const noteMock = noteProbableNick as jest.Mock;

const DB = {} as never;
const STEP = { wbCode: "ABC1234", denomination: 500 };

function nickChannel(quest?: StoredQuestPlan) {
  const log: string[] = [];
  const shown: FlowScreen[] = [];
  const bubbled: QuestScreen[] = [];
  const plans: QuestPlanInput[] = [];
  const bubble: FlowBubble = {
    say: async (text) => { log.push(`say:${text}`); },
    quest: async (screen) => { bubbled.push(screen); },
  };
  const ch: NickStepChannel = {
    platform: "VK",
    via: "vk-bot",
    show: async (screen) => { shown.push(screen); },
    searching: async (html) => { log.push(`searching:${html}`); return bubble; },
    submitPass: async (_raw, passId) => { log.push(`pass:${passId}`); },
    keepSearching: () => { log.push("keep"); },
    leaveNickStep: () => { log.push("leave"); },
    quest: () => quest,
    showPlan: async (input, b) => { plans.push(input); log.push(b === bubble ? "plan:in-bubble" : "plan:new"); },
  };
  return { ch, log, shown, bubbled, plans };
}

beforeEach(() => jest.clearAllMocks());
afterEach(() => jest.restoreAllMocks());

describe("ввод ника", () => {
  test("ссылка на пасс вместо ника — в разбор пасса", async () => {
    const { ch, log } = nickChannel();
    await handleNickInput(DB, ch, "https://www.roblox.com/game-pass/1234567/Pass", STEP);
    expect(log).toEqual(["pass:1234567"]);
    expect(searchMock).not.toHaveBeenCalled();
  });

  test("голое число — это ник, а не Pass ID", async () => {
    searchMock.mockResolvedValue({ status: "user_not_found" });
    const { ch, log } = nickChannel();
    await handleNickInput(DB, ch, "123456789", STEP);
    expect(log[0]).toBe("searching:🔎 Смотрим аккаунт <b>123456789</b>…");
  });

  test("не ник — тупик в заказ и подсказка формата", async () => {
    const { ch, shown } = nickChannel();
    await handleNickInput(DB, ch, "мой ник Вася", STEP);
    expect(deadEndMock).toHaveBeenCalledWith(DB, expect.objectContaining({ wbCode: "ABC1234", via: "vk-bot", reason: "nick_format" }));
    expect(shown[0].text).toContain("Это не похоже на ник Roblox");
    expect(shown[0].rows?.flat().map((b) => b.id)).toContain("send_gp_link");
  });

  test("Roblox не ответил — «поиск недоступен», шаг поиска держим", async () => {
    searchMock.mockRejectedValue(new Error("bridge down"));
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    const { ch, log, bubbled } = nickChannel();
    await handleNickInput(DB, ch, "@Nick_1", STEP);
    expect(log).toContain("keep");
    expect(log).not.toContain("leave");
    expect(bubbled[0].text).toContain("Roblox сейчас не отвечает");
    expect(bubbled[0].rows.flat().map((b) => b.id)).toEqual(["find_gp_retry", "send_gp_link", "url"]);
    expect(bubbled[0].rows.flat().at(-1)?.url).toBe("https://robloxbank.ru/guide?source=wb&skip=1&code=ABC1234");
  });

  test("аккаунта нет — экран опечатки, заметки в заказ нет", async () => {
    searchMock.mockResolvedValue({ status: "user_not_found" });
    const { ch, log, bubbled } = nickChannel();
    await handleNickInput(DB, ch, "Nick_1", STEP);
    expect(log).toContain("leave");
    expect(bubbled).toHaveLength(1);
    expect(noteMock).not.toHaveBeenCalled();
  });

  test("аккаунт есть — заметка в заказ и план в том же пузыре, ключ — после ника", async () => {
    searchMock.mockResolvedValue({
      status: "ok",
      all: [{ gamepassId: 9, name: "P", robux: 715 }],
      account: { created: "2020-01-01", avatarUrl: null },
      games: { visibility: "public", count: 2 },
    });
    const { ch, log, plans } = nickChannel();
    await handleNickInput(DB, ch, "Nick_1", STEP);
    expect(noteMock).toHaveBeenCalledWith(expect.objectContaining({ nick: "Nick_1", wbCode: "ABC1234", passesFound: 1, gamesVisibility: "public" }));
    expect(log).toContain("plan:in-bubble");
    expect(plans[0]).toEqual(expect.objectContaining({
      wbCode: "ABC1234", denomination: 500, nick: "Nick_1", fromNick: true, gamesVisibility: "public",
      owned: [expect.objectContaining({ gamepassId: "9", price: 715 })],
      account: expect.objectContaining({ gamesCount: 2 }),
    }));
  });

  test("пасс, присланный ссылкой, остаётся в счёт, даже если поиск по нику его не видит", async () => {
    searchMock.mockResolvedValue({ status: "ok", all: [{ gamepassId: 9, name: "P", robux: 715 }], account: {}, games: null });
    const sent: OwnedPass = { gamepassId: "8", name: "Мой", price: 2143, sent: true };
    const quest: StoredQuestPlan = { wbCode: "ABC1234", denomination: 2000, nick: "Nick_1", owned: [sent], plan: planFromOwned(2000, [sent]) };
    const { ch, plans } = nickChannel(quest);
    await handleNickInput(DB, ch, "Nick_1", { wbCode: "ABC1234", denomination: 2000 });
    expect(plans[0].owned.map((pass) => pass.gamepassId)).toEqual(["8", "9"]);
    expect(planFromOwned(2000, plans[0].owned)).toMatchObject({ kind: "ready", parts: [{ amount: 1500 }, { amount: 500 }] });
  });
});

describe("сверка шага с базой", () => {
  function sweepDb(order: { status: string; wbCode: string } | null | Error, codeExists = false) {
    return {
      wbOrder: { findFirst: async () => { if (order instanceof Error) throw order; return order; } },
      wbCode: { findFirst: async () => (codeExists ? { id: "c1" } : null) },
    } as never;
  }
  function sweepChannel(changeAllowed = false) {
    const log: string[] = [];
    const shown: FlowScreen[] = [];
    const ch: StepSweepChannel = {
      platform: "TG",
      changeAllowed: () => changeAllowed,
      clearSteps: () => { log.push("clear"); },
      show: async (screen) => { shown.push(screen); },
    };
    return { ch, log, shown };
  }

  test.each([
    ["база недоступна", new Error("db down")],
    ["заказа нет", null],
    ["ждёт пасс", { status: "AWAITING_GAMEPASS", wbCode: "ABC1234" }],
    ["отказ — чинит пасс", { status: "REJECTED", wbCode: "ABC1234" }],
  ])("%s — разбираем ввод как обычно", async (_name, order) => {
    const { ch, log } = sweepChannel();
    expect(await sweepStaleStep(sweepDb(order as never), ch, "ABC1234", "Nick")).toBe("valid");
    expect(log).toHaveLength(0);
  });

  test("человек сам нажал «Изменить заказ» — заказ в очереди менять можно", async () => {
    const { ch } = sweepChannel(true);
    expect(await sweepStaleStep(sweepDb({ status: "PENDING", wbCode: "ABC1234" }), ch, "ABC1234", "Nick")).toBe("valid");
  });

  test("заказ в очереди — шаги сняты, «ничего присылать не нужно»", async () => {
    const { ch, log, shown } = sweepChannel();
    expect(await sweepStaleStep(sweepDb({ status: "PENDING", wbCode: "ABC1234" }), ch, "ABC1234", "Nick")).toBe("replied");
    expect(log).toEqual(["clear"]);
    expect(shown[0].text).toContain("<code>ABC1234</code> всё уже принято");
    expect(shown[0].rows?.[0][0].id).toBe("refresh_status");
  });

  test("выкуплен — предложить прямой заказ", async () => {
    const { ch, shown } = sweepChannel();
    await sweepStaleStep(sweepDb({ status: "COMPLETED", wbCode: "ABC1234" }), ch, "ABC1234", "Nick");
    expect(shown[0].text).toContain("уже выполнен");
    expect(shown[0].rows?.map((r) => r[0].id)).toEqual(["start_direct", "refresh_status"]);
  });

  test("прислали действующий код WB — шаги сняты, код активируется штатно", async () => {
    const { ch, log, shown } = sweepChannel();
    expect(await sweepStaleStep(sweepDb({ status: "COMPLETED", wbCode: "ABC1234" }, true), ch, "ABC1234", "XYZ9876")).toBe("cleared");
    expect(log).toEqual(["clear"]);
    expect(shown).toHaveLength(0);
  });
});

describe("рабочий заказ", () => {
  const orders = [{ wbCode: "NEW0001" }, { wbCode: "OLD0002" }];
  function reader(rows: Array<{ wbCode: string }>) {
    const calls: unknown[] = [];
    return { db: { wbOrder: { findMany: async (args: unknown) => { calls.push(args); return rows; } } }, calls };
  }

  test("закреплённый в шаге код важнее свежести", async () => {
    const { db } = reader(orders);
    expect(await resolveWorkingOrder(db, "u1", "OLD0002")).toEqual({ order: orders[1] });
  });

  test("один кандидат — он; несколько без закрепа — выбор; ни одного — null", async () => {
    expect(await resolveWorkingOrder(reader([orders[0]]).db, "u1", null)).toEqual({ order: orders[0] });
    expect(await resolveWorkingOrder(reader(orders).db, "u1", undefined)).toEqual({ choose: orders });
    expect(await resolveWorkingOrder(reader([]).db, "u1", "OLD0002")).toBeNull();
  });

  test("только заказы WB — без прямых", async () => {
    const { db, calls } = reader(orders);
    await resolveWorkingOrder(db, "u1", null, { wbOnly: true });
    expect(calls[0]).toEqual(expect.objectContaining({ where: expect.objectContaining({ userId: "u1", isDirectOrder: false }) }));
    await resolveWorkingOrder(db, "u1", null);
    expect((calls[1] as { where: Record<string, unknown> }).where).not.toHaveProperty("isDirectOrder");
  });
});

test("этап очереди движется по времени и не обещает лишнего", () => {
  const at = Date.parse("2026-12-15T10:00:00Z");
  const label = (mins: number) => pendingStage(new Date(at - mins * 60_000), at).label;
  expect(label(1)).toBe("🆕 Заказ создан");
  expect(label(5)).toBe("🔍 Проверяем геймпасс");
  expect(label(20)).toBe("📋 Поставлен в очередь");
  expect(label(60)).toBe("💼 Готовим к выкупу");
  expect(label(200)).toBe("⏳ В очереди на выкуп");
  // Срок ожидания клиенту не называем.
  for (const mins of [1, 5, 20, 60, 200, 600]) expect(pendingStage(new Date(at - mins * 60_000), at).note).not.toMatch(/\d|сут(?:ок|ки)|(?<![а-яё])(?:час|дн(?:я|ей))/);
  expect(pendingStage(new Date(at - 600 * 60_000), at).note).toContain("заказ никуда не пропадёт");
});
