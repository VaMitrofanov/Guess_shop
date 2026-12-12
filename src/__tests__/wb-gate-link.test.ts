import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  wbCodeRetryMessage,
  wbGateMessage,
  wbGateReminderMessage,
  wbChatSafeText,
  wbGateShortUrl,
  wbGateUrl,
  wbGuideFallbackUrl,
  wbSiblingOwnCodeMessage,
  wbSiblingPosition,
  WB_CHAT_MESSAGE_MAX,
} from "../../bots/shared/wb-gate-link";
import { redactWbChatText } from "../../bots/shared/wb-delivery-crypto";

describe("WB gate link handed to the buyer", () => {
  /** `skip=1` only skips the marketing intro; the guide ignores `code` unless
   * `skip` is set too, so a code-bearing link needs both. Regression: the DBS
   * gate used to send `skip=1` alone, making the buyer retype the code. */
  it("carries both skip and the code, like every other bot surface", () => {
    expect(wbGateUrl("QUN5YFZ")).toBe("https://robloxbank.ru/guide?source=wb&skip=1&code=QUN5YFZ");
  });

  it("honours a configured origin without doubling the slash", () => {
    expect(wbGateUrl("QUN5YFZ", "https://robloxbank.ru/")).toBe(
      "https://robloxbank.ru/guide?source=wb&skip=1&code=QUN5YFZ",
    );
  });

  it("keeps the guide's own contract intact", () => {
    const page = readFileSync(resolve(__dirname, "../app/guide/page.tsx"), "utf8");
    // The guide only reads `code` when `skip` is present — see wbCodeFromUrl.
    expect(page).toContain("const skipGate = isWB && !!skip;");
    expect(page).toContain("skipGate && code");
  });

  it("names the amount and repeats the code as a manual fallback", () => {
    const message = wbGateMessage("QUN5YFZ", 1000);
    // ru-RU groups thousands with a non-breaking space, so match loosely.
    expect(message).toMatch(/1\s000 R\$/);
    expect(message).toContain("https://robloxbank.ru/wb/QUN5YFZ");
    expect(message).toContain("введите код: QUN5YFZ");
    expect(wbGateMessage("QUN5YFZ", null)).toContain("ваш номинал");
  });

  /** 01.11.2026: покупатель забывал код из ссылки и писал в поддержку без него.
   * 13.12.2026: в гейте ссылка — сразу после подтверждения, своей «плашкой»,
   * код заказа — следующим абзацем; в напоминаниях код по-прежнему вторым. */
  it("puts the link right under the confirmation and the order code after it", () => {
    const gate = wbGateMessage("QUN5YFZ", 1000).split("\n\n");
    expect(gate[1]).toBe("Ваша ссылка — код в ней уже подставлен:\nhttps://robloxbank.ru/wb/QUN5YFZ");
    expect(gate[2]).toMatch(/^Код вашего заказа: QUN5YFZ\n/);
    for (const message of [1, 2, 3].map((l) => wbGateReminderMessage("QUN5YFZ", 1000, l))) {
      expect(message.split("\n\n")[1]).toMatch(/^Код вашего заказа: QUN5YFZ\n/);
      expect(message).toMatch(/назовите код/);
    }
    expect(wbGateMessage("QUN5YFZ", 1000)).toMatch(/назовите код/);
    // Эхо гейта находится по первой строке — она не сдвинулась, и с извинением тоже.
    expect(wbGateMessage("QUN5YFZ", 1000).startsWith("Спасибо, код доставки получен!")).toBe(true);
    const late = wbGateMessage("QUN5YFZ", 1000, undefined, null, { late: true }).split("\n\n");
    expect(late[0]).toMatch(/^Спасибо, код доставки получен!.*Простите за задержку/);
    expect(late[1]).toContain("https://robloxbank.ru/wb/QUN5YFZ");
  });

  it("masks the order-code line in the stored transcript", () => {
    const stored = redactWbChatText(wbGateMessage("QUN5YFZ", 1000));
    expect(stored).not.toContain("QUN5YFZ");
    expect(stored).toContain("Код вашего заказа: •••••••");
  });

  /** `source=wb` switches /guide into the WB mode (code gate, bot buttons);
   * without it the buyer lands on the generic instruction. */
  it("gives a fallback URL that actually resolves to the guide", () => {
    expect(wbGuideFallbackUrl()).toBe("https://robloxbank.ru/guide?source=wb");
    const message = wbGateMessage("QUN5YFZ", 1000);
    expect(message).toContain("https://robloxbank.ru/guide?source=wb и введите код");
    expect(message).not.toMatch(/(?<!\/)\brobloxbank\.ru\/guide(?!\?)/);
  });

  /** Wildberries penalises sellers who steer buyers to outside platforms, so
   * the chat message must name no messenger — the page does that. */
  it("names no messenger in the WB chat", () => {
    const message = wbGateMessage("QUN5YFZ", 1000);
    expect(message).not.toMatch(/telegram|телеграм|вконтакте|\bvk\b|\bтг\b/i);
  });

  /** Без геймпасса Robux зачислить физически нельзя — это половина инструкции,
   * а покупатель доходил до страницы с ожиданием «сейчас просто скажу ник». */
  it("warns that a game pass is part of the job, not just a nick", () => {
    for (const message of [wbGateMessage("QUN5YFZ", 1000), wbGateReminderMessage("QUN5YFZ", 1000, 1)]) {
      expect(message).toMatch(/геймпасс/i);
      expect(message).toMatch(/ник Roblox/);
    }
  });

  /* Третье напоминание (неделя) появилось 12.09.2026: до него бот замолкал
     после суток НАВСЕГДА. Оба возврата, которые мы получили, пришли из этого
     хвоста, и оба с одним текстом — «не знаю, как сделать геймпасс». Значит
     повторять инструкцию бессмысленно: человек её видел. */
  it("the week-old nudge offers help instead of repeating the instruction", () => {
    const third = wbGateReminderMessage("QUN5YFZ", 500, 3);
    expect(third).toMatch(/напишите в этот чат/i);
    expect(third).toMatch(/живой человек/i);
    // Ссылка остаётся, но уже не как единственный ответ.
    expect(third).toContain(wbGateShortUrl("QUN5YFZ"));
    expect(third).not.toMatch(/вся инструкция/i);
  });

  /** 20.08: WB отклонил код покупателя, а покупателю ушло «Заказ подтверждён».
   * Вместо гейта в таком случае уходит просьба прислать код заново — и она не
   * должна ни подтверждать заказ, ни выдавать какой-либо код. */
  it("asks for another delivery code without confirming anything", () => {
    const retry = wbCodeRetryMessage();
    expect(retry).toMatch(/не подошёл/i);
    expect(retry).toMatch(/Доставки/);
    expect(retry).not.toMatch(/подтверждён/i);
    expect(retry).not.toContain("robloxbank.ru");
    expect(retry).not.toMatch(/telegram|телеграм|вконтакте|\bvk\b/i);
  });

  /** 21.08: покупательница взяла две карточки двум детям, оформила первую и
   * написала «во втором чате висит ник первого ребёнка». Сообщения в обоих
   * чатах были байт-в-байт одинаковыми, и ничто не говорило, что заказа два и
   * ник у каждого свой. */
  it("tells a buyer of several cards: one account or several, each order has its own link", () => {
    const message = wbGateMessage("QUN5YFZ", 500, undefined, { index: 2, total: 2 });
    expect(message).toContain("заказ 2 из 2");
    expect(message).toMatch(/на один аккаунт Roblox или на разные/);
    expect(message).toMatch(/своя ссылка/);
    // Подсказка не отменяет остального: ссылка и ручной фолбэк на месте.
    expect(message).toContain("https://robloxbank.ru/wb/QUN5YFZ");
    expect(message).toContain("введите код: QUN5YFZ");
    // И по-прежнему не уводит с площадки.
    expect(message).not.toMatch(/telegram|телеграм|вконтакте|\bvk\b/i);
  });

  /** 01.11.2026: код доставки из соседнего чата закрыл и этот заказ. */
  it("says the delivery code came from the sibling chat only for a basket", () => {
    const sib = wbGateMessage("QUN5YFZ", 500, undefined, { index: 2, total: 2 }, { codeFromSibling: true });
    expect(sib.startsWith("Спасибо, код доставки получен!")).toBe(true);
    expect(sib).toMatch(/получили в соседнем чате/);
    expect(wbGateMessage("QUN5YFZ", 500, undefined, null, { codeFromSibling: true })).not.toMatch(/соседнем чате/);
    const own = wbSiblingOwnCodeMessage({ index: 2, total: 2 });
    expect(own).toMatch(/заказа 2 из 2/);
    expect(own).toMatch(/111 111 или 111111/);
    expect(own).not.toMatch(/telegram|телеграм|вконтакте|\bvk\b/i);
  });

  /** 12.11.2026: WB завёл один чат на всю покупку — ссылка второго заказа
   * идёт туда же и обязана объяснить, что это не повтор. */
  it("explains a shared basket chat instead of the sibling-chat line", () => {
    const shared = wbGateMessage("QUN5YFZ", 500, undefined, { index: 1, total: 2 }, { codeFromSibling: true, sharedChat: true });
    expect(shared.startsWith("Спасибо, код доставки получен!")).toBe(true);
    expect(shared).toMatch(/один чат на всю покупку/);
    expect(shared).toMatch(/Это заказ 1 из 2/);
    expect(shared).not.toMatch(/соседнем чате/);
    expect(wbGateMessage("QUN5YFZ", 500, undefined, null, { sharedChat: true })).not.toMatch(/один чат/);
  });

  it("apologises only when the link is late, and still leads with the echo marker", () => {
    const late = wbGateMessage("QUN5YFZ", 500, undefined, { index: 1, total: 2 }, { sharedChat: true, late: true });
    expect(late.startsWith("Спасибо, код доставки получен!")).toBe(true);
    expect(late).toMatch(/Простите за задержку/);
    expect(wbGateMessage("QUN5YFZ", 500)).not.toMatch(/Простите/);
  });

  /** 12.11.2026: 1018 символов → WB 400, три выдачи не ушли. */
  it("never exceeds the WB chat message limit, whatever the combination", () => {
    const origin = "https://robloxbank.ru";
    for (const opts of [{}, { codeFromSibling: true }, { sharedChat: true }, { sharedChat: true, late: true, codeFromSibling: true }, { late: true }]) {
      for (const sibling of [null, { index: 1, total: 2 }, { index: 10, total: 12 }]) {
        const text = wbChatSafeText(wbGateMessage("QUN5YFZ", 12000, origin, sibling, opts));
        expect(text.length).toBeLessThanOrEqual(WB_CHAT_MESSAGE_MAX);
      }
    }
    for (const level of [1, 2, 3]) {
      const text = wbChatSafeText(wbGateReminderMessage("QUN5YFZ", 12000, level, origin, { index: 10, total: 12 }));
      expect(text.length).toBeLessThanOrEqual(WB_CHAT_MESSAGE_MAX);
    }
  });

  it("says nothing about siblings when the buyer has a single order", () => {
    for (const sibling of [undefined, null, { index: 1, total: 1 }]) {
      expect(wbGateMessage("QUN5YFZ", 500, undefined, sibling)).not.toMatch(/из \d+ в вашей покупке/);
    }
    expect(wbGateReminderMessage("QUN5YFZ", 500, 1)).not.toMatch(/из \d+ в вашей покупке/);
  });

  /** Напоминание про неоткрытую ссылку адресовано ровно тому покупателю,
   * который завис на второй карточке, — подсказка нужна и там. */
  it("repeats the multi-order hint in the reminder", () => {
    expect(wbGateReminderMessage("QUN5YFZ", 500, 1, undefined, { index: 1, total: 2 }))
      .toContain("заказ 1 из 2");
  });

  describe("позиция заказа внутри одной покупки", () => {
    /** `orderUid` общий у всей корзины WB, `wbOrderId` идут подряд. */
    it("numbers siblings in the order the buyer sees them", () => {
      const siblings = [{ wbOrderId: "5547803029" }, { wbOrderId: "5547803025" }];
      expect(wbSiblingPosition("5547803025", siblings)).toEqual({ index: 1, total: 2 });
      expect(wbSiblingPosition("5547803029", siblings)).toEqual({ index: 2, total: 2 });
    });

    /** ID заказа WB — строка (int64 не переживает JSON), поэтому лексикографика
     * без учёта длины поставила бы «9» после «10». */
    it("sorts numerically despite the ids being strings", () => {
      const siblings = [{ wbOrderId: "10" }, { wbOrderId: "9" }];
      expect(wbSiblingPosition("9", siblings)).toEqual({ index: 1, total: 2 });
    });

    it("stays silent for a lone order or an unknown id", () => {
      expect(wbSiblingPosition("1", [{ wbOrderId: "1" }])).toBeNull();
      expect(wbSiblingPosition("3", [{ wbOrderId: "1" }, { wbOrderId: "2" }])).toBeNull();
    });
  });

  /** Our seven-character activation code must not survive in the stored
   * transcript — including inside the link's query string. */
  it("is fully redacted before it reaches the chat history", () => {
    const stored = redactWbChatText(wbGateMessage("QUN5YFZ", 1000));
    expect(stored).not.toContain("QUN5YFZ");
    expect(stored).toContain("/wb/•••••••");
    expect(stored).toContain("введите код: •••••••");
    // Старая длинная ссылка в уже сохранённых сообщениях тоже маскируется.
    expect(redactWbChatText(wbGateUrl("QUN5YFZ"))).toContain("code=•••••••");
  });

  /* С 16.09.2026 WB экранирует текст чата: `&` доходит как `&amp;`, и ссылка
     `…&skip=1&code=…` открывалась с параметрами `amp;skip`/`amp;code` — код
     не подставлялся (21.09: 14 из 42 гейтов DBS). Ссылки для чата WB — без `&`. */
  describe("chat-safe text for Wildberries", () => {
    it("builds a short gate link without a single ampersand", () => {
      expect(wbGateShortUrl("QUN5YFZ")).toBe("https://robloxbank.ru/wb/QUN5YFZ");
      expect(wbGateShortUrl("QUN5YFZ", "https://robloxbank.ru/", { nick: "hidden_inv_buyer", stage: "key" }))
        .toBe("https://robloxbank.ru/wb/QUN5YFZ/key?u=hidden_inv_buyer");
    });

    it("every message for the WB chat is free of characters WB escapes", () => {
      const messages = [
        wbGateMessage("QUN5YFZ", 1000),
        wbGateMessage("QUN5YFZ", 500, undefined, { index: 1, total: 2 }),
        wbGateReminderMessage("QUN5YFZ", 1000, 1),
        wbGateReminderMessage("QUN5YFZ", 1000, 2),
        wbGateReminderMessage("QUN5YFZ", 1000, 3),
        wbCodeRetryMessage(),
      ];
      for (const message of messages) expect(wbChatSafeText(message)).not.toMatch(/["&'<>]/);
    });

    it("rewrites long guide links, quotes and apostrophes, and is idempotent", () => {
      const raw = `Раздел "Доставки", I'd pass: https://robloxbank.ru/guide?source=wb&skip=1&code=QUN5YFZ&username=hidden_inv_buyer&stage=key`;
      const safe = wbChatSafeText(raw);
      expect(safe).toBe("Раздел «Доставки», I’d pass: https://robloxbank.ru/wb/QUN5YFZ/key?u=hidden_inv_buyer");
      expect(wbChatSafeText(safe)).toBe(safe);
    });
  });
});
