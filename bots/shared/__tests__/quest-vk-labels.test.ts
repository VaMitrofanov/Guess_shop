/**
 * Подписи кнопок квеста — не длиннее 40 символов (лимит VK).
 *
 * 11.12.2026 подпись «🖥 Создам игру сам в Studio (нужен компьютер)» (45
 * символов) уронила экран «нет игры» в ВК целиком: vk-io бросил исключение, и
 * покупатель не получил ответа вообще. `vkButtonLabel` обрезает как страховка,
 * а этот тест держит сами подписи в пределах.
 */

import { readFileSync } from "fs";
import { join } from "path";

import { keyCreateVerdict, keyOtherAccountVerdict, keyParkedVerdict, keyStoredVerdict } from "../gamepass-create-messages";
import { questForkScreen, questKeyFailScreen, questKeyScreen, questNoAccountScreen, type QuestScreen } from "../gamepass-quest";
import { VK_LABEL_MAX, vkButtonLabel } from "../vk-kb";

const CODES = [
  "bad_key", "key_disabled", "bad_scope", "bad_scope_write", "scope_wrong_universe", "key_other_account",
  "not_authorized", "no_universe", "games_hidden", "bad_game_link", "nick_not_found", "bad_price",
  "roblox_error", "network", "rate_limited", "что-то_новое", null,
];
const NICK = "A_very_long_nick_20c"; // предел ника Roblox — 20 символов
const targets = [{ price: 1429, amount: 1000 }, { price: 715, amount: 500 }] as never;

function screens(): Array<[string, QuestScreen]> {
  const out: Array<[string, QuestScreen]> = [];
  for (const code of CODES) {
    for (const wbCode of ["ABC1234", ""]) {
      for (const [kind, verdict] of [
        ["create", keyCreateVerdict(code)],
        ["parked", keyParkedVerdict(code)],
        ["parked-direct", keyParkedVerdict(code, { autoRetry: false })],
        ["stored", keyStoredVerdict(code)],
      ] as const) {
        out.push([`${kind}:${code}:${wbCode || "direct"}`, questKeyFailScreen({ verdict, wbCode, nick: NICK })]);
      }
    }
  }
  out.push(["other-account", questKeyFailScreen({ verdict: keyOtherAccountVerdict(NICK, "Kid_1"), wbCode: "ABC1234", nick: "Kid_1" })]);
  for (const gamesVisibility of ["ok", "hidden", "none", "error"] as const) {
    out.push([`key:${gamesVisibility}`, questKeyScreen({ targets, wbCode: "ABC1234", nick: NICK, gamesVisibility })]);
  }
  for (const storedKey of [true, false]) {
    out.push([`fork:${storedKey}`, questForkScreen({ targets, keyEnabled: true, wbCode: "ABC1234", nick: NICK, storedKey })]);
  }
  out.push(["no-account", questNoAccountScreen({ nick: NICK, wbCode: "ABC1234" })]);
  return out;
}

describe("подписи кнопок квеста ≤ 40 символов", () => {
  it.each(screens())("%s", (_name, screen) => {
    for (const button of screen.rows.flat()) {
      expect(button.label.length).toBeLessThanOrEqual(VK_LABEL_MAX);
    }
  });
});

describe("страховка vkButtonLabel", () => {
  it("короткую не трогает, длинную обрезает до 40 с многоточием", () => {
    expect(vkButtonLabel("↩️ Другой способ")).toBe("↩️ Другой способ");
    const long = vkButtonLabel("🖥 Создам игру сам в Studio (нужен компьютер)");
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith("…")).toBe(true);
  });

  it("стоит на каждой кнопке квеста в ВК", () => {
    const src = readFileSync(join(__dirname, "..", "..", "vk", "handlers.ts"), "utf8");
    const fn = src.slice(src.indexOf("function buildQuestVkButton("), src.indexOf("function buildQuestVkButton(") + 1500);
    expect(fn).toContain("kb.urlButton({ label: vkButtonLabel(button.label)");
    expect(fn).toContain("label: vkButtonLabel(button.label),");
  });
});
