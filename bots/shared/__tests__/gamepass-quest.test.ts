import { KEY_RECHECK_LABEL } from "../gamepass-create-messages";
import { KEY_FORM_URL, KEY_SHORT_URL } from "../key-steps";
import { screenHtml, screenPlain } from "../screen-look";
export {};

/**
 * Квест «ник → что нашли → как сделаем» в ботах.
 *
 * Что здесь нельзя сломать молча:
 *   • **Экран влезает в клавиатуру VK.** Превышение лимита (10 кнопок / 6 рядов
 *     / 5 в ряду) отвергает ВСЮ отправку, и покупатель видит «Произошла
 *     ошибка» вместо сообщения (P0 04.07.2026).
 *   • **Недостающий пасс не выглядит найденным.** Ровно эту правку владелец
 *     принял на сайте 06.09.2026 (`c15c5d2`): строка «пасс на 2143 · создать»
 *     стояла в списке найденного и читалась как найденный.
 *   • **Дверь ключа не рисуется, когда метод выключен флагом.**
 *   • **Ветка ключа называет ПРАВИЛЬНЫЙ пункт Roblox.** `legacy-game-passes`
 *     стоит соседней строкой и не работает вовсе — час отладки 06.09.2026.
 *   • **Сверху — что делать, а не как устроено** (владелец, 27.12.2026: «огромное,
 *     бездушное, техническое»). Названия прав и кнопок Roblox — в цитате.
 */

import { createTargetsFor, planFromOwned, targetsToCreate, type OwnedPass } from "../gamepass-plan";
import {
  QUEST,
  keyManualScreen,
  plainText,
  questForkScreen,
  questKeyScreen,
  questNoAccountScreen,
  questResultScreen,
  type QuestScreen,
  withoutCopyButtons,
} from "../gamepass-quest";

const pass = (id: string, price: number, name = `Pass ${price}`): OwnedPass => ({
  gamepassId: id,
  name,
  price,
  isForSale: true,
});

const screenButtons = (screen: QuestScreen) => screen.rows.flat();
/** Текст экрана целиком — с подробностями в цитатах; пробел в тысячах обычный. */
const whole = (screen: QuestScreen) => screenHtml(screen).replace(/\u00a0/g, " ");

/** Лимиты VK — потолок для КАЖДОГО экрана: он самый тесный из двух ботов. */
function expectFitsVk(screen: QuestScreen): void {
  expect(screen.rows.length).toBeLessThanOrEqual(6);
  expect(screenButtons(screen).length).toBeLessThanOrEqual(10);
  for (const row of screen.rows) expect(row.length).toBeLessThanOrEqual(5);
}

