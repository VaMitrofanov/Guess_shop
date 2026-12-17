jest.mock("../db", () => ({ db: {} }));
jest.mock("../buyer-snapshot", () => ({ loadBuyerSnapshot: async () => null, snapshotForAi: () => null }));
jest.mock("../support-ai-facts", () => ({ orderProblemRu: () => null, gamepassDiagnosis: jest.fn(async () => null) }));
import { gamepassDiagnosis } from "../support-ai-facts";
import { loadSupportCustomer } from "../support-ai-context";

test("ИИ сверяет только оставшуюся часть и прекращает проверку на 2/2", async () => {
  const parts = [{ amount: 1500, gamepassId: "111111111", purchasedAt: new Date() },
    { amount: 500, gamepassId: "222222222", purchasedAt: null as Date | null }];
  const empty = { findMany: async () => [] };
  const db = { wbOrder: { findMany: async () => [{ status: "PENDING", createdAt: new Date(), amount: 2000, wbCode: "ABC1234",
    gamepassId: "111111111", splitGamepasses: parts }] }, wbMarketplaceOrder: empty, riskEvent: empty, codeOrder: empty };
  const read = () => loadSupportCustomer(db, { wbCodes: ["ABC1234"], name: null });
  await read();
  expect(gamepassDiagnosis).toHaveBeenCalledWith("222222222", 715);
  parts[1].purchasedAt = new Date();
  const result = await read();
  expect(gamepassDiagnosis).toHaveBeenCalledTimes(1);
  expect(result.context).toContain("2 из 2");
});
