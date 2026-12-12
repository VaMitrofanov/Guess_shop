import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";
import { GAMEPASS_WRITE, KEY_SCOPES, UNIVERSE_WRITE } from "../key-scopes";

/**
 * Права ключа — один источник (волна 1 ультра-ревью 12.12.2026).
 * Строки `game-pass:write` / `universe:write` / `game-pass:read` в коде (не в
 * комментариях) пишутся только в key-scopes.ts. Оставшиеся копии — ниже, число
 * по файлу может только падать.
 */
const LEFT: Record<string, number> = {
  // JSX инструкции: строка внутри разметки с картинками — переводить вместе с правкой экрана.
  "src/app/guide/KeyCreate.tsx": 6,
  // Блочный комментарий без звёздочек в начале строки.
  "bots/shared/key-introspect.ts": 1,
  // История апдейтов: что объявили тогда, то и лежит.
  "bots/shared/release-notes.ts": 2,
  // Одна строка-воркфлоу ИИ на 2400 диалогов.
  "bots/shared/support-workflow.ts": 1,
  // Тексты чата WB про universe → write с пробелами, без кода.
  "bots/shared/wb-chat-key.ts": 3,
};

describe("права ключа — один источник", () => {
  test("ровно две строки: game-pass:write и universe:write", () => {
    expect(KEY_SCOPES.map((k) => k.scope)).toEqual([GAMEPASS_WRITE, UNIVERSE_WRITE]);
    expect([GAMEPASS_WRITE, UNIVERSE_WRITE]).toEqual(["game-pass:write", "universe:write"]);
  });

  test("новых копий строки прав нет", () => {
    const root = join(__dirname, "../../..");
    const re = /game-pass:(?:write|read)|universe:write/;
    const now: Record<string, number> = {};
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { walk(p); continue; }
        if (!/\.(ts|tsx)$/.test(name)) continue;
        const rel = relative(root, p);
        if (rel === "bots/shared/key-scopes.ts") continue;
        const n = readFileSync(p, "utf8").split("\n")
          .filter((l) => re.test(l) && !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).length;
        if (n) now[rel] = n;
      }
    };
    walk(join(root, "src"));
    walk(join(root, "bots"));
    const grown = Object.entries(now).filter(([f, n]) => n > (LEFT[f] ?? 0)).map(([f, n]) => `${f}: ${n} (можно ${LEFT[f] ?? 0})`);
    expect(grown).toEqual([]);
  });

  test("личный кабинет просит те же две строки, что инструкция", () => {
    const lk = readFileSync(join(__dirname, "../../../src/components/customer-roblox-key.tsx"), "utf8");
    expect(lk).toContain("{GAMEPASS_WRITE}");
    expect(lk).toContain("{UNIVERSE_WRITE}");
    expect(lk).not.toMatch(/отметь <b>обе<\/b> строки/);
  });
});
