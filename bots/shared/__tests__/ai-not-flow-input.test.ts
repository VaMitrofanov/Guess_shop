import { readFileSync } from "fs";
import { join } from "path";
import { TurnMemory } from "../support-ai";
import { isBotFlowInput } from "../buyer-step";

/**
 * EPNCB7B, 12.12.2026: бот ВК написал «Теперь отправьте свой код с карточки
 * Wildberries», клиент прислал код — его забрал ИИ (реплика бота считалась
 * вопросом ИИ), ИИ без денег передал менеджеру, заказ не создался.
 */
describe("ИИ не перехватывает ввод автомата бота", () => {
  test("реплика бота с «отправьте» — не вопрос ИИ", () => {
    const m = new TurnMemory();
    m.push("1", "assistant", "✅ Подписка подтверждена! Теперь отправьте свой код с карточки Wildberries — бот выдаст инструкцию.");
    expect(m.awaitsReply("1")).toBe(false);
  });

  test("вопрос самого ИИ ждёт ответа; повтор из message_reply признак не теряет", () => {
    const m = new TurnMemory();
    m.push("1", "assistant", "Пришлите, пожалуйста, ваш ник в Roblox?", { ai: true });
    m.push("1", "assistant", "Пришлите, пожалуйста, ваш ник в Roblox?");
    expect(m.awaitsReply("1")).toBe(true);
    const m2 = new TurnMemory();
    m2.push("2", "assistant", "Какой у вас ник?");
    m2.push("2", "assistant", "Какой у вас ник?", { ai: true });
    expect(m2.awaitsReply("2")).toBe(true);
  });

  test("ответы из журнала ИИ после рестарта — тоже ИИ", () => {
    const m = new TurnMemory();
    m.seed("1", [{ role: "user", text: "помогите", at: Date.now() }, { role: "assistant", text: "Какой у вас ник?", at: Date.now() }]);
    expect(m.awaitsReply("1")).toBe(true);
  });

  test("код WB, ссылка и ID пасса, ключ — ввод бота; ник и вопрос — нет", () => {
    expect(isBotFlowInput("EPNCB7B")).toBe(true);
    expect(isBotFlowInput(" EPNCB7B ")).toBe(true);
    expect(isBotFlowInput("https://www.roblox.com/game-pass/2121315781/x")).toBe(true);
    expect(isBotFlowInput("2121315781")).toBe(true);
    expect(isBotFlowInput("kandexo99")).toBe(false);
    expect(isBotFlowInput("как активировать код на робуксы?")).toBe(false);
  });

  /** 27.12.2026: ИИ сам попросил ник, принял «@…» за ответ себе и позвал менеджера. */
  test("ник на шаге заказа — боту, даже если о нём спрашивал ИИ", () => {
    const read = (f: string) => readFileSync(join(__dirname, f), "utf8");
    const vk = read("../../vk/handlers.ts");
    const ai = vk.slice(vk.indexOf("vkStateAllowsAi(getState(vkUserId)?.type) &&"));
    expect(ai.slice(0, 200)).toContain("!(await nickIsForBot(vkUserId, text)) &&");
    const tg = read("../../tg/handlers.ts");
    const step = tg.slice(tg.indexOf("route it straight into"));
    expect(step.indexOf("handleRobloxNickInput(")).toBeLessThan(step.indexOf("aiTakes("));
  });

  test("оба бота берут сообщение через общий вход, а он отсекает ввод бота до ИИ", () => {
    const read = (f: string) => readFileSync(join(__dirname, f), "utf8");
    const src = read("../support-ai-bots.ts");
    expect(src.slice(src.indexOf("async take(")).slice(0, 300)).toContain("if (isBotFlowInput(text)) return false;");
    expect(src).toContain('"assistant", answer, { ai: true }');
    for (const f of ["../../vk/vk-ai.ts", "../../tg/tg-ai.ts"]) expect(read(f)).toMatch(/new BotAi\(/);
  });
});
