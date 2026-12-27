/**
 * Код с карты WB — единственный номер заказа, который знает клиент. `AV-`,
 * `DIR-` и `MN-` — внутренние коды (Авито, прямой и ручной заказ): их ему не
 * показываем и в ссылку на инструкцию не кладём.
 */
export const isWbCardCode = (code: string | null | undefined): code is string => Boolean(code) && !/^(AV|DIR|MN)-/i.test(code as string);
