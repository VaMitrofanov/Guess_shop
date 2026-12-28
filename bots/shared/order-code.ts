/**
 * Код с карты WB — единственный номер заказа, который знает клиент. `AV-`,
 * `DIR-` и `MN-` — внутренние коды (Авито, прямой и ручной заказ): их ему не
 * показываем и в ссылку на инструкцию не кладём.
 */
export const isWbCardCode = (code: string | null | undefined): code is string => Boolean(code) && !/^(AV|DIR|MN)-/i.test(code as string);

/** Причина отказа, которую есть смысл показать. До 28.12.2026 вместо пустой причины в заказ писали «не указана». */
export const givenReason = (reason: string | null | undefined): string | null => {
  const text = reason?.replace(/\s+/g, " ").trim();
  return text && text !== "не указана" ? text : null;
};
