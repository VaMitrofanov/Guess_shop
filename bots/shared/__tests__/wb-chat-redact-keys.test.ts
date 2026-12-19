import { containsSecretToken, redactWbChatText } from "../wb-delivery-crypto";

// Ключ выдуманный: формат как у Open Cloud (base64, порезан на строки), значение — нет.
const FAKE_KEY_LINES = [
  "Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56Qr78St",
  "Uv90Wx12Yz34Ab56Cd78Ef90Gh12Ij34",
  "Kl56Mn78",
];

describe("копия переписки WB хранит ключ как есть (владелец 29.11.2026)", () => {
  it("ключ не скрывается — его можно применить позже", () => {
    const out = redactWbChatText(FAKE_KEY_LINES.join("\n"));
    expect(out).toBe(FAKE_KEY_LINES.join("\n"));
  });

  it("обычные слова, ники, ссылки на пасс и номера не трогает", () => {
    const text = "Здравствуйте! Ник Avrora_GamesSuper, пасс https://www.roblox.com/game-pass/2083382474/Some-Name, заказ 6279394778";
    expect(redactWbChatText(text)).toBe(text);
  });

  it("признак ключа — для ветки «ключ из чата WB»", () => {
    expect(containsSecretToken(FAKE_KEY_LINES.join("\n"))).toBe(true);
    expect(containsSecretToken("Пришлите, пожалуйста, ссылку на геймпасс")).toBe(false);
  });
});
