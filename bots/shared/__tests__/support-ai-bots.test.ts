/** ИИ в ботах TG и ВК: кому отвечает, когда молчит и когда зовёт человека. */
jest.mock("../db", () => ({ db: {} }));
jest.mock("../support-ai", () => ({ ...jest.requireActual("../support-ai"), supportChannelMode: jest.fn() }));
jest.mock("../support-ai-context", () => ({ loadSupportCustomer: jest.fn(async () => ({
  context: "Заказ в очереди", codeOrders: [], ownedCodes: ["ABC1234"], orders: [{ wbCode: "ABC1234", amount: 500, status: "PENDING" }],
})) }));
jest.mock("../support-ai-decide", () => ({ askWorker: jest.fn() }));
jest.mock("../support-ai-log", () => ({ aiLogCard: jest.fn(async () => undefined), aiLogRecord: jest.fn(async () => undefined), recallTurns: jest.fn(async () => []) }));
jest.mock("../support-metric", () => ({ SUPPORT_METRIC_EVENT: {}, recordSupportMetric: jest.fn(async () => undefined) }));
jest.mock("../handoff", () => ({ aiAnsweredHandoff: jest.fn(async () => undefined) }));

import { aiAnsweredHandoff, type HandoffWhy } from "../handoff";
import { AI_DEBOUNCE_MS, supportChannelMode } from "../support-ai";
import { BotAi, intakeForAi, type BotAiDeps } from "../support-ai-bots";
import { askWorker } from "../support-ai-decide";
import { aiLogCard, aiLogRecord, recallTurns } from "../support-ai-log";

const ask = jest.mocked(askWorker);
const mode = jest.mocked(supportChannelMode);
const record = jest.mocked(aiLogRecord);
const decision = (over: object = {}) => ({ action: "reply", category: "order_status", reply: "Заказ в очереди.", summary: "", draft: "", ...over }) as never;
const newBot = () => new BotAi({ channel: "vk_bot", prefix: "vk", via: "vk-bot", title: "ВК", findUser: async () => ({ id: "u1", name: "Анна" }) });
const newDeps = () => ({ name: async () => "Анна", who: () => "Анна", step: "шаг ключа", reply: jest.fn(async () => undefined), escalate: jest.fn<Promise<void>, [string, HandoffWhy]>(async () => undefined) }) satisfies BotAiDeps;
const pause = () => jest.advanceTimersByTimeAsync(AI_DEBOUNCE_MS);

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mode.mockResolvedValue("on");
  ask.mockResolvedValue(decision());
  jest.mocked(recallTurns).mockResolvedValue([]);
  jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => jest.useRealTimers());

it("серия сообщений — один ответ, скриншот из середины серии не теряется", async () => {
  const [bot, deps] = [newBot(), newDeps()];
  const image = { data: "x", mediaType: "image/png" as const };
  expect(await bot.take("5", "у меня проблема с пассом", deps)).toBe(true);
  expect(await bot.take("5", "вот что вижу на экране", deps, image)).toBe(true);
  expect(await bot.take("5", "что мне делать?", deps)).toBe(true);
  await pause();
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask.mock.calls[0][0]).toMatchObject({ channel: "vk_bot", image, writableCodes: ["ABC1234"], text: "у меня проблема с пассом\nвот что вижу на экране\nчто мне делать?" });
  expect(ask.mock.calls[0][0].notes!.join()).toContain("шаг ключа");
  expect(deps.reply.mock.calls).toEqual([["Заказ в очереди."]]);
  expect(record.mock.calls[0][1]).toMatchObject({ channel: "vk_bot", peerKey: "vk:5", action: "reply", orderCode: "ABC1234" });
  // Ждал человека, а ИИ ответил — больше не ждёт.
  expect(jest.mocked(aiAnsweredHandoff).mock.calls[0].slice(1)).toEqual(["vk_bot", "5", "Заказ в очереди."]);
});

it("ввод для автомата бота и короткие слова — не ИИ; ответ на вопрос самого ИИ — ему", async () => {
  const [bot, deps] = [newBot(), newDeps()];
  expect(await bot.take("5", "ABC1234", deps)).toBe(false);
  expect(await bot.take("5", "kid2012", deps)).toBe(false);
  ask.mockResolvedValue(decision({ reply: "Какой у вас ник в Roblox?" }));
  await bot.take("5", "пасс не принимают, что делать?", deps);
  await pause();
  expect(await bot.take("5", "kid2012", deps)).toBe(true);
});

it("после перезапуска разговор продолжается из журнала", async () => {
  jest.mocked(recallTurns).mockResolvedValue([{ role: "user", text: "помогите", at: Date.now() }, { role: "assistant", text: "Какой у вас ник?", at: Date.now() }]);
  const [bot, deps] = [newBot(), newDeps()];
  expect(await bot.take("5", "kid2012", deps)).toBe(true);
  await pause();
  expect(ask.mock.calls[0][0].turns.map((t) => t.text)).toEqual(["помогите", "Какой у вас ник?", "kid2012"]);
});

