import { faqContextLines, faqStage, personalFaqAnswer, priceLabelSuffix, STAGE_KEYS } from "../smart-faq";
import { robuxWaitText } from "../robux-wait";
import { plainText } from "../screen-look";

const NOW = new Date("2026-11-15T12:00:00Z").getTime();
const base = { wbCode: "ZT8BW8D", amount: 500, status: "AWAITING_GAMEPASS", completedAt: null, robloxUsername: "Misha2010", isDirectOrder: false, heldAt: null };

/** Ответ словами: разметку Telegram снимаем. */
const answer = (...args: Parameters<typeof personalFaqAnswer>): string => plainText(personalFaqAnswer(...args) ?? "");

describe("умный FAQ", () => {
  it("этап по статусу", () => {
    expect(faqStage(base, NOW)).toBe("gp");
    expect(faqStage({ ...base, status: "PENDING" }, NOW)).toBe("queue");
    expect(faqStage({ ...base, status: "COMPLETED", completedAt: new Date(NOW - 86_400_000) }, NOW)).toBe("done");
    expect(faqStage({ ...base, status: "COMPLETED", completedAt: new Date(NOW - 40 * 86_400_000) }, NOW)).toBe("none");
    expect(faqStage(null, NOW)).toBe("none");
  });

  it("на этапе пасса сверху вопросы про пасс, цена — своей цифрой", () => {
    expect(STAGE_KEYS.gp[0]).toBe("how_gp");
    expect(priceLabelSuffix(base, "gp")).toBe(" — 715 R$");
    expect(answer("price", base, "gp")).toContain("715 R$");
  });

  it("больше 1500 — цены набора, а не один крупный пасс", () => {
    expect(priceLabelSuffix({ ...base, amount: 2000 }, "gp")).toBe(" — 2143 + 715 R$");
    expect(answer("price", { ...base, amount: 2000 }, "gp")).toContain("нужны два геймпасса: за 2143 R$ и за 715 R$");
    expect(answer("price", { ...base, amount: 3000 }, "gp")).toContain("нужны два геймпасса по 2143 R$");
    // Длинный набор в подпись кнопки не влезет — ответ целиком внутри.
    expect(priceLabelSuffix({ ...base, amount: 3200 }, "gp")).toBe("");
  });

  it("шапка показывает заказ и этап, код копируется", () => {
    const lines = faqContextLines(base, "gp").join("\n");
    expect(lines).toContain("<code>ZT8BW8D</code>");
    expect(lines).toContain("ждём ваш геймпасс");
  });

  it("«не тот ник» ведёт на кнопку, которая на этом этапе есть", () => {
    expect(answer("wrong_gp", base, "gp")).toMatch(/пришлите нужный ник/i);
    expect(answer("wrong_gp", { ...base, status: "PENDING" }, "queue")).toContain("Поменять ник или геймпасс");
  });
});

describe("текст ожидания Robux", () => {
  it("без срока, даты и отсчёта, виновата механика игры", () => {
    const t = robuxWaitText("vy");
    expect(t).not.toMatch(/30 дней|5[–-]7/);
    expect(t).toContain("внутренняя механика");
    expect(t).toContain("перевод на проверке");
    expect(t).toContain("вашем аккаунте");
    expect(t).not.toMatch(/осталось|до \d+ (ноября|декабря)|через \d+/);
    expect(robuxWaitText("vy")).toContain("вашем аккаунте");
  });
});
