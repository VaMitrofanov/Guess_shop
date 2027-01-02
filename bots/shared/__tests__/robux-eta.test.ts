import { robuxWaitShort, robuxWaitText } from "../robux-wait";
import { WB_CHAT_MESSAGE_MAX } from "../wb-gate-link";
import {
  checkPendingScreen, notBoughtYetLine, pendingFineScreen, pendingPhotoScreen, screenshotAgainScreen, screenshotFineScreen, screenshotScreen, wherePendingScreen,
  whereRobuxAgainScreen, whereRobuxScreen, whatPhotoScreen,
} from "../flows/pending";
import { FLOW, type FlowScreen } from "../flows/screen";
import { screenHtml, screenPlain } from "../screen-look";
import {
  buildRobuxEtaWbChat,
  WB_CODES_ARTICLE,
  isArrivalQuestion,
  isRepeatEtaQuestion,
  isRobuxQuestion,
  loadRobuxEtaOrders,
  selfCheckTarget,
  selfCheckButtons,
  intakeNeedsScreenshot,
  ROBUX_LOW_PENDING_CONTEXT,
  PENDING_INFO_URL,
  NO_ROBUX_BUTTON,
  robuxSurveyText,
  surveyButtons,
  SURVEY_CMD,
  ROBUX_CONFIRM,
  robuxConfirmText,
  PHOTO_KIND_CMD,
  PHOTO_KIND_BUTTONS,
  type RobuxEtaDb,
} from "../robux-eta";

const H = 3_600_000;
const D = 24 * H;
// 18 октября 2026, 12:00 МСК
const BOUGHT = new Date("2026-10-18T09:00:00Z");

/** Срок не называем нигде (26.10.2026): Roblox стал держать Pending дольше 7 дней. */
// 15.11.2026: разрешён ровно один ориентир — фраза `robuxWaitText` («до 30 дней», у части 5–7); таймеры и даты по-прежнему нельзя.
const stripWait = (t: string) => [robuxWaitText("ty"), robuxWaitText("vy"), robuxWaitShort()].reduce((acc, w) => acc.split(w).join(""), t);
/** Всё, что прочтёт человек: в Telegram, во ВК и на кнопках. */
const all = (screen: FlowScreen): string => `${screenHtml(screen)}\n${screenPlain(screen)}\n${labels(screen).join("\n")}`.replace(/\u00a0/g, " ");
const labels = (screen: FlowScreen): string[] => (screen.rows ?? []).flat().map((b) => b.label);
const ids = (screen: FlowScreen): string[] => (screen.rows ?? []).flat().map((b) => b.id);
const NO_DEADLINE = /\d\s*(?:[–-]\s*\d+\s*)?(?:дн|дня|дней|сут)|ориентир|осталось|срок (?:прош|вышел)|▰|▱/i;

describe("распознавание «где мои робуксы?»", () => {
  it.each([
    "где мои робуксы",
    "Где робуксы???",
    "когда придут робуксы",
    "робуксов нет",
    "не пришли робаксы",
    "а где мои рб",
    "robux не пришли",
    "почему не зачислили",
    "баланс пустой, где деньги?",
    "сколько ещё ждать робуксы",
    "робуксы пришли?",
    "Pending всё ещё висит, долго ещё?",
  ])("да: %s", (t) => expect(isRobuxQuestion(t)).toBe(true));

  it.each([
    "робуксы пришли, спасибо!",
    "Robux_King",
    "привет",
    "где мой геймпасс",
    "https://www.roblox.com/game-pass/123456/robux",
    "спасибо большое",
    "хочу купить 1000 робуксов",
  ])("нет: %s", (t) => expect(isRobuxQuestion(t)).toBe(false));
});

