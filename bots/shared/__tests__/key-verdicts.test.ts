import { keyCreateVerdict, keyOtherAccountVerdict, keyParkedVerdict, KEY_SAVED_LINE } from "../gamepass-create-messages";
import { questKeyFailScreen, QUEST } from "../gamepass-quest";
import { apiKeyOwnerId, isOrderNick } from "../api-key-owner";

/** 11.12.2026: ключ принят при сбое Roblox, ключ с другого аккаунта — одна кнопка. */
describe("ключ отложен", () => {
  it("сбой Roblox — «ключ принят», делать нечего", () => {
    for (const code of ["network", "roblox_error", "rate_limited"]) {
      const v = keyParkedVerdict(code);
      expect(v.done).toBe(true);
      expect(v.title).toBe("Ключ принят");
      expect(v.text).not.toMatch(/попробуйте/i);
    }
  });

  it("нет игры — прежний вердикт плюс строка про сохранённый ключ", () => {
    const v = keyParkedVerdict("no_universe");
    expect(v.done).toBeUndefined();
    expect(v.placeHelp).toBe("no_universe");
    expect(v.text.endsWith(KEY_SAVED_LINE)).toBe(true);
    // Копия, а не мутация общего вердикта.
    expect(keyCreateVerdict("no_universe").text).not.toContain(KEY_SAVED_LINE);
  });

  it("экран «ключ принят» — без кнопок", () => {
    const screen = questKeyFailScreen({ verdict: keyParkedVerdict("network"), wbCode: "ABC1234", nick: "Kid_1" });
    expect(screen.rows).toEqual([]);
    expect(screen.text).toContain("✅");
  });
});

describe("ключ с другого аккаунта", () => {
  it("вердикт называет владельца и ник заказа", () => {
    const v = keyOtherAccountVerdict("Main_Acc", "Kid_1");
    expect(v.switchTo).toBe("Main_Acc");
    expect(v.text).toContain("Main_Acc");
    expect(v.text).toContain("Kid_1");
  });

  it("первая кнопка — «Да, робуксы на владельца»", () => {
    const screen = questKeyFailScreen({ verdict: keyOtherAccountVerdict("Main_Acc", "Kid_1"), wbCode: "ABC1234", nick: "Kid_1" });
    expect(screen.rows[0][0]).toMatchObject({ id: QUEST.keyOwner, label: "✅ Да, робуксы на Main_Acc" });
  });

  it("владелец из строки ключа: JWT внутри base64", () => {
    const payload = Buffer.from(JSON.stringify({ ownerId: "3828548511" })).toString("base64url");
    const jwt = `eyJhbGciOiJSUzI1NiJ9.${payload}.sig`;
    const key = "x".repeat(48) + Buffer.from(jwt).toString("base64");
    expect(apiKeyOwnerId(key)).toBe("3828548511");
    expect(apiKeyOwnerId("short-key")).toBeNull();
  });

  it("ник заказа — только валидный", () => {
    expect(isOrderNick("Main_Acc")).toBe(true);
    expect(isOrderNick("a b")).toBe(false);
    expect(isOrderNick(null)).toBe(false);
  });
});

import { keyExtraScope } from "../key-scopes";
import { questKeyScreen } from "../gamepass-quest";
import { classifySentInput } from "../buyer-step";

/** 11.12.2026: права ключа — по проверке ника, ровно то, что нужно. */
describe("права ключа по проверке ника", () => {
  it("видна игра — только game-passes; скрыта — инвентарь; нет — universe:write", () => {
    expect(keyExtraScope("ok")).toBe("none");
    expect(keyExtraScope("hidden")).toBe("inventory");
    expect(keyExtraScope("none")).toBe("universe");
    expect(keyExtraScope("error")).toBe("inventory");
    expect(keyExtraScope(undefined)).toBe("inventory");
  });

  const targets = [{ price: 1429, amount: 1000 }] as never;
  it("бот: игра видна — второго блока нет", () => {
    const t = questKeyScreen({ targets, wbCode: "ABC1234", gamesVisibility: "ok" }).text;
    expect(t).not.toContain("user.inventory-item");
    expect(t).not.toContain("universe:write");
    expect(t).toContain("6. <b>Save");
  });
  it("бот: игры нет — universe:write", () => {
    const t = questKeyScreen({ targets, wbCode: "ABC1234", gamesVisibility: "none" }).text;
    expect(t).toContain("universe:write");
    expect(t).not.toContain("user.inventory-item");
  });
  it("бот: игра скрыта — инвентарь", () => {
    const t = questKeyScreen({ targets, wbCode: "ABC1234", gamesVisibility: "hidden" }).text;
    expect(t).toContain("user.inventory-item:read");
    expect(t).toContain("7. <b>Save");
  });
});

describe("тупик: вид присланного, не текст", () => {
  it("классифицирует", () => {
    expect(classifySentInput("https://www.roblox.com/games/1")).toBe("roblox_url");
    expect(classifySentInput("ABC1234")).toBe("wb_code");
    expect(classifySentInput("Kid_Nick")).toBe("nick");
    expect(classifySentInput("123456")).toBe("number");
    expect(classifySentInput("а где робуксы")).toBe("text_ru");
    expect(classifySentInput("x".repeat(120))).toBe("api_key");
    expect(classifySentInput("  ")).toBe("empty");
  });
});
