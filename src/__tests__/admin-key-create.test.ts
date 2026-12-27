/**
 * 🔑 Админ вставляет ключ покупателя за него (`create-gamepass-by-key`).
 *
 * Владелец, 18.10.2026: «очень часто они кидают ключ нам, а не боту, проще
 * самим его вставить в заказ и сделать все за них». Ядро создания пассов уже
 * жило в проде (28 % заказов за 30 дней закрывались ключом) — новым был только
 * вход для админа. Тест сторожит то, что в этом входе легко потерять:
 *
 *  • гейты: заморозка, неоплаченный прямой, статус, рейт-лимит, флаг;
 *  • порядок после создания (решение владельца О1): сначала карточка НАМ —
 *    «убедиться, что реально создалось», — потом заказ и уже потом клиент;
 *  • ключ не возвращается наружу ни одним ответом.
 */

import { readFileSync } from "fs";
import { join } from "path";

import { keyCreatedNotice, passNeedsHands } from "@/lib/gamepass-key-admin-notify";
import { passCreatedScreen } from "../../bots/shared/client-notices";
import { screenPlain } from "../../bots/shared/screen-look";
import { noticeText, telegramHtmlErrors } from "../../bots/shared/testing/notice";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const route = read("src/app/api/twa/orders/route.ts");

/** Тело действия: от его `if` до следующего действия роута. */
const block = route.slice(
  route.indexOf('action === "create-gamepass-by-key"'),
  route.indexOf('action === "order-events"'),
);

describe("гейты действия", () => {
  it("действие существует и живёт в общем роуте админки", () => {
    expect(block.length).toBeGreaterThan(500);
    // `/api/admin/orders` реэкспортирует POST — обе админки получают действие
    // сразу, без второй двери к деньгам.
    expect(read("src/app/api/admin/orders/route.ts")).toContain('export { GET, POST } from "@/app/api/twa/orders/route"');
  });

  it("выключенный флаг автосоздания закрывает действие", () => {
    expect(block).toContain("gamepassAutocreateEnabled()");
  });

  it("❄️ заморозка запрещает — привязка ставит заказ в очередь выкупа", () => {
    expect(block).toContain("assertOrderBuyable(prisma, orderId");
  });

  it("неоплаченный прямой заказ до выкупа не доходит", () => {
    expect(block).toContain("UNPAID_DIR_ERROR");
  });

  it("статусы — те же, что у привязки геймпасса", () => {
    expect(block).toContain('const KEYABLE = ["AWAITING_GAMEPASS", "REJECTED", "ERROR", "PENDING"]');
  });

  it("рейт-лимит: каждый шаг ходит в Roblox через мост", () => {
    expect(block).toContain("rateLimit(`admin-key:");
  });

  it("выкупленную часть разбиения новыми пассами не перетирают", () => {
    expect(block).toContain("splitParts.some((p) => p.purchasedAt)");
  });

  it("замена уже привязанного пасса — только по явному флагу", () => {
    expect(block).toContain("body.replace !== true");
  });
});

describe("порядок шагов", () => {
  const at = (needle: string) => {
    const index = block.indexOf(needle);
    expect(index).toBeGreaterThan(-1);
    return index;
  };

  it("dryRun ничего не создаёт — возврат до создания пассов", () => {
    expect(at("body.dryRun === true")).toBeLessThan(at("createPassesWithKey("));
  });

  it("ключ сперва проверяется мостом, и только потом создаются пассы", () => {
    expect(at("verifyGamePassKeyViaBridge(")).toBeLessThan(at("createPassesWithKey("));
  });

  /* Решение владельца О1: «сначала уведомлять нас чтобы убедиться, что реально
     создалось, а затем формировать заказ и увед клиенту». */
  it("созданное проверяется у Roblox, карточка админам уходит ДО правки заказа", () => {
    expect(at("resolveGamepassForBinding(String(pass.gamePassId)")).toBeLessThan(at("notifyAdminsKeyCreated("));
    expect(at("notifyAdminsKeyCreated(")).toBeLessThan(at("notifyGamepassCreatedForBuyer("));
  });

  it("клиенту пишут последним и только по готовому заказу", () => {
    const buyer = at("notifyGamepassCreatedForBuyer(");
    expect(block.slice(buyer - 200, buyer)).toContain("complete");
  });

  it("неполный набор в очередь выкупа не ставится", () => {
    expect(block).toContain("const complete = outcome.created.length === targets.length");
    // Неполный набор ставит только пасс: статус не меняется (`order-passes.test.ts`).
    expect(block.slice(at("putPassesOnOrder("))).toContain("partial: !complete");
  });

  it("заказ успели изменить, пока создавали пассы, — покупателю не пишем, админу говорим, какие пассы созданы", () => {
    expect(at("if (!put)")).toBeLessThan(at("notifyGamepassCreatedForBuyer("));
    expect(block).toContain("созданы, но к заказу не привязаны");
  });

  it("в ленте заказа видно, что ключ вводил менеджер", () => {
    expect(block).toContain('via: "admin-key"');
    expect(block).toContain("byAdmin: actor.displayName");
    expect(block).toContain("[КЛЮЧ-АДМИН");
  });

  it("ник из ответа Roblox ложится в заказ, если его не было", () => {
    expect(block).toContain("order.robloxUsername ? {} : { robloxUsername: confirmed }");
  });
});

