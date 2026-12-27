/* ─────────────────────────────────────────────────────────────────────────────
   Чужой код — один сценарий на TG и ВК (`flows/code-claim.ts`, волна 2).

   Что защищается:
     - свободный и свой код идут дальше обычным путём, без ответа;
     - второй аккаунт: сперва предложение подключить к заказу, и только если
       его нет — «это код другого аккаунта» и красный алерт (раз в час по коду);
     - владельца спрашивают там, где он есть, предъявитель заводится до вопроса;
     - владельцу не написать — площадки связываются, ответ называет вторую;
     - оба бота зовут сценарий, своих копий нет.
   ───────────────────────────────────────────────────────────────────────── */

import { readFileSync } from "node:fs";
import { join } from "node:path";

jest.mock("../notify", () => ({
  vkSend: jest.fn(async () => true),
  vkCanReceive: jest.fn(async () => true),
  escapeHtml: (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  stripHtml: (s: string) => s.replace(/<[^>]+>/g, ""),
}));
jest.mock("../telegram-api", () => ({ telegramDelivers: jest.fn(async () => true) }));
jest.mock("../admin-notice", () => ({ sendAdminNotice: jest.fn(async () => 1) }));
jest.mock("../cross-platform-claim", () => {
  const actual = jest.requireActual("../cross-platform-claim");
  return { ...actual, linkClaimantToCodeOwner: jest.fn(async () => undefined) };
});

import { settleForeignCodeClaim, type CodeClaimChannel, type CodeClaimDb } from "../flows/code-claim";
import { linkClaimantToCodeOwner } from "../cross-platform-claim";
import { sendAdminNotice } from "../admin-notice";
import { vkCanReceive, vkSend } from "../notify";
import { telegramDelivers } from "../telegram-api";
import type { FlowScreen } from "../flows/screen";

const tgSendMock = telegramDelivers as jest.Mock;
const adminMock = sendAdminNotice as jest.Mock;
const vkSendMock = vkSend as jest.Mock;
const vkCanReceiveMock = vkCanReceive as jest.Mock;
const linkMock = linkClaimantToCodeOwner as jest.Mock;

type Owner = { id: string; tgId: string | null; vkId: string | null; name: string | null; username: string | null };

function fakeDb(input: { codeOwnerId: string | null; owner: Owner | null; claimant: { id: string } | null; claimantOrders?: number }) {
  const created: unknown[] = [];
  const updated: unknown[] = [];
  const db = {
    wbCode: { findUnique: async () => (input.codeOwnerId ? { userId: input.codeOwnerId, status: "CLAIMED", isUsed: true } : null) },
    user: {
      findUnique: async (args: { where: Record<string, string> }) =>
        "id" in args.where ? input.owner : input.claimant,
      create: async (args: { data: unknown }) => { created.push(args.data); return { id: "new-claimant" }; },
      updateMany: async (args: unknown) => { updated.push(args); return { count: 1 }; },
    },
    wbOrder: { count: async () => input.claimantOrders ?? 0 },
  };
  return { db: db as unknown as CodeClaimDb, created, updated };
}

function channel(over: Partial<CodeClaimChannel> = {}) {
  const shown: FlowScreen[] = [];
  const ch: CodeClaimChannel = {
    platform: "TG",
    subject: "111",
    name: "Петя",
    username: "petya",
    label: "@petya",
    show: async (s) => { shown.push(s); },
    offerContacts: async () => false,
    ...over,
  };
  return { ch, shown };
}

const TG_OWNER: Owner = { id: "own-tg", tgId: "222", vkId: null, name: "Соня", username: "sonya" };
const VK_OWNER: Owner = { id: "own-vk", tgId: null, vkId: "333", name: "Софи", username: null };

beforeEach(() => {
  tgSendMock.mockClear();
  adminMock.mockClear();
  vkSendMock.mockClear();
  linkMock.mockClear();
  vkCanReceiveMock.mockReset();
  vkCanReceiveMock.mockResolvedValue(true);
});

describe("чужой код — один сценарий", () => {
  it("свободный код — дальше обычным путём, без ответа", async () => {
    const { db } = fakeDb({ codeOwnerId: null, owner: null, claimant: null });
    const { ch, shown } = channel();
    await expect(settleForeignCodeClaim(db, ch, { code: "FREE001", denomination: 500 })).resolves.toBe("proceed");
    expect(shown).toHaveLength(0);
  });

  it("второй аккаунт: предложение подключить к заказу — и больше ничего", async () => {
    const { db } = fakeDb({ codeOwnerId: "own-tg", owner: TG_OWNER, claimant: { id: "me" } });
    const offered: string[] = [];
    const { ch, shown } = channel({ offerContacts: async (code) => { offered.push(code); return true; } });
    await expect(settleForeignCodeClaim(db, ch, { code: "CONF001", denomination: 500 })).resolves.toBe("handled");
    expect(offered).toEqual(["CONF001"]);
    expect(shown).toHaveLength(0);
    expect(tgSendMock).not.toHaveBeenCalled();
  });

  it("второй аккаунт без предложения — «код открыт в другом аккаунте», кнопка «Это мой код» и один алерт в час", async () => {
    const { db } = fakeDb({ codeOwnerId: "own-tg", owner: TG_OWNER, claimant: { id: "me" } });
    const remembered: string[] = [];
    const { ch, shown } = channel({ rememberClaimedCode: (code) => remembered.push(code) });
    await settleForeignCodeClaim(db, ch, { code: "CONF002", denomination: 500 });
    await settleForeignCodeClaim(db, ch, { code: "CONF002", denomination: 500 });
    await new Promise((r) => setImmediate(r));
    expect(shown[0].support).toEqual({ label: "💬 Это мой код", reason: "code_claimed", hurdle: true });
    expect(remembered).toEqual(["CONF002", "CONF002"]);
    expect(tgSendMock).not.toHaveBeenCalled();
    expect(adminMock).toHaveBeenCalledTimes(1);
    expect(adminMock.mock.calls[0]).toEqual([expect.objectContaining({ marker: "urgent", title: "код активируют вторым аккаунтом" }), { code: "CONF002" }]);
  });

  it("владелец достижим: предъявитель заводится, вопрос уходит владельцу в TG, человеку — «ждём»", async () => {
    const { db, created } = fakeDb({ codeOwnerId: "own-vk", owner: { ...VK_OWNER, tgId: "444", vkId: null }, claimant: null });
    const { ch, shown } = channel({ platform: "VK", subject: "555", username: null, label: "Вася" });
    await expect(settleForeignCodeClaim(db, ch, { code: "ASK0001", denomination: 1000 })).resolves.toBe("handled");
    expect(created).toEqual([{ vkId: "555", name: "Петя" }]);
    expect(tgSendMock).toHaveBeenCalledTimes(1);
    expect(tgSendMock.mock.calls[0][1].chat_id).toBe("444");
    const markup = tgSendMock.mock.calls[0][1].reply_markup.inline_keyboard[0][0];
    expect(markup.callback_data).toContain("ASK0001");
    expect(markup.callback_data).toContain("new-claimant");
    expect(shown[0].support?.label).toBe("💬 Не вижу вопроса");
  });

  it("владелец только в ВК — вопрос уходит в ВК с payload-кнопкой", async () => {
    const { db } = fakeDb({ codeOwnerId: "own-vk", owner: VK_OWNER, claimant: { id: "me" } });
    const { ch } = channel();
    await settleForeignCodeClaim(db, ch, { code: "ASK0002", denomination: 1000 });
    expect(vkSendMock).toHaveBeenCalledTimes(1);
    expect(vkSendMock.mock.calls[0][0]).toBe("333");
    expect(vkSendMock.mock.calls[0][2].keyboard).toContain("ASK0002");
  });

  it("владельцу не написать — площадки связаны, ответ называет вторую, TG пишет ник в профиль", async () => {
    vkCanReceiveMock.mockResolvedValue(false);
    const { db, updated } = fakeDb({ codeOwnerId: "own-vk", owner: VK_OWNER, claimant: null });
    const { ch, shown } = channel();
    await expect(settleForeignCodeClaim(db, ch, { code: "LINK001", denomination: 500 })).resolves.toBe("proceed");
    expect(linkMock).toHaveBeenCalledWith(db, expect.objectContaining({ ownerUserId: "own-vk", provider: "TG", subject: "111", method: "gate-code-bearer" }));
    expect(updated).toEqual([{ where: { tgId: "111" }, data: { username: "petya" } }]);
    expect(shown).toHaveLength(1);
    expect(shown[0].support).toBeUndefined();
  });

  it("слияние упало — «код другого аккаунта», заказ не трогаем", async () => {
    vkCanReceiveMock.mockResolvedValue(false);
    linkMock.mockRejectedValueOnce(new Error("boom"));
    const { db, updated } = fakeDb({ codeOwnerId: "own-vk", owner: VK_OWNER, claimant: null });
    const { ch, shown } = channel({ subject: "777" });
    await expect(settleForeignCodeClaim(db, ch, { code: "LINK002", denomination: 500 })).resolves.toBe("handled");
    expect(updated).toHaveLength(0);
    expect(shown[0].support?.reason).toBe("code_claimed");
  });
});

describe("боты зовут сценарий, своих копий нет", () => {
  const ROOT = join(__dirname, "../../..");
  const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
  it.each(["bots/tg/handlers.ts", "bots/vk/handlers.ts"])("%s", (file) => {
    const src = read(file);
    expect(src).toContain('from "../shared/flows/code-claim"');
    expect(src).not.toMatch(/async function askCodeOwner/);
    expect(src).not.toContain("resolveCodeClaim(");
  });
});
