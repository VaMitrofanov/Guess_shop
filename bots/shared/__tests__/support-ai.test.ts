jest.mock("../db", () => ({ db: {} }));

import { asPaAiDecision, guardDecision, plain, type PaAiDecision } from "../pa-ai-support";
import { SUPPORT_WORKFLOW } from "../support-workflow";
import { PENDING_TIMING } from "../robux-wait";
import { supportToolScope, isConversationalText, parseSupportAiRequest, TurnMemory } from "../support-ai";
import { buyerTailText, chatsAwaitingReply, humanRepliedRecently, isAutoSellerText, wbChatTextForAi } from "../wb-chat-ai";

const reply = (text: string): PaAiDecision => ({ action: "reply", category: "how_to", reply: text, summary: "", draft: "" });

describe("разговорный текст — для ИИ, ввод флоу — нет", () => {
  it.each([
    "как создать геймпасс?",
    "у меня не получается создать пасс помогите",
    "где мой заказ?", "не получается", "не пришли", "помогите",
  ])("берём: %s", (t) => expect(isConversationalText(t)).toBe(true));

  it.each([
    "Kabsjdvdnd",
    "ABC1234",
    "1000",
    "https://www.roblox.com/game-pass/123456789",
    "mail@example.com",
    "Начать",
    "спасибо",
  ])("не берём: %s", (t) => expect(isConversationalText(t)).toBe(false));
});

describe("мост ИИ: вход и выход проверяются", () => {
  it("чужой канал и мусор — отказ", () => {
    expect(parseSupportAiRequest({ channel: "email", context: "x", turns: [] })).toBeNull();
    expect(parseSupportAiRequest(null)).toBeNull();
  });
  it("все четыре канала принимаются, включая бот TG", () => {
    for (const channel of ["tg_pa", "tg_bot", "vk_bot", "wb_chat"]) {
      expect(parseSupportAiRequest({ channel, context: "c", turns: [] })?.channel).toBe(channel);
    }
  });
  it("реплики обрезаются и фильтруются", () => {
    const r = parseSupportAiRequest({
      channel: "vk_bot", context: "ctx",
      turns: [{ role: "system", text: "x" }, ...Array.from({ length: 20 }, (_, i) => ({ role: "user", text: `m${i}` }))],
    })!;
    expect(r.turns).toHaveLength(12);
    expect(r.turns.every((t) => t.role === "user")).toBe(true);
  });
  it("решение из сети без zod", () => {
    expect(asPaAiDecision({ action: "reply", category: "how_to", reply: "a", summary: "", draft: "" })).not.toBeNull();
    expect(asPaAiDecision({ action: "refund_now", category: "how_to", reply: "a", summary: "", draft: "" })).toBeNull();
    expect(asPaAiDecision({ action: "reply", category: "nope", reply: "a", summary: "", draft: "" })).toBeNull();
  });
});

describe("чат WB: другие площадки — только через человека", () => {
  it.each([
    "Напишите нам в Telegram @RobloxBank_PA",
    "Удобнее во ВКонтакте",
    "можно в вк",
    "на нашем сайте есть инструкция",
  ])("%s → escalate", (t) => {
    const d = guardDecision(reply(t), "как быть?", "wb_chat");
    expect(d.action).toBe("escalate");
    // Черновик проходит ту же «живость» (заглавная буква в начале).
    expect(d.draft.toLowerCase()).toBe(t.toLowerCase());
  });
  it("Roblox-ссылка в чате WB допустима", () => {
    expect(guardDecision(reply("Откройте https://create.roblox.com/dashboard/creations"), "где?", "wb_chat").action).toBe("reply");
  });
  it("в ВК то же правило не действует", () => {
    expect(guardDecision(reply("можно и в вк спросить"), "где?", "vk_bot").action).toBe("reply");
  });
});

describe("чат WB: какие чаты ждут ответа", () => {
  const now = Date.parse("2026-11-13T12:00:00Z");
  const ev = (chatId: string, sender: string, minAgo: number, extra: Record<string, unknown> = {}) => ({
    id: `${chatId}${minAgo}`, wbEventId: `${chatId}-${minAgo}`, chatId, sender, textRedacted: "как создать пасс?",
    containsDeliveryCode: false, sentAt: new Date(now - minAgo * 60_000), marketplaceOrderId: "o1", ...extra,
  });
  it("последнее слово покупателя, старше 90 с — ждёт", () => {
    expect(chatsAwaitingReply([ev("a", "client", 5), ev("a", "seller", 10)], now).map((e) => e.chatId)).toEqual(["a"]);
  });
  it("ответили после — не ждёт; свежее 90 с — рано; код доставки — автоматике", () => {
    expect(chatsAwaitingReply([ev("a", "client", 10), ev("a", "seller", 5)], now)).toEqual([]);
    expect(chatsAwaitingReply([ev("b", "client", 1)], now)).toEqual([]);
    expect(chatsAwaitingReply([ev("c", "client", 5, { containsDeliveryCode: true })], now)).toEqual([]);
  });
  it("код и пасс в тексте — не для ИИ", () => {
    expect(wbChatTextForAi("595 081")).toBe(false);
    expect(wbChatTextForAi("вот https://www.roblox.com/game-pass/1234567890/x")).toBe(false);
    expect(wbChatTextForAi("а сколько ждать?")).toBe(true);
  });
});

