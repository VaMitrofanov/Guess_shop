import { readFileSync } from "fs";
import { QUEST, keyManualScreen, keyStartScreen } from "../gamepass-quest";
import { KEY_FORM_URL } from "../key-steps";
import { join } from "path";
import { createHash } from "crypto";
import { checkKeyWithoutOrder, noOrderKeyCheck, NO_ORDER_PARK_REASON } from "../key-no-order";
import { keyNoOrderChatText, keyNoOrderScreen, type NoOrderKey } from "../flows/key-answers";
import { FLOW } from "../flows/screen";
import { keyNoOrderNotice } from "../key-notices";
import { noticeText } from "../testing/notice";
import { KEY_ALBUM_DIR, KEY_ALBUM_FRAMES, keyAlbumBuffers } from "../key-album";
import { keyWorthParking } from "../parked-key";

/** vk.com/id816434737, 12.12.2026: ключ без заказа больше не выбрасываем. */
describe("ключ без заказа", () => {
  test("ключ без заказа годится для отложенного применения", () => {
    expect(keyWorthParking(NO_ORDER_PARK_REASON)).toBe(true);
  });

  /** Один смысл на оба места: у бота кнопки, в чате поддержки — слова. */
  const both = (o: NoOrderKey) => [keyNoOrderScreen(o).text, keyNoOrderChatText(o)];

  test("клиенту: код WB или покупка напрямую, ключ у нас; без «удалите»", () => {
    for (const t of both({ nick: "kid123", saved: true })) {
      expect(t).toContain("kid123");
      expect(t).toMatch(/код с карты Wildberries/);
      expect(t).toMatch(/сохранили/i);
      expect(t).not.toMatch(/подходит/);
      expect(t).not.toMatch(/удалите|нет заказа, который ждёт/i);
    }
    expect(keyNoOrderScreen({ nick: "kid123", saved: true }).rows?.flat().map((b) => b.id)).toEqual([FLOW.startDirect]);
    expect(keyNoOrderChatText({ nick: "kid123", saved: true })).toContain("второй раз ключ присылать не нужно");
    for (const t of both({ nick: null, saved: false })) expect(t).toMatch(/ключ ещё раз/);
  });

  /** Пост 13.12.2026: «2 действия в ключе — дальше бот всё делает сам». */
  test("права проверены: в порядке — так и пишем; не хватает — новый ключ по нашей форме", () => {
    for (const t of both({ nick: "kid", saved: true, check: { kind: "ok" } })) expect(t).toMatch(/Ключ.* подходит/);
    // В боте — без названий прав: форма по кнопке отмечает их сама.
    const one = keyNoOrderScreen({ nick: "kid", saved: true, check: { kind: "scope", code: "no_universe" } });
    expect(one.text).toContain("Ключу не хватает одной галочки");
    expect(one.text).not.toMatch(/universe|game-pass/);
    expect(one.rows?.[0][0].url).toBe(KEY_FORM_URL);
    expect(one.rows?.flat().map((b) => b.id)).toContain(FLOW.startDirect);
    expect(keyNoOrderScreen({ nick: "kid", saved: true, check: { kind: "scope", code: "bad_scope" } }).text).toContain("двух галочек");
    // В чате поддержки кнопок нет: там говорим словами, чего не хватает.
    expect(keyNoOrderChatText({ nick: "kid", saved: true, check: { kind: "scope", code: "no_universe" } })).toMatch(/нужен заказ/);
    for (const t of both({ nick: "kid", saved: true, check: { kind: "dead", code: "bad_key" } })) expect(t).toContain("Copy Key To Clipboard");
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
    for (const text of both({ nick: null, saved: false, check: dead })) {
      expect(text).toContain("Copy Key To Clipboard");
      expect(text).not.toMatch(/потом ключ ещё раз|Потом пришлите ключ/);
    }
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
    expect(flow).toContain("keyToManagerScreen(");
    expect(body).toContain("tellManager(ch, keyNoOrderNotice(");
    expect(body).toContain("keyNoOrderScreen(");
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
