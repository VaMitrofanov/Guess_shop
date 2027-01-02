import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CODE_CLAIM_NOTE,
  CODE_CLAIM_OFFER_PATH,
  CODE_CLAIM_WINDOW_HOURS,
  codeClaimWindow,
  codeClaimWindowLine,
  codeReceivedAt,
} from "../codes-claim-policy";
import { codeChatIssuedText } from "../codes-shop";

const ROOT = join(__dirname, "..", "..", "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

const at = (iso: string) => new Date(iso);

describe("проверка кода — 24 часа (оферта, п. 6.5)", () => {
  it("получен — когда код впервые стал виден: письмо или первое открытие, что раньше", () => {
    expect(codeReceivedAt({ deliveryMode: "EMAIL", emailSentAt: at("2026-12-14T10:00:00Z"), revealedAt: at("2026-12-14T12:00:00Z") }))
      .toEqual(at("2026-12-14T10:00:00Z"));
    expect(codeReceivedAt({ deliveryMode: "CABINET", revealedAt: at("2026-12-15T08:00:00Z") })).toEqual(at("2026-12-15T08:00:00Z"));
    // Подарок: письмо — открытка без кода, считается открытие получателем.
    expect(codeReceivedAt({ deliveryMode: "GIFT", emailSentAt: at("2026-12-12T10:00:00Z"), giftOpenedAt: at("2026-12-13T09:00:00Z") }))
      .toEqual(at("2026-12-13T09:00:00Z"));
    expect(codeReceivedAt({ deliveryMode: "CABINET" })).toBeNull();
  });

  it("окно: 24 часа включительно, код не показан — окно не началось", () => {
    const order = { deliveryMode: "CABINET", revealedAt: at("2026-12-14T10:00:00Z") };
    expect(CODE_CLAIM_WINDOW_HOURS).toBe(24);
    expect(codeClaimWindow(order, at("2026-12-15T10:00:00Z")).open).toBe(true);
    expect(codeClaimWindow(order, at("2026-12-15T10:00:01Z")).open).toBe(false);
    expect(codeClaimWindow({ deliveryMode: "CABINET" }).open).toBe(true);
  });

  it("строка для ИИ и менеджера — время по МСК и состояние окна", () => {
    const order = { deliveryMode: "CABINET", revealedAt: at("2026-12-14T10:05:00Z") };
    expect(codeClaimWindowLine(order, at("2026-12-14T15:00:00Z"))).toBe(
      "код получен 14.12, 13:05 МСК (4 ч назад) — окно 24 ч открыто до 15.12, 13:05 МСК",
    );
    expect(codeClaimWindowLine(order, at("2026-12-16T10:05:00Z"))).toContain("окно 24 ч закрыто 15.12, 13:05 МСК");
    expect(codeClaimWindowLine({ deliveryMode: "CABINET" })).toContain("не началось");
  });

  it("правило видно везде, где покупатель получает код", () => {
    // Чат бота (TG и ВК — один текст).
    const chat = codeChatIssuedText({ denomination: 500, code: "ABCD-1234", publicId: "CODE-DA9VG478", opened: true });
    expect(chat.html).toContain(CODE_CLAIM_NOTE);
    expect(chat.plain).toContain(CODE_CLAIM_NOTE);
    expect(chat.html.length).toBeLessThanOrEqual(1024);
    // Оферта: пункт с якорем, на который ссылаются строки.
    const offer = read("src/app/legal/offer/page.tsx");
    expect(CODE_CLAIM_OFFER_PATH).toBe("/legal/offer#codes-24h");
    expect(offer).toContain('id="codes-24h"');
    expect(offer).toContain("6.5. Обращения по коду активации");
    expect(offer).toContain("Решение принимается по результатам проверки");
    // Письмо, кабинет, страница оплаты, подарок, галочка согласия, вопросы под магазином.
    expect(read("src/lib/codes/delivery.ts")).toContain("CODE_CLAIM_NOTE_SHORT");
    expect(read("src/components/codes-dashboard.tsx")).toContain("{CODE_CLAIM_NOTE}");
    expect(read("src/app/pay/[token]/after-payment.tsx")).toContain("{CODE_CLAIM_NOTE}");
    expect(read("src/app/gift/[token]/gift-client.tsx")).toContain("CODE_CLAIM_OFFER_PATH");
    expect(read("src/components/codes-store.tsx")).toContain("п. 6.5</Link> — обращения по коду");
    expect(read("src/app/pay/[token]/pay-client.tsx")).toContain("п. 6.5</Link> — обращения по коду");
    expect(read("src/components/codes-info.tsx")).toContain("в течение 24 часов после получения кода");
  });
});
