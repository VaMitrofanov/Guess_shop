import { NextRequest } from "next/server";
import { POST } from "@/app/api/observability/csp-report/route";

jest.mock("next/server", () => ({
  ...jest.requireActual("next/server"),
  after: (fn: () => void) => fn(),
}));

function send(body: unknown) {
  return POST(new NextRequest("https://example.test/api/observability/csp-report", {
    method: "POST", body: JSON.stringify(body),
  }));
}

afterEach(() => { jest.restoreAllMocks(); });

test("CSP reports keep only known classifications, never raw URLs or samples", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const legacy = await send({ "csp-report": {
    "effective-directive": "script-src-elem", "blocked-uri": "inline",
    "document-uri": "https://example.test/gift/private_token?name=private",
    "script-sample": "private",
  } });
  expect(legacy.status).toBe(204);
  const batch = await send([null, { body: {
    effectiveDirective: "connect-src", blockedURL: "https://id.vk.ru/private",
    documentURL: "https://example.test/twa?token=private", sample: "private",
  } }, { body: { effectiveDirective: "private\nline", blockedURL: "private", documentURL: "private" } }]);
  expect(batch.status).toBe(204);
  expect(warn.mock.calls).toEqual([
    ["[csp-report] directive=script-src-elem blocked=inline doc=/gift"],
    ["[csp-report] directive=connect-src blocked=vk doc=/twa"],
    ["[csp-report] directive=other blocked=other doc=other"],
  ]);
  expect((await send([null, false])).status).toBe(400);
});
