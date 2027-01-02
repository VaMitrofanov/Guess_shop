/**
 * Деньги очереди выкупа — одно число и одна подпись в обеих админках.
 *
 * До 28.12.2026 одна и та же очередь стояла на главной как «25 297 R$» без
 * подписи, в выгрузке мини-приложения как «17 700 R$ к выкупу», а в срезах —
 * «грязными» и «чистыми». Главное число — сколько спишется со счёта выкупа: цены
 * пассов вместе с комиссией Roblox. Рядом — сколько получат клиенты.
 */

/** Цена пассов заказа в SQL — та же формула, что `expectedGamepassPrice()`. Округляем
 *  по каждому заказу: Roblox берёт цену за каждый пасс, а не за общую сумму. */
export const PASS_PRICE_SQL = "CEIL(amount / 0.7)";
/** Во сколько встанет выкуп всех заказов под условием. */
export const spendSql = (where?: string): string =>
  `COALESCE(SUM(${PASS_PRICE_SQL})${where ? ` FILTER (WHERE ${where})` : ""}, 0)::int`;

const robux = (n: number): string => `${n.toLocaleString("ru-RU")} R$`;

/** «спишется 24 149 R$». */
export const spendText = (gross: number): string => `спишется ${robux(gross)}`;
/** «клиентам 16 900 R$». */
export const clientsText = (clean: number): string => `клиентам ${robux(clean)}`;
/** «спишется 24 149 R$ · клиентам 16 900 R$» — целиком, когда место есть. */
export const queueMoney = (gross: number, clean: number): string => `${spendText(gross)} · ${clientsText(clean)}`;
