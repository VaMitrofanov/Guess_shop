/**
 * ⏳ «Робуксы у Roblox в Pending» в чат WB (01.12.2026): одно сообщение через
 * сутки после выкупа. Срок не называем, влезаем в лимит WB, пишем только днём.
 */
import { pendingCheckinHourOk, wbChatPendingCheckinMessage } from "../wb-chat-notify";
import { WB_CHAT_MESSAGE_MAX } from "../wb-gate-link";

const NO_DEADLINE = /\d\s*(?:[–-]\s*\d+\s*)?(?:дн|дня|дней|сут)|ориентир|осталось|срок (?:прош|вышел)|▰|▱/i;

describe("wbChatPendingCheckinMessage", () => {
  it("без сроков, с суммой, ником и где смотреть", () => {
    const text = wbChatPendingCheckinMessage(800, "TEPAPIYM1");
    expect(text).not.toMatch(NO_DEADLINE);
    expect(text).toContain("800 R$ на ник TEPAPIYM1");
    expect(text).toContain("не меньше 800");
    expect(text).toContain("roblox.com/transactions");
    expect(text).toContain("robloxbank.ru/pending");
    expect(text).not.toMatch(/<[a-z]/i);
  });

  it("влезает в лимит чата WB даже с длинным ником и суммой", () => {
    expect(wbChatPendingCheckinMessage(10000, "A".repeat(20)).length).toBeLessThanOrEqual(WB_CHAT_MESSAGE_MAX);
    expect(wbChatPendingCheckinMessage(500, null)).not.toContain("на ник");
  });
});

describe("pendingCheckinHourOk — только днём по Москве", () => {
  it("10:00–20:59 МСК можно, ночью нельзя", () => {
    expect(pendingCheckinHourOk(new Date("2026-12-01T07:00:00Z"))).toBe(true); // 10:00 МСК
    expect(pendingCheckinHourOk(new Date("2026-12-01T17:59:00Z"))).toBe(true); // 20:59 МСК
    expect(pendingCheckinHourOk(new Date("2026-12-01T18:00:00Z"))).toBe(false); // 21:00 МСК
    expect(pendingCheckinHourOk(new Date("2026-12-01T03:00:00Z"))).toBe(false); // 06:00 МСК
  });
});
