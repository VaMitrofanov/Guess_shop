import { appendToNotice } from "../notice-edit";

const ctx = (message: unknown, edit = jest.fn<Promise<void>, unknown[]>(async () => undefined)) =>
  ({ ctx: { callbackQuery: { message }, editMessageText: edit } as never, edit });

it("дописывает исход и сохраняет вид: разметка едет отдельно, а не тегами", async () => {
  const entities = [{ type: "bold", offset: 0, length: 5 }, { type: "code", offset: 6, length: 7 }];
  const { ctx: c, edit } = ctx({ text: "Заказ ZZF7T5B", entities });
  await appendToNotice(c, "✅ Аня <3 решила", { reply_markup: { inline_keyboard: [] } });
  const [text, extra] = edit.mock.calls[0] as [string, Record<string, unknown>];
  expect(text).toBe("Заказ ZZF7T5B\n\n✅ Аня <3 решила");
  expect(extra).toMatchObject({ entities, reply_markup: { inline_keyboard: [] } });
  // С parse_mode голый «<» уронил бы правку целиком.
  expect(extra).not.toHaveProperty("parse_mode");
});

it("нет текста (фото) — не трогаем; Telegram отказал — не роняем обработчик кнопки", async () => {
  const photo = ctx({ photo: [] });
  await appendToNotice(photo.ctx, "✅");
  expect(photo.edit).not.toHaveBeenCalled();

  jest.spyOn(console, "warn").mockImplementation(() => undefined);
  const failing = ctx({ text: "т" }, jest.fn(async () => { throw new Error("message is not modified"); }));
  await expect(appendToNotice(failing.ctx, "✅")).resolves.toBeUndefined();
});
