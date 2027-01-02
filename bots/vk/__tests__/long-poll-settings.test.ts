import { ensureLongPoll } from "../long-poll-settings";

const groups = (settings: { is_enabled: unknown; events: Record<string, unknown> }) => ({
  getLongPollSettings: jest.fn(async () => settings),
  setLongPollSettings: jest.fn(async () => 1),
});

test("всё уже включено — настройки не трогаем", async () => {
  const api = groups({ is_enabled: true, events: { message_new: 1, message_reply: 1, group_join: 1 } });
  await expect(ensureLongPoll(api, 7)).resolves.toBe("события включены");
  expect(api.setLongPollSettings).not.toHaveBeenCalled();
});

test("не хватает события — включаем все нужные, версию API не навязываем", async () => {
  const api = groups({ is_enabled: true, events: { message_new: 1, message_reply: 0, group_join: 1 } });
  await expect(ensureLongPoll(api, 7)).resolves.toBe("включили message_reply");
  expect(api.setLongPollSettings).toHaveBeenCalledWith({ group_id: 7, enabled: true, message_new: true, message_reply: true, group_join: true });
});

test("Long Poll выключен целиком — включаем", async () => {
  const api = groups({ is_enabled: false, events: { message_new: 1, message_reply: 1, group_join: 1 } });
  await expect(ensureLongPoll(api, 7)).resolves.toBe("включили Long Poll");
  expect(api.setLongPollSettings).toHaveBeenCalledTimes(1);
});
