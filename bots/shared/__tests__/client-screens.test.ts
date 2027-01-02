/**
 * Каждое сообщение клиенту — короткое, понятное и доходит целиком.
 *
 * Владелец, 27.12.2026, про прежние шаги ключа: «огромное, бездушное,
 * интуитивно непонятное, техническое». Здесь то, что легко потерять при
 * следующей правке слов; сами примеры — `testing/client-screens.ts`.
 */

jest.mock("../db", () => ({ db: {} }));

import { existsSync } from "node:fs";
import { join } from "node:path";

import { CAPTION_MAX, SCREEN_PICTURE_FILES, plainText, screenHtml, screenPlain } from "../screen-look";
import { clientScreens, type ScreenExample } from "../testing/client-screens";
import { telegramHtmlErrors } from "../testing/notice";
import { VK_LABEL_MAX } from "../vk-kb";

const SCREENS = clientScreens();
const ROOT = join(__dirname, "../../..");
const rowsOf = (s: ScreenExample) => (s.screen.rows ?? []).map((row) => row.filter((b) => !b.copy)).filter((row) => row.length > 0);

/** Что нарушает правило: `имя экрана — чем`. Пустой список — всё хорошо. */
const broken = (check: (s: ScreenExample) => string | null | undefined | false): string[] =>
  SCREENS.flatMap((s) => {
    const why = check(s);
    return why ? [`${s.id} — ${why}`] : [];
  });

it("у каждого примера своё имя", () => {
  expect(new Set(SCREENS.map((s) => s.id)).size).toBe(SCREENS.length);
});

describe("доходит целиком", () => {
  it("Telegram примет разметку", () => {
    expect(broken((s) => telegramHtmlErrors(screenHtml(s.screen)).join("; "))).toEqual([]);
  });

  it("текст влезает в подпись под картинкой", () => {
    expect(broken((s) => {
      const length = plainText(screenHtml(s.screen)).length;
      return s.screen.picture && length > CAPTION_MAX && `${length} знаков`;
    })).toEqual([]);
  });

  it("картинка есть у ботов, а если экран шлёт и сайт — то и у него", () => {
    for (const file of Object.values(SCREEN_PICTURE_FILES)) expect(existsSync(join(ROOT, "bots/shared/assets/brand", file))).toBe(true);
    for (const name of ["codeActive", "passAccepted", "orderDone"] as const) expect(existsSync(join(ROOT, "public/brand", SCREEN_PICTURE_FILES[name]))).toBe(true);
  });

  it("клавиатура влезает в ВК: 6 рядов, 10 кнопок, 5 в ряду, подпись до 40 знаков", () => {
    // Меню вопросов Telegram в ВК не уходит: у того своё, на двух страницах.
    expect(broken((s) => {
      const rows = s.id.endsWith(":TG") ? [] : rowsOf(s);
      const long = rows.flat().find((b) => b.label.length > VK_LABEL_MAX);
      return (rows.length > 6 && `${rows.length} рядов`) || (rows.flat().length > 10 && `${rows.flat().length} кнопок`)
        || (rows.some((row) => row.length > 5) && "больше 5 в ряду") || (long && `«${long.label}»`);
    })).toEqual([]);
  });

  it("в ВК нет ни тегов, ни сущностей", () => {
    expect(broken((s) => /<\/?[a-z]|&(?:amp|lt|gt|nbsp);/i.exec(screenPlain(s.screen))?.[0])).toEqual([]);
  });
});

describe("понятно с первого взгляда", () => {
  /** Видимый текст без выделенного. */
  const bare = (s: ScreenExample) => plainText(s.screen.text.replace(/<b>[^<]*<\/b>|<code>[^<]*<\/code>/g, ""));

  it("видимый текст короткий: подробности — в свёрнутой цитате", () => {
    expect(broken((s) => {
      const text = plainText(s.screen.text);
      const lines = text.split("\n").filter(Boolean).length;
      return (text.length > 560 && `${text.length} знаков`) || (lines > 11 && `${lines} строк`);
    })).toEqual([]);
  });

  it("зелёная кнопка — одна", () => {
    expect(broken((s) => rowsOf(s).flat().filter((b) => b.tone === "positive").length > 1 && "зелёных больше одной")).toEqual([]);
  });

  it("в видимом тексте нет технических слов — кроме тех, что стоят на экране Roblox (они выделены)", () => {
    const TECH = /\b(?:Asset ID|API|scope|universe|inventory|write|read|HTTP|OAuth|payload|MOD|ERROR|PENDING|undefined|null|NaN)\b/;
    expect(broken((s) => TECH.exec(bare(s))?.[0])).toEqual([]);
  });

  it("названия из Roblox выделены — их ищут глазами на экране", () => {
    const NAMES = ["Sales", "Item for sale", "Managed pricing", "Save Changes", "Monetization", "Passes", "Pass ID"];
    expect(broken((s) => NAMES.find((name) => bare(s).includes(name)))).toEqual([]);
  });
});

describe("не говорит лишнего", () => {
  const all = (s: ScreenExample) => `${screenHtml(s.screen)}\n${screenPlain(s.screen)}\n${(s.screen.rows ?? []).flat().map((b) => b.label).join("\n")}`;

  it("внутренних кодов заказа клиент не видит", () => {
    expect(broken((s) => /\b(?:DIR|MN|AV|CODE)-[A-Z0-9]+/.exec(all(s))?.[0])).toEqual([]);
  });

  it("срок зачисления и выкупа не называем", () => {
    // Срок бывает только у бонуса — он сгорает; «пара минут» — сколько занимает шаг самого человека.
    const DEADLINE = /\d+\s*[–-]?\s*\d*\s*(?:дн|сут|час)|сут(?:ок|ки)|рабочих/i;
    // «создан 2 дня назад» в меню — возраст заказа, а не обещание.
    expect(broken((s) => !/bonus/.test(s.id) && DEADLINE.exec(all(s).replace(/создан [^·\n]+ назад/g, ""))?.[0])).toEqual([]);
  });

  it("не учим открывать игру: закрытая выкупу не мешает", () => {
    expect(broken((s) => /откройте (?:игру|плейс)|сделайте (?:игру|плейс) (?:публичн|открыт)/i.exec(all(s))?.[0])).toEqual([]);
  });

  it("геймпасс — не «товар» и не «платная вещь»", () => {
    expect(broken((s) => /товар|платн\S* вещ/i.exec(all(s))?.[0])).toEqual([]);
  });
});
