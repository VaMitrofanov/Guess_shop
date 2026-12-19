/**
 * Уведомления админам — в беседу по темам (14.11.2026). Беседы нет — личка,
 * тема выключена — тишина, кнопки web_app в беседе — ссылкой startapp.
 */

export {};

const ENV = process.env.ADMIN_IDS;
const originalQuietHours = process.env.ADMIN_QUIET_HOURS;
beforeEach(() => {
  process.env.ADMIN_QUIET_HOURS = "0-8";
});
afterEach(() => {
  if (originalQuietHours === undefined) delete process.env.ADMIN_QUIET_HOURS;
  else process.env.ADMIN_QUIET_HOURS = originalQuietHours;
  process.env.ADMIN_IDS = ENV;
  jest.resetModules();
});

async function load(row: { cursor: string | null; metadata: unknown } | null) {
  process.env.ADMIN_IDS = "111,222";
  const mod = await import("../admin-route");
  mod.registerAdminRouteDb({ wbSyncCursor: { findUnique: async () => row } });
  mod.resetAdminRouteCache();
  return mod;
}

const GROUP = { cursor: "-1001", metadata: { topics: { action: 10, feed: 11, direct: 12, reviews: 13, buyout: 14, system: 15, cases: 16 } } };

describe("тема по смыслу", () => {
  it("прямые, отзывы и система — всегда в своей теме", async () => {
    const { topicForNotice } = await load(null);
    expect(topicForNotice({ marker: "done", zone: "ПРЯМОЙ" })).toBe("direct");
    expect(topicForNotice({ marker: "action", zone: "ОТЗЫВ" })).toBe("reviews");
    expect(topicForNotice({ marker: "urgent", zone: "СИСТЕМА" })).toBe("system");
  });

  it("обращение покупателя — «Нужно действие», «застрял» без просьбы — тихо в ленту", async () => {
    const { topicForNotice } = await load(null);
    expect(topicForNotice({ marker: "action", zone: "ПОДДЕРЖКА" })).toBe("action");
    expect(topicForNotice({ marker: "waiting", zone: "ПОДДЕРЖКА" })).toBe("feed");
  });

  it("темы создаются в порядке владельца: особые заказы, потом прямые", async () => {
    const { ADMIN_TOPIC_KEYS } = await load(null);
    expect(ADMIN_TOPIC_KEYS.slice(0, 3)).toEqual(["cases", "direct", "action"]);
  });

  it("остальное: нужен человек → «Нужно действие», автоматика → тихая лента", async () => {
    const { topicForNotice } = await load(null);
    expect(topicForNotice({ marker: "urgent", zone: "DBS" })).toBe("action");
    expect(topicForNotice({ marker: "action", zone: "WB" })).toBe("action");
    expect(topicForNotice({ marker: "waiting", zone: "WB" })).toBe("feed");
    expect(topicForNotice({ marker: "done", zone: "ВЫКУП" })).toBe("feed");
  });
});

describe("получатели", () => {
  it("беседа есть — одно сообщение в нужную тему; тихое, если человеку делать нечего", async () => {
    const { adminTargets, adminTargetsForNotice } = await load(GROUP);
    expect(await adminTargets("direct", { loud: true, now: new Date("2026-12-16T09:00:00Z") })).toEqual([
      { key: "-1001#12", chatId: "-1001", extra: { message_thread_id: 12 }, group: true },
    ]);
    const [quiet] = await adminTargetsForNotice({ marker: "done", zone: "DBS" });
    expect(quiet.extra).toEqual({ message_thread_id: 11, disable_notification: true });
  });

  it("беседы нет — каждому админу в личку, как раньше", async () => {
    const { adminTargets } = await load(null);
    expect((await adminTargets("action")).map((t) => t.chatId)).toEqual(["111", "222"]);
  });

  it("темы нет в настройках — тоже личка: уведомление не теряется", async () => {
    const { adminTargets } = await load({ cursor: "-1001", metadata: { topics: {} } });
    expect((await adminTargets("cases")).map((t) => t.chatId)).toEqual(["111", "222"]);
  });

  it("выключенная тема — никому (так потом и уберём лишнее)", async () => {
    const { adminTargets } = await load({ ...GROUP, metadata: { ...GROUP.metadata, adminRouteOff: ["feed"] } });
    expect(await adminTargets("feed")).toEqual([]);
  });
});

