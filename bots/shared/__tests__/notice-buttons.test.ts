/** Кнопки уведов: цвет = смысл (`notice-buttons.ts`). */
import { goButton, noticeMarkup, stopButton, twaButton } from "../notice-buttons";

describe("кнопки уведов", () => {
  it("«Открыть в TWA» — синяя ссылка: годится и беседе, и личке", () => {
    expect(twaButton("ZZF7T5B")).toEqual({ text: "📱 Открыть в TWA", url: "https://t.me/RobloxBankBot?startapp=ZZF7T5B", style: "primary" });
  });

  it("нет кода или он не годится в ссылку — кнопки нет", () => {
    for (const code of [null, undefined, "", "два слова", "WB<123>", "x".repeat(65)]) expect(twaButton(code)).toBeNull();
  });

  it("зелёная двигает дело, красная отказывает, остальное как было", () => {
    expect(goButton({ text: "🎁 Начислить", callback_data: "a" })).toEqual({ text: "🎁 Начислить", callback_data: "a", style: "success" });
    expect(stopButton({ text: "❌ Отклонить", callback_data: "b" })).toEqual({ text: "❌ Отклонить", callback_data: "b", style: "danger" });
  });

  it("пустые ряды пропадают, «Открыть в TWA» — последней; показать нечего — поля нет", () => {
    const row = [{ text: "📋 555", copy_text: { text: "555" } }];
    expect(noticeMarkup("ZZF7T5B", [[], row]).reply_markup?.inline_keyboard).toEqual([row, [twaButton("ZZF7T5B")]]);
    expect(noticeMarkup(null, [row])).toEqual({ reply_markup: { inline_keyboard: [row] } });
    expect(noticeMarkup(null)).toEqual({});
  });
});
