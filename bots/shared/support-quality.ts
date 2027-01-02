export type SupportRow = {
  channel: string; action: string; category: string; peerKey: string; orderCode: string | null;
  createdAt: Date; question: string; answer: string | null; summary: string | null;
};

export function caseId(row: SupportRow) {
  return [row.channel, row.peerKey, row.orderCode ?? ""].join("|");
}

export function quality(rows: SupportRow[]) {
  const chats = new Set<string>(), handed = new Set<string>(), repeats = new Set<string>();
  const previous = new Map<string, number>(), questions = new Map<string, number>();
  let replies = 0, handoffs = 0, duplicate = 0, ignored = 0, timing = 0, failed = 0;
  for (const row of rows) {
    if (row.action === "ignore") { ignored++; continue; }
    const key = caseId(row);
    const at = row.createdAt.getTime();
    chats.add(key);
    if (row.action === "reply") {
      replies++;
      if (/\d+\s*(?:дн|час|сут)|недел/iu.test(row.answer ?? "")) timing++;
    }
    if (row.action === "escalate") {
      handoffs++;
      handed.add(key);
      if (at - (previous.get(key) ?? -Infinity) < 86400000) duplicate++;
      previous.set(key, at);
      if (/ответ .*не уш[её]л|не доставлен/iu.test(row.summary ?? "")) failed++;
    }
    const text = row.question.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    if (text.length < 8 || row.question.startsWith("[")) continue;
    const query = key + "|" + text;
    if (at - (questions.get(query) ?? -Infinity) < 86400000) repeats.add(key);
    questions.set(query, at);
  }
  return { chats: chats.size, self: chats.size - handed.size, replies, handoffs, duplicate, ignored, timing, failed, repeats: repeats.size };
}

export const qualitySelect = {
  channel: true, action: true, category: true, peerKey: true, orderCode: true,
  createdAt: true, question: true, answer: true, summary: true,
} as const;

// Только нейтральные формулировки. Никакой текст чата не копируется в образец.
const lessons = [
  [/ник.*(?:не найден|не находит)|имя.*аватар/iu, "Roblox не находит ник из профиля", "Сверьте ник со строкой под крупным именем в профиле Roblox. Нужна строка со знаком @.", "строкой"],
  [/(?:где|найти|взять).{0,30}(?:id|айди).{0,12}пасс/iu, "Где взять ID моего геймпасса?", "В списке Passes откройте меню «⋯» у нужного пасса и нажмите Copy Asset ID. Получилось скопировать цифры?", "Copy Asset ID"],
  [/(?:нет|без).{0,12}(?:игры|плейса)|создать игру/iu, "Нет игры для геймпасса, что делать?", "В «Сделайте за меня» добавьте к тому же ключу право universe с доступом write. Оно нужно для создания игры.", "universe"],
  [/региональн|regional pricing/iu, "Как выключить региональную цену пасса?", "Откройте Sales у пасса, выключите Regional Pricing и нажмите Save Changes.", "Regional Pricing"],
  [/пасс.{0,20}(?:не прода|снят с продаж|не в продаж)/iu, "Геймпасс не в продаже, как включить?", "Откройте Sales у геймпасса, включите Item for sale и сохраните изменения.", "Item for sale"],
  [/аватар.{0,18}(?:не груз|не прогруз)/iu, "Аватар не грузится, как проверить аккаунт?", "Сверьте ник со знаком @ в профиле Roblox с ником в заказе. Если они различаются, не подтверждайте аккаунт.", "Сверьте ник"],
] as const;

export function candidateFor(question: string) {
  const hit = lessons.find(([pattern]) => pattern.test(question));
  return hit && { question: hit[1], answer: hit[2], expected: hit[3] };
}

export function supportSince(days: number, now = Date.now()) {
  return new Date(now - days * 86400000);
}

export function pendingScreens(rows: SupportRow[], now = Date.now()) {
  const latest = new Map<string, SupportRow>();
  for (const r of rows) if (r.action !== "ignore") latest.set(caseId(r), r);
  return [...latest.values()].filter(r => r.orderCode && /^[A-Z0-9]{7}$/.test(r.orderCode) &&
    r.action === "escalate" && now - +r.createdAt > 20 * 60000 && /скрин|снимок/iu.test(r.question + " " + r.summary));
}
