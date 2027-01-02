/* ─────────────────────────────────────────────────────────────────────────────
   Ключ Roblox из сообщения (`key-extract.ts`).

   Все ключи здесь ненастоящие: собраны по строению живых (48 знаков секрета +
   base64 от JWT с подписью RS256 на 342 знака). Случаи — из переписки декабря
   2026: слова вокруг, перенос, потерянные «==», обрывок с «…», текст с картинки.
   ───────────────────────────────────────────────────────────────────────── */

import { brokenKeyText, KEY_IN_TEXT, maskPastedKey, pastedKeyOrRaw, readPastedKey } from "../key-extract";
import { classifyBuyerInput, isBotFlowInput } from "../buyer-step";
import { fakeKey } from "../testing/fake-key";

const KEY = fakeKey();
const PADDED = ["1", "12", "123"].map((ownerId) => fakeKey({ ownerId })).find((k) => k.endsWith("=="))!;
const lines = (key: string, size: number) => key.match(new RegExp(`.{1,${size}}`, "g"))!.join("\n");

describe("целый ключ", () => {
  it("одной строкой — как есть", () => {
    expect(KEY.length).toBeGreaterThan(600);
    expect(readPastedKey(KEY)).toEqual({ kind: "key", key: KEY });
  });

  it.each([
    ["слова страницы Roblox до ключа", `Yes\nStatus\nActive Key\n${KEY}`],
    ["русские слова вокруг", `Вот мой ключ: ${KEY} спасибо!`],
    ["слово впритык через двоеточие", `Ключ:${KEY}`],
    ["кавычки и точка", `«${KEY}».`],
    ["подпись кнопки после ключа", `${KEY}\nCopy Key To Clipboard`],
    ["перенос посередине", `${KEY.slice(0, 500)}\n${KEY.slice(500)}`],
    ["много строк", lines(KEY, 51)],
    ["много строк и слово после", `${lines(KEY, 64)}\nCopy`],
    ["невидимые знаки телефона", `\u200B${KEY.slice(0, 300)}\u200B${KEY.slice(300)}\uFEFF`],
  ])("%s — достаём ровно ключ", (_label, text) => {
    expect(readPastedKey(text)).toEqual({ kind: "key", key: KEY });
  });

  it("потерянные «==» возвращаем: без них Roblox ключ не узнает", () => {
    expect(PADDED).toBeDefined();
    expect(readPastedKey(PADDED.replace(/=+$/, ""))).toEqual({ kind: "key", key: PADDED });
    expect(readPastedKey(`Key ${PADDED.replace(/=+$/, "")} Copy`)).toEqual({ kind: "key", key: PADDED });
    expect(readPastedKey(lines(PADDED.replace(/=+$/, ""), 70))).toEqual({ kind: "key", key: PADDED });
  });

  it("подпись длиннее обычной (Roblox сменит размер ключа) — не режем", () => {
    const longer = fakeKey({ sig: 683 });
    expect(readPastedKey(longer)).toEqual({ kind: "key", key: longer });
  });
});

describe("ключ, который Roblox не примет", () => {
  it("обрывок с многоточием — не целиком", () => {
    expect(readPastedKey(`${KEY.slice(0, 255)}…`)).toEqual({ kind: "cut" });
    expect(readPastedKey(`${KEY.slice(0, 120)}...`)).toEqual({ kind: "cut" });
  });

  it("не хватает хвоста — не целиком", () => {
    expect(readPastedKey(KEY.slice(0, -40))).toEqual({ kind: "cut" });
    expect(readPastedKey(`${KEY.slice(0, -40)} Copy Key`)).toEqual({ kind: "cut" });
  });

  it("текст с картинки: l стала I — распознан", () => {
    const seen = KEY.replace(/l/g, "I");
    expect(seen).not.toContain("ZXlK");
    expect(readPastedKey(lines(seen, 49))).toEqual({ kind: "ocr" });
    expect(readPastedKey(seen)).toEqual({ kind: "ocr" });
  });

  it("метка уцелела, а внутри перепутано — тоже распознан", () => {
    const seen = `${KEY.slice(0, 60)}${KEY.slice(60).replace(/[ab]/g, "0")}`;
    expect(readPastedKey(lines(seen, 49))).toEqual({ kind: "ocr" });
  });

  it("клиенту — что сделать, без кодов ошибок и разметки", () => {
    for (const kind of ["cut", "ocr"] as const) {
      const text = brokenKeyText(kind);
      expect(text).toContain("Copy Key To Clipboard");
      expect(text).toContain("одним сообщением");
      expect(text).not.toMatch(/[<>]/);
      expect(text.length).toBeLessThan(400);
    }
  });
});

describe("не ключ", () => {
  it.each([
    ["вопрос", "Где мои робуксы? Уже 8 дней"],
    ["ник", "RONJER1462"],
    ["код WB", "AB12CD3"],
    ["ссылка на пасс", "https://www.roblox.com/game-pass/1969680833/Pass"],
    ["много ссылок без схемы", Array.from({ length: 12 }, (_, i) => `www.roblox.com/game-pass/19696808${10 + i}/Some-Long-Name`).join("\n")],
    ["незнакомый формат", "aBcD1234efGH5678ijKL9012mnOP3456qrST7890uvWX_yz-0123456789abcdef"],
    ["незнакомый алгоритм подписи", fakeKey({ alg: "XX999" })],
  ])("%s — none", (_label, text) => {
    expect(readPastedKey(text)).toEqual({ kind: "none" });
  });
});

describe("бот узнаёт ключ на любом шаге", () => {
  it("со словами, кусками, обрывком и с картинки — это ключ, а не вопрос для ИИ", () => {
    for (const text of [`Status Active Key ${KEY}`, lines(KEY, 51), `${KEY.slice(0, 255)}…`, lines(KEY.replace(/l/g, "I"), 73)]) {
      expect(classifyBuyerInput(text)).toEqual({ kind: "api_key" });
      expect(isBotFlowInput(text)).toBe(true);
    }
  });

  it("обычные сообщения бот по-прежнему не принимает за ключ", () => {
    for (const text of ["Ключ не работает, что делать?", "мой ник RONJER1462", "Copy Key To Clipboard не нажимается"]) {
      expect(classifyBuyerInput(text)).toEqual({ kind: "other" });
    }
  });
});

describe("текст для Roblox и для ИИ", () => {
  it("целый ключ — чистым, остальное — как прислали", () => {
    expect(pastedKeyOrRaw(` Key: ${KEY}\n`)).toBe(KEY);
    expect(pastedKeyOrRaw("  aBc123  ")).toBe("aBc123");
  });

  it("ключ в тексте прячем, слова и ссылки оставляем", () => {
    expect(maskPastedKey(`Вот ключ ${KEY} на ник RONJER1462`)).toBe(`Вот ключ ${KEY_IN_TEXT} на ник RONJER1462`);
    expect(maskPastedKey(`${lines(KEY, 51)}\nспасибо`)).toBe(`${KEY_IN_TEXT}\nспасибо`);
    expect(maskPastedKey(`${KEY.slice(0, 255)}…`)).toBe(KEY_IN_TEXT);
    expect(maskPastedKey(`${KEY} https://www.roblox.com/game-pass/1969680833/My-Long-Pass-Name`))
      .toBe(`${KEY_IN_TEXT} https://www.roblox.com/game-pass/1969680833/My-Long-Pass-Name`);
    expect(maskPastedKey("Где мои робуксы?")).toBe("Где мои робуксы?");
  });
});
