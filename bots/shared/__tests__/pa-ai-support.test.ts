/**
 * ИИ-поддержка @RobloxBank_PA (12.11.2026): страховка поверх модели и контекст.
 */
import {
  workerDecides, CHANNEL_NOTES, customerContext, guardDecision, PA_AI_SYSTEM, ignoreNeedsSecondLook, type PaAiDecision } from "../pa-ai-support";

const reply = (over: Partial<PaAiDecision> = {}): PaAiDecision => ({
  action: "reply", category: "order_status", reply: "Ваш заказ в очереди на выкуп.", summary: "", draft: "", ...over,
});

describe("guardDecision", () => {
  it("обычный ответ проходит как есть", () => {
    expect(guardDecision(reply(), "где мой заказ?").action).toBe("reply");
  });

  it("деньги и угрозы в сообщении — только человеку", () => {
    const d = guardDecision(reply(), "вы мошенники верните деньги");
    expect(d.action).toBe("escalate");
    expect(d.category).toBe("refund");
    expect(d.draft).toBe("Ваш заказ в очереди на выкуп.");
  });

  it("обещание денег или чужая ссылка в ответе — человеку", () => {
    expect(guardDecision(reply({ reply: "Не переживайте, вернём деньги" }), "где заказ").action).toBe("escalate");
    expect(guardDecision(reply({ reply: "Смотрите https://example.com" }), "где заказ").action).toBe("escalate");
    expect(guardDecision(reply({ reply: "Пишите в https://t.me/RobloxBankBot" }), "где заказ").action).toBe("reply");
    expect(guardDecision(reply({ reply: "Откройте https://create.roblox.com/dashboard/creations" }), "где пасс").action).toBe("reply");
  });

  it("наш сайт можно (коды, 26.11), подделку под него — нет; в чате WB сайт — человеку", () => {
    expect(guardDecision(reply({ reply: "На будущее: коды на https://robloxbank.ru/#codes" }), "долго").action).toBe("reply");
    expect(guardDecision(reply({ reply: "Коды: https://robloxbank.ru" }), "долго").action).toBe("reply");
    expect(guardDecision(reply({ reply: "Коды: https://robloxbank.ru.example.com/x" }), "долго").action).toBe("escalate");
    expect(guardDecision(reply({ reply: "Есть коды на robloxbank.ru" }), "долго", "wb_chat").action).toBe("escalate");
  });

  it("база знаний: коды, часть не больше 1500, запрет догадок о Roblox", () => {
    expect(PA_AI_SYSTEM).toContain("roblox.com/redeem");
    // Потолок «1500 на пасс» вернули 14.12.2026 (владелец): 2000 = 1500 + 500.
    expect(PA_AI_SYSTEM).toContain("Один пасс — не больше 1500 R$ на руки");
    expect(PA_AI_SYSTEM).not.toContain("Один пасс закрывает заказ любой суммы");
    // По ключу — стандартные пассы, состав клиенту не расписываем.
    expect(PA_AI_SYSTEM).toContain("200, 300, 500, 1000 и 1500");
    expect(PA_AI_SYSTEM).toContain("Строить догадки о Roblox");
  });

  it("база знаний: азбука для новичков и кнопки как в ботах", () => {
    expect(PA_AI_SYSTEM).toContain("АЗБУКА ДЛЯ ТЕХ, КТО ВПЕРВЫЕ");
    expect(PA_AI_SYSTEM).toContain("«Get Robux»");
    expect(PA_AI_SYSTEM).toContain("до 5% за друзей");
    // В TG кнопка «📦 Мой заказ», во ВК — «📊 Мой заказ» (так в коде ботов).
    expect(PA_AI_SYSTEM).not.toContain("📊 Мой заказ");
    expect(PA_AI_SYSTEM).toContain("📦 Мой заказ");
  });

  it("боты TG и ВК — на «вы» (правило владельца 18.11)", () => {
    expect(CHANNEL_NOTES.tg_bot).not.toContain("«ты»");
    expect(CHANNEL_NOTES.vk_bot).not.toContain("«ты»");
    expect(CHANNEL_NOTES.vk_bot).toContain("📊 Мой заказ");
  });

  it("смена ника — воркер отвечает сам (владелец 29.11, JDDR6UB)", () => {
    const d = guardDecision(reply({ category: "wrong_account", reply: "Ник поменяли на Ler4eg569847, пришлите пасс на этом аккаунте" }), "мой ник Ler4eg569847");
    expect(d.action).toBe("reply");
  });

  it("пустой ответ — человеку", () => {
    expect(guardDecision(reply({ reply: "  " }), "где заказ").action).toBe("escalate");
  });
});