describe("копии в личку общего аккаунта (@RobloxBank_PA)", () => {
  const WITH_DM = { ...GROUP, metadata: { ...GROUP.metadata, dmIds: ["555"] } };

  it("важное со звуком — в беседу и копией в личку", async () => {
    const { adminTargets } = await load(WITH_DM);
    const targets = await adminTargets("direct", { loud: true, now: new Date("2026-12-16T09:00:00Z") });
    expect(targets.map((x) => x.chatId)).toEqual(["-1001", "555"]);
    expect(targets[1]).toMatchObject({ key: "555", group: false, extra: {} });
  });

  it("тихое и системное в личку не идут", async () => {
    const { adminTargets } = await load(WITH_DM);
    expect((await adminTargets("feed")).map((x) => x.chatId)).toEqual(["-1001"]);
    expect((await adminTargets("direct", { loud: true, groupOnly: true })).map(x => x.chatId)).toEqual(["-1001"]);
    expect((await adminTargets("direct", { loud: true, groupOnly: true, urgent: true })).map(x => x.chatId)).toEqual(["-1001", "555"]);
    expect((await adminTargets("direct", { loud: false })).map((x) => x.chatId)).toEqual(["-1001"]);
    expect((await adminTargets("action", { loud: true })).map(x => x.chatId)).toEqual(["-1001"]);
    expect((await adminTargets("system", { loud: true, urgent: true })).map(x => x.chatId)).toEqual(["-1001", "555"]);
    expect((await adminTargets("system", { loud: true })).map((x) => x.chatId)).toEqual(["-1001"]);
  });

  it("названия тем — без эмодзи (иначе Telegram задваивает их с иконкой)", async () => {
    const { ADMIN_TOPICS } = await load(null);
    for (const t of Object.values(ADMIN_TOPICS)) expect(t.title).toMatch(/^[А-ЯЁA-Z]/);
  });
});

describe("кнопки и ветки в беседе", () => {
  it("web_app → ссылка startapp с кодом заказа; callback-кнопки не трогаем", async () => {
    const { adminTargets, groupSafeMarkup } = await load(GROUP);
    const [t] = await adminTargets("buyout");
    const kb = groupSafeMarkup({
      inline_keyboard: [
        [{ text: "✅ ВЫКУПЛЕНО", callback_data: "admin_ok:1" }],
        [{ text: "📊 Дашборд", web_app: { url: "https://robloxbank.ru/twa?q=ZZF7T5B&k=secret" } }],
      ],
    }, t) as { inline_keyboard: Array<Array<Record<string, unknown>>> };
    expect(kb.inline_keyboard[0][0]).toEqual({ text: "✅ ВЫКУПЛЕНО", callback_data: "admin_ok:1" });
    expect(kb.inline_keyboard[1][0]).toEqual({ text: "📊 Дашборд", url: "https://t.me/RobloxBankBot?startapp=ZZF7T5B" });
  });

  it("в личке кнопки остаются как были", async () => {
    const { adminTargets, groupSafeMarkup } = await load(null);
    const [t] = await adminTargets("buyout");
    const markup = { inline_keyboard: [[{ text: "📊", web_app: { url: "https://robloxbank.ru/twa?q=X1" } }]] };
    expect(groupSafeMarkup(markup, t)).toBe(markup);
  });

  it("ответ на корень — только в той же теме", async () => {
    const { adminTargets, replyToRootFor } = await load(GROUP);
    const [feed] = await adminTargets("feed");
    const [action] = await adminTargets("action");
    const roots = { "-1001#11": 500 };
    expect(replyToRootFor(roots, feed)).toEqual({ reply_to_message_id: 500, allow_sending_without_reply: true });
    expect(replyToRootFor(roots, action)).toEqual({});
  });
});

