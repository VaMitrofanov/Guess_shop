import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * С RF-хоста в Telegram ходим через мост.
 *
 * **Алерты drift-watch молчали шесть недель.** Скрипт слал в `api.telegram.org`
 * напрямую — с хоста, который Telegram не видит (ровно поэтому сайт и бот ВК
 * живут за мостом). С 27.07 по 07.09 в логе 3046 строк `alert to <id> failed`,
 * `curl: (28) Failed to connect`. Монитор при этом исправно чинил Guide, то есть
 * работал вслепую: перестань самолечение справляться — никто бы не узнал.
 */

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
/** Только код: строки-комментарии объясняют, как делать НЕ надо. */
const shellCode = (rel: string) => read(rel).replace(/^\s*#.*$/gm, "");

describe("drift-watch шлёт алерты через мост", () => {
  const script = shellCode("scripts/drift-watch.sh");

  test("отправка идёт на /tg-proxy и берёт адрес моста из окружения Web", () => {
    expect(script).toContain("/tg-proxy");
    expect(script).toContain("VALIDATOR_SOURCE_URL");
    expect(script).toContain("VALIDATOR_KEY");
  });

  test("прямой вызов Telegram остался только запасным путём", () => {
    // Он допустим (хост может и видеть Telegram), но не может быть единственным.
    const direct = script.indexOf("api.telegram.org/bot");
    const bridge = script.indexOf("$bridge/tg-proxy");
    expect(bridge).toBeGreaterThan(-1);
    expect(bridge).toBeLessThan(direct);
  });

  test("ключ моста передаётся массивом, а не подстановкой с кавычками", () => {
    // `${bkey:+-H "x-validator-key: $bkey"}` bash разбивает по пробелам уже
    // ПОСЛЕ подстановки, кавычки не перечитываются — мост отвечал бы 401.
    expect(script).not.toContain('${bkey:+-H');
    expect(script).toContain('curl_headers+=(-H "x-validator-key: $bkey")');
  });

  test("исход отправки виден в логе, а не только ошибка curl", () => {
    // `-o /dev/null` прятал тело ответа, и `{"ok":false}` выглядел успехом.
    expect(script).toContain('"ok":true');
    expect(script).toContain("alert delivered");
  });

  test("значения можно подменить снаружи — иначе отправку нечем проверить", () => {
    expect(script).toContain('if [[ -n "${!name:-}" ]]; then');
  });
});