describe("ключ не вытекает наружу", () => {
  /** Payload'ы всех ответов действия — ровно до закрывающей скобки вызова. */
  const responses = (() => {
    const out: string[] = [];
    let from = 0;
    for (;;) {
      const start = block.indexOf("NextResponse.json(", from);
      if (start === -1) break;
      let depth = 0;
      let end = start;
      for (let i = block.indexOf("(", start); i < block.length; i++) {
        if (block[i] === "(") depth++;
        else if (block[i] === ")") { depth--; if (depth === 0) { end = i + 1; break; } }
      }
      out.push(block.slice(start, end));
      from = end;
    }
    return out;
  })();

  it("действие отвечает несколько раз — проверяем каждый ответ", () => {
    expect(responses.length).toBeGreaterThanOrEqual(6);
  });

  it("ни один ответ не отдаёт ключ", () => {
    for (const payload of responses) {
      // `key` как поле ответа запрещён; `keyUserId`/`keyLimit`/`keyCookie` —
      // служебные имена, они полем ответа не являются.
      expect(payload).not.toMatch(/[{,]\s*key[,:}]/);
    }
  });

  it("ключ не пишется в логи — в журнал уходит только код отказа", () => {
    const logs = block.match(/console\.(log|warn|error)\([\s\S]*?\);/g) ?? [];
    expect(logs.length).toBeGreaterThan(0);
    // В журнал уходит код отказа и код заказа — но не значение ключа.
    for (const line of logs) expect(line).not.toMatch(/\$\{\s*key[\s.}]|\bkey\s*\)/);
  });
});

describe("карточка админам «реально ли создалось»", () => {
  const card = (input: Parameters<typeof keyCreatedNotice>[0]) => noticeText(keyCreatedNotice(input));
  const base = {
    wbCode: "VGAA3F2",
    amount: 1000,
    nick: "lox23_limon",
    adminName: "Дью",
    attached: true,
  };

  it("называет каждый пасс и то, что про него сказал Roblox", () => {
    const text = card({
      ...base,
      passes: [{ gamepassId: "123", price: 1429, live: { price: 1429, isForSale: true } }],
    });
    // Номер — ссылкой: открыть пасс и посмотреть самому, одним тапом.
    expect(text).toContain('<a href="https://www.roblox.com/game-pass/123">123</a> · 1429 R$');
    expect(text).toContain("✅ в продаже, цена сходится");
    expect(text).toMatch(/^🔵/);
  });

  it("пасс не в продаже — это требует рук, а не «всё хорошо»", () => {
    const pass = { gamepassId: "123", price: 1429, live: { price: 1429, isForSale: false } };
    expect(passNeedsHands(pass)).toBe(true);
    const text = card({ ...base, passes: [pass] });
    expect(text).toContain("НЕ в продаже");
    expect(text).toMatch(/^🟠 <b>ВЫКУП · ключ вставил админ — проверьте пассы/);
  });

  it("другая цена — тоже руки: выкуп такой пасс не возьмёт", () => {
    const pass = { gamepassId: "123", price: 1429, live: { price: 100, isForSale: true } };
    expect(passNeedsHands(pass)).toBe(true);
    expect(card({ ...base, passes: [pass] })).toContain("цена 100 R$ вместо 1429 R$");
  });

  it("молчание Roblox не выдаётся за успех", () => {
    const pass = { gamepassId: "123", price: 1429, live: null };
    expect(passNeedsHands(pass)).toBe(true);
    expect(card({ ...base, passes: [pass] })).toContain("Roblox не ответил");
  });

  it("неполный набор видно в карточке", () => {
    const text = card({
      ...base,
      attached: false,
      error: "bad_scope",
      passes: [{ gamepassId: "123", price: 1429, live: { price: 1429, isForSale: true } }],
    });
    expect(text).toContain("создан не полностью");
    expect(text).toContain("НЕ привязываем");
    expect(text).toContain("привяжите руками");
    expect(text).toContain("bad_scope");
    expect(telegramHtmlErrors(text)).toEqual([]);
  });

  it("ключа в карточке нет ни при каком исходе", () => {
    const text = card({
      ...base,
      passes: [{ gamepassId: "123", price: 1429, live: null }],
    });
    expect(text.toLowerCase()).not.toContain("ключ покупателя:");
    expect(text).toContain("ключ вставил админ");
  });
});

