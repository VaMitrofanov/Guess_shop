/** Общий путь ответа ИИ: одинаковые проверки во всех каналах. */
jest.mock("../db", () => ({ db: {} }));

import { IGNORE_RETRY_HINT, KEY_MISSING_TEXT } from "../pa-ai-support";
import type { SupportAiRequest } from "../support-ai";
import { askWorker, type WorkerQuestion } from "../support-ai-decide";
import { fakeKey } from "../testing/fake-key";

const day = 86_400_000;
const answer = (over: object = {}) => ({ action: "reply", category: "order_status", reply: "Заказ в очереди.", summary: "", draft: "", tone: "calm", ...over }) as never;
const order = (over: object = {}) => ({
  wbCode: "ABC1234", amount: 500, status: "PENDING", createdAt: new Date(), completedAt: null, heldAt: null,
  robloxUsername: "kid", gamepassUrl: "x", isDirectOrder: false, ...over,
});
const question = (over: Partial<WorkerQuestion> = {}): WorkerQuestion => {
  const text = over.text ?? "что с заказом?";
  return {
    channel: "wb_chat", text, turns: [{ role: "user", text }], writableCodes: ["ABC1234"], orderCode: "ABC1234",
    customer: { context: "Заказ в очереди на выкуп.", orders: [order()] as never, ownedCodes: ["ABC1234"], codeOrders: [] }, ...over,
  };
};
/** Модель отвечает по списку; запросы запоминаем. */
function model(...answers: unknown[]) {
  const requests: SupportAiRequest[] = [];
  return { requests, decide: async (r: SupportAiRequest) => { requests.push(r); return answers[Math.min(requests.length, answers.length) - 1] as never; } };
}

it("код заказа, в чате которого говорим, — не выдумка", async () => {
  const { decide } = model(answer({ reply: "Заказ ABC1234 в очереди." }));
  expect(await askWorker(question(), { decide })).toMatchObject({ action: "reply", reply: "Заказ ABC1234 в очереди." });
  const other = model(answer({ reply: "Заказ QQQ9999 в очереди." }));
  expect(await askWorker(question(), { decide: other.decide })).toMatchObject({ action: "escalate" });
});

describe("модель промолчала", () => {
  it("на вопрос — переспрашиваем один раз и без права менять заказ", async () => {
    const m = model(answer({ action: "ignore", reply: "" }), answer());
    expect(await askWorker(question(), m)).toMatchObject({ action: "reply", reply: "Заказ в очереди." });
    expect(m.requests).toHaveLength(2);
    expect(m.requests[1].context).toContain(IGNORE_RETRY_HINT);
    expect(m.requests.map((r) => r.writableCodes)).toEqual([["ABC1234"], []]);
  });
  it("снова молчит — человеку", async () => {
    const m = model(answer({ action: "ignore", reply: "" }));
    expect(await askWorker(question(), m)).toMatchObject({ action: "escalate" });
    expect(m.requests).toHaveLength(2);
  });
  it("на «спасибо» — молчим и не переспрашиваем", async () => {
    const m = model(answer({ action: "ignore", reply: "" }));
    expect(await askWorker(question({ text: "Очень вам благодарна за помощь! Спасибо" }), m)).toMatchObject({ action: "ignore" });
    expect(m.requests).toHaveLength(1);
  });
});

describe("ответ остановила проверка", () => {
  const good = answer({ reply: "Заказ в очереди на выкуп." });
  it.each<[string, object, RegExp]>([
    ["просит пароль", { reply: "Пришлите пароль от аккаунта." }, /про вход присылать не проси/],
    ["назвал чужой код", { reply: "Заказ QQQ9999 в очереди." }, /нет в данных: QQQ9999/],
    ["обещает вернуть деньги", { reply: "Вернём деньги сегодня." }, /обещание вернуть деньги/],
    ["зовёт из чата WB в Telegram", { reply: "Напишите нам в Telegram." }, /другие площадки/],
    ["осталась одна служебная фраза", { reply: "Уточните статус заказа до ответа." }, /ничего не осталось/],
  ])("%s — модель переписывает сама, без права менять заказ", async (_name, bad, hint) => {
    const m = model(answer(bad), good);
    expect(await askWorker(question(), m)).toMatchObject({ action: "reply", reply: "Заказ в очереди на выкуп.", summary: expect.stringContaining("переписан") });
    expect(m.requests).toHaveLength(2);
    expect(m.requests[1].context).toMatch(hint);
    expect(m.requests[1].writableCodes).toEqual([]);
  });

  it("переписала так же плохо — человеку, и третьего раза нет", async () => {
    const m = model(answer({ reply: "Пришлите пароль от аккаунта." }));
    const d = await askWorker(question(), m);
    expect(d).toMatchObject({ action: "escalate", guarded: true, reply: "" });
    expect(d).not.toHaveProperty("retry");
    expect(m.requests).toHaveLength(2);
  });

  it.each([
    ["грозит судом", { text: "подам в суд" }],
    ["просит вернуть деньги, а платил нам", { text: "верните деньги", channel: "tg_bot" as const, customer: { context: "", orders: [order({ isDirectOrder: true })] as never, ownedCodes: [], codeOrders: [] } }],
    ["чат ведёт человек", { humanLeads: true }],
  ])("%s — не переспрашиваем, это решает человек", async (_name, over) => {
    const m = model(answer({ reply: "Пришлите пароль, вернём деньги." }), good);
    expect(await askWorker(question(over), m)).toMatchObject({ action: "escalate" });
    expect(m.requests).toHaveLength(1);
  });
});

