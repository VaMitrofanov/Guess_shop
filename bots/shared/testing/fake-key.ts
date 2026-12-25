/**
 * Ненастоящий ключ Roblox для тестов: собран по строению живых (48 знаков
 * секрета + base64 от JWT с подписью RS256 на 342 знака), но никем не выпущен.
 */

const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Псевдослучайная строка: одинаковая от запуска к запуску. */
export function noise(length: number, seed: number): string {
  let x = seed;
  return Array.from({ length }, () => {
    x = (x * 48271) % 2147483647;
    return ABC[x % ABC.length];
  }).join("");
}

const b64url = (v: string) => Buffer.from(v).toString("base64url");

/** `ownerId` меняет длину тела, а от неё зависит, кончается ли ключ на «=». */
export function fakeKey(opts: { ownerId?: string; alg?: string; sig?: number } = {}): string {
  const header = b64url(JSON.stringify({ alg: opts.alg ?? "RS256", kid: "sig-2021-07-13T18:51:49Z", typ: "JWT" }));
  const payload = b64url(JSON.stringify({ aud: "RobloxInternal", iss: "CloudAuthenticationService", ownerId: opts.ownerId ?? "123456789", exp: 1766000000 }));
  return noise(48, 7) + Buffer.from(`${header}.${payload}.${noise(opts.sig ?? 342, 11)}`).toString("base64");
}

/** Тот же ключ, распознанный с фотографии: строки по 40 знаков, l и I перепутаны. */
export const seenFromPhoto = (key: string): string => key.replace(/l/g, "I").match(/.{1,40}/g)!.join("\n");
