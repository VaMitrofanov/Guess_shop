import { readFileSync } from "fs";
import { QUEST, keyManualScreen, keyStartScreen } from "../gamepass-quest";
import { KEY_FORM_URL } from "../key-steps";
import { join } from "path";
import { createHash } from "crypto";
import { checkKeyWithoutOrder, keyNoOrderBuyerText, noOrderKeyCheck, NO_ORDER_PARK_REASON } from "../key-no-order";
import { keyNoOrderNotice } from "../key-notices";
import { noticeText } from "../testing/notice";
import { KEY_ALBUM_DIR, KEY_ALBUM_FRAMES, keyAlbumBuffers } from "../key-album";
import { keyWorthParking } from "../parked-key";

/** vk.com/id816434737, 12.12.2026: ключ без заказа больше не выбрасываем. */
describe("ключ без заказа", () => {
  test("ключ без заказа годится для отложенного применения", () => {
    expect(keyWorthParking(NO_ORDER_PARK_REASON)).toBe(true);
  });

  test("клиенту: код WB или «Купить напрямую», ключ второй раз не нужен; без «удалите»", () => {
    const t = keyNoOrderBuyerText({ nick: "kid123", saved: true });
    expect(t).toContain("kid123");
    expect(t).toContain("пришлите код с карточки");
    expect(t).toContain("«💎 Купить напрямую»");
    expect(t).toContain("второй раз ключ присылать не нужно");
    expect(t).not.toContain("права в порядке");
    expect(t).not.toMatch(/удалите|нет заказа, который ждёт/i);
    expect(keyNoOrderBuyerText({ nick: null, saved: false })).toContain("Потом пришлите ключ ещё раз");
  });

  /** Пост 13.12.2026: «2 действия в ключе — дальше бот всё делает сам». */
  test("права проверены: в порядке — так и пишем; не хватает — какую строку добавить", () => {
    expect(keyNoOrderBuyerText({ nick: "kid", saved: true, check: { kind: "ok" } })).toContain("права в порядке");
    const noUniverse = keyNoOrderBuyerText({ nick: "kid", saved: true, check: { kind: "scope", code: "no_universe" } });
    expect(noUniverse).toContain("universe:write");
    expect(noUniverse).toMatch(/\n1\. .*\n2\. .*\n3\. /);
    expect(noUniverse).toContain("присылать его заново не нужно");
    expect(noUniverse).toContain("«💎 Купить напрямую»");
    const wrongRight = keyNoOrderBuyerText({ nick: "kid", saved: true, check: { kind: "scope", code: "scope_wrong_universe" } });
    expect(wrongRight).toContain("соседнее право, с точкой");
    // Нет права на пассы — сразу называем оба, а не по одному за раз.
    const noGamepass = keyNoOrderBuyerText({ nick: "kid", saved: true, check: { kind: "scope", code: "bad_scope" } });
    expect(noGamepass).toContain("Не хватает двух прав: game-pass:write и universe:write");
    expect(keyNoOrderBuyerText({ nick: "kid", saved: true, check: { kind: "dead", code: "bad_key" } })).toContain("Copy Key To Clipboard");
  });

  test("вердикт проверки ключа → что сказать", () => {
    expect(noOrderKeyCheck({ ok: true })).toEqual({ kind: "ok" });
    expect(noOrderKeyCheck({ ok: false, error: "games_hidden" })).toEqual({ kind: "scope", code: "games_hidden" });
    expect(noOrderKeyCheck({ ok: false, error: "bad_scope_write" })).toEqual({ kind: "scope", code: "bad_scope_write" });
    expect(noOrderKeyCheck({ ok: false, error: "key_disabled" })).toEqual({ kind: "dead", code: "key_disabled" });
    expect(noOrderKeyCheck({ ok: false, error: "network" })).toEqual({ kind: "unknown" });
    expect(noOrderKeyCheck(null)).toEqual({ kind: "unknown" });
  });

  /** Ревью 13.12.2026: ника из ключа нет — раньше проверку пропускали и просили «пришлите ещё раз» по кругу. */
  test("ключ без ника всё равно проверяем: битый — понятный ответ, а не круг", async () => {
    const calls: Array<{ apiKey: string; username?: string }> = [];
    const dead = await checkKeyWithoutOrder("обрезанный", null, async (p) => { calls.push(p); return { ok: false, error: "bad_key" }; });
    expect(calls).toEqual([{ apiKey: "обрезанный" }]);
    expect(dead).toEqual({ kind: "dead", code: "bad_key" });
    const text = keyNoOrderBuyerText({ nick: null, saved: false, check: dead });
    expect(text).toContain("Copy Key To Clipboard");
    expect(text).not.toContain("пришлите ключ ещё раз");
    // С ником — проверяем как раньше, с владельцем.
    await checkKeyWithoutOrder("k", "kid", async (p) => { calls.push(p); return { ok: true }; });
    expect(calls[1]).toEqual({ apiKey: "k", username: "kid" });
    // Мост и Roblox молчат — «проверим на заказе», без ошибки клиенту.
    expect(await checkKeyWithoutOrder("k", null, async () => { throw new Error("timeout"); })).toEqual({ kind: "unknown" });
    // Оба бота зовут одну проверку из ядра — через общий сценарий (волна 2, 14.12.2026).
    expect(readFileSync(join(__dirname, "../flows/stray-key.ts"), "utf8")).toContain("checkKeyWithoutOrder(key, nick, verifyGamePassKeyBridgeFirst)");
    for (const bot of ["tg", "vk"]) {
      const src = readFileSync(join(__dirname, `../../${bot}/handlers.ts`), "utf8");
      expect(src).toContain('from "../shared/flows/stray-key"');
    }
  });

  /** 13.12.2026: по ссылке Telegram не дождался кадра с сайта (WEBPAGE_CURL_FAILED). */
  test("альбом шагов ключа: 10 кадров (лимит альбома Telegram) в образе бота, байт в байт как на сайте", () => {
    expect(KEY_ALBUM_FRAMES).toHaveLength(10);
    expect(KEY_ALBUM_FRAMES.some((n) => n.includes("universe"))).toBe(true);
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    keyAlbumBuffers().forEach((bytes, i) => {
      const site = readFileSync(join(__dirname, "../../../public/guide", `${KEY_ALBUM_FRAMES[i]}.jpg`));
      expect(sha(bytes)).toBe(sha(site));
    });
    expect(KEY_ALBUM_DIR.endsWith(join("bots", "shared", "assets", "key-album"))).toBe(true);
  });

  test("менеджеру: ник, сохранён ли ключ и сам ключ, HTML без голых < >", () => {
    const t = noticeText(keyNoOrderNotice({ via: "vk-bot", buyer: "vk.com/id1", nick: "a<b", key: "KEY+/=", saved: true }));
    expect(t).toContain("a&lt;b");
    expect(t).toContain("<code>KEY+/=</code>");
    expect(t).toContain("пасс создастся сам");
  });

  test("оба бота: при менеджере — тихо и карточка, без менеджера — просьба кода", () => {
    // Сценарий один (`flows/stray-key.ts`, волна 2): боты дают только канал.
    const flow = readFileSync(join(__dirname, "../flows/stray-key.ts"), "utf8");
    const body = flow.slice(flow.indexOf("export async function keyWithoutOrder"), flow.indexOf("export async function keyWithoutOrder") + 3000);
    expect(body).toContain("parkRobloxKey(");
    // Новичка из поста заводим в базе до ключа, права проверяем сразу.
    expect(body).toContain("ch.ensureBuyer()");
    expect(body).toContain("checkKeyWithoutOrder(key, nick, verifyGamePassKeyBridgeFirst)");
    expect(body).toContain("NO_ORDER_PARK_REASON");
    expect(flow).toContain("quietKeyBuyerText(");
    expect(body).toContain("tellManager(ch, keyNoOrderNotice(");
    expect(body).toContain("keyNoOrderBuyerText(");
    for (const [file, ensure] of [["../../tg/handlers.ts", "ensureTgBuyer(ctx)"], ["../../vk/handlers.ts", "ensureVkBuyer(vkUserId)"]] as const) {
      const src = readFileSync(join(__dirname, file), "utf8");
      expect(src).toContain(`ensureBuyer: () => ${ensure}`);
      expect(src).not.toContain("нет заказа, который ждёт геймпасс");
      expect(src).not.toMatch(/Удалите, пожалуйста, своё сообщение с ключом/);
    }
  });

  test("вход из поста: первой — ссылка на форму, кадры приложения — по кнопке", () => {
    const start = keyStartScreen();
    expect(start.rows[0][0].url).toBe(KEY_FORM_URL);
    expect(start.rows.flat().some((b) => b.id === QUEST.keyAlbum)).toBe(true);
    expect(keyManualScreen().text).toContain("Select API System");
    const tg = readFileSync(join(__dirname, "../../tg/handlers.ts"), "utf8");
    const tgStart = tg.slice(tg.indexOf("rawPayload.toLowerCase() === KEY_START"), tg.indexOf("rawPayload.toLowerCase() === KEY_START") + 600);
    expect(tgStart).not.toContain("sendTgKeyAlbum(");
    expect(tg.slice(tg.indexOf("data === QUEST.keyAlbum"), tg.indexOf("data === QUEST.keyAlbum") + 300)).toContain("sendTgKeyAlbum(ctx)");
    expect(tgStart).toContain("keyStartScreen()");
    // Файлом из образа, не ссылкой на сайт.
    const tgHelper = tg.slice(tg.indexOf("async function sendTgKeyAlbum"), tg.indexOf("async function sendTgKeyAlbum") + 900);
    expect(tgHelper).toContain("keyAlbumBuffers()");
    expect(tgHelper).not.toContain("robloxbank.ru/guide");
    const vk = readFileSync(join(__dirname, "../../vk/handlers.ts"), "utf8");
    const vkStart = vk.slice(vk.indexOf("isKeyWord(text)"), vk.indexOf("isKeyWord(text)") + 300);
    expect(vkStart).not.toContain("sendVkKeyAlbum(");
    expect(vk.slice(vk.indexOf(`"${QUEST.keyAlbum}"`), vk.indexOf(`"${QUEST.keyAlbum}"`) + 300)).toContain("sendVkKeyAlbum(");
  });

  test("ВК: «менеджер на связи» переживает рестарт (пауза из БД)", () => {
    const vk = readFileSync(join(__dirname, "../../vk/handlers.ts"), "utf8");
    expect(vk).toContain("humanWroteAtStore(");
    expect(vk).not.toContain("managerWroteAt(vkUserId)");
  });
});
