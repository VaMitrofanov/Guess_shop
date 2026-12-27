import { ClientSignalSchema, formatClientSignal } from "../lib/client-observability";
import { telemetryRoute } from "../lib/telemetry-route";

describe("client observability contract", () => {
  test.each([
    ["/gift/private_token", "/gift/[token]"],
    ["/pay/private_token/extra", "/pay/[token]"],
    ["/wb/private_token/item", "/wb/[code]"],
    ["/admin/orders/private_token", "/admin/orders/[id]"],
    ["/admin/orders", "/admin/orders"],
    ["/wd/ABC1234", "/wd/[code]"],
    ["/reviews", "/reviews"],
  ])("masks %s before sending and again at ingestion", (route, masked) => {
    expect(telemetryRoute(route + "?code=private_token#fragment")).toBe(masked);
    expect(telemetryRoute(masked)).toBe(masked);
    const signal = ClientSignalSchema.parse({ type: "client-error", route, kind: "Error", fingerprint: "0123abcd" });
    expect(signal.route).toBe(masked);
    expect(formatClientSignal(signal)).not.toContain("private_token");
  });

  test("accepts only bounded, PII-free Web Vitals", () => {
    const parsed = ClientSignalSchema.parse({
      type: "web-vital",
      route: "/checkout",
      name: "LCP",
      value: 2431.42,
      rating: "needs-improvement",
    });
    expect(formatClientSignal(parsed)).toBe("LCP=2431.42 (needs-improvement) on /checkout");
  });

  test("accepts a client error fingerprint without the raw message", () => {
    const parsed = ClientSignalSchema.parse({
      type: "client-error",
      route: "/guide",
      kind: "TypeError",
      fingerprint: "0123abcd",
    });
    expect(formatClientSignal(parsed)).toBe("TypeError #0123abcd on /guide");
  });

  test("accepts the pay page route with its token already masked", () => {
    // 18.11: клиент шлёт `/pay/[token]`, а схема без скобок отвечала 400 —
    // все ошибки страницы оплаты терялись.
    const parsed = ClientSignalSchema.parse({ type: "client-error", route: "/pay/[token]", kind: "TypeError", fingerprint: "0123abcd" });
    expect(formatClientSignal(parsed)).toBe("TypeError #0123abcd on /pay/[token]");
  });

  test.each([
    { type: "client-error", route: "/checkout?email=user@example.com", kind: "Error", fingerprint: "0123abcd" },
    { type: "client-error", route: "/checkout", kind: "Error", fingerprint: "raw-message" },
    { type: "web-vital", route: "/", name: "CUSTOM", value: 1, rating: "good" },
    { type: "web-vital", route: "/", name: "LCP", value: -1, rating: "poor" },
  ])("rejects unsafe or malformed payload %#", (payload) => {
    expect(ClientSignalSchema.safeParse(payload).success).toBe(false);
  });
});
