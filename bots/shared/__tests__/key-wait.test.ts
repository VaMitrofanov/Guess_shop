import { keyCreateVerdict, keyParkedVerdict } from "../gamepass-create-messages";
import {
  KEY_WAIT_MAX_MISSES,
  STEP_SCREENSHOT_TEXT,
  createKeyAskStore,
  createMissCounter,
  keyAskOf,
  keyStepForAi,
  keyWaitOffersStoredRetry,
  textStepForAi,
} from "../key-wait";
import { isBotFlowInput } from "../buyer-step";
import { brokenKeyScreen, keyWaitScreen } from "../flows/key-answers";
import { KEY_RECHECK_LABEL } from "../gamepass-create-messages";
import { KEY_FORM_URL } from "../key-steps";
import { isConversationalText } from "../support-ai";

/* RPYW7XB, 13.12.2026: после «не та строка universe» клиентка делала новый
   ключ, прислала фото ошибки Roblox — и получила «Жду ссылку на вашу игру». */

describe("о чём бот ждёт на шаге ключа", () => {
  it("«не та строка universe» и «не видим игру» ждут право universe, а не ссылку", () => {
    expect(keyAskOf(keyCreateVerdict("scope_wrong_universe"))).toBe("universe");
    expect(keyAskOf(keyCreateVerdict("no_universe"))).toBe("universe");
    expect(keyAskOf(keyParkedVerdict("no_universe"))).toBe("universe");
  });

  it("нет права на пассы — ждём game-pass:write", () => {
    expect(keyAskOf(keyCreateVerdict("bad_scope"))).toBe("gamepass");
  });

  it("кривая ссылка на игру — ждём ссылку", () => {
    expect(keyAskOf(keyCreateVerdict("bad_game_link"))).toBe("game_link");
  });

  it("ключ не принят — ждём новый ключ", () => {
    expect(keyAskOf(keyCreateVerdict("bad_key"))).toBe("key");
    expect(keyAskOf({})).toBe("key");
  });
});

describe("повтор просьбы", () => {
  it("после нехватки права — новый ключ по нашей форме, без «ждём ссылку на игру»", () => {
    for (const ask of ["universe", "gamepass"] as const) {
      const screen = keyWaitScreen({ ask, saved: false });
      expect(screen.text).toContain("Ждём ключ со всеми галочками");
      expect(screen.text).not.toMatch(/ссылк|universe|game-pass/i);
      expect(screen.rows?.[0][0].url).toBe(KEY_FORM_URL);
    }
  });

  it("ссылку просит, только когда ждёт ссылку", () => {
    expect(keyWaitScreen({ ask: "game_link", saved: true }).text).toMatch(/Ждём ссылку на вашу игру/);
    for (const ask of ["universe", "gamepass", "key"] as const) {
      expect(keyWaitScreen({ ask, saved: true }).text).not.toMatch(/Ждём ссылку/);
    }
  });

  it("порченый ключ: что с ним не так, а не «это не похоже на ключ»", () => {
    expect(keyWaitScreen({ ask: "key", saved: false, broken: "cut" }).text).toContain("не целиком");
    expect(brokenKeyScreen("ocr").text).toContain("перепутались буквы");
  });

  it("«Готово — проверить» — только у сохранённого ключа, когда просили право", () => {
    const labels = (saved: boolean) => (keyWaitScreen({ ask: "universe", saved }).rows ?? []).flat().map((b) => b.label);
    expect(labels(true)).toContain(KEY_RECHECK_LABEL);
    expect(labels(false)).not.toContain(KEY_RECHECK_LABEL);
    expect(keyWaitOffersStoredRetry("universe", true)).toBe(true);
    expect(keyWaitOffersStoredRetry("gamepass", true)).toBe(true);
    expect(keyWaitOffersStoredRetry("universe", false)).toBe(false);
    expect(keyWaitOffersStoredRetry("game_link", true)).toBe(false);
    expect(keyWaitOffersStoredRetry("key", true)).toBe(false);
  });
});

describe("память просьбы", () => {
  it("помнит последнюю просьбу и забывает через сутки", () => {
    let t = 1_000;
    const store = createKeyAskStore(24 * 3_600_000, () => t);
    store.remember(42, { ...keyCreateVerdict("scope_wrong_universe"), saved: true });
    expect(store.get(42)).toMatchObject({ ask: "universe", saved: true });
    expect(store.get("42")?.title).toBeTruthy();
    t += 24 * 3_600_000 + 1;
    expect(store.get(42)).toBeNull();
  });

  it("новый отказ переписывает просьбу, удача — стирает", () => {
    const store = createKeyAskStore();
    store.remember(7, keyCreateVerdict("scope_wrong_universe"));
    store.remember(7, keyCreateVerdict("bad_game_link"));
    expect(store.get(7)?.ask).toBe("game_link");
    store.forget(7);
    expect(store.get(7)).toBeNull();
  });
});

describe("промахи подряд", () => {
  it("второй промах — пора звать человека, удача обнуляет", () => {
    const misses = createMissCounter();
    expect(misses.note(1)).toBe(1);
    expect(misses.note(1)).toBe(KEY_WAIT_MAX_MISSES);
    misses.reset(1);
    expect(misses.note(1)).toBe(1);
  });
});

describe("подсказка ИИ", () => {
  it("говорит, о чём просил бот, и про скриншот", () => {
    const line = keyStepForAi({ ask: "universe", title: "Выбрана не та строка universe" }, { screenshot: true });
    expect(line).toContain("universe:write");
    expect(line).toContain("Выбрана не та строка universe");
    expect(line).toMatch(/скриншот/);
  });

  it("без памяти — ждёт сам ключ", () => {
    expect(keyStepForAi(null)).toContain("сам ключ");
  });

  it("шаги ника и ссылки", () => {
    expect(textStepForAi("nick")).toContain("ник Roblox");
    expect(textStepForAi("pass_link", { screenshot: true })).toMatch(/скриншот/);
  });

  it("подпись скриншота доходит до ИИ: разговорная и не ввод бота", () => {
    expect(isConversationalText(STEP_SCREENSHOT_TEXT)).toBe(true);
    expect(isBotFlowInput(STEP_SCREENSHOT_TEXT)).toBe(false);
  });
});