describe("тихие часы (16.11.2026)", () => {
  const at = (mskHour: number) => new Date(Date.UTC(2026, 10, 16, (mskHour + 21) % 24, 30));

  it("00–08 МСК по умолчанию, через полночь и выключение", async () => {
    const { isQuietHour } = await import("../admin-route");
    expect(isQuietHour(at(3), "0-8")).toBe(true);
    expect(isQuietHour(at(8), "0-8")).toBe(false);
    expect(isQuietHour(at(23), "23-7")).toBe(true);
    expect(isQuietHour(at(12), "23-7")).toBe(false);
    expect(isQuietHour(at(3), "off")).toBe(false);
  });

  it("ночью 🟠 только в тему без звука, 🔴 также в личку со звуком", async () => {
    process.env.ADMIN_QUIET_HOURS = "0-8";
    try {
      const mod = await load({ cursor: "-100", metadata: { topics: { action: 5 }, dmIds: ["999"] } });
      const night = at(3);
      const action = await mod.adminTargetsForNotice({ marker: "action", zone: "DBS" }, night);
      expect(action.map((t) => t.extra.disable_notification)).toEqual([true]);
      const urgent = await mod.adminTargetsForNotice({ marker: "urgent", zone: "DBS" }, night);
      expect(urgent.map((t) => t.extra.disable_notification)).toEqual([undefined, undefined]);
    } finally {
      process.env.ADMIN_QUIET_HOURS = "off";
    }
  });
});

describe("переезд тем (30.11.2026: «Уведы» 9 → 5)", () => {
  it("старые темы падают в тему-дом, звук и копия в личку — по виду уведа", async () => {
    const WITH_DM = { ...GROUP, metadata: { ...GROUP.metadata, topics: { ...GROUP.metadata.topics, codes: 17, watch: 18 }, dmIds: ["555"] } };
    const { adminTargets } = await load(WITH_DM);
    const [buyout] = await adminTargets("buyout");
    expect(buyout.key).toBe("-1001#10"); // «К выкупу» → «Сделать»
    const codes = await adminTargets("codes");
    expect(codes.map((t) => t.key)).toEqual(["-1001#12", "555"]); // «Коды» → «Прямые и коды», копия в личку PA остаётся
    expect((await adminTargets("watch"))[0].key).toBe("-1001#16"); // «Уебки» → «Особые и Уебки»
    const [system] = await adminTargets("system", { loud: false });
    expect(system.key).toBe("-1001#11"); // «Система» → «Лента и система»
    expect(system.extra).toMatchObject({ disable_notification: true });
  });

  it("дома ещё нет — старая тема", async () => {
    const { adminTargets } = await load({ cursor: "-1001", metadata: { topics: { buyout: 14 } } });
    expect((await adminTargets("buyout"))[0].key).toBe("-1001#14");
  });

  it("беседа создаёт только темы-дома", async () => {
    const { HOME_TOPIC_KEYS } = await load(null);
    expect(HOME_TOPIC_KEYS).toEqual(["cases", "direct", "action", "reviews", "feed"]);
  });

  it("хроника «покупатель сделал Х» в беседы не идёт, пока не включили", async () => {
    const { chronicleInChat } = await load(null);
    const was = process.env.ADMIN_CHRONICLE;
    delete process.env.ADMIN_CHRONICLE;
    expect(chronicleInChat()).toBe(false);
    process.env.ADMIN_CHRONICLE = "on";
    expect(chronicleInChat()).toBe(true);
    if (was === undefined) delete process.env.ADMIN_CHRONICLE; else process.env.ADMIN_CHRONICLE = was;
  });
});
