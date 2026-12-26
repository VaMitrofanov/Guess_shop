/** Коды и ники ищем точно, по индексу (27.12.2026): `equals` + `insensitive` — это ILIKE, где `_` значит «любой символ». */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { exactCode, exactName } from "../../bots/shared/search-keys";

const root = join(__dirname, "../..");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === "__tests__" || entry.name.startsWith(".")) return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sources(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = [join(root, "src"), join(root, "bots")].flatMap(sources).map((path) => ({ path: relative(root, path), source: readFileSync(path, "utf8") }));

describe("точный поиск", () => {
  it("ключ кода — верхний регистр, ключ ника и имени — нижний, без пробелов по краям", () => {
    expect(exactCode(" abc1234 ")).toBe("ABC1234");
    expect(exactName(" Anya_2918 ")).toBe("anya_2918");
    expect(exactName("ЮРА")).toBe("юра");
  });

  it("точного совпадения «без регистра» в запросах нет", () => {
    const loose = files.filter(({ source }) => /equals:[^{}]*mode:\s*"insensitive"/.test(source)).map(({ path }) => path);
    expect(loose).toEqual([]);
  });

  it("столбцы …Lower пишет только база: в коде они встречаются лишь в условиях с exactName", () => {
    const wrong = files.flatMap(({ path, source }) =>
      [...source.matchAll(/\b(?:robloxUsername|probableNick|username|name|nick|buyerName)Lower:\s*(\w+)/g)]
        .filter((match) => match[1] !== "exactName")
        .map((match) => `${path}: ${match[0]}`));
    expect(wrong).toEqual([]);
  });
});