describe("экран результата", () => {
  test("всё готово: подтверждение, итог на руки и ни слова про создание", () => {
    const plan = planFromOwned(500, [pass("1", 715)]);
    const screen = questResultScreen({ amount: 500, nick: "Nick", plan, keyEnabled: true, wbCode: "ABC1234" });

    expect(plan.kind).toBe("ready");
    expect(screen.text).toContain("создавать ничего не нужно");
    expect(screen.text).toContain("на руки придёт <b>500 R$</b>");
    expect(screen.text).toMatch(/Аккаунт <b>Nick<\/b>.* ваш\?/);
    expect(screen.text).not.toMatch(/сделаем|Нужен/);
    expect(screenButtons(screen).map((b) => b.id)).toContain(QUEST.confirm);
    expectFitsVk(screen);
  });

  test("нечего выкупать: что создадим и ключ прямо в карточке, без «подтвердить»", () => {
    const plan = planFromOwned(1000, []);
    const screen = questResultScreen({ amount: 1000, nick: "Nick", plan, keyEnabled: true, wbCode: "ABC1234", gamesVisibility: "ok" });

    expect(plan.kind).toBe("empty");
    expect(screen.text).toContain("Нашли аккаунт Nick");
    expect(whole(screen)).toContain("Геймпасса на <b>1 000 R$</b> пока нет — сделаем за вас. Нужен только ключ из Roblox.");
    // Ключ — одна дверь: форма прямо здесь, кнопки «сделайте за меня» нет.
    expect(screen.rows[0][0].url).toBe(KEY_FORM_URL);
    expect(screen.picture).toBe("keySteps");
    // Списка найденного нет: находить было нечего.
    expect(screen.text).not.toContain("Берём ваш геймпасс");
    const ids = screenButtons(screen).map((b) => b.id);
    expect(ids).not.toContain(QUEST.confirm);
    expect(ids).not.toContain(QUEST.key);
    expect(ids).toContain(QUEST.passid);
    expectFitsVk(screen);
  });

  test("достраиваем по ключу: свой пасс засчитан, называем одну недостающую цену", () => {
    // 1500 закрывается пассом на 2143 — не хватает одного за 715: его можно и прислать, и сделать ключом.
    const plan = planFromOwned(2000, [pass("1", 2143)]);
    const screen = questResultScreen({ amount: 2000, nick: "Nick", plan, keyEnabled: true, wbCode: "ABC1234", owned: [pass("1", 2143)] });

    expect(plan.kind).toBe("build");
    expect(whole(screen)).toContain("Ваш геймпасс закрывает <b>1 500 R$</b> из 2 000. Не хватает ещё одного, за <b>715 R$</b> — сделаем его за вас.");
    expect(screen.text).toContain("Геймпасс за 715 R$ уже есть? Пришлите ссылку или номер.");
    expect(whole(screen)).not.toMatch(/2 ?858/);
    expectFitsVk(screen);
  });

  test("без ключа (флаг выключен) — по-старому: недостающее задачей и выбор способа", () => {
    const plan = planFromOwned(2000, [pass("1", 2143)]);
    const screen = questResultScreen({ amount: 2000, nick: "Nick", plan, keyEnabled: false, wbCode: "ABC1234" });
    expect(whole(screen)).toContain("Нужен ещё один геймпасс за <b>715 R$</b> — с него придёт 500 R$");
    expect(whole(screen)).not.toMatch(/ключ/i);
    expect(screenButtons(screen).map((b) => b.id)).toContain(QUEST.fork);
    expectFitsVk(screen);
  });

  test("карточка говорит, что проверили сами: год аккаунта, что в продаже, аватар над текстом", () => {
    const plan = planFromOwned(1000, [pass("1", 100), pass("2", 25)]);
    const screen = questResultScreen({
      amount: 1000, nick: "Player_2014", plan, keyEnabled: true, wbCode: "ABC1234", gamesVisibility: "ok",
      owned: [pass("1", 100), pass("2", 25)],
      account: { created: "2021-05-01T00:00:00Z", avatarUrl: "https://tr.rbxcdn.com/a.png", gamesCount: 3 },
    });
    expect(screen.text).toContain("<b>Нашли аккаунт Player_2014</b>, создан в 2021 году");
    expect(whole(screen)).toContain("В продаже есть геймпассы за 100 и 25 R$, а нужен на <b>1 000 R$</b>. Сделаем за вас.");
    expect(screen.previewUrl).toBe("https://tr.rbxcdn.com/a.png");
  });

  test("скрытые игры — не помеха, нет игры — создадим сами", () => {
    const hidden = questResultScreen({ amount: 1000, nick: "N", plan: planFromOwned(1000, []), keyEnabled: true, wbCode: "A", gamesVisibility: "hidden" });
    expect(hidden.text).toContain("Игры скрыты настройками Roblox, это не помеха");
    expect(hidden.text).not.toContain("пока нет");
    const none = questResultScreen({ amount: 1000, nick: "N", plan: planFromOwned(1000, []), keyEnabled: true, wbCode: "A", gamesVisibility: "none" });
    expect(none.text).toContain("Игры и геймпасса на");
    expect(none.text).toContain("Сделаем всё за вас");
  });

  test("ключ от аккаунта уже у нас — без кнопки «создать», бот делает сам", () => {
    const screen = questResultScreen({ amount: 1000, nick: "N", plan: planFromOwned(1000, []), keyEnabled: true, wbCode: "A", storedKey: true });
    expect(screen.text).toContain("Ключ от аккаунта <b>N</b> уже у нас");
    expect(screenButtons(screen).map((b) => b.id)).not.toContain(QUEST.keyStored);
    expectFitsVk(screen);
  });

  test("уже выставленный пасс засчитывается: 1200 = 500 (есть) + 700 (создать)", () => {
    // До 11.12.2026 части были кратны 500 (доноры), и пасс на 500 к заказу
    // 1200 не засчитывался. Выкуп идёт с сайта, огрызков нет — берём что есть.
    const plan = planFromOwned(1200, [pass("1", 715)]);
    expect(plan.kind).toBe("build");
    expect(targetsToCreate(plan).map((t) => t.amount)).toEqual([700]);
  });

  test("без пассов: до 1500 — один пасс, 2000 — пара 2143 + 715 (часть ≤ 1500)", () => {
    expect(targetsToCreate(planFromOwned(1000, [])).map((t) => t.price)).toEqual([1429]);
    expect(targetsToCreate(planFromOwned(2000, [])).map((t) => t.price)).toEqual([2143, 715]);
    // Крупного пасса не бывает ни у какого заказа: 5000 — куски по 1500 и остаток.
    expect(targetsToCreate(planFromOwned(5000, [])).map((t) => t.price)).toEqual([2143, 2143, 2143, 715]);
  });

  test("два пасса по 1000 на заказ 2000 — набор, ничего не создаём", () => {
    const plan = planFromOwned(2000, [pass("1", 1429), pass("2", 1429)]);
    expect(plan.kind === "ready" || plan.kind === "assembled").toBe(true);
    expect(plan.kind === "empty" ? [] : plan.parts.map((p) => p.amount)).toEqual([1000, 1000]);
  });

  test("набор из нескольких частей показывается по строкам с суммой на руки", () => {
    // 2000 = 1500 + 500 по SPLIT_PLANS; оба пасса у покупателя уже есть.
    const plan = planFromOwned(2000, [pass("1", 2143), pass("2", 715)]);
    const screen = questResultScreen({ amount: 2000, nick: "Nick", plan, keyEnabled: true, wbCode: "ABC1234" });

    expect(plan.kind === "ready" || plan.kind === "assembled").toBe(true);
    expect(whole(screen)).toContain("Заказ на <b>2 000 R$</b> соберём из ваших геймпассов:");
    expect(whole(screen)).toContain("1. «Pass 2143» за 2 143 R$ → <b>1 500 R$</b> на руки");
    expect(whole(screen)).toContain("2. «Pass 715» за 715 R$ → <b>500 R$</b> на руки");
    expectFitsVk(screen);
  });
});

