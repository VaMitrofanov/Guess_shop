import { maskPassword } from "../support-ai-log";

describe("пароль клиента в журнал ИИ не пишем", () => {
  test.each([
    ["Пароль: qwerty12", "Пароль: •••"],
    ["ник Lisa_2015 пароль Kot-2015!", "ник Lisa_2015 пароль •••"],
    ["мой пасворд - abc123", "мой пасворд - •••"],
    ["password: hunter2", "password: •••"],
  ])("%s", (said, kept) => expect(maskPassword(said)).toBe(kept));

  test.each([
    "Нужен ли пароль от аккаунта?",
    "Забыл пароль, что делать",
    "ник Lisa_2015, геймпасс 1234567890",
  ])("обычные слова не трогаем: %s", (said) => expect(maskPassword(said)).toBe(said));
});
