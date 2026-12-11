/**
 * «Нет игры» в ветке ключа → сразу инструкция по плейсу (20.10.2026).
 * Вопроса «аккаунт новый?» нет — решение владельца: только пояснение и шаги.
 */

import { readFileSync } from "fs";
import { join } from "path";

import { keyCreateVerdict, keyParkedVerdict } from "../gamepass-create-messages";
import { QUEST, questKeyFailScreen } from "../gamepass-quest";
import {
  PLACE_HELP_EVENT,
  PLACE_STEPS,
  STUDIO_DOWNLOAD_URL,
  placeGuideUrl,
  addScopeSteps,
  placeHelpInfo,
  scopeHelp,
  showsPlaceHelp,
  UNIVERSE_SCOPE_STEPS,
} from "../no-place";
import { placeHelpAdminText, recordPlaceHelp, shouldNotifyPlaceHelp } from "../no-place-notice";
import { buyerStepEventText, buyerStepMessage } from "../buyer-step";

const root = join(__dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("когда показываем инструкцию по плейсу", () => {
  it("на «игр нет» и «игры скрыты», и больше нигде", () => {
    expect(showsPlaceHelp("no_universe")).toBe(true);
    expect(showsPlaceHelp("games_hidden")).toBe(true);
    for (const code of ["bad_key", "bad_scope", "bad_game_link", "network", null, undefined]) {
      expect(showsPlaceHelp(code)).toBe(false);
    }
    expect(keyCreateVerdict("no_universe").placeHelp).toBe("no_universe");
    expect(keyCreateVerdict("games_hidden").placeHelp).toBe("games_hidden");
    expect(keyCreateVerdict("bad_key").placeHelp).toBeUndefined();
  });

  it("пояснение — без вопроса, и первым делом право тому же ключу", () => {
    expect(placeHelpInfo("no_universe")).toContain("Скорее всего у вас новый аккаунт");
    expect(placeHelpInfo("no_universe")).toContain("это нормально");
    expect(placeHelpInfo("no_universe")).toContain("universe:write");
    // «Скрыты» — игра, скорее всего, есть: право на инвентарь, universe — запасным.
    const hidden = scopeHelp("games_hidden", "вы");
    expect(hidden.lead).toContain("user.inventory-item:read");
    expect(hidden.steps.join(" ")).toContain("user.inventory-item");
    expect(hidden.alt).toContain("universe:write");
    expect(scopeHelp("no_universe", "вы").alt).toBeNull();
  });

  it("шаги — по справке Roblox: поле Select API System, без выдуманных кнопок", () => {
    for (const kind of ["universe", "inventory"] as const) {
      for (const form of ["вы", "ты"] as const) {
        const text = addScopeSteps(kind, form).join(" ");
        expect(text).toContain("Select API System");
        expect(text).toContain("API Extensions");
        expect(text).not.toContain("Add API System");
        expect(text).not.toContain("вкладка");
      }
    }
    // Путь из приложения — по кадрам владельца 11.12.2026: ☰ слева вверху → Create.
    expect(addScopeSteps("universe", "вы")[0]).toMatch(/^В приложении Roblox: ☰ слева вверху → Create/);
    expect(addScopeSteps("universe", "ты")[0]).toContain("нажми на свой ключ");
    expect(addScopeSteps("universe", "вы")[0]).toContain("нажмите на свой ключ");
    expect(UNIVERSE_SCOPE_STEPS.join(" ")).toContain("universe:write");
  });

  it("экран отказа «нет игры»: одно сообщение — право, кнопка «добавил», Studio запасным", () => {
    const saved = questKeyFailScreen({ verdict: keyParkedVerdict("no_universe"), wbCode: "AB12CD3", nick: "lox23" });
    expect(saved.text).toContain("Скорее всего у вас новый аккаунт");
    expect(saved.text).toContain("Select API System");
    expect(saved.text).toContain("1. ");
    const buttons = saved.rows.flat();
    expect(buttons[0].id).toBe(QUEST.keyStored);
    expect(buttons.some((b) => b.url?.includes("stage=place"))).toBe(true);
    expect(buttons.some((b) => b.url === STUDIO_DOWNLOAD_URL)).toBe(false);
    expect(buttons.some((b) => /Да|Нет/.test(b.label))).toBe(false);
    expect(saved.rows.length).toBeLessThanOrEqual(4);
    // Studio — последним из ссылок, после кнопки «добавил».
    expect(buttons.findIndex((b) => b.url?.includes("stage=place"))).toBeGreaterThan(0);
  });

  it("ключ не сохранён или прямой заказ — без кнопки повтора, просим прислать тот же ключ", () => {
    const notSaved = questKeyFailScreen({ verdict: keyCreateVerdict("no_universe"), wbCode: "AB12CD3", nick: "lox23" });
    expect(notSaved.rows.flat().some((b) => b.id === QUEST.keyStored)).toBe(false);
    expect(notSaved.text).toContain("пришлите этот же ключ");
    const direct = questKeyFailScreen({ verdict: keyParkedVerdict("no_universe"), wbCode: "", nick: "lox23" });
    expect(direct.rows.flat().some((b) => b.id === QUEST.keyStored)).toBe(false);
  });

  it("экран «игры скрыты»: право на инвентарь, ссылка на игру — проще", () => {
    const screen = questKeyFailScreen({ verdict: keyParkedVerdict("games_hidden"), wbCode: "AB12CD3", nick: "lox23" });
    expect(screen.text).toContain("user.inventory-item:read");
    expect(screen.text).toContain("ссылку на игру");
    expect(screen.rows.flat().some((b) => b.url?.includes("stage=place"))).toBe(false);
  });

  it("другие отказы инструкцию по плейсу не показывают", () => {
    const screen = questKeyFailScreen({ verdict: keyCreateVerdict("bad_key"), wbCode: "AB12CD3" });
    expect(screen.text).not.toContain("новый аккаунт");
  });
});

describe("шаги и кадры", () => {
  it("три кадра на нашем домене, и они лежат в public/guide", () => {
    expect(PLACE_STEPS).toHaveLength(3);
    for (const step of PLACE_STEPS) {
      expect(step.image.startsWith("https://robloxbank.ru/guide/place-")).toBe(true);
      const file = join(root, "public", new URL(step.image).pathname);
      expect(readFileSync(file).length).toBeGreaterThan(10_000);
      expect(step.caption.length).toBeLessThanOrEqual(1024);
    }
  });

  it("ссылка на инструкцию открывает раздел плейса", () => {
    expect(placeGuideUrl("AB12CD3", "lox23")).toBe("https://robloxbank.ru/guide?source=wb&skip=1&code=AB12CD3&username=lox23&stage=place");
    expect(placeGuideUrl(null)).toBe("https://robloxbank.ru/guide?source=direct&stage=place");
  });

  it("админка может попросить этот шаг сама", () => {
    const msg = buyerStepMessage("place", { wbCode: "AB12CD3", amount: 500 });
    expect(msg.html).toContain("New Experience");
    expect(msg.buttons.flat().some((b) => "url" in b && b.url === STUDIO_DOWNLOAD_URL)).toBe(true);
  });
});

describe("админам и в заказ", () => {
  it("карточка называет код, ник и что ушло покупателю", () => {
    const text = placeHelpAdminText({ via: "tg-bot", verdict: "no_universe", wbCode: "AB12CD3", denomination: 500, nick: "lox<23>", buyer: "@kid" });
    expect(text).toContain("застрял на плейсе");
    expect(text).toContain("AB12CD3");
    expect(text).toContain("lox&lt;23&gt;");
    expect(text.split("\n").length).toBeLessThanOrEqual(4);
  });

  it("карточка — только когда застрял: третий показ за сутки", () => {
    const t = 1_000_000_000;
    // Первые два показа — обычная работа инструкции, третий за сутки — «застрял».
    expect(shouldNotifyPlaceHelp("tg:1", t)).toBe(false);
    expect(shouldNotifyPlaceHelp("tg:1", t + 60_000)).toBe(false);
    expect(shouldNotifyPlaceHelp("tg:1", t + 31 * 60_000)).toBe(true);
    expect(shouldNotifyPlaceHelp("tg:1", t + 40 * 60_000)).toBe(false);
    expect(shouldNotifyPlaceHelp("tg:2", t + 25 * 3_600_000)).toBe(false);
  });

  it("событие пишется в заказ и читается в карточке", async () => {
    const created: Array<{ type: string; idempotencyKey: string }> = [];
    await recordPlaceHelp({
      wbOrder: { findFirst: async () => ({ id: "ord1" }) },
      orderEvent: { create: async (args: unknown) => { created.push((args as { data: (typeof created)[number] }).data); return {}; } },
    }, { via: "site", verdict: "games_hidden", wbCode: "AB12CD3" });
    expect(created[0].type).toBe(PLACE_HELP_EVENT);
    expect(created[0].idempotencyKey).toMatch(/^noplace:ord1:\d+$/);
    expect(buyerStepEventText(PLACE_HELP_EVENT, { via: "site" })).toContain("на сайте");
  });
});

describe("проводка", () => {
  it("оба бота шлют помощь после экрана отказа", () => {
    expect(read("bots/tg/handlers.ts").match(/if \(verdict\.placeHelp\) await sendPlaceHelpTg/g)?.length).toBe(3);
    expect(read("bots/vk/handlers.ts").match(/if \(verdict\.placeHelp\) await sendPlaceHelpVk/g)?.length).toBe(3);
  });

  it("сайт: раздел в блоке ключа и по ?stage=place, сигнал админам", () => {
    expect(read("src/app/guide/KeyCreate.tsx")).toContain("showsPlaceHelp(error) &&");
    expect(read("src/app/guide/KeyCreate.tsx")).toContain("/api/wb-code/place-help");
    expect(read("src/app/guide/page.tsx")).toContain('stage === "place"');
    expect(read("src/app/guide/GamepassCheck.tsx")).toContain('initialStage === "place" && <PlaceSteps />');
  });
});