describe("ответ", () => {
  const now = new Date(BOUGHT.getTime() + 5 * D + H);
  const late = new Date(BOUGHT.getTime() + 20 * D);

  it("один заказ: робуксы уже в Roblox, дата выкупа, сколько искать в строке — без срока", () => {
    for (const at of [now, late]) {
      const text = all(whereRobuxScreen([{ amount: 1200, completedAt: BOUGHT }], at)!);
      expect(text).toContain("1 200 R$ уже в Roblox");
      expect(text).toContain("18 октября");
      expect(text).toContain("С нашей стороны всё сделано");
      expect(text).toContain("переведёт сам Roblox");
      expect(text).toContain("Там 1 200 или больше");
      expect(text).toContain("Ожидание робуксов");
      expect(text).toContain("в приложении Roblox этой страницы нет");
      expect(stripWait(text)).not.toMatch(NO_DEADLINE);
    }
  });

  it("под ответом: поступили, посмотреть, робуксов нет, почему так", () => {
    const screen = whereRobuxScreen([{ amount: 500, completedAt: BOUGHT }], now)!;
    expect(labels(screen)).toEqual([ROBUX_CONFIRM.label, "🔍 Посмотреть", NO_ROBUX_BUTTON, "📖 Почему так"]);
    expect((screen.rows ?? []).flat().map((b) => b.url).filter(Boolean)).toContain(PENDING_INFO_URL);
    expect(screen.picture).toBe("pendingRow");
  });

  it("несколько заказов — строка на каждый, свежий сверху", () => {
    const text = all(whereRobuxScreen([
      { amount: 500, completedAt: new Date(BOUGHT.getTime() - 3 * D) },
      { amount: 1200, completedAt: BOUGHT },
    ], now)!);
    expect(text.indexOf("1 200 R$")).toBeLessThan(text.indexOf("500 R$"));
    expect(stripWait(text)).not.toMatch(NO_DEADLINE);
  });

  it("выкуп старше 30 дней — вопрос не сюда", () => {
    expect(whereRobuxScreen([{ amount: 500, completedAt: BOUGHT }], new Date(BOUGHT.getTime() + 31 * D))).toBeNull();
  });

  it("короткий повтор и текст для чата WB — без срока, WB без разметки", () => {
    const again = all(whereRobuxAgainScreen());
    expect(again).toContain("С нашей стороны всё сделано");
    expect(stripWait(again)).not.toMatch(NO_DEADLINE);
    const wb = buildRobuxEtaWbChat([{ amount: 1200, completedAt: BOUGHT }], late)!;
    expect(wb.text).not.toMatch(/https?:|<b>/);
    expect(wb.text).toContain("С нашей стороны всё сделано");
    expect(stripWait(wb.text)).not.toMatch(NO_DEADLINE);
  });

  it("заказ ещё не выкуплен — говорим об этом, а не про Pending", () => {
    expect(notBoughtYetLine).toContain("ещё в работе");
    expect(notBoughtYetLine).not.toContain("Pending");
  });

  it("ответ для чата WB влезает в лимит WB 1000 символов — вместе с промо кодов (21.11.2026)", () => {
    // 19–21.11 текст был 1255 символов, WB отклонял каждую отправку.
    for (const amount of [200, 1200, 10000]) {
      const wb = buildRobuxEtaWbChat([{ amount, completedAt: new Date("2026-09-16T10:00:00Z") }], new Date("2026-09-20T10:00:00Z"))!;
      expect(wb.text.length).toBeLessThanOrEqual(WB_CHAT_MESSAGE_MAX);
      expect(wb.text).toContain(WB_CODES_ARTICLE);
    }
  });

  it("вопросы из живого чата WB распознаются (21.11.2026)", () => {
    for (const t of ["Через сколько дней придут робуксы", "Пришлите робуксы", "Где робуксы уже больше 7 дней прошло"]) {
      expect(isArrivalQuestion(t)).toBe(true);
    }
    expect(isArrivalQuestion("Робуксы пришли, спасибо")).toBe(false);
  });

  it("повтор в течение 10 минут распознаётся", () => {
    const t = 1_000_000_000;
    expect(isRepeatEtaQuestion("test:1", t)).toBe(false);
    expect(isRepeatEtaQuestion("test:1", t + 60_000)).toBe(true);
    expect(isRepeatEtaQuestion("test:1", t + 60_000 + 11 * 60_000)).toBe(false);
  });
});