it("сумма со скриншота попадает в данные, на которых держится ответ", async () => {
  const m = model(answer({ reply: "На снимке 1429 R$ — цена верная." }));
  const image = { data: "x", mediaType: "image/png" as const };
  const d = await askWorker(question({ image }), { ...m, readScreenshot: async () => "На скриншоте видно: 1429 R$" });
  expect(d).toMatchObject({ action: "reply" });
  expect(m.requests[0]).toMatchObject({ image });
  expect(m.requests[0].context).toContain("1429 R$");
});

it("ключ покупателя модели не показываем — только что он был", async () => {
  const key = fakeKey();
  const m = model(answer());
  await askWorker(question({ turns: [{ role: "user", text: `вот ключ ${key}` }] }), m);
  expect(m.requests[0].turns[0].text).not.toContain(key.slice(60, 120));
});

it("ключа у нас нет — «ключ получили» заменяем просьбой прислать его", async () => {
  const m = model(answer({ category: "how_to", reply: "Ключ получили, создаём геймпасс. Делать ничего не нужно." }));
  const q = question({ text: "я прислал ключ" });
  expect(await askWorker({ ...q, customer: { ...q.customer, noKey: "wanted" } }, m)).toMatchObject({ action: "reply", reply: KEY_MISSING_TEXT });
});

describe("«до 30 дней»", () => {
  const bought = (daysAgo: number) => {
    const q = question({ channel: "vk_bot", text: "сколько ещё ждать робуксы?" });
    return { ...q, customer: { ...q.customer, orders: [order({ status: "COMPLETED", completedAt: new Date(Date.now() - daysAgo * day) })] as never } };
  };
  const m = () => model(answer({ reply: "Робуксы в Pending, зачисление решает Roblox." }));
  it("добавляем сами после свежего выкупа", async () => {
    expect((await askWorker(bought(3), m()) as { reply: string }).reply).toContain("до 30 дней");
  });
  it("после тридцати дней — уже нет", async () => {
    expect((await askWorker(bought(31), m()) as { reply: string }).reply).not.toContain("30 дней");
  });
});

it("чат ведёт человек — передачу в ответ не превращаем", async () => {
  const escalate = answer({ action: "escalate", category: "gamepass_problem", reply: "", draft: "Поставьте цену 715 R$.", summary: "цена" });
  const text = "пасс не принимают";
  const orders = [order({ status: "AWAITING_GAMEPASS" })] as never;
  const q = question({ text, customer: { context: "Нужен пасс за 715 R$.", orders, ownedCodes: [], codeOrders: [] } });
  expect(await askWorker(q, model(escalate))).toMatchObject({ action: "reply", reply: "Поставьте цену 715 R$." });
  expect(await askWorker({ ...q, humanLeads: true }, model(escalate))).toMatchObject({ action: "escalate", draft: "Поставьте цену 715 R$." });
});

it("нет денег или ответа — так и говорим вызывающему", async () => {
  expect(await askWorker(question(), model("out_of_money"))).toBe("out_of_money");
  expect(await askWorker(question(), model(null))).toBeNull();
});

describe("ответ уходит человеку, а не наружу как есть", () => {
  it("служебные фразы из наших же инструкций вырезаем, остальное оставляем", async () => {
    const { decide } = model(answer({ reply: "Заказ в очереди на выкуп. Инструмент недоступен, не подтверждай успех." }));
    expect(await askWorker(question(), { decide })).toMatchObject({ action: "reply", reply: "Заказ в очереди на выкуп." });
  });

  it("кроме служебной фразы ничего нет — отвечает человек", async () => {
    const { decide } = model(answer({ reply: "Уточните статус заказа до ответа." }));
    expect(await askWorker(question(), { decide })).toMatchObject({ action: "escalate", reply: "" });
  });

  it("тот же ответ второй раз подряд не шлём", async () => {
    const same = "Заказ в очереди на выкуп, как только выкупим — сразу напишем вам здесь.";
    const turns = [{ role: "user", text: "что с заказом?" }, { role: "assistant", text: same }, { role: "user", text: "ну что там?" }] as never;
    const { decide } = model(answer({ reply: same }));
    const d = await askWorker(question({ text: "ну что там?", turns }), { decide });
    expect(d).toMatchObject({ action: "reply" });
    expect((d as { reply: string }).reply).not.toBe(same);
  });
});
