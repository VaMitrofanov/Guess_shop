export {};

/**
 * Квест обязан быть ОДИНАКОВЫМ в трёх местах: на сайте, в TG и в VK.
 *
 * Проверять это на живых ботах нечем (Telegraf и vk-io требуют сети), поэтому
 * здесь — контракт по исходникам: те точки, где расхождение уже случалось или
 * стоило бы дорого.
 *
 * Почему именно эти пункты:
 *   • **Один разбор плана.** Пока ботовая ветка ника считала «один пасс ровно
 *     за ceil(номинал/0.7)», а сайт складывал заказ из выставленного, один и
 *     тот же аккаунт получал два разных ответа.
 *   • **Ключ читается раньше ника и ссылки.** Иначе длинная строка ключа
 *     уходит в разбор ника и получает «ник не похож на ник Roblox».
 *   • **Набор частей сохраняется в БД.** Заказ, собранный из двух пассов, без
 *     `WbOrderGamepass` уедет к админу как один пасс не той цены.
 *   • **Ядро — в `bots/shared`.** Боты не видят `src/`, и копия правил в
 *     двух местах разойдётся молча.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

const TG = read("bots/tg/handlers.ts");
const VK = read("bots/vk/handlers.ts");
// Шаг ключа — общий сценарий (`flows/key-step.ts`, волна 2, 15.12.2026).
const KEY_STEP = read("bots/shared/flows/key-step.ts");

describe.each([
  ["TG", TG],
  ["VK", VK],
])("%s: квест собран из общего ядра", (_name, source) => {
  test("разбор аккаунта считает общий gamepass-plan, а не своя арифметика", () => {
    expect(source).toContain('from "../shared/gamepass-plan"');
    expect(source).toContain("targetsToCreate(");
    // Разбор после ника, ключа и смены владельца — общие сценарии (волна 2, 15.12.2026).
    expect(source).toContain('from "../shared/flows/nick-step"');
    expect(source).toContain('from "../shared/flows/key-step"');
    expect(KEY_STEP).toContain("planFromOwned(");
    expect(KEY_STEP).toContain("targetsToCreate(");
    expect(read("bots/shared/flows/quest-plan.ts")).toContain("planFromOwned(");
  });

  test("тексты и кнопки берутся из общего gamepass-quest", () => {
    expect(source).toContain('from "../shared/gamepass-quest"');
    // Экран результата собирает общий сценарий плана (волна 2, 14.12.2026).
    expect(source).toContain('from "../shared/flows/quest-plan"');
    expect(read("bots/shared/flows/quest-plan.ts")).toContain("questResultScreen(");
    expect(source).toContain("questForkScreen(");
    expect(source).toContain("questKeyScreen(");
  });

  test("ветка ключа под флагом GAMEPASS_AUTOCREATE — тем же, что у сайта", () => {
    expect(source).toContain('from "../shared/gamepass-autocreate-flag"');
    expect(source).toContain("gamepassAutocreateEnabled()");
  });

  test("вердикты по ключу — общие с сайтом, своих формулировок нет", () => {
    expect(source).toContain('from "../shared/gamepass-create-messages"');
    expect(KEY_STEP).toContain('from "../gamepass-create-messages"');
    expect(KEY_STEP).toContain("keyCreateVerdict(");
    expect(KEY_STEP).toContain("keyStoredVerdict(");
  });

  // Приём пасса — общий сценарий (`flows/gamepass-submit.ts`, волна 2, 14.12.2026).
  const SUBMIT = read("bots/shared/flows/gamepass-submit.ts");

  test("набор частей ложится в WbOrderGamepass и сумма сверяется", () => {
    expect(source).toContain('from "../shared/flows/gamepass-submit"');
    expect(SUBMIT).toContain("wbOrderGamepass.createMany");
    expect(SUBMIT).toContain("badSplit");
  });

  test("замена пасса на одиночный стирает прежний набор частей", () => {
    // Иначе карточка менеджера покажет разбивку от ПРЕЖНЕГО пасса, и он купит
    // не то. Тот же пасс сюда не доходит — он возвращается выше как duplicate.
    expect(SUBMIT).toContain("} else if (existingOrder) {");
  });

  test("по ключу создаётся эталонный набор, а не «чего не хватает»", () => {
    // Иначе повторяется случай 07.09.2026: пасс на 20 R$ на аккаунте → заказ
    // из «2838 + 20» вместо «2143 + 715».
    expect(source).toContain("createTargetsFor(quest.denomination)");
    expect(KEY_STEP.match(/createTargetsFor\(quest\.denomination\)/g)?.length).toBe(2);
  });

  test("сохранённый ключ берётся только СВОЙ (фильтр по userId)", () => {
    // Ключ — креденшл: брать его «по нику» значит позволить любому, кто знает
    // чужой ник, создавать геймпассы на чужом аккаунте.
    expect(source).toContain("runStoredKey(db, ");
    expect(KEY_STEP).toContain("createPassesWithStoredKey");
    expect(KEY_STEP).toContain("userId");
    expect(read("bots/shared/roblox-api-key-store.ts")).toContain("where: { userId, robloxUsername: nick,");
    // Заменённый новым ключ кнопка повтора не берёт (12.12.2026).
    expect(read("bots/shared/roblox-api-key-store.ts")).toContain("lastResult: { notIn: [...DEAD_KEY_RESULTS] }");
  });

  test("цена основного пасса на разбитом заказе — цена ЕГО части", () => {
    expect(SUBMIT).toContain("parts ? parts[0].price");
  });
});

describe("ключ обрабатывается раньше ника и ссылки", () => {
  test("TG: ветка ключа стоит перед разбором ника", () => {
    /* Ищем сами ВЕТКИ (`if (!isAdmin && …)`), а не упоминание стейта: с
       18.10.2026 те же карты читает приём описания проблемы для поддержки
       (`support-intake`), и голый `indexOf` по имени стейта ловил бы его. */
    const key = TG.indexOf("if (!isAdmin && pendingApiKey.has(ctx.from.id))");
    const nick = TG.indexOf("if (!isAdmin && pendingRobloxNick.has(ctx.from.id))");
    expect(key).toBeGreaterThan(-1);
    expect(nick).toBeGreaterThan(-1);
    expect(key).toBeLessThan(nick);
  });

  test("VK: стейт ключа читается перед AWAITING_ROBLOX_NICK/AWAITING_LINK", () => {
    const key = VK.indexOf('state?.type === "AWAITING_API_KEY"');
    const rest = VK.indexOf('state?.type === "AWAITING_ROBLOX_NICK" || state?.type === "AWAITING_LINK"');
    expect(key).toBeGreaterThan(-1);
    expect(key).toBeLessThan(rest);
  });

  // Владелец 12.12.2026: ключ не секрет — сообщение клиента с ключом не удаляем
  // (оно пропадало из переписки, и клиент не понимал, дошёл ли ключ).
  test("TG не удаляет сообщение клиента с ключом", () => {
    const branch = TG.slice(TG.indexOf("async function handleApiKeyInput"));
    expect(branch.slice(0, 1500)).not.toContain("ctx.deleteMessage(ctx.message.message_id)");
    expect(KEY_STEP).not.toContain("deleteMessage");
  });
});

