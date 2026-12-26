/**
 * Бот не спорит с менеджером о ключе (12.12.2026, владелец: «покупатель пиздит
 * с ботом, и бот его убеждает, что он сделал хуёвый ключ»).
 */

import { quietKeyNotice } from "../key-notices";
import { KEY_FORM_URL } from "../key-steps";
import { MANAGER_WINDOW_MS, operatorWroteRecently, quietKeyBuyerText } from "../key-quiet";
import { OPERATOR_MARK, transcriptTurns } from "../pa-desk";
import { noticeText } from "../testing/notice";

const now = Date.UTC(2026, 11, 12, 10, 0, 0);

describe("писал ли менеджер", () => {
  it("человек писал час назад — да; три с лишним часа — нет", () => {
    const turns = [{ role: "assistant" as const, text: `${OPERATOR_MARK} Ключ норм, создаю вручную`, at: now - 3_600_000 }];
    expect(operatorWroteRecently(turns, now)).toBe(true);
    expect(operatorWroteRecently(turns, now + MANAGER_WINDOW_MS)).toBe(false);
  });

  it("ответы ИИ через бизнес-бота и закреп — не менеджер", () => {
    const turns = transcriptTurns([
      { out: true, text: "Добавьте право universe:write", viaBot: true, media: false, date: now / 1000 - 60 },
      { out: true, text: "📌 Ваш заказ: ABC1234", viaBot: false, media: false, date: now / 1000 - 120 },
      { out: false, text: "вот ключ", viaBot: false, media: false, date: now / 1000 - 30 },
    ]);
    expect(operatorWroteRecently(turns, now)).toBe(false);
  });

  it("нет истории или PA выключен — бот отвечает как обычно", () => {
    expect(operatorWroteRecently(null, now)).toBe(false);
    expect(operatorWroteRecently([], now)).toBe(false);
  });
});

describe("тексты", () => {
  it("клиенту — без слова «ошибка» и без вердикта", () => {
    for (const p of ["tg", "vk"] as const) {
      const t = quietKeyBuyerText(p);
      expect(t).toContain("менеджер");
      expect(t).not.toMatch(/ошибк|не принят|не работает/i);
    }
  });

  it("менеджеру — причина и готовый текст, HTML экранирован", () => {
    const notice = quietKeyNotice({ via: "vk-bot", wbCode: "ABC1234", nick: "a<b>", buyer: "vk.com/id1", code: "bad_key", title: "Ключ не принят", text: "x < y" });
    const t = noticeText(notice);
    expect(t).toContain("ABC1234");
    expect(t).toContain("a&lt;b&gt;");
    expect(t).toContain("<blockquote>x &lt; y</blockquote>");
    expect(t).toContain("bad_key");
    // Готовый ответ копируется кнопкой — без тегов и экранирования.
    expect(notice[1]?.rows).toEqual([[{ text: "📋 Скопировать ответ", copy_text: { text: "x < y" } }]]);
  });

  it("не хватает прав — готовый ответ со ссылкой, где они уже стоят, и целиком в кнопке", () => {
    const answerOf = (code: string, scopes?: string[]) => {
      const notice = quietKeyNotice({ via: "tg-bot", wbCode: "ABC1234", code, title: "Нет права", text: "добавьте право руками", scopes });
      const copy = notice[1]!.rows![0][0].copy_text!.text;
      // Менеджер видит ровно то, что скопирует.
      expect(noticeText(notice)).toContain(`<blockquote>${copy.replace(/&/g, "&amp;")}</blockquote>`);
      expect(copy.length).toBeLessThanOrEqual(256);
      expect(copy).toContain(KEY_FORM_URL);
      expect(copy).not.toContain("добавьте право руками");
      return copy;
    };
    for (const code of ["bad_scope", "bad_scope_write", "no_universe", "games_hidden", "scope_wrong_universe"]) answerOf(code);
    // Права известны — называем только то, чего нет.
    expect(answerOf("bad_scope", ["universe:write"])).toContain("Не хватает одного права: game-pass:write.");
    expect(answerOf("no_universe", ["game-pass:write"])).toContain("Не хватает одного права: universe:write.");
    expect(answerOf("bad_scope", [])).toContain("Не хватает двух прав: game-pass:write и universe:write.");
  });

  it("ответ длиннее 256 знаков Telegram в кнопку не берёт — остаётся цитатой", () => {
    const long = quietKeyNotice({ via: "tg-bot", title: "Причина", text: "а".repeat(257) });
    expect(long[1]?.rows).toEqual([]);
    expect(noticeText(long)).toContain("а".repeat(257));
  });
});
