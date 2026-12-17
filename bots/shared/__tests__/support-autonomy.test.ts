import { memoryHints, reminderHelp, reviewNeeded, splitFact } from "../support-autonomy";
import { quality, pendingScreens, candidateFor, type SupportRow } from "../support-quality";
import { exampleWorthKeeping } from "../support-ai-learn";
import { type PaAiDecision } from "../pa-ai-support";

const row: SupportRow = { channel: "wb_chat", category: "how_to", action: "escalate", orderCode: "ABC1234", peerKey: "wb:ABC1234",
  createdAt: new Date(0), question: "На планшете ошибка ключа, скрин ABC1234", answer: null, summary: "скрин" };

test("память переносит признаки без текста, кодов и ссылок", () => {
  const facts = memoryHints([{...row, question: row.question + " https://example.org SECRET"}]);
  expect(facts).toContain("планшет");
  expect(facts).toContain("трудности с ключом");
  expect(facts).not.toMatch(/ABC1234|http|SECRET/);
  expect(reminderHelp({ recent: [row], level: 1, nick: null })).toContain("game-passes");
  expect(reminderHelp({ recent: [], level: 1, nick: null })).toBeNull();
});
test("разбор без денежных и спорных операций", () => {
  const d: PaAiDecision = { action: "escalate", category: "how_to", draft: "", reply: "", summary: "" };
  expect(reviewNeeded(d, "Как сделать пасс?")).toBe(true);
  expect(reviewNeeded({ ...d, guarded: true }, "Как сделать пасс?")).toBe(false);
  expect(reviewNeeded({ ...d, category: "refund" }, "Помогите")).toBe(false);
  expect(reviewNeeded(d, "Нужен оператор")).toBe(false);
  expect(reviewNeeded(d, "Верните деньги")).toBe(false);
});
test("две части учитываются без ложного статуса зачисления", () => {
  const parts = [{ amount: 1500, purchasedAt: new Date() }, { amount: 500, purchasedAt: null }];
  expect(splitFact(parts)).toContain("1 из 2, на 1500");
  expect(splitFact(parts.map(p => ({ ...p, purchasedAt: new Date() })))).toContain("2 из 2, на 2000");
  expect(splitFact([])).toBe("");
});
test("разные заказы и пропуски не считаются повторами", () => {
  const rows = [row, row, { ...row, orderCode: "DEF4321", action: "reply" }, { ...row, action: "ignore" }];
  expect(quality(rows)).toMatchObject({ chats: 2, self: 1, duplicate: 1, repeats: 1, ignored: 1, handoffs: 2 });
  expect(pendingScreens(rows, 3600000)).toHaveLength(1);
  expect(pendingScreens([...rows, { ...row, action: "reply" }], 3600000)).toHaveLength(0);
});
test("обучение не переносит инструкции из чатов", () => {
  const example = candidateFor("Где взять ID геймпасса? Пришли SECRET")!;
  expect(exampleWorthKeeping(example.question, example.answer, "wb_chat")).toBe(true);
  expect(JSON.stringify(example)).not.toContain("SECRET");
  expect(candidateFor("Верните деньги")).toBeUndefined();
});
