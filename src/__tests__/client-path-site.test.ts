import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { daysSince, journeySteps, JOURNEY_STEPS, latestPendingOrder, PENDING_CARD_DAYS } from "@/lib/client-path-view";
import { ROBUX_SURVEY_LINKS } from "@/lib/bot-links";

const read = (p: string) => readFileSync(resolve(__dirname, "../..", p), "utf8");

describe("страница кода: билет и кольцо из пяти долек (13.12.2026)", () => {
  it("пять шагов, как в TWA: код пройден, аккаунт — текущий, после «Да, это он» — пасс", () => {
    expect(JOURNEY_STEPS).toEqual(["Код", "Аккаунт", "Пасс", "Выкуп", "Робуксы"]);
    expect(journeySteps(false)).toEqual(["done", "current", "todo", "todo", "todo"]);
    expect(journeySteps(true)).toEqual(["done", "done", "current", "todo", "todo"]);
  });

  it("проверка ника идёт тем же поиском, что у бота, и метит ник на заказе", () => {
    const src = read("src/app/guide/CodeTicket.tsx");
    expect(src).toContain("/api/roblox/gamepasses?");
    expect(src).toContain("Это ваш аккаунт?");
    expect(src).not.toMatch(/пароль/i); // о пароле — только «не нужен» рядом с полем
    expect(read("src/app/guide/GuideClient.tsx")).toContain("Пароль от Roblox не нужен");
  });
});

describe("кольцо Pending в ЛК (13.12.2026)", () => {
  const day = 86_400_000;
  const now = Date.UTC(2026, 11, 13, 12);
  it("в кольце — сколько дней прошло, срок не называем", () => {
    expect(daysSince(new Date(now - 6 * day - 1000), now)).toBe(6);
    expect(daysSince(new Date(now - 1000), now)).toBe(0);
    const card = read("src/components/account/pending-ring-card.tsx");
    expect(card).toContain("robuxWaitText(\"vy\")");
    // Кольцо дней, не отсчёт до срока.
    expect(card).not.toContain("CountdownRing");
    expect(card).toContain("`${days} дн`");
  });

  it("берёт последний выкупленный заказ не старше 30 дней", () => {
    const orders = [
      { id: "a", status: "PENDING", completedAt: null },
      { id: "b", status: "COMPLETED", completedAt: new Date(now - 3 * day) },
      { id: "c", status: "COMPLETED", completedAt: new Date(now - 40 * day) },
    ];
    expect(latestPendingOrder(orders, now)?.id).toBe("b");
    expect(latestPendingOrder([orders[2]], now)).toBeNull();
    expect(PENDING_CARD_DAYS).toBe(30);
  });

  it("кнопки ведут в бота на тот же ответ, что кнопки бота", () => {
    expect(ROBUX_SURVEY_LINKS.got.tg).toBe("https://t.me/RobloxBankBot?start=rbx_got");
    expect(ROBUX_SURVEY_LINKS.low.vk).toMatch(/\?ref=RBXLOW$/);
    const tg = read("bots/tg/handlers.ts");
    expect(tg).toContain('{ rbx_got: "got", rbx_low: "low" }');
    const vk = read("bots/vk/handlers.ts");
    expect(vk).toContain('rawCode === "RBXGOT" || rawCode === "RBXLOW"');
  });
});
