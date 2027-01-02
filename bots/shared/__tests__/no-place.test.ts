/**
 * «Нет игры» в ветке ключа → право universe:write тому же ключу, игру создаём
 * сами. Studio клиенту не предлагаем (владелец 25.12.2026: ключ — первым всегда).
 */

import { KEY_FORM_URL } from "../key-steps";
import { readFileSync } from "fs";
import { join } from "path";

import { keyCreateVerdict, keyParkedVerdict } from "../gamepass-create-messages";
import { QUEST, questKeyFailScreen } from "../gamepass-quest";
import { screenHtml } from "../screen-look";
import {
  PLACE_HELP_EVENT,
  PLACE_STEPS,
  STUDIO_DOWNLOAD_URL,
  showsPlaceHelp,
  showsScopeFix,
} from "../no-place";
import { placeHelpNotice, recordPlaceHelp, shouldNotifyPlaceHelp } from "../no-place-notice";
import { formatAdminNotice } from "../notify-format";
import { buyerStepEventText, buyerStepMessage } from "../buyer-step";

const root = join(__dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

describe("когда показываем инструкцию по плейсу", () => {
  it("на «игр нет», «игры скрыты» и «не та строка universe», и больше нигде", () => {
    expect(showsPlaceHelp("no_universe")).toBe(true);
    expect(showsPlaceHelp("games_hidden")).toBe(true);
    expect(showsPlaceHelp("scope_wrong_universe")).toBe(true);
    for (const code of ["bad_key", "bad_scope", "bad_scope_write", "key_disabled", "bad_game_link", "network", null, undefined]) {
      expect(showsPlaceHelp(code)).toBe(false);
    }
    // Нет game-pass:write — свои шаги, но не «застрял на плейсе» для админов.
    expect(showsScopeFix("bad_scope")).toBe(true);
    expect(showsScopeFix("bad_scope_write")).toBe(true);
    expect(showsScopeFix("no_universe")).toBe(false);
    expect(keyCreateVerdict("bad_scope").placeHelp).toBeUndefined();
    expect(keyCreateVerdict("bad_scope").fixScope).toBe("bad_scope");
    expect(keyCreateVerdict("no_universe").placeHelp).toBe("no_universe");
    expect(keyCreateVerdict("games_hidden").placeHelp).toBe("games_hidden");
    expect(keyCreateVerdict("bad_key").placeHelp).toBeUndefined();
  });

  it("экран отказа «нет игры»: одно сообщение — право, кнопка «поправил», без Studio", () => {
    const saved = questKeyFailScreen({ verdict: keyParkedVerdict("no_universe"), wbCode: "AB12CD3" });
    const text = screenHtml(saved);
    expect(saved.text).toContain("Игры на аккаунте пока нет — создадим и её");
    // Сверху — новый ключ по форме; как поправить прежний, — в цитате.
    expect(saved.text).not.toContain("Select API System");
    expect(text).toContain("Select API System");
    expect(text).toContain("\n1. ");
    expect(text).toContain("подождите пару минут: увидим сами и напишем");
    const buttons = saved.rows.flat();
    expect(buttons[0].url).toBe(KEY_FORM_URL);
    expect(buttons.map((b) => b.id)).toContain(QUEST.keyStored);
    expect(buttons.some((b) => b.url?.includes("stage=place") || b.url === STUDIO_DOWNLOAD_URL)).toBe(false);
    expect(text).not.toMatch(/studio/i);
    expect(buttons.some((b) => /^(Да|Нет)/.test(b.label))).toBe(false);
    expect(saved.rows.length).toBeLessThanOrEqual(5);
  });

  it("ключ не сохранён — просим прислать ещё раз; прямой заказ не обещает «увидим сами»", () => {
    const notSaved = questKeyFailScreen({ verdict: keyCreateVerdict("no_universe"), wbCode: "AB12CD3" });
    expect(notSaved.rows.flat().some((b) => b.id === QUEST.keyStored)).toBe(false);
    expect(screenHtml(notSaved)).toContain("пришлите ключ сюда ещё раз");
    expect(notSaved.text).toContain("Проще сделать новый ключ");
    // К неоформленному прямому заказу воркеру нечего привязать.
    const direct = questKeyFailScreen({ verdict: keyParkedVerdict("no_universe"), wbCode: "", direct: { key: "k", retry: "r", back: "b" } });
    expect(direct.rows.flat().map((b) => b.id)).toContain("r");
    expect(screenHtml(direct)).not.toContain("увидим сами");
  });

  it("экран «игры скрыты»: право universe:write, ссылка на игру — запасным", () => {
    const screen = questKeyFailScreen({ verdict: keyParkedVerdict("games_hidden"), wbCode: "AB12CD3" });
    expect(screen.text).toContain("Игры аккаунта скрыты");
    expect(screenHtml(screen)).toContain("universe");
    expect(screenHtml(screen)).not.toContain("inventory");
    expect(screenHtml(screen)).toMatch(/Игра уже есть\?.*\n.*Пришлите ссылку на неё/);
    expect(screen.rows.flat().some((b) => b.url?.includes("stage=place"))).toBe(false);
  });

  it("другие отказы инструкцию по плейсу не показывают", () => {
    const screen = questKeyFailScreen({ verdict: keyCreateVerdict("bad_key"), wbCode: "AB12CD3" });
    expect(screen.text).not.toContain("новый аккаунт");
  });

  it("не хватает game-pass:write: шаги этому же ключу, без Studio", () => {
    const screen = questKeyFailScreen({ verdict: keyParkedVerdict("bad_scope_write"), wbCode: "AB12CD3" });
    expect(screenHtml(screen)).toContain("game-passes");
    expect(screen.rows.flat().map((b) => b.id)).toContain(QUEST.keyStored);
    expect(screen.rows.flat().some((b) => b.url?.includes("stage=place"))).toBe(false);
    expect(screen.text).toContain("Проще сделать новый ключ");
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

  it("админ просит шаг «Нет игры» — клиенту уходит просьба о ключе, без Studio", () => {
    const msg = buyerStepMessage("place", { wbCode: "AB12CD3", amount: 500 });
    expect(msg.html).toContain("создадим её сами");
    expect(msg.html).not.toMatch(/studio/i);
    expect(msg.buttons.flat().some((b) => "url" in b && b.url.includes("stage=key"))).toBe(true);
  });
});

describe("админам и в заказ", () => {
  it("карточка называет код, ник и что ушло покупателю", () => {
    const text = formatAdminNotice(placeHelpNotice({ via: "tg-bot", verdict: "no_universe", wbCode: "AB12CD3", denomination: 500, nick: "lox<23>", buyer: "@kid" }));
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
    // Присланный и сохранённый ключ — общий сценарий (`flows/key-step.ts`, волна 2),
    // помощь шлёт канал; ключ прямого заказа — пока свой в каждом боте.
    expect(read("bots/shared/flows/key-step.ts").match(/if \(verdict\.placeHelp\) await ch\.placeHelp/g)?.length).toBe(2);
    expect(read("bots/tg/handlers.ts")).toContain("placeHelp: (verdict, info) => sendPlaceHelpTg(ctx, verdict, info)");
    expect(read("bots/vk/handlers.ts")).toContain("placeHelp: (verdict, info) => sendPlaceHelpVk(ctx, vkUserId, verdict, info)");
    expect(read("bots/tg/handlers.ts").match(/if \(verdict\.placeHelp\) await sendPlaceHelpTg/g)?.length).toBe(1);
    expect(read("bots/vk/handlers.ts").match(/if \(verdict\.placeHelp\) await sendPlaceHelpVk/g)?.length).toBe(1);
  });

  it("сайт: шаги правки ключа, сигнал админам; старые ссылки ?stage=place открываются", () => {
    expect(read("src/app/guide/KeyCreate.tsx")).toContain("(showsPlaceHelp(error) || showsScopeFix(error)) &&");
    expect(read("src/app/guide/KeyCreate.tsx")).not.toMatch(/PlaceSteps/);
    expect(read("src/app/guide/KeyCreate.tsx")).toContain("/api/wb-code/place-help");
    expect(read("src/app/guide/page.tsx")).toContain('stage === "place"');
    expect(read("src/app/guide/GamepassCheck.tsx")).toContain('initialStage === "place" && <PlaceSteps />');
  });
});
