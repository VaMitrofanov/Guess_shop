import { keyCreateVerdict, keyOtherAccountVerdict, keyParkedVerdict, keyStoredVerdict } from "../gamepass-create-messages";
import { questKeyFailScreen, QUEST } from "../gamepass-quest";
import { apiKeyOwnerId, isOrderNick } from "../api-key-owner";

/** 11.12.2026: ключ принят при сбое Roblox, ключ с другого аккаунта — одна кнопка. */
describe("ключ отложен", () => {
  /*
   * 12.12.2026 владелец: «бот пишет, что всё готово, а на деле ничего не готово».
   * Отложенный ключ больше не звучит как «ключ принят, делать ничего не нужно».
   */
  it("сбой Roblox — честно «не отвечает», повтор кнопкой и (у заказа WB) в течение часа", () => {
    for (const code of ["network", "roblox_error", "rate_limited"]) {
      const v = keyParkedVerdict(code);
      expect(v.done).toBeUndefined();
      expect(v.retry).toBe(true);
      expect(v.saved).toBe(true);
      expect(v.title).toBe("Roblox сейчас не отвечает");
      expect(v.text).toContain("Попробуйте ещё раз");
      expect(v.text).toContain("повторим сами в течение часа");
      expect(v.text).not.toMatch(/принят|готово|ничего не нужно/i);
    }
    // Прямой заказ: воркер его не повторит — и не обещаем.
    expect(keyParkedVerdict("network", { autoRetry: false }).text).not.toContain("повторим сами");
  });

  it("нет игры — тот же вердикт, ключ помечен сохранённым, без «как только появится»", () => {
    const v = keyParkedVerdict("no_universe");
    expect(v.done).toBeUndefined();
    expect(v.placeHelp).toBe("no_universe");
    expect(v.saved).toBe(true);
    expect(v.text).not.toContain("Как только игра появится");
    // Копия, а не мутация общего вердикта.
    expect(keyCreateVerdict("no_universe").saved).toBeUndefined();
  });

  it("экран сбоя: кнопка повтора сохранённым ключом, без «✅»", () => {
    const screen = questKeyFailScreen({ verdict: keyParkedVerdict("network"), wbCode: "ABC1234", nick: "Kid_1" });
    expect(screen.rows[0][0]).toMatchObject({ id: QUEST.keyStored, label: "🔁 Попробовать ещё раз" });
    expect(screen.text).not.toContain("✅");
  });
});

describe("повтор сохранённым ключом", () => {
  it("ключ умер — «сохранённый ключ не работает, пришлите новый», без «скопировали не целиком»", () => {
    for (const code of ["bad_key", "key_disabled"]) {
      const v = keyStoredVerdict(code);
      expect(v.title).toBe("Сохранённый ключ больше не работает");
      expect(v.text).toContain("Пришлите сюда ключ, который сейчас стоит в списке API Keys");
      expect(v.text).not.toContain("не целиком");
      const screen = questKeyFailScreen({ verdict: v, wbCode: "ABC1234", nick: "Kid_1" });
      expect(screen.rows.flat().some((b) => b.id === QUEST.keyStored)).toBe(false);
    }
  });

  it("прочие ошибки — обычный вердикт, ключ сохранён", () => {
    const v = keyStoredVerdict("scope_wrong_universe");
    expect(v.placeHelp).toBe("scope_wrong_universe");
    expect(v.saved).toBe(true);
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
import { KEY_FORM_URL, keyCreateSteps } from "../key-steps";
import { KEY_SCOPES } from "../key-scopes";
import { classifySentInput } from "../buyer-step";

/** 12.12.2026: права ключа — ровно две строки у всех, без инвентаря. */
describe("права ключа — две строки", () => {
  it("вторая строка всегда universe", () => {
    for (const v of ["ok", "hidden", "none", "error", undefined] as const) expect(keyExtraScope(v)).toBe("universe");
  });

  const targets = [{ price: 1429, amount: 1000 }] as never;
  it("бот: при любой проверке ника — game-pass:write и universe:write, без inventory и read", () => {
    for (const gamesVisibility of ["ok", "hidden", "none", "error"] as const) {
      const t = questKeyScreen({ targets, wbCode: "ABC1234", gamesVisibility }).text;
      expect(t).toContain("game-pass:write");
      expect(t).toContain("universe:write");
      expect(t).toContain("Права уже стоят");
      expect(t).not.toContain("inventory");
      expect(t).not.toContain("game-pass:read");
    }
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

/** 25.12.2026, живая форма Creator Hub: поиск в рамке прав знает только read и write. */
test("шаги ключа не советуют искать право целиком", () => {
  for (const platform of ["mobile", "pc"] as const) {
    const steps = keyCreateSteps("вы", platform).join("\n");
    expect(steps).toContain("напишите `write`");
    expect(steps).not.toMatch(/напишите `[a-z-]+:write`/);
  }
});

/** Формат — из документации Roblox (`cloud/auth/api-keys`), проверен в живой форме 25.12.2026. */
test("ссылка на форму ключа: ровно наши права, на все игры, без сырой звёздочки", () => {
  const url = new URL(KEY_FORM_URL);
  expect(url.origin + url.pathname).toBe("https://create.roblox.com/dashboard/credentials");
  expect(url.searchParams.getAll("prefill")).toEqual(["1"]);
  expect(url.searchParams.getAll("scope")).toEqual(KEY_SCOPES.map(({ scope }) => scope.replace(":", ":*:")));
  // `*` в тексте съела бы разметка чатов.
  expect(KEY_FORM_URL).not.toContain("*");
});

test("руками: перед сохранением человек сверяет две плашки", () => {
  expect(keyCreateSteps("вы")[4]).toMatch(/две плашки.*\*\*Create\*\* \(или Save & Generate Key\)/);
});