describe("память реплик", () => {
  it("держит последние N", () => {
    const m = new TurnMemory(3);
    for (let i = 0; i < 5; i++) m.push("u", "user", `t${i}`);
    expect(m.get("u").map((t) => t.text)).toEqual(["t2", "t3", "t4"]);
  });
});

describe("buyerTailText — карточка показывает всю очередь покупателя", () => {
  it("склеивает реплики после нашего ответа (VWU5YU8)", () => {
    expect(buyerTailText([
      { role: "user", text: "Помогите" },
      { role: "assistant", text: "На каком шаге?" },
      { role: "user", text: "Что за создание геймпасса?" },
      { role: "user", text: "Я делаю дочке, она тоже не знает" },
      { role: "user", text: "Сейчас сделаем скрин" },
    ])).toBe("Что за создание геймпасса?\nЯ делаю дочке, она тоже не знает\nСейчас сделаем скрин");
  });
  it("пусто, если последнее слово наше", () => {
    expect(buyerTailText([{ role: "user", text: "a" }, { role: "assistant", text: "b" }])).toBe("");
  });
});

describe("plain — markdown-ссылки не доходят до покупателя", () => {
  it("снимает обрывок «](/)» в конце (GVD9W9H)", () => {
    expect(plain("доведём заказ до конца.](/)")).toBe("доведём заказ до конца.");
  });
  it("ссылка → текст и адрес", () => {
    expect(plain("Откройте [инструкцию](https://robloxbank.ru/guide)")).toBe("Откройте инструкцию https://robloxbank.ru/guide");
    expect(plain("см. [тут](/)")).toBe("см. тут");
  });
  it("обычные скобки не трогает", () => {
    expect(plain("код (5–7 цифр) [важно]")).toBe("код (5–7 цифр) [важно]");
  });
});

describe("humanRepliedRecently — человек ведёт чат, воркер только предлагает", () => {
  const now = Date.parse("2026-11-27T09:00:00Z");
  const at = (m: number) => new Date(now - m * 60_000);
  const bot = ["Понимаю. С телефона плейс не создать, поэтому есть два варианта"];
  it("ответ руками в кабинете WB (VWU5YU8 08:41)", () => {
    expect(humanRepliedRecently([{ text: "без пароля не получится зайти. Потом нужно будет создать геймпасс", sentAt: at(19), local: false }], bot, [], now)).toBe(true);
  });
  it("ответ из TG", () => { expect(humanRepliedRecently([], bot, [at(30)], now)).toBe(true); });
  it("свои тексты воркера, заглушка и синк — не человек", () => {
    expect(humanRepliedRecently([
      { text: "Понимаю. С телефона плейс не создать, поэтому есть два варианта: менеджер…", sentAt: at(5), local: false },
      { text: "Передали ваш вопрос коллеге — ответим здесь же, в этом чате.", sentAt: at(5), local: false },
      { text: "Спасибо, код доставки получен! Заказ подтверждён", sentAt: at(5), local: false },
    ], bot, [], now)).toBe(false);
  });
  it("старше 12 ч — воркер снова отвечает сам", () => {
    expect(humanRepliedRecently([{ text: "ручной ответ", sentAt: at(13 * 60), local: false }], bot, [at(13 * 60)], now)).toBe(false);
  });
  it("isAutoSellerText", () => { expect(isAutoSellerText("Ваш заказ выполнен: 500 R$")).toBe(true); expect(isAutoSellerText("без пароля не зайти")).toBe(false); });
});

