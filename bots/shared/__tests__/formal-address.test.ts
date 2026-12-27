/**
 * Боты говорят с клиентом на «вы» — решение владельца. Фразы правились по одной, и в одном сообщении
 * встречались «Отсканируй» и «пришлите». Сайт говорит на «ты», его строк здесь нет.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = path.resolve(__dirname, "../../..");
/** Тексты для клиента. Подсказки ИИ и сообщения админам живут в других файлах. */
const FILES = [
  "bots/tg/bot.ts", "bots/tg/handlers.ts", "bots/vk/handlers.ts",
  "bots/shared/support-intake.ts", "bots/shared/robux-eta.ts", "bots/shared/corridor-guard.ts", "bots/shared/giveaway.ts",
  "bots/shared/gamepass-quest.ts", "bots/shared/gamepass-create-messages.ts", "bots/shared/gamepass-acceptance.ts",
  "bots/shared/buyer-menu.ts", "bots/shared/completed-messages.ts", "bots/shared/wb-code-revocation.ts",
  "bots/shared/telegram-web-login.ts", "src/lib/twa-direct.ts", "src/lib/canonical-bot-order.ts", "src/lib/twa-notify.ts",
  "bots/shared/client-notices.ts", "bots/shared/cross-platform-notify.ts", "bots/shared/robux-wait.ts", "bots/shared/held-order-notice.ts", "bots/shared/pending-info.ts", "bots/shared/pending-ocr.ts",
  "bots/shared/order-status-screen.ts", "bots/shared/smart-faq.ts", "bots/shared/buyer-step.ts", "bots/shared/direct-plan.ts",
  "bots/shared/pass-steps.ts", "bots/shared/passid-help.ts", "bots/shared/sub-gate.ts", "bots/shared/parked-key.ts",
  "bots/shared/gp-autopickup.ts", "bots/shared/gp-watch-ping.ts",
  "src/app/api/internal/bot-codes/route.ts", "src/app/api/internal/bot-payments/route.ts",
  ...fs.readdirSync(path.join(ROOT, "bots/shared/flows")).filter((name) => name.endsWith(".ts")).map((name) => `bots/shared/flows/${name}`),
];
const INFORMAL = /(?<![а-яё])(ты|тебе|тебя|твой|твоя|твоё|твои|твоего|попробуй|отсканируй|переведи|напиши|нажми|опиши|выбери|создай|продолжай|открой|введи|отправь|скопируй|вставь|проверь|зайди|укажи|обратись|подожди|сохрани|подтверди|перейди|вернись|приложи|загрузи|оформи|поправь|передумал(?= —)|хочешь|можешь|получишь|давай|расскажи|пройди|войди|пришли(?=,? (пожалуйста|<b>|pass|ссылк|ник|ключ|скрин|код|фото)))(?![а-яё])/iu;

function informal(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      if (INFORMAL.test(node.text)) {
        found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.text.trim().slice(0, 90)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

it("в текстах ботов нет обращения на «ты»", () => {
  expect(FILES.flatMap(informal)).toEqual([]);
});
