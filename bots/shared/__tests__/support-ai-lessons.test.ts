/* Учебник ИИ-поддержки: каждый образец сам проходит проверки, которые стоят на ответах воркера. */

import { SUPPORT_LESSONS } from "../support-ai-lessons";
import { examplesBlock, examplesFor, pickExamples, type OperatorExample } from "../support-ai-learn";
import { guardDecision, stripTimingPromises, type SupportChannel } from "../pa-ai-support";

const gold = (question: string, answer: string, over: Partial<OperatorExample> = {}): OperatorExample =>
  ({ channel: "tg_pa", question, answer, by: "учитель", at: "2026-12-20T00:00:00Z", gold: true, ...over });

describe("учебник", () => {
  const channels = (only?: string): SupportChannel[] => only === "wb_chat" ? ["wb_chat"] : only === "bots" ? ["tg_pa", "tg_bot", "vk_bot"] : ["wb_chat", "tg_pa", "tg_bot", "vk_bot"];

  it.each(SUPPORT_LESSONS.map((l) => [`${l.asks[0]}${l.when ? ` (${l.when})` : ""}`, l] as const))("%s — образец проходит проверки ответа", (_, lesson) => {
    expect(lesson.answer.length).toBeLessThanOrEqual(230);
    expect(stripTimingPromises(lesson.answer)).toBe(lesson.answer);
    for (const channel of channels(lesson.only)) {
      const checked = guardDecision(
        { action: "reply", category: "other", reply: lesson.answer, summary: "", draft: "" },
        "подскажите, пожалуйста", channel, { greeted: true, known: `${lesson.when ?? ""} ${lesson.asks.join(" ")}` },
      );
      expect([channel, checked.action, checked.reply]).toEqual([channel, "reply", lesson.answer]);
    }
  });

  it("на «когда придут робуксы» — по образцу на каждый этап заказа", () => {
    for (const ask of ["Здравствуйте, когда придут робуксы?", "долго ещё ждать", "до сих пор не пришли робуксы"]) {
      const when = pickExamples(examplesFor([], "tg_pa"), ask, "tg_pa").slice(0, 3).map((x) => x.when);
      expect(new Set(when)).toEqual(new Set(["заказ ждёт геймпасс, пасса нет", "пасс принят, заказ в очереди на выкуп", "заказ выкуплен"]));
    }
  });

  it("вопрос находит свой образец", () => {
    const first = (ask: string) => pickExamples(examplesFor([], "vk_bot"), ask, "vk_bot")[0]?.question;
    expect(first("ник не тот написала")).toBe("Ник не тот, я ошиблась");
    expect(first("где взять этот ключ")).toBe("Где взять ключ?");
    expect(first("я вам уже ключ отправила")).toMatch(/ключ/i);
    expect(first("Верните мне деньги")).toBe("Верните деньги");
    expect(first("не получается пасс создать")).toBe("Не получается создать геймпасс");
  });

  it("похожего нет — чужими не добиваем; наша пометка про скриншот темой не считается", () => {
    const lib = examplesFor([], "tg_pa");
    expect(pickExamples(lib, "ок", "tg_pa")).toEqual([]);
    expect(pickExamples(lib, "[прислал скриншот]", "tg_pa")).toEqual([]);
    expect(examplesBlock([])).toBe("");
  });

  it("чат WB не видит образцов для ботов, боты — образцов чата WB", () => {
    const asks = (channel: string) => examplesFor([], channel).map((x) => x.question);
    expect(asks("wb_chat")).toContain("Когда приедет курьер?");
    expect(asks("wb_chat")).not.toContain("Купил код Robux, куда его вводить?");
    expect(asks("vk_bot")).toContain("Купил код Robux, куда его вводить?");
    expect(asks("vk_bot")).not.toContain("Когда приедет курьер?");
  });

  it("в промпте видно, при каких данных ответ верен", () => {
    const block = examplesBlock(pickExamples(examplesFor([], "tg_pa"), "верните деньги", "tg_pa", 2));
    expect(block).toMatch(/При данных: заказ выкуплен\. Покупатель: «Верните деньги»/);
  });
});

describe("пары из базы", () => {
  const fromDb = (items: OperatorExample[], channel = "tg_pa") => examplesFor(items, channel).filter((x) => x.channel !== "lesson").map((x) => x.answer);

  it("модель видит только отобранные учителем", () => {
    const raw = gold("Как скопировать ссылку на пасс?", "Нажмите «⋯» рядом с пассом и выберите Copy Asset ID.");
    expect(fromDb([raw])).toEqual([raw.answer]);
    expect(fromDb([{ ...raw, gold: undefined }])).toEqual([]);
  });

  it.each([
    ["дата чужого выкупа", "Ваш геймпасс был выкуплен 11.11, осталось подождать зачисления"],
    ["месяц словом", "Робуксы отправлены 6 ноября, проверьте страницу транзакций"],
    ["чужой ник", "Добрый день, на ник cmetanka_12220 нужны робуксы, верно?"],
    ["чужой пасс", "Вот на этом геймпассе 1866758919 нужно убрать галочку"],
    ["уже выкупили", "Мы его уже выкупили, ждём подтверждения от Roblox"],
    ["реквизиты", "Переведите на Т-Банк, потом пришлите скриншот чека сюда"],
    ["задержка", "Сейчас у всех задержки, Roblox что-то меняет у себя"],
    ["реквизиты без банка", "Скинем реквизиты, а потом ждём оплату"],
    ["телефон", "Наберите нам, пожалуйста: +7 (900) 123-45-67, подскажем голосом"],
    ["срок без цифр", "Выкупим сегодня вечером, бот пришлёт вам уведомление"],
    ["подсказка причины возврата", "У вас какой-то брак? Опишите его в заявке на возврат"],
    ["закрытая игра", "Плейс должен быть публичным, иначе мы не сможем его купить"],
  ])("%s — не показываем и с отметкой «образец»", (_, answer) => {
    expect(fromDb([gold("Подскажите, что с моим заказом?", answer)])).toEqual([]);
  });

  it("в чат WB не попадает образец с другой площадкой", () => {
    const x = gold("Как посмотреть статус заказа?", "Напишите нашему боту в Telegram, он покажет этап заказа.");
    expect(fromDb([x], "vk_bot")).toEqual([x.answer]);
    expect(fromDb([x], "wb_chat")).toEqual([]);
  });
});