describe("что получает покупатель", () => {
  const screen = passCreatedScreen({ code: "ABC1234", nick: "Kid_1", many: false });

  it("ему говорят, что делать больше ничего не нужно", () => {
    expect(screen.text).toContain("ничего не нужно");
    expect(screen.text).toContain("Сделали за вас");
  });

  it("называет аккаунт, на котором создан пасс, и не расписывает цены", () => {
    expect(screen.text).toContain("Kid_1");
    expect(screen.text).not.toContain("R$");
    expect(read("src/lib/twa-notify.ts")).toContain("passCreatedScreen({ code: wbCode, nick: opts.nick, many: opts.prices.length > 1 })");
  });

  it("VK получает тот же текст без HTML", () => {
    expect(screenPlain(screen)).not.toMatch(/<[^>]+>/);
    expect(screenPlain(screen)).toContain("Сделали за вас");
  });
});

describe("интерфейс — обе админки", () => {
  /* С 19.10.2026 формы живут в общих компонентах, а не внутри одного экрана:
     ключ вставляется с пяти поверхностей (карточка и лист TWA, досье, правка и
     полная карточка на сайте). Состав поверхностей сторожит отдельный тест —
     `gamepass-tools-parity`; здесь проверяется сама форма. */
  const siteTools = "src/components/admin/orders/gamepass-tools.tsx";
  const twaTools = "src/app/twa/_components/GamepassTools.tsx";

  it("сайт: форма ключа — общий компонент для всех разделов", () => {
    const tools = read(siteTools);
    expect(tools).toContain("export function KeyCreateBox");
    expect(tools).toContain('action: "create-gamepass-by-key"');
    // Поле ключа — password и без автозаполнения: экран админки шарят.
    expect(tools).toContain('type="password"');
    expect(tools).toContain('autoComplete="off"');
  });

  it("TWA: форма ключа — тоже общий компонент", () => {
    const tools = read(twaTools);
    expect(tools).toContain("export function KeyCreateForm");
    expect(tools).toContain('action: "create-gamepass-by-key"');
    expect(tools).toContain('type="password"');
  });

  it("оба интерфейса сначала проверяют ключ, а потом создают", () => {
    for (const file of [siteTools, twaTools]) {
      const source = read(file);
      expect(source).toContain("dryRun: true");
      expect(source).toContain("Проверить ключ");
      expect(source).toContain("Создать и привязать");
    }
  });

  it("предусловия берутся из общего модуля, а не переписываются в экране", () => {
    for (const file of ["src/components/admin/orders/order-dossier.tsx", "src/app/twa/_components/screens/OrdersScreen.tsx"]) {
      expect(read(file)).toMatch(/gamepass-tools/);
    }
  });
});

/* 12.12.2026 (владелец, заказ без ника): ключ прислали в чат, ника в заказе нет —
   форма не давала даже проверить ключ. Ник теперь берётся из ключа. */
describe("ключ без ника", () => {
  const fs = jest.requireActual<typeof import("fs")>("fs");
  const p = jest.requireActual<typeof import("path")>("path");
  const read = (rel: string) => fs.readFileSync(p.join(__dirname, "..", rel), "utf8");
  const route = read("app/api/twa/orders/route.ts");
  const branch = route.slice(route.indexOf('if (action === "create-gamepass-by-key")'), route.indexOf('if (action === "user-history")'));
  test("сервер берёт ник владельца из ключа, если ника нет", () => {
    expect(branch).toContain("apiKeyOwnerId(key)");
    expect(branch).toContain("getRobloxUserById(ownerId)");
    expect(branch).toContain("Ник по ключу не определился");
    // владелец из ключа ищется ДО проверки формата ника
    expect(branch.indexOf("apiKeyOwnerId(key)")).toBeLessThan(branch.indexOf("Нужен ник Roblox покупателя"));
  });
  test("кнопки формы не требуют ника — ни в TWA, ни на десктопе", () => {
    for (const rel of ["app/twa/_components/GamepassTools.tsx", "components/admin/orders/gamepass-tools.tsx"]) {
      expect(read(rel)).not.toMatch(/!key \|\| !nick|!nick \|\|/);
      expect(read(rel)).toContain("возьмём из ключа");
    }
  });
});
