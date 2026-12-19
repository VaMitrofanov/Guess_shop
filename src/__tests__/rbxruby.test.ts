import crypto from "node:crypto";
import { rbxrubyCreateGamepassOrder, rbxrubyOrderId, rbxrubyReserveUsd, verifyRbxrubySign } from "@/lib/rbxruby";

describe("RBXRUBY", () => {
  const key = "test-key";
  const signed = (body: Record<string, unknown>) => ({
    ...body,
    sign: crypto.createHash("md5").update(Buffer.from(JSON.stringify(body)).toString("base64") + key).digest("hex"),
  });

  it("подпись вебхука: верная проходит, подмена поля — нет", () => {
    const body = signed({ type: "gamepass_order", orderId: "rb-ABC", status: "Completed", price: 2.574, vendorId: "" });
    expect(verifyRbxrubySign(body, key)).toBe(true);
    expect(verifyRbxrubySign({ ...body, status: "Error" }, key)).toBe(false);
    expect(verifyRbxrubySign({ ...body, sign: undefined }, key)).toBe(false);
    expect(verifyRbxrubySign(body, "other")).toBe(false);
  });

  it("резерв: 715 R$ по 3.8 = $2.717 (факт 2LNBMZS $2.574 — по курсу продавца)", () => {
    expect(rbxrubyReserveUsd(715, 3.8)).toBe(2.717);
  });

  it("предзаказ: maxRate уходит в заказ с шагом 0.1, без него — курс кабинета", async () => {
    const was = { key: process.env.RBXRUBY_API_KEY, fetch: global.fetch };
    process.env.RBXRUBY_API_KEY = "k";
    const bodies: Array<Record<string, unknown>> = [];
    global.fetch = (async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ success: true, data: { orderId: "rb-X", status: "Pending", robuxAmount: 715, robloxUsername: "n" } }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const base = { orderId: "rb-X", robloxUsername: "n", robuxAmount: 715, placeId: 1, gamepassId: 2 };
      expect((await rbxrubyCreateGamepassOrder({ ...base, maxRate: 3.04 })).status).toBe("Pending");
      await rbxrubyCreateGamepassOrder(base);
      expect(bodies[0].maxRate).toBe(3);
      expect("maxRate" in bodies[1]).toBe(false);
    } finally {
      process.env.RBXRUBY_API_KEY = was.key;
      global.fetch = was.fetch;
    }
  });

  it("id заказа у площадки стабилен", () => {
    expect(rbxrubyOrderId("2LNBMZS", 1)).toBe("rb-2LNBMZS");
    expect(rbxrubyOrderId("2LNBMZS", 2)).toBe("rb-2LNBMZS-2");
  });
});

describe("auditReasonKey — причины проверки очереди группируются без чисел", () => {
  it("сводит похожие причины в одну", async () => {
    const { auditReasonKey } = await import("@/lib/rbxruby-view");
    expect(auditReasonKey("цена пасса 700 R$, нужна 715")).toBe("цена пасса не та");
    expect(auditReasonKey("RBXRUBY видит цену 714 R$")).toBe("цена пасса не та");
    expect(auditReasonKey("игра покупателя скрыта — RBXRUBY не видит пасс, выкупить руками")).toBe("игра скрыта");
    expect(auditReasonKey("Roblox не отдал ник владельца пасса — выкупить руками")).toBe("Roblox не отдал ник владельца");
  });
});