describe("customerContext", () => {
  const now = new Date("2026-11-12T16:00:00Z");
  it("незнакомец — так и сказано", () => {
    expect(customerContext({ name: "Анна", known: false, orders: [], now })).toContain("нет");
  });

  it("заморозка видна как «заморожен» — причину даёт строка «причина» (29.11.2026)", () => {
    const t = customerContext({
      name: "Анна", known: true, now,
      orders: [{ wbCode: "ZT8BW8D", amount: 500, status: "PENDING", createdAt: now, completedAt: null, heldAt: now,
        robloxUsername: "anya", gamepassUrl: null, isDirectOrder: false }],
    });
    expect(t).toContain("заморожен");
    expect(t).not.toContain("нужен человек");
    expect(t).toContain("ZT8BW8D");
  });

  it("база знаний стабильна: без дат и данных покупателя (иначе ломается кэш)", () => {
    expect(PA_AI_SYSTEM).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("воркер отвечает сам вместо передачи, если черновик чистый (@ptichkamax, 29.11.2026)", () => {
    const esc = (over: Record<string, unknown> = {}) => ({ action: "escalate" as const, category: "order_status" as const, reply: "", summary: "заморожен", draft: "Заказ на паузе: к нему на WB оставлен отзыв ★1. Расскажите, что не получилось?", ...over });
    expect(workerDecides(esc() as never, "уже неделю не приходят робуксы").action).toBe("reply");
    // деньги не через WB, прямые продажи, суд — человеку
    expect(workerDecides(esc({ category: "refund" }) as never, "верните деньги").action).toBe("escalate");
    expect(workerDecides(esc({ category: "direct_purchase" }) as never, "хочу купить напрямую").action).toBe("escalate");
    expect(workerDecides(esc() as never, "пойду в суд").action).toBe("escalate");
    // передачу назначила проверка (обещание/выдумка) — сам не шлёт
    expect(workerDecides(esc({ guarded: true }) as never, "где робуксы").action).toBe("escalate");
    expect(workerDecides(esc({ draft: "Вернём деньги завтра" }) as never, "где робуксы").action).toBe("escalate");
    expect(workerDecides(esc({ draft: "" }) as never, "где робуксы").action).toBe("escalate");
  });
});

describe("молчать можно только на «спасибо» (14.12.2026, FRLKX4Z)", () => {
  it.each([
    "Робуксов все ещё нету.",
    "Здравствуйте. Не получается по вашим шагам сделать все. Заморочено. Можете помочь?",
    "Где мои робуксы",
    "А долго ещё?",
    "нет",
    "[прислал скриншот]",
    "[прислал файл без текста]",
    "Я всё сделала как вы написали, теперь что дальше нужно нажимать",
  ])("по делу — переспросить: %s", (t) => expect(ignoreNeedsSecondLook(t)).toBe(true));

  it.each(["Спасибо", "Ок", "ок 👍", "Спасибо, жду!", "Хорошо, спасибо", "Здравствуйте", "Добрый день!", "👍", "Заработай 1000$ в день, подпишись на канал"])(
    "можно молчать: %s", (t) => expect(ignoreNeedsSecondLook(t)).toBe(false));

  it("в промпте: дело не ignore, автоответ — не ответ человека", () => {
    expect(PA_AI_SYSTEM).toContain("НИКОГДА не ignore");
    expect(PA_AI_SYSTEM).toContain("[автоответ]");
  });
});

it.each(["Пришлите логин и пароль", "Напишите код подтверждения", "Сообщите данные для входа"])("не просим доступ через ответ и черновик: %s", text => {
  for (const d of [reply({ reply: text }), reply({ action: "escalate", draft: text })]) {
    expect(guardDecision(d, "Нет ПК")).toMatchObject({ action: "escalate", guarded: true, reply: "", draft: "" });
  }
});
it("совет сменить пароль — не просьба о доступе", () => {
  for (const text of ["Ник сохранили. Пароль, который вы прислали, лучше сменить в настройках Roblox.", "Смените пароль в настройках Roblox."]) {
    expect(guardDecision(reply({ reply: text }), "@lisa_2015").action).toBe("reply");
  }
  for (const text of ["Скажите пароль, мы сменим его", "Пришлите пароль, потом его можно сменить"]) {
    expect(guardDecision(reply({ reply: text }), "@lisa_2015").action).toBe("escalate");
  }
});
it("просьбу о помощи нельзя проигнорировать, благодарность можно", () => {
  const d = reply({ action: "ignore", reply: "" });
  expect(guardDecision(d, "не получается").action).toBe("escalate");
  expect(guardDecision(d, "спасибо").action).toBe("ignore");
  expect(guardDecision(reply({ reply: "Пароль не нужен." }), "нет ПК").action).toBe("reply");
});
