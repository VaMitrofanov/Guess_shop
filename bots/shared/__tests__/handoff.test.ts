/** Запись «клиент ждёт человека»: завели, дописали, закрыли. */
const mockEdit = jest.fn<Promise<boolean>, unknown[]>(async () => true);
const mockNote = jest.fn<Promise<boolean>, unknown[]>(async () => true);
jest.mock("../notify", () => ({ ...jest.requireActual("../notify"), tgEdit: (...a: unknown[]) => mockEdit(...a) }));
jest.mock("../buyer-conversation-notice", () => ({ noteAdminReply: (...a: unknown[]) => mockNote(...a) }));

import {
  HANDOFF_CB, HUMAN_SILENT_MS, aiAnsweredHandoff, amendHandoff, closeHandoff, handoffButtons, loadHandoff, loadHandoffs, openHandoff, type HandoffDb,
} from "../handoff";
import { cursorTable } from "../testing/cursor-table";
import { fakeKey } from "../testing/fake-key";

const T0 = Date.parse("2026-12-27T12:00:00Z");
const MIN = 60_000;
const setup = () => {
  const { db, table } = cursorTable();
  return { db: db as unknown as HandoffDb, table };
};
const said = (question: string, over: object = {}) => ({ question, who: "Анна", topic: "проблема с пассом", ...over });

beforeEach(() => jest.clearAllMocks());

it("клиент дописывает: срок идёт с первого вопроса, старый черновик снят", async () => {
  const { db } = setup();
  const first = await openHandoff(db, "vk_bot", "5", said("не вижу пасс", { draft: "Пришлите ссылку", code: "ABC1234", amount: 500 }), T0);
  expect(first).toMatchObject({ at: T0, nextAt: T0 + HUMAN_SILENT_MS, draft: "Пришлите ссылку", humanOnly: false });

  await openHandoff(db, "vk_bot", "5", said("вот ссылка"), T0 + 5 * MIN);
  const h = await loadHandoff(db, "vk_bot", "5");
  expect(h).toMatchObject({ at: T0, saidAt: T0 + 5 * MIN, nextAt: T0 + HUMAN_SILENT_MS, question: "не вижу пасс\nвот ссылка", code: "ABC1234" });
  expect(h?.draft).toBeUndefined();

  await openHandoff(db, "vk_bot", "5", said("вот ссылка"), T0 + 6 * MIN);
  expect((await loadHandoff(db, "vk_bot", "5"))?.question).toBe("не вижу пасс\nвот ссылка");
});

it("каналы и клиенты не путаются", async () => {
  const { db } = setup();
  await openHandoff(db, "tg_bot", "5", said("а"), T0);
  await openHandoff(db, "tg_pa", "5", said("б"), T0);
  await openHandoff(db, "tg_bot", "55", said("в"), T0);
  expect((await loadHandoffs(db, "tg_bot")).map((r) => [r.peer, r.h.question])).toEqual([["5", "а"], ["55", "в"]]);
});

it("решать должен человек — следующее сообщение клиента этого не отменяет", async () => {
  const { db } = setup();
  await openHandoff(db, "tg_bot", "5", said("верните деньги", { humanOnly: true }), T0);
  await openHandoff(db, "tg_bot", "5", said("ау"), T0 + MIN);
  expect(await loadHandoff(db, "tg_bot", "5")).toMatchObject({ humanOnly: true });
});

it("ключ и пароль в запись не попадают", async () => {
  const { db, table } = setup();
  const key = fakeKey();
  await openHandoff(db, "tg_bot", "5", said(`вот ключ ${key} пароль: qwerty12`), T0);
  const stored = JSON.stringify([...table.values()]);
  expect(stored).not.toContain(key.slice(60, 120));
  expect(stored).not.toContain("qwerty12");
});

describe("закрываем", () => {
  it("ответил человек — запись удалена, напоминание и карточка обращения отмечены", async () => {
    const { db, table } = setup();
    await openHandoff(db, "vk_bot", "5", said("где заказ", { code: "ABC1234" }), T0);
    await amendHandoff(db, "vk_bot", "5", { cards: [{ c: "-100", m: 7 }] });
    expect(await closeHandoff(db, "vk_bot", "5", { by: "@ivan", text: "в очереди" })).toBe(true);
    expect(table.size).toBe(0);
    expect(mockEdit).toHaveBeenCalledWith("-100", 7, expect.stringMatching(/ответ дан · @ivan[\s\S]*ABC1234/), expect.objectContaining({ reply_markup: { inline_keyboard: [] } }));
    expect(mockNote).toHaveBeenCalledWith("sup:VK:5", "@ivan", "в очереди");
    expect(await closeHandoff(db, "vk_bot", "5", { by: "@ivan" })).toBe(false);
  });

  it("закрыли — поздняя правка запись не воскрешает", async () => {
    const { db, table } = setup();
    await openHandoff(db, "tg_bot", "5", said("где заказ"), T0);
    await closeHandoff(db, "tg_bot", "5", { by: "менеджер" });
    expect(await amendHandoff(db, "tg_bot", "5", { nextAt: 1 })).toBeNull();
    expect(table.size).toBe(0);
  });

  it("ответил ИИ, а клиент снова зовёт человека — второй раз ИИ не отвечает; через сутки — можно", async () => {
    const { db } = setup();
    await openHandoff(db, "tg_bot", "5", said("где заказ"), T0);
    await closeHandoff(db, "tg_bot", "5", { by: "ИИ", text: "в очереди", ai: true }, T0 + 20 * MIN);
    expect(await loadHandoff(db, "tg_bot", "5")).toBeNull();
    expect(await openHandoff(db, "tg_bot", "5", said("не помогло"), T0 + 40 * MIN)).toMatchObject({ humanOnly: true, at: T0 + 40 * MIN, question: "не помогло" });

    await openHandoff(db, "tg_bot", "6", said("где заказ"), T0);
    await closeHandoff(db, "tg_bot", "6", { by: "ИИ", ai: true }, T0);
    expect(await openHandoff(db, "tg_bot", "6", said("новый вопрос"), T0 + 25 * 60 * MIN)).toMatchObject({ humanOnly: false });
  });

  it("ИИ сам ответил на новое сообщение: обычный вопрос закрыт, решаемый человеком — нет", async () => {
    const { db } = setup();
    await openHandoff(db, "tg_bot", "5", said("где заказ"), T0);
    await openHandoff(db, "tg_bot", "6", said("верните деньги", { humanOnly: true }), T0);
    await aiAnsweredHandoff(db, "tg_bot", "5", "в очереди");
    await aiAnsweredHandoff(db, "tg_bot", "6", "в очереди");
    expect((await loadHandoffs(db, "tg_bot")).map((r) => r.peer)).toEqual(["6"]);
  });
});

it("кнопки: черновик — «Отправить», решает человек — без «Сам отвечу»; Telegram берёт до 64 байт", () => {
  const all = handoffButtons("vk_bot", "1234567890", { draft: "x", draftId: "a1b2c3d4", humanOnly: false }).flat();
  expect(all.map((b) => b.text)).toEqual(["📤 Отправить", "✋ Сам отвечу", "✅ Решено"]);
  for (const b of all) {
    expect(Buffer.byteLength(b.callback_data!)).toBeLessThanOrEqual(64);
    expect(b.callback_data).toMatch(HANDOFF_CB);
  }
  expect(handoffButtons("tg_pa", "5", { humanOnly: true }).flat().map((b) => b.text)).toEqual(["✅ Решено"]);
});
