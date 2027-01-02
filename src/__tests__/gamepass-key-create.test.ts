import { NextRequest } from "next/server";
import { MAX_KEY_PASSES } from "@/lib/gamepass-plan";

/**
 * Метод «пасс по ключу» (инструкция V2): роут и вердикты покупателю.
 *
 * Закрепляем главное, что нельзя сломать молча:
 *   • ключ НЕ возвращается наружу и не попадает в ответ;
 *   • выключенный флаг = метода нет (404), а не «тихо ничего не делает»;
 *   • при отказе на втором пассе первый не теряется — заказ соберётся наполовину;
 *   • тексты вердиктов ведут человека к действию, а не показывают код ошибки.
 */

const mockCreate = jest.fn();
const mockFlag = jest.fn();
const mockRemember = jest.fn();
const mockAudit = jest.fn();
const mockOrderFind = jest.fn();
const mockOrderUpdate = jest.fn();

jest.mock("@/auth", () => ({ auth: async () => null }));
jest.mock("@/lib/roblox-gamepass-create", () => ({
  createGamePassViaBridge: (...args: unknown[]) => mockCreate(...args),
}));
jest.mock("@/lib/gamepass-autocreate-flag", () => ({
  gamepassAutocreateEnabled: () => mockFlag(),
}));
jest.mock("@/lib/roblox-api-key-store", () => ({
  rememberRobloxApiKey: (...args: unknown[]) => mockRemember(...args),
}));
jest.mock("@/lib/order-audit", () => ({
  auditGamepassAutocreated: (...args: unknown[]) => mockAudit(...args),
}));
jest.mock("@/lib/prisma", () => ({
  prisma: {
    wbOrder: {
      findFirst: (...args: unknown[]) => mockOrderFind(...args),
      update: (...args: unknown[]) => mockOrderUpdate(...args),
    },
  },
}));

import { POST } from "@/app/api/roblox/gamepass-create/route";
import { keyCreateVerdict, keyCreateSuccessText } from "@/lib/gamepass-create-messages";
import { planFromOwned, targetsToCreate } from "@/lib/gamepass-plan";

const KEY = "Oc567XuPVUmyo8yc0PP27WLic2c3NZcAhUStwG1vt9m8+PhA";

