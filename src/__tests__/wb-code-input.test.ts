/** @jest-environment node */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("@/lib/prisma", () => ({
  prisma: { wbCode: { findFirst: jest.fn() }, wbOrder: { findFirst: jest.fn() }, user: { findUnique: jest.fn() } },
}));
jest.mock("@/lib/vk-reach", () => ({ checkVkReachableFresh: jest.fn() }));

import { prisma } from "@/lib/prisma";
import { GET } from "@/app/api/wb-code/route";
import { parseWbActivationCode } from "../../bots/shared/wb-activation-code";

/* Код карты приходит снаружи (адрес, ссылка бота, текст): сначала вид, потом точный поиск. */
const db = prisma as unknown as { wbCode: { findFirst: jest.Mock }; wbOrder: { findFirst: jest.Mock } };
const NOT_CODES = ["_______", "%", "%%%%%%%", "A______", "ABC123_", "ABC123%", "A%", "ABC\\\\123"];

let ip = 0;
const ask = (code: string) => {
  ip += 1;
  return GET(new Request(`https://robloxbank.ru/api/wb-code?code=${encodeURIComponent(code)}`, {
    headers: { "x-forwarded-for": `10.1.0.${ip}` },
  }));
};

beforeEach(() => {
  jest.clearAllMocks();
  db.wbCode.findFirst.mockResolvedValue({ status: "AVAILABLE", userId: null, denomination: 1000 });
  db.wbOrder.findFirst.mockResolvedValue(null);
});

describe("код карты из внешнего ввода", () => {
  it.each(NOT_CODES)("%s — не код", (raw) => {
    expect(parseWbActivationCode(raw)).toBeNull();
  });

  it("настоящий код — в верхнем регистре и без пробелов", () => {
    expect(parseWbActivationCode(" abc1234 ")).toBe("ABC1234");
    expect(parseWbActivationCode("ABCDEFGH")).toBeNull();
    expect(parseWbActivationCode(undefined)).toBeNull();
  });

  it.each(NOT_CODES)("страница кода на %s отвечает 400 и в базу не ходит", async (raw) => {
    expect((await ask(raw)).status).toBe(400);
    expect(db.wbCode.findFirst).not.toHaveBeenCalled();
  });

  it("настоящий код ищем точно, а не «похожий»", async () => {
    expect((await ask("abc1234")).status).toBe(200);
    expect(db.wbCode.findFirst.mock.calls[0][0].where).toEqual({ code: "ABC1234" });
    expect(db.wbOrder.findFirst.mock.calls[0][0].where).toEqual({ wbCode: "ABC1234" });
  });
});

describe("вход в боты по ссылке", () => {
  const read = (file: string) => readFileSync(resolve(__dirname, "../..", file), "utf8");
  it.each([
    ["Telegram", "bots/tg/handlers.ts"],
    ["ВКонтакте", "bots/vk/handlers.ts"],
  ])("%s: код из ссылки проходит проверку вида и ищется точно", (_name, file) => {
    const source = read(file);
    expect(source).toMatch(/const linkCode = parseWbActivationCode\(code\);\s+const wbCode = linkCode \? await db\.wbCode\.findFirst\(\{ where: \{ code: linkCode \} \}\) : null;/);
  });
});