describe("маркеры в карточке админа", () => {
  test("🔑 берётся из событий заказа, а не со слов клиента", () => {
    // Карточку «ждёт выкупа» шлют три процесса, событие читает одна функция (25.12.2026).
    for (const source of [TG, read("bots/shared/order-card-live.ts")]) {
      expect(source).toContain("ORDER_AUDIT_TYPE.GAMEPASS_AUTOCREATED");
    }
    expect(TG).toContain("ПАСС СОЗДАН ПО API-КЛЮЧУ");
    // Текст карточки «ждёт выкупа» — общий для ботов и сайта (12.12.2026).
    expect(read("bots/shared/admin-order-card.ts")).toContain("ПАСС СОЗДАН ПО API-КЛЮЧУ");
  });

  test("разбивка называет главное: части идут с РАЗНЫХ аккаунтов", () => {
    expect(TG).toContain("ОТДЕЛЬНОГО аккаунта");
    // Карточка выкупа в беседе (16.11.2026, вариант A) — одной строкой.
    expect(read("bots/shared/admin-order-card.ts")).toContain("— с разных аккаунтов");
  });
});

describe("ядро живёт в bots/shared, а веб только переэкспортирует", () => {
  test.each([
    ["src/lib/gamepass-plan.ts", "bots/shared/gamepass-plan"],
    ["src/lib/gamepass-create-messages.ts", "bots/shared/gamepass-create-messages"],
    ["src/lib/gamepass-autocreate-flag.ts", "bots/shared/gamepass-autocreate-flag"],
  ])("%s переэкспортирует %s", (webFile, core) => {
    const source = read(webFile);
    expect(source).toContain(core);
    // Признак копии: своя реализация вместо переэкспорта.
    expect(source).not.toContain("function planFromOwned");
  });

  test("формула цены пасса — одна на проект", () => {
    expect(read("src/lib/purchase-guard.ts")).toContain('from "../../bots/shared/gamepass-plan"');
    expect(read("bots/shared/gamepass-plan.ts")).toContain("export const expectedGamepassPrice");
  });
});