describe("экран выбора способа", () => {
  const targets = [{ price: 1429, amount: 1000 }];

  test("три двери, когда метод по ключу включён", () => {
    const screen = questForkScreen({ targets, keyEnabled: true, wbCode: "ABC1234", nick: "Nick" });
    const ids = screenButtons(screen).map((b) => b.id);
    expect(ids).toContain("url");        // инструкция
    expect(ids).toContain(QUEST.key);    // сделаем за вас
    expect(ids).toContain(QUEST.passid); // уже есть
    // Ключ — первым (владелец, 25.12.2026).
    expect(ids[0]).toBe(QUEST.key);
    expectFitsVk(screen);
  });

  test("выключенный флаг убирает и кнопку, и обещание в тексте", () => {
    const screen = questForkScreen({ targets, keyEnabled: false, wbCode: "ABC1234", nick: "Nick" });
    expect(screenButtons(screen).map((b) => b.id)).not.toContain(QUEST.key);
    expect(screen.text).toContain("Сделаю сам");
    expect(screen.text).not.toMatch(/Сделайте за меня|зелёную/);
    expectFitsVk(screen);
  });

  test("привязанный ключ делает первой дверью «создать за меня»", () => {
    // Ради этого ключи и хранятся: человеку, который привязал ключ в кабинете,
    // идти в Roblox больше не нужно ни разу.
    const screen = questForkScreen({ targets, keyEnabled: true, wbCode: "ABC1234", nick: "Nick", storedKey: true });
    const ids = screenButtons(screen).map((b) => b.id);
    expect(ids[0]).toBe(QUEST.keyStored);
    // Второй кнопки «пришли ключ» при этом нет — он уже прислан.
    expect(ids).not.toContain(QUEST.key);
    expect(screen.text).toContain("ключ уже у нас");
    expectFitsVk(screen);
  });

  test("ссылка на инструкцию персональная: несёт код заказа и ник", () => {
    const screen = questForkScreen({ targets, keyEnabled: true, wbCode: "ABC1234", nick: "Nick" });
    const url = screenButtons(screen).find((b) => b.id === "url")?.url ?? "";
    expect(url).toContain("code=ABC1234");
    expect(url).toContain("username=Nick");
  });
});

