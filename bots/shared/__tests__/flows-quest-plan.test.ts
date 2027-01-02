/* ─────────────────────────────────────────────────────────────────────────────
   Разбор аккаунта → план — один сценарий на TG и ВК (волна 2, 14.12.2026).

   Что защищается:
     - план кладётся в шаг целиком (на нём «Подтвердить»);
     - после ввода ника и с сохранённым ключом — создаём сами, без экрана;
     - после ввода ника без ключа — карточка и мягкое ожидание ключа (было
       только в TG: ВК ловил ключ обходным путём);
     - остальные входы (перепроверка, возврат из ключа) — только карточка.
   ───────────────────────────────────────────────────────────────────────── */

jest.mock("../gamepass-autocreate-flag", () => ({ gamepassAutocreateEnabled: jest.fn(() => true) }));
jest.mock("../gamepass-autocreate", () => ({ hasStoredKeyFor: jest.fn(async () => false) }));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { showQuestPlan, type QuestPlanChannel } from "../flows/quest-plan";
import { hasStoredKeyFor } from "../gamepass-autocreate";
import { gamepassAutocreateEnabled } from "../gamepass-autocreate-flag";

const storedMock = hasStoredKeyFor as jest.Mock;
const flagMock = gamepassAutocreateEnabled as jest.Mock;

function channel() {
  const log: string[] = [];
  const ch: QuestPlanChannel = {
    dbUserId: async () => "u1",
    rememberPlan: (p) => { log.push(`plan:${p.plan.kind}`); },
    runStoredKey: async () => { log.push("stored-key"); },
    show: async (screen) => { log.push(`show:${screen.text.length > 0}`); },
    awaitKeySoft: (p) => { log.push(`soft:${p.wbCode}:${p.nick}`); },
  };
  return { ch, log };
}

const BASE = { wbCode: "ABC1234", denomination: 500, nick: "Nick1", owned: [] };

beforeEach(() => {
  storedMock.mockReset();
  storedMock.mockResolvedValue(false);
  flagMock.mockReturnValue(true);
});

describe("разбор аккаунта → план", () => {
  it("после ника без ключа — карточка и мягкое ожидание ключа", async () => {
    const { ch, log } = channel();
    const plan = await showQuestPlan({} as never, ch, { ...BASE, fromNick: true });
    // Пассов нет — «пусто», создать нужно весь набор.
    expect(plan.kind).toBe("empty");
    expect(log).toEqual(["plan:empty", "show:true", "soft:ABC1234:Nick1"]);
  });

  it("после ника с сохранённым ключом — создаём сами, без карточки", async () => {
    storedMock.mockResolvedValue(true);
    const { ch, log } = channel();
    const plan = await showQuestPlan({} as never, ch, { ...BASE, fromNick: true });
    expect(log).toEqual([`plan:${plan.kind}`, "stored-key"]);
  });

  it("перепроверка — только карточка, шаг ключа не ставим", async () => {
    storedMock.mockResolvedValue(true);
    const { ch, log } = channel();
    const plan = await showQuestPlan({} as never, ch, BASE);
    expect(log).toEqual([`plan:${plan.kind}`, "show:true"]);
  });

  it("способ по ключу выключен — ключ не ищем и не ждём", async () => {
    flagMock.mockReturnValue(false);
    const { ch, log } = channel();
    const plan = await showQuestPlan({} as never, ch, { ...BASE, fromNick: true });
    expect(storedMock).not.toHaveBeenCalled();
    expect(log).toEqual([`plan:${plan.kind}`, "show:true"]);
  });

  it("на аккаунте уже есть пасс на всю сумму — создавать нечего, ключ не ждём", async () => {
    const { ch, log } = channel();
    const owned = [{ gamepassId: "1", name: "P", price: 715, image: null, isForSale: true }];
    const plan = await showQuestPlan({} as never, ch, { ...BASE, owned, fromNick: true });
    expect(log).toEqual([`plan:${plan.kind}`, "show:true"]);
  });
});

describe("ВК: мягкий шаг ключа — как в TG", () => {
  const ROOT = join(__dirname, "../../..");
  it("шаг переживает выкат и уступает шагу ссылки", () => {
    const session = readFileSync(join(ROOT, "bots/vk/session.ts"), "utf8");
    expect(session).toMatch(/AWAITING_API_KEY";\s+wbCode: string; denomination: number; nick: string; soft\?: boolean/);
    expect(session).toContain("...(state.soft ? { soft: true } : {})");
    expect(session).toContain("...(step.soft ? { soft: true } : {})");
    const vk = readFileSync(join(ROOT, "bots/vk/handlers.ts"), "utf8");
    expect(vk).toContain('if (!state.soft || classifyBuyerInput(text).kind === "api_key")');
    expect(vk).toContain('setState(vkUserId, { type: "AWAITING_API_KEY", ...pending, soft: true })');
  });
});
