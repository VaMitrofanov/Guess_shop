import { readFileSync } from "fs";
import path from "path";

const ROOT = path.join(__dirname, "..", "..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

/**
 * Аудит бесполезен, если его не вызывают в момент, когда покупатель что-то
 * сделал. Эти проверки держат сами точки подключения — их легко потерять при
 * рефакторинге, и потеря будет молчаливой до следующего спора.
 */
describe("подключение следа покупателя", () => {
  it("ник пишется ДО дедупликации заметки — иначе совпавший ник не попадёт в след", () => {
    // Ровно этот случай и оказался главным в споре по CEALJKV.
    for (const file of ["bots/shared/nick.ts", "src/lib/capture-nick.ts"]) {
      const src = read(file);
      const audit = src.indexOf("auditNickEntered(");
      const dedupe = src.indexOf("robloxUsername?.toLowerCase() === nick.toLowerCase()");
      expect(audit).toBeGreaterThan(-1);
      expect(dedupe).toBeGreaterThan(-1);
      expect(audit).toBeLessThan(dedupe);
    }
  });

  it("присланный геймпасс пишется в обоих ботах вместе с владельцем от Roblox", () => {
    // С 14.12.2026 приём пасса — один сценарий на оба бота (волна 2).
    const flow = read("bots/shared/flows/gamepass-submit.ts");
    expect(flow).toContain("auditGamepassSubmitted(");
    expect(flow).toContain("creatorName: creator");
    for (const file of ["bots/tg/handlers.ts", "bots/vk/handlers.ts"]) {
      expect(read(file)).toContain("await submitGamepass(db, {");
    }
  });

  it("выбор пасса на сайте тоже попадает в след", () => {
    const src = read("src/app/api/wb-code/select-gamepass/route.ts");
    expect(src).toContain("auditGamepassSubmitted(");
    expect(src).toContain("site-one-tap");
    expect(src).toContain("site-manual-link");
  });

  it("след читается из карточки заказа", () => {
    expect(read("src/app/api/twa/orders/_actions/buyer.ts")).toContain('"order-audit": orderAudit');
    expect(read("src/app/twa/_components/screens/OrdersScreen.tsx")).toContain("AuditTrail");
  });
});