describe("выборка заказов", () => {
  function fakeDb(rows: Array<{ amount: number; completedAt: Date | null }>, newerActive: boolean): RobuxEtaDb {
    return {
      wbOrder: {
        findMany: async () => rows,
        findFirst: async () => (newerActive ? { createdAt: new Date() } : null),
      },
    };
  }

  it("есть выкуп — отдаёт заказы", async () => {
    await expect(loadRobuxEtaOrders(fakeDb([{ amount: 1200, completedAt: BOUGHT }], false), "u")).resolves.toHaveLength(1);
  });

  it("после выкупа есть заказ в работе — таймер не к месту", async () => {
    await expect(loadRobuxEtaOrders(fakeDb([{ amount: 1200, completedAt: BOUGHT }], true), "u")).resolves.toBeNull();
  });

  it("выкупов нет — null", async () => {
    await expect(loadRobuxEtaOrders(fakeDb([], false), "u")).resolves.toBeNull();
  });
});

describe("барьер перед поддержкой", () => {
  it.each([
    "когда придут?",
    "ничего не пришло",
    "где мой заказ",
    "почему до сих пор не получил",
    "ребёнок так и не получил робуксы",
    "Ничего не получается: робуксы где?",
  ])("вопрос о поступлении без слова «робуксы»: %s", (t) => expect(isArrivalQuestion(t)).toBe(true));

  it.each([
    "получил, спасибо",
    "пришло всё, спасибо большое",
    "хочу заказать ещё",
    "у меня не открывается инструкция, что делать?",
    // «Не получается» — застрял, а не ждёт: у того, чей прошлый заказ выкуплен,
    // автоответ про Pending уходил вместо помощи с новым.
    "Второй заказ не получается!!",
    "Ничего не получилось, что делать?",
    "а код когда получится отправить?",
    // Спор о деньгах или сумме.
    "Робуксы не пришли, верните деньги",
    "На место 1200 робуксов пришло 200, требую возврата средств",
    "Пришло вместо 1000 только 200?",
  ])("не вопрос о поступлении: %s", (t) => expect(isArrivalQuestion(t)).toBe(false));

  it("проверка спрашивает аккаунт и строку, ответ «там столько» не зовёт поддержку", () => {
    expect(all(checkPendingScreen())).toContain("тот аккаунт");
    expect(all(checkPendingScreen())).toContain("Pending Robux");
    expect(all(pendingFineScreen())).not.toMatch(/менеджер|поддержк/i);
  });

  it("«там столько» — всё в порядке, без срока", () => {
    expect(stripWait(all(pendingFineScreen()))).not.toMatch(NO_DEADLINE);
    expect(all(pendingFineScreen())).toContain("С нашей стороны всё сделано");
  });
});

describe("самопроверка по числу в Pending (24.10.2026)", () => {
  it("спрашивает ЧИСЛО и называет номинал и аккаунт", () => {
    // Строка есть у всех и всегда, просто с нулём — «есть ли она» спрашивать нельзя.
    for (const screen of [checkPendingScreen({ amount: 1000, robloxUsername: "Kid123" }), wherePendingScreen({ amount: 1000, robloxUsername: "Kid123" })]) {
      const t = all(screen);
      expect(t).toContain("Pending Robux");
      expect(t).toMatch(/Какое (?:число|там число)/);
      expect(t).toContain("✅ 1000 или больше");
      expect(t).toContain("❌ Меньше 1000 или 0");
      expect(t).toContain("Kid123");
      expect(ids(screen).slice(0, 2)).toEqual([FLOW.robuxEnough, FLOW.robuxLow]);
    }
  });

  it("ник с угловой скобкой разметку не ломает", () => {
    expect(screenHtml(checkPendingScreen({ robloxUsername: "<b>x" }))).toContain("&lt;b&gt;x");
    expect(screenHtml(screenshotScreen({ robloxUsername: "<b>x" }))).toContain("&lt;b&gt;x");
  });

  it("кнопки помещаются в лимит VK (40 символов) даже на 10 000", () => {
    const btn = selfCheckButtons({ amount: 10000 });
    for (const label of Object.values(btn)) expect(label.length).toBeLessThanOrEqual(40);
    expect(btn.low).toContain("10000");
  });

  it("«меньше номинала» принимается только со скриншотом", () => {
    expect(intakeNeedsScreenshot(ROBUX_LOW_PENDING_CONTEXT)).toBe(true);
    expect(intakeNeedsScreenshot("robux_overdue")).toBe(false);
    expect(intakeNeedsScreenshot(undefined)).toBe(false);
    expect(all(screenshotScreen())).toMatch(/скриншот/i);
    expect(all(screenshotScreen())).toContain("«отмена»");
    expect(all(screenshotAgainScreen())).toContain("«отмена»");
  });

  it("проверяем самый свежий выкуп", () => {
    const now = new Date(BOUGHT.getTime() + 9 * D);
    const fresh = { amount: 500, completedAt: new Date(now.getTime() - D) };
    const old = { amount: 1000, completedAt: BOUGHT };
    expect(selfCheckTarget([old, fresh], now)?.amount).toBe(500);
    expect(selfCheckTarget([], now)).toBeNull();
  });

  it("скриншот прочитали сами: называем сумму и просим нажать «поступили»", () => {
    const screen = screenshotFineScreen(1000);
    expect(all(screen)).toContain("в Pending 1 000 R$");
    expect(ids(screen)).toEqual([ROBUX_CONFIRM.command]);
  });
});