function req(body: unknown, ip = "10.0.0.1") {
  return new NextRequest("https://robloxbank.ru/api/roblox/gamepass-create", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

describe("POST /api/roblox/gamepass-create", () => {
  beforeEach(() => {
    mockCreate.mockReset();
    mockFlag.mockReset();
    mockRemember.mockReset();
    mockAudit.mockReset();
    mockOrderFind.mockReset();
    mockOrderUpdate.mockReset();
    mockFlag.mockReturnValue(true);
    mockRemember.mockResolvedValue("saved");
    mockAudit.mockResolvedValue(undefined);
    mockOrderFind.mockResolvedValue(null);
    mockOrderUpdate.mockResolvedValue({});
  });

  test("флаг выключен → метода нет (404), мост не дёргаем", async () => {
    mockFlag.mockReturnValue(false);
    const res = await POST(req({ key: KEY, nick: "mono262910", targets: [143] }, "10.0.1.1"));
    expect(res.status).toBe(404);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("пустой ключ → bad_key, без похода на мост", async () => {
    const res = await POST(req({ key: "   ", nick: "mono262910", targets: [143] }, "10.0.1.2"));
    expect(await res.json()).toEqual({ ok: false, error: "bad_key" });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("цена вне диапазона → bad_price", async () => {
    const res = await POST(req({ key: KEY, nick: "mono262910", targets: [0, -5] }, "10.0.1.3"));
    expect(await res.json()).toEqual({ ok: false, error: "bad_price" });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("нет ника → nick_not_found: это про ник, а не «не нашли игру»", async () => {
    const res = await POST(req({ key: KEY, nick: "", targets: [143] }, "10.0.1.4"));
    expect(await res.json()).toEqual({ ok: false, error: "nick_not_found" });
  });

  test("ссылка на игру из Creator Hub уходит мосту номером опыта", async () => {
    mockCreate.mockResolvedValueOnce({ ok: true, gamePassId: 1990000001, priceInRobux: 715, name: "RobloxBank" });
    const res = await POST(req({
      key: KEY,
      nick: "hidden_inv_buyer",
      targets: [715],
      gameRef: "https://create.roblox.com/dashboard/creations/experiences/10457317927/overview",
    }, "10.0.1.40"));
    expect((await res.json()).ok).toBe(true);
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ universeId: "10457317927", username: "hidden_inv_buyer" }));
  });

  test("кривая ссылка на игру → bad_game_link без похода в Roblox", async () => {
    const res = await POST(req({ key: KEY, nick: "hidden_inv_buyer", targets: [715], gameRef: "моя игра" }, "10.0.1.41"));
    expect(await res.json()).toEqual({ ok: false, error: "bad_game_link" });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  test("успех: пасс на каждую цену, ключ уходит мосту и не возвращается", async () => {
    mockCreate
      .mockResolvedValueOnce({ ok: true, gamePassId: 1968385534, priceInRobux: 1429, name: "RobloxBank" })
      .mockResolvedValueOnce({ ok: true, gamePassId: 1970321037, priceInRobux: 1429, name: "RobloxBank" });

    const res = await POST(req({ key: KEY, nick: "mono262910", targets: [1429, 1429] }, "10.0.1.5"));
    const data = await res.json();

    expect(data.ok).toBe(true);
    expect(data.created).toHaveLength(2);
    expect(data.created[0]).toMatchObject({ gamePassId: 1968385534, priceInRobux: 1429 });
    expect(mockCreate).toHaveBeenCalledTimes(2);
    expect(mockCreate).toHaveBeenCalledWith({ apiKey: KEY, priceInRobux: 1429, username: "mono262910" });
    // Ключ — креденшл клиента: наружу он не уходит ни в каком виде.
    expect(JSON.stringify(data)).not.toContain(KEY);
  });

  test("отказ на втором пассе → первый отдаём, чтобы заказ собрался наполовину", async () => {
    mockCreate
      .mockResolvedValueOnce({ ok: true, gamePassId: 111, priceInRobux: 1000 })
      .mockResolvedValueOnce({ ok: false, error: "bad_scope", detail: "нужен API System game-passes" });

    const res = await POST(req({ key: KEY, nick: "mono262910", targets: [1000, 1000] }, "10.0.1.6"));
    const data = await res.json();

    expect(data.ok).toBe(false);
    expect(data.error).toBe("bad_scope");
    expect(data.created).toHaveLength(1);
  });

  test("набор крупного заказа не обрезаем, но больше MAX_KEY_PASSES за раз не создаём", async () => {
    mockCreate.mockResolvedValue({ ok: true, gamePassId: 1, priceInRobux: 100 });
    await POST(req({ key: KEY, nick: "mono262910", targets: Array(30).fill(2143) }, "10.0.1.7"));
    expect(mockCreate).toHaveBeenCalledTimes(MAX_KEY_PASSES);
  });

  test("частим → 429 и мост не трогаем", async () => {
    mockCreate.mockResolvedValue({ ok: true, gamePassId: 1, priceInRobux: 100 });
    const ip = "10.0.2.99";
    for (let i = 0; i < 5; i++) await POST(req({ key: KEY, nick: "n", targets: [100] }, ip));
    const calls = mockCreate.mock.calls.length;
    const res = await POST(req({ key: KEY, nick: "n", targets: [100] }, ip));
    expect(res.status).toBe(429);
    expect(mockCreate.mock.calls.length).toBe(calls);
  });
});

describe("вердикты покупателю", () => {
  test("bad_scope ведёт к шагу прав и называет game-pass:write (12.12.2026: read не просим)", () => {
    const v = keyCreateVerdict("bad_scope");
    expect(v.text).toContain("game-pass:write");
    expect(v.text).toContain("тому же ключу");
    expect(v.retry).toBe(false);
  });

  test("нет только write — отдельный вердикт: одна галочка, а не новый ключ", () => {
    // Roblox на «выбран legacy» и «отмечена одна операция» отвечает одинаковым
    // 403. Различаем сами (пробуем ключом ПРОЧИТАТЬ пассы), потому что чинится
    // это по-разному: во втором случае человек почти всё сделал правильно.
    const v = keyCreateVerdict("bad_scope_write");
    expect(v.text).toContain("write");
    expect(v.text).toContain("тому же ключу");
    expect(v.step).toBe(2);
    expect(v.retry).toBe(false);
  });

  // 13.09/13.11.2026: ключ НЕ протухает через час — его убивает повторный
  // Save & Generate Key; «живёт час» вводило покупателя в заблуждение.
  test("bad_key — про неполное копирование и новый ключ, без «часа»", () => {
    const text = keyCreateVerdict("bad_key").text;
    expect(text).toContain("не целиком");
    expect(text).toContain("Copy Key To Clipboard");
    // Закрытое окно ключ второй раз не покажет — тогда только новый.
    expect(text).toContain("сделайте новый");
    // Сроков в часах не называем («сейчас» — не про срок).
    expect(text).not.toMatch(/(^|[^а-яё])час/i);
  });

  test("ключ от другого аккаунта — свой вердикт с шагом к началу", () => {
    expect(keyCreateVerdict("key_other_account")).toMatchObject({ title: "Ключ от другого аккаунта", step: 0 });
  });

  test("неизвестный код — не показываем код, зовём написать нам", () => {
    const v = keyCreateVerdict("что-то_новое");
    expect(v.text).not.toContain("что-то_новое");
    expect(v.text).toContain("напишите нам");
  });

  test("ни один вердикт не говорит «скоуп» и не сыплет кодами", () => {
    for (const code of ["bad_key", "bad_scope", "bad_scope_write", "not_authorized", "no_universe", "games_hidden", "bad_game_link", "nick_not_found", "network", "rate_limited"]) {
      const v = keyCreateVerdict(code);
      expect(v.text.toLowerCase()).not.toContain("скоуп");
      expect(v.text).not.toContain(code);
      expect(v.title.length).toBeLessThan(40);
    }
  });

  test("закрытая игра — не тупик: просим ссылку на игру, ключ не заново", () => {
    const hidden = keyCreateVerdict("games_hidden");
    expect(hidden.needsGameLink).toBe(true);
    expect(hidden.title).not.toMatch(/не нашли/i);
    expect(hidden.text).toMatch(/ссылк/i);
    expect(hidden.text).toContain("тому же ключу");
    expect(hidden.text).toContain("universe:write");
    expect(keyCreateVerdict("bad_game_link").needsGameLink).toBe(true);
    // «Нет игры» звучит только когда Roblox показал все плейсы, и их ноль.
    expect(keyCreateVerdict("no_universe").title).toBe("У аккаунта нет ни одной игры");
    expect(keyCreateVerdict("nick_not_found").retry).toBe(true);
  });

  test("успех — без цен и числа пассов, с аккаунтом (владелец 14.12.2026)", () => {
    expect(keyCreateSuccessText([143])).toBe("Геймпасс создан и уже стоит в продаже.");
    expect(keyCreateSuccessText([715, 429], "Nick")).toBe("Геймпассы созданы на аккаунте Nick и уже стоят в продаже.");
    expect(keyCreateSuccessText([715, 429], "Nick")).not.toMatch(/715|429/);
  });
});

/**
 * След созданного пасса. Владелец просил, чтобы после ключа заказ был не просто
 * оформлен, а РАЗМЕЧЕН: админ должен видеть, что цену и «в продаже» выставляли
 * мы, а не покупатель. Держим три следа сразу — событие, заметку и ключ.
 */
describe("след автосоздания", () => {
  beforeEach(() => {
    mockCreate.mockReset();
    mockFlag.mockReset();
    mockRemember.mockReset();
    mockAudit.mockReset();
    mockOrderFind.mockReset();
    mockOrderUpdate.mockReset();
    mockFlag.mockReturnValue(true);
    mockRemember.mockResolvedValue("saved");
    mockAudit.mockResolvedValue(undefined);
    mockOrderUpdate.mockResolvedValue({});
    mockOrderFind.mockResolvedValue({ id: "ord_1", userId: "usr_1", adminNote: null });
  });

  test("по коду WB: событие на каждый пасс, строка в заметке, ключ сохранён", async () => {
    mockCreate
      .mockResolvedValueOnce({ ok: true, gamePassId: 111, priceInRobux: 2143, universeId: "3870886947" })
      .mockResolvedValueOnce({ ok: true, gamePassId: 222, priceInRobux: 715, universeId: "3870886947" });

    const res = await POST(req({ key: KEY, nick: "mono262910", code: "84CR7UZ", targets: [2143, 715] }, "10.0.9.1"));
    const body = await res.json();
    expect(body.ok).toBe(true);
    // Ключ не возвращается наружу ни при каком исходе.
    expect(JSON.stringify(body)).not.toContain(KEY);

    // Событие — на каждый созданный пасс, с ценой и опытом.
    expect(mockAudit).toHaveBeenCalledTimes(2);
    expect(mockAudit.mock.calls[0][1]).toMatchObject({ gamepassId: "111", price: 2143, orderId: "ord_1" });
    expect(mockAudit.mock.calls[1][1]).toMatchObject({ gamepassId: "222", price: 715 });

    // Заметка заказа — то, что видно в карточке TWA и веб-админки без раскрытия ленты.
    const note = mockOrderUpdate.mock.calls[0][0].data.adminNote as string;
    expect(note).toContain("API-ключу");
    expect(note).toContain("111 · 2143 R$");
    expect(note).toContain("222 · 715 R$");

    // Ключ сохранён с привязкой к заказу и владельцу — но НИКОГДА не возвращается.
    expect(mockRemember).toHaveBeenCalledWith(
      expect.objectContaining({ key: KEY, robloxUsername: "mono262910", orderId: "ord_1", userId: "usr_1", result: "ok", createdPasses: 2 }),
    );
  });

  test("без кода WB (покупка на сайте): ключ помним, заказ не трогаем", async () => {
    mockCreate.mockResolvedValue({ ok: true, gamePassId: 333, priceInRobux: 1429 });
    const res = await POST(req({ key: KEY, nick: "mono262910", targets: [1429] }, "10.0.9.2"));
    expect((await res.json()).ok).toBe(true);
    expect(mockRemember).toHaveBeenCalledTimes(1);
    expect(mockAudit).not.toHaveBeenCalled();
    expect(mockOrderUpdate).not.toHaveBeenCalled();
  });

  test("отказ до первого пасса: ключ не сохраняем и заказ не размечаем", async () => {
    mockCreate.mockResolvedValue({ ok: false, error: "bad_scope" });
    const res = await POST(req({ key: KEY, nick: "mono262910", code: "84CR7UZ", targets: [1429] }, "10.0.9.3"));
    expect(await res.json()).toEqual({ ok: false, error: "bad_scope", created: [] });
    expect(mockRemember).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test("создался первый из двух: ключ помним как partial, событие только на созданный", async () => {
    mockCreate
      .mockResolvedValueOnce({ ok: true, gamePassId: 444, priceInRobux: 2143 })
      .mockResolvedValueOnce({ ok: false, error: "network" });
    const res = await POST(req({ key: KEY, nick: "mono262910", code: "84CR7UZ", targets: [2143, 715] }, "10.0.9.4"));
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, error: "network" });
    expect(body.created).toHaveLength(1);
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockRemember).toHaveBeenCalledWith(expect.objectContaining({ result: "partial", createdPasses: 1 }));
  });
});

/**
 * Требование владельца: заказ на 2000 по ключу должен получить ДВА пасса —
 * 2143 (1500 на руки) и 715 (500). Тест держит всю цепочку: разбор плана →
 * цены, которые уходят на мост → что увидит админ в разбивке.
 */
describe("номинал 2000 по ключу", () => {
  beforeEach(() => {
    mockCreate.mockReset();
    mockFlag.mockReset().mockReturnValue(true);
    mockRemember.mockReset().mockResolvedValue("saved");
    mockAudit.mockReset().mockResolvedValue(undefined);
    mockOrderFind.mockReset().mockResolvedValue({ id: "ord_2000", userId: "usr_1", adminNote: null });
    mockOrderUpdate.mockReset().mockResolvedValue({});
  });

  // Набор, а не один пасс: так бывает, когда аккаунт уже держит часть суммы.
  test("набор из двух цен → на мост уходят ровно 2143 и 715", async () => {
    expect(targetsToCreate(planFromOwned(2000, [])).map((t) => t.price)).toEqual([2143, 715]);
    const prices = [2143, 715];

    mockCreate
      .mockResolvedValueOnce({ ok: true, gamePassId: 1963665231, priceInRobux: 2143 })
      .mockResolvedValueOnce({ ok: true, gamePassId: 1970321037, priceInRobux: 715 });

    const res = await POST(req({ key: KEY, nick: "mono262910", code: "84CR7UZ", targets: prices }, "10.0.20.1"));
    const body = await res.json();

    expect(body.ok).toBe(true);
    expect(mockCreate.mock.calls.map((c) => (c[0] as { priceInRobux: number }).priceInRobux)).toEqual([2143, 715]);
    expect(body.created.map((p: { gamePassId: number }) => p.gamePassId)).toEqual([1963665231, 1970321037]);
    // Заметка админа несёт оба ID с их ценами — это то, что он увидит в карточке.
    expect(mockOrderUpdate.mock.calls[0][0].data.adminNote).toContain("1963665231 · 2143 R$");
    expect(mockOrderUpdate.mock.calls[0][0].data.adminNote).toContain("1970321037 · 715 R$");
  });
});