describe("ветка ключа", () => {
  const screen = questKeyScreen({ targets: [{ price: 1429, amount: 1000 }] });

  test("первой — форма с готовыми правами, руками — запасной путь", () => {
    expect(screen.rows[0][0]).toMatchObject({ url: KEY_FORM_URL, tone: "positive" });
    expect(screenButtons(screen).map((b) => b.id)).toContain(QUEST.keyAlbum);
    expect(whole(screen)).toContain("ключ делается и в приложении Roblox");
    expect(whole(screen)).not.toContain("Select API System");
  });

  test("сверху — одно действие словами, без названий прав Roblox", () => {
    expect(screen.text).not.toMatch(/write|universe|API|scope/i);
    expect(plainText(screen.text).length).toBeLessThan(420);
    expect(screen.picture).toBe("keySteps");
  });

  test("обещает сумму, а состав набора не расписывает", () => {
    expect(whole(screen)).toContain("1 000 R$");
    expect(whole(screen)).not.toContain("1429");
  });

  test("говорит, что пароль Roblox не нужен, и не просит удалять сообщение с ключом", () => {
    expect(whole(screen)).toContain("Только на сайте Roblox, мы его не видим и не спросим");
    expect(whole(screen)).not.toMatch(/удалим|удалите/);
  });

  test("про хранение ключа сказано честно: храним, чтобы поправить пасс", () => {
    expect(whole(screen)).toMatch(/храним/i);
  });

  test("влезает в клавиатуру VK", () => expectFitsVk(screen));

  /**
   * Кнопка «те же шаги с картинками» вела на `#key` — якоря с таким именем на
   * странице нет и не было, и человек попадал в начало проверки ника, то есть
   * ровно в экран, из которого только что ушёл за ключом. Ветку открывает
   * `?stage=key`; на якорь она больше не опирается.
   */
  test("ссылку можно забрать в свой браузер: TG — кнопкой, ВК — текстом", () => {
    const copy = screenButtons(screen).find((b) => b.id === "copy");
    expect(copy?.copy).toBe(KEY_FORM_URL);
    expect(KEY_FORM_URL.length).toBeLessThanOrEqual(256); // предел `copy_text`
    const vk = withoutCopyButtons(screen);
    expect(vk.rows.flat().some((b) => b.copy)).toBe(false);
    // В тексте — короткий адрес на нашем сайте: он ведёт на ту же форму (`src/app/key/route.ts`).
    expect(screenPlain(vk)).toContain(KEY_SHORT_URL);
    expect(screenPlain(vk).length).toBeLessThanOrEqual(4096);
  });

  test("безопасность — фактами: не пишем, что у нас ничего не остаётся", () => {
    expect(whole(screen)).toMatch(/потратить робуксы|войти в аккаунт/i);
    expect(whole(screen)).not.toMatch(/не хран|не оста[её]тся/i);
  });

  test("шаги руками на сайте открывают ветку ключа, а не начало проверки", () => {
    const url = screenButtons(keyManualScreen({ wbCode: "ABC1234", nick: "Nick" })).find((b) => b.label.includes("на сайте"))?.url ?? "";
    expect(url).toContain("stage=key");
    expect(url).not.toContain("#");
    expect(url).toContain("code=ABC1234");
  });
});

describe("ник не найден", () => {
  const screen = questNoAccountScreen({ nick: "Nope", wbCode: "ABC1234" });

  test("ведёт к повторному вводу и к запасному входу по Pass ID", () => {
    const ids = screenButtons(screen).map((b) => b.id);
    expect(ids).toContain(QUEST.nick);
    expect(ids).toContain(QUEST.passid);
    expectFitsVk(screen);
  });
});