import { replyHint } from "../wb-chat-ai";
describe("replyHint (27.11.2026, TM6MZJ3)", () => {
  const asked = { role: "assistant" as const, text: "[менеджер] Смену ника в заказе можем сделать мы. Пришлите, пожалуйста, ник Roblox" };
  it("одно слово после просьбы прислать ник — это ник", () => {
    expect(replyHint([asked, { role: "user", text: "ACMVPO" }], "TM6MZJ3")).toMatch(/НИК Roblox/);
  });
  it("код заказа — не ник", () => {
    expect(replyHint([asked, { role: "user", text: "TM6MZJ3" }], "TM6MZJ3")).toBeNull();
  });
  it("фраза — без подсказки", () => {
    expect(replyHint([asked, { role: "user", text: "а как его узнать?" }], "X")).toBeNull();
  });
  it("без просьбы — без подсказки", () => {
    expect(replyHint([{ role: "assistant", text: "Заказ выполнен" }, { role: "user", text: "ACMVPO" }], "X")).toBeNull();
  });
});

import { nickFactLine, nickFromReply } from "../wb-chat-ai";
describe("проверка ника из ответа (27.11.2026)", () => {
  const asked = { role: "assistant" as const, text: "Пришлите, пожалуйста, ник Roblox" };
  it("ник достаётся из ответа", () => {
    expect(nickFromReply([asked, { role: "user", text: "ACMVPO" }], "TM6MZJ3")).toBe("ACMVPO");
  });
  it("нет аккаунта → проверить написание", () => {
    expect(nickFactLine({ status: "user_not_found", nick: "x", expectedPrice: 1429 }, 1000)).toMatch(/НЕТ/);
  });
  it("нет пасса → создать пасс нужной цены", () => {
    const none = { status: "no_gamepasses" as const, nick: "Acmvpo", expectedPrice: 1429, userId: 1, games: { visibility: "hidden" as never, count: 0 } };
    expect(nickFactLine(none, 1000)).toMatch(/Заказу нужно: геймпасс за 1429 R\$/);
    expect(nickFactLine(none, 2000)).toMatch(/Заказу нужно: два геймпасса: за 2143 R\$ и за 715 R\$/);
  });
  it("заказ на 2000: пасс за 2858 — не «всё есть», пара — «всё есть»", () => {
    const found = (...prices: number[]) => ({
      status: "ok" as const, nick: "Acmvpo", expectedPrice: 2858, userId: 1, matches: [], nonMatches: [],
      all: prices.map((robux, i) => ({ gamepassId: i + 1, productId: i, placeId: 1, name: "p", robux, sellerName: "Acmvpo", image: "", isPriceMatch: false })),
    });
    expect(nickFactLine(found(2858), 2000)).toMatch(/нужного поиском не видно/);
    expect(nickFactLine(found(2143, 715), 2000)).toMatch(/есть всё нужное: пасс за 2143 R\$ \(id 1\) и пасс за 715 R\$ \(id 2\)/);
  });
});

it.each(["attach_gamepass", "change_nick", "mark_nag"])("ограничение записи %s", name => {
  const req = { channel: "tg_bot" as const, writableCodes: ["AAA1234"] };
  const scope = supportToolScope(req);
  expect(supportToolScope({ channel: "vk_bot" }).claim(name, { code: "AAA1234" })).toBe(false);
  expect(supportToolScope({ ...req, channel: "wb_review" }).claim(name, { code: "AAA1234" })).toBe(false);
  expect(scope.claim(name, { code: "BBB1234" })).toBe(false);
  expect(scope.claim(name, { code: "aaa1234" })).toBe(true);
  // Пометка «торопит» заказ не меняет — исправить ник в том же ответе можно.
  expect(scope.claim("change_nick", { code: "AAA1234" })).toBe(name === "mark_nag");
  expect(scope.claim("order_progress", {})).toBe(true);
  expect(scope.claim("unknown", {})).toBe(false);
  // Экзамен видит все инструменты, но записи не выполняет сам `runSupportTool`.
  expect(supportToolScope(req, true).claim(name, { code: "BBB1234" })).toBe(true);
});
it("ответу на отзыв не доступно и чтение", () => {
  expect(supportToolScope({ channel: "wb_review" }).claim("find_order", { code: "AAA1234" })).toBe(false);
});

it("воркфлоу не учит запрашивать доступ или заменять аккаунт", () => {
  expect(SUPPORT_WORKFLOW).not.toMatch(/нужен вход|пароль потом|готовый аккаунт|просить только в Telegram/i);
  expect(guardDecision(reply("Пароль не нужен, пришлите код из почты"), "помогите").action).toBe("escalate");
});
it("ориентир Pending только после выкупа", () => {
  expect(guardDecision(reply(PENDING_TIMING), "как проверить?", "tg_bot", { completedOnly: true }).reply).toBe("");
  expect(guardDecision(reply(PENDING_TIMING), "сколько ждать").action).toBe("escalate");
  expect(guardDecision(reply(PENDING_TIMING), "сколько ждать", "tg_bot", { completedOnly: true }).reply).toContain(PENDING_TIMING);
});