describe("опрос «пришли ли робуксы?» (26.10.2026)", () => {
  it("акцент: робуксы в Pending ИЛИ на балансе; без срока", () => {
    const t = robuxSurveyText("html", 800);
    expect(t).toContain("в Pending или уже на балансе");
    expect(t).toContain("800 или больше");
    expect(stripWait(t)).not.toMatch(NO_DEADLINE);
    expect(robuxSurveyText("plain", 800)).not.toContain("<b>");
  });

  it("кнопки влезают в лимит VK и не совпадают с командами самопроверки", () => {
    for (const label of Object.values(surveyButtons(10000))) expect(label.length).toBeLessThanOrEqual(40);
    expect(Object.values(SURVEY_CMD)).not.toContain("rbx_pend");
    expect(Object.values(SURVEY_CMD)).not.toContain("rbx_low");
  });
});

describe("«что на скриншоте?» (26.10.2026, YS3NU3X)", () => {
  it("вопрос называет оба варианта, ответ про Pending — без срока и с самопроверкой", () => {
    expect(ids(whatPhotoScreen())).toEqual([PHOTO_KIND_CMD.review, PHOTO_KIND_CMD.pending]);
    expect(labels(whatPhotoScreen())).toEqual(["💬 Отзыв на WB", "💎 Робуксы в Pending"]);
    const a = all(pendingPhotoScreen());
    expect(stripWait(a)).not.toMatch(NO_DEADLINE);
    expect(a).toContain(NO_ROBUX_BUTTON);
  });

  it("кнопки влезают в лимит VK и не пересекаются с другими командами", () => {
    for (const l of Object.values(PHOTO_KIND_BUTTONS)) expect(l.length).toBeLessThanOrEqual(40);
    for (const c of Object.values(PHOTO_KIND_CMD)) expect(Object.values(SURVEY_CMD)).not.toContain(c);
  });
});

describe("«✅ Робуксы поступили» (27.10.2026)", () => {
  it("кнопка — та же команда, что «уже на балансе» в опросе, и влезает в VK", () => {
    expect(ROBUX_CONFIRM.command).toBe(SURVEY_CMD.got);
    expect(ROBUX_CONFIRM.label.length).toBeLessThanOrEqual(40);
  });

  it("просьба нажать есть в ответе «где робуксы?», в «в Pending — всё ок» и в рассылке; срока нет", () => {
    const eta = whereRobuxScreen([{ amount: 800, completedAt: BOUGHT }], new Date(BOUGHT.getTime() + D))!;
    for (const screen of [eta, whereRobuxAgainScreen(), pendingFineScreen(), pendingPhotoScreen()]) expect(ids(screen)).toContain(ROBUX_CONFIRM.command);
    const t = robuxConfirmText("html", 800);
    expect(t).toContain("800 R$");
    expect(stripWait(t)).not.toMatch(NO_DEADLINE);
  });
});

it("подтверждение Pending не просит отзыв до зачисления", () => {
  expect(all(pendingFineScreen())).not.toMatch(/отзыв|бонус|Wildberries/i);
  expect(all(pendingFineScreen())).toContain(ROBUX_CONFIRM.label);
});