describe("plainText", () => {
  test("снимает разметку для VK, оставляя текст целым", () => {
    expect(plainText("<b>Пасс</b> на <code>715</code> R$")).toBe("Пасс на 715 R$");
  });

  test("ни один экран не оставляет VK видимых тегов", () => {
    const screens = [
      questResultScreen({ amount: 1000, nick: "N", plan: planFromOwned(1000, []), keyEnabled: true, wbCode: "ABC1234" }),
      questForkScreen({ targets: [{ price: 1429, amount: 1000 }], keyEnabled: true, wbCode: "ABC1234" }),
      questKeyScreen({ targets: [{ price: 1429, amount: 1000 }] }),
      questNoAccountScreen({ nick: "N", wbCode: "ABC1234" }),
    ];
    for (const screen of screens) expect(screenPlain(screen)).not.toMatch(/<\/?[a-z]/i);
  });
});

describe("что создаём по ключу", () => {
  test("мелочь в план не идёт, по ключу — стандартные пассы (1500 + 500)", () => {
    // Живой случай 07.09.2026 (TST2000): пасс на 20 R$ (14 на руки) засчитывался
    // и выходила пара «2838 + 20» — отдельный выкуп ради 14 робуксов. Часть
    // набора — от 100 R$ (MIN_AUTO_PART_ROBUX).
    const junk = planFromOwned(2000, [pass("junk", 20, "Мелочь")]);
    expect(targetsToCreate(junk).map((t) => t.price)).toEqual([2143, 715]);

    // Владелец 14.12.2026: по ключу — пассы 200/300/500/1000/1500 на руки.
    expect(createTargetsFor(2000).map((t) => t.price)).toEqual([2143, 715]);
    expect(createTargetsFor(2000).map((t) => t.amount)).toEqual([1500, 500]);
    expect(createTargetsFor(800).map((t) => t.amount)).toEqual([500, 300]);
  });

  test("созданный набор вытесняет мелочь из плана заказа", () => {
    const owned = [
      pass("junk", 20, "Мелочь"),
      ...createTargetsFor(2000).map((t, i) => pass(`new${i}`, t.price, "RobloxBank")),
    ];
    const plan = planFromOwned(2000, owned);
    expect(plan.kind).toBe("ready");
    const parts = plan.kind === "empty" ? [] : plan.parts;
    // Созданный набор собирается целиком, мелочь не берётся вовсе.
    expect(parts.map((p) => p.amount)).toEqual([1500, 500]);
    expect(parts.some((p) => p.gamepassId === "junk")).toBe(false);
  });

});

describe("права ключа галочками", () => {
  const { keyRightsLines, questKeyFailScreen } = jest.requireActual("../gamepass-quest") as typeof import("../gamepass-quest");
  const { keyCreateVerdict } = jest.requireActual("../gamepass-create-messages") as typeof import("../gamepass-create-messages");

  test("соседнее право с точкой — ✗ и что стоит вместо нужного", () => {
    const lines = keyRightsLines(["game-pass:write", "universe.audience-restriction:write"]);
    expect(lines).toContain("✓ <code>game-pass:write</code>");
    expect(lines).toContain("✗ <code>universe:write</code> — стоит <code>universe.audience-restriction:write</code>");
  });

  test("всё на месте или Roblox не ответил — галочек нет", () => {
    expect(keyRightsLines(["game-pass:write", "universe:write"])).toEqual([]);
    expect(keyRightsLines(undefined)).toEqual([]);
  });

  test("экран отказа: сверху — новый ключ по форме, галочки — в цитате, «Готово — проверить» сохранённым ключом", () => {
    const verdict = { ...keyCreateVerdict("scope_wrong_universe"), saved: true };
    const screen = questKeyFailScreen({ verdict, wbCode: "ABC1234", scopes: ["game-pass:write", "legacy-universes:write"] });
    expect(screen.text).toContain("не хватает одной галочки");
    expect(screen.text).not.toContain("<code>");
    expect(whole(screen)).toContain("✗ <code>universe:write</code>");
    expect(screen.rows[0][0].url).toBe(KEY_FORM_URL);
    expect(screen.rows.flat().map((b) => b.label)).toContain(KEY_RECHECK_LABEL);
  });
});