describe("нужен человек", () => {
  it("решила модель — обращение с сутью и черновиком, а запись — со словами клиента", async () => {
    const [bot, deps] = [newBot(), newDeps()];
    ask.mockResolvedValue(decision({ action: "escalate", reply: "", summary: "спор о нике", draft: "Проверим" }));
    await bot.take("5", "робуксы ушли не туда", deps);
    await pause();
    expect(deps.reply).not.toHaveBeenCalled();
    expect(deps.escalate.mock.calls).toEqual([[
      "робуксы ушли не туда\n🤖 спор о нике\n🤖 Ответ воркера: Проверим",
      { question: "робуксы ушли не туда", topic: "статус заказа", humanOnly: false, draft: "Проверим" },
    ]]);
    expect(aiAnsweredHandoff).not.toHaveBeenCalled();
  });
  it("возврат и прямая покупка — решает только человек", async () => {
    const [bot, deps] = [newBot(), newDeps()];
    ask.mockResolvedValue(decision({ action: "escalate", category: "refund", reply: "" }));
    await bot.take("5", "верните мне деньги", deps);
    await pause();
    expect(deps.escalate.mock.calls[0][1]).toMatchObject({ humanOnly: true, draft: undefined });
  });
  it.each([[null], ["out_of_money" as const]])("модель не ответила (%s) — обращение и запись в журнал", async (answer) => {
    const [bot, deps] = [newBot(), newDeps()];
    ask.mockResolvedValue(answer);
    await bot.take("5", "робуксы ушли не туда", deps);
    await pause();
    expect(deps.escalate.mock.calls).toEqual([["робуксы ушли не туда", { question: "робуксы ушли не туда" }]]);
    expect(record.mock.calls[0][1]).toMatchObject({ action: "escalate" });
  });
  it("ответ не доставлен — тоже человеку", async () => {
    const [bot, deps] = [newBot(), newDeps()];
    deps.reply.mockRejectedValue(new Error("901"));
    await bot.take("5", "где мой заказ, скажите", deps);
    await pause();
    expect(deps.escalate).toHaveBeenCalledTimes(1);
  });
});

it("«спасибо большое, всё пришло» — молчим и человека не зовём", async () => {
  const [bot, deps] = [newBot(), newDeps()];
  ask.mockResolvedValue(decision({ action: "ignore", reply: "" }));
  await bot.take("5", "спасибо большое, всё пришло", deps);
  await pause();
  expect(deps.reply).not.toHaveBeenCalled();
  expect(deps.escalate).not.toHaveBeenCalled();
});

describe("режимы", () => {
  it("off — отвечает старая логика", async () => {
    mode.mockResolvedValue("off");
    expect(await newBot().take("5", "где мой заказ, скажите", newDeps())).toBe(false);
  });
  it("dry — клиенту старая логика, админам «ответил бы»; заказ не трогаем", async () => {
    mode.mockResolvedValue("dry");
    const [bot, deps] = [newBot(), newDeps()];
    expect(await bot.take("5", "где мой заказ, скажите", deps)).toBe(false);
    expect(ask.mock.calls[0][0].writableCodes).toEqual([]);
    expect(deps.reply).not.toHaveBeenCalled();
    expect(jest.mocked(aiLogCard).mock.calls[0][1]).toContain("ответил бы сам");
  });
});

it("бота останавливают — ждущим отвечаем сразу", async () => {
  const [bot, deps] = [newBot(), newDeps()];
  await bot.take("5", "где мой заказ, скажите", deps);
  await bot.flush();
  expect(deps.reply).toHaveBeenCalledTimes(1);
});

it("описание проблемы из кнопки поддержки — отвечаем сразу, без паузы", async () => {
  const [bot, deps] = [newBot(), newDeps()];
  expect(await bot.answerNow("5", "Не могу создать пасс", deps)).toBe(true);
  expect(deps.reply).toHaveBeenCalledTimes(1);
  ask.mockResolvedValue(null);
  expect(await bot.answerNow("5", "Не могу создать пасс", deps)).toBe(false);
  // Дальше идёт старый путь — обращение он создаст сам.
  expect(deps.escalate).not.toHaveBeenCalled();
});

it("кнопка поддержки: сначала ИИ, а робуксы, Pending и пустое описание — сразу человеку", () => {
  expect(intakeForAi("general", "не могу создать пасс")).toBe("не могу создать пасс");
  expect(intakeForAi("no_place", "у меня нет игры")).toMatch(/^\[нажал кнопку поддержки: .+\] у меня нет игры$/);
  expect(intakeForAi("pending_long", "жду третий день")).toBeNull();
  expect(intakeForAi("robux_overdue", "где робуксы")).toBeNull();
  expect(intakeForAi("general", "  ")).toBeNull();
});
