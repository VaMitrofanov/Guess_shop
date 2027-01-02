/* ─────────────────────────────────────────────────────────────────────────────
   📒 Таблица выкупов RBXRUBY (30.11.2026, владелец: «гугл табл самую обычную,
   где все выполненные заказы с роби, лист на каждую неделю»).

   Колонки: A код ВБ · B код доставки · C код у RBXRUBY · D ник в Roblox ·
   E ник в соцсети (голубой — TG, сиреневый — ВК, без заливки — нет) ·
   F номинал чистыми · G время выкупа (МСК) · H курс $ за 1000 грязных ·
   I потрачено $ · J ник продавца.

   Неделя — с понедельника по воскресенье по Москве; новый лист встаёт первым.
   Модуль чистый: только строки и запросы spreadsheets.batchUpdate.
   ───────────────────────────────────────────────────────────────────────── */

import type { GoogleSheetsRequest } from "@/lib/google-sheets";

const MSK = 3 * 3600_000;

export type SheetWeek = { title: string; sheetId: number; start: Date };

/** Неделя выкупа: лист «30.11–06.12», id листа — дата понедельника (20261130). */
export function sheetWeekOf(at: Date): SheetWeek {
  const msk = new Date(at.getTime() + MSK);
  const dow = (msk.getUTCDay() + 6) % 7; // 0 — понедельник
  const monday = new Date(Date.UTC(msk.getUTCFullYear(), msk.getUTCMonth(), msk.getUTCDate() - dow));
  const sunday = new Date(monday.getTime() + 6 * 86400_000);
  const dm = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  const y = monday.getUTCFullYear(), m = monday.getUTCMonth() + 1, d = monday.getUTCDate();
  return { title: `${dm(monday)}–${dm(sunday)}`, sheetId: y * 10000 + m * 100 + d, start: new Date(monday.getTime() - MSK) };
}

/** «30.11.2026 14:05» по Москве. */
export function mskDateTime(at: Date): string {
  const d = new Date(at.getTime() + MSK);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export type SheetSocial = { text: string; channel: "TG" | "VK" | null };

/** Ник в соцсети: Telegram главнее (если есть оба), у ВК — имя профиля. */
export function socialOf(user: { tgId?: string | null; vkId?: string | null; username?: string | null; name?: string | null } | null | undefined): SheetSocial {
  if (!user) return { text: "", channel: null };
  if (user.tgId) return { text: user.username ? `@${user.username}` : user.name?.trim() || `tg ${user.tgId}`, channel: "TG" };
  if (user.vkId) return { text: user.name?.trim() || (user.username ? user.username : `vk.com/id${user.vkId}`), channel: "VK" };
  return { text: "", channel: null };
}

export type SheetRowInput = {
  wbCode: string;
  deliveryCode: string | null;
  extCode: string | null;
  robloxNick: string | null;
  social: SheetSocial;
  amount: number;
  at: Date;
  rate: number | null;
  usd: number | null;
  seller: string | null;
};

export const SHEET_HEADER = [
  "Код ВБ", "Код доставки", "Код RBXRUBY", "Ник в Roblox", "Соцсеть (голубой — TG, сиреневый — ВК)",
  "Номинал, R$ чистыми", "Время выкупа (МСК)", "Курс, $ за 1000 грязных", "Потрачено, $", "Продавец",
];

const COLOR = {
  TG: { red: 0.84, green: 0.93, blue: 0.99 },
  VK: { red: 0.9, green: 0.87, blue: 1 },
  head: { red: 0.93, green: 0.93, blue: 0.93 },
};

type Cell = Record<string, unknown>;
const text = (v: string | null | undefined): Cell => (v ? { userEnteredValue: { stringValue: v } } : {});
const number = (v: number | null | undefined, pattern: string): Cell =>
  v == null || !Number.isFinite(v) ? {} : { userEnteredValue: { numberValue: v }, userEnteredFormat: { numberFormat: { type: "NUMBER", pattern } } };

/** Строка листа: значения + заливка ячейки соцсети. */
export function sheetRow(r: SheetRowInput): { values: Cell[] } {
  const social: Cell = { ...text(r.social.text), ...(r.social.channel ? { userEnteredFormat: { backgroundColor: COLOR[r.social.channel] } } : {}) };
  return {
    values: [
      text(r.wbCode), text(r.deliveryCode), text(r.extCode), text(r.robloxNick), social,
      number(r.amount, "#,##0"), text(mskDateTime(r.at)), number(r.rate, "0.00"), number(r.usd, "0.00"), text(r.seller),
    ],
  };
}

/** Новый лист недели: первым, с шапкой, закреплённой строкой и шириной колонок. */
export function newWeekRequests(week: SheetWeek): GoogleSheetsRequest[] {
  const widths = [90, 100, 100, 150, 220, 110, 140, 120, 100, 130];
  return [
    { addSheet: { properties: { sheetId: week.sheetId, title: week.title, index: 0, gridProperties: { frozenRowCount: 1, columnCount: SHEET_HEADER.length } } } },
    {
      updateCells: {
        start: { sheetId: week.sheetId, rowIndex: 0, columnIndex: 0 },
        rows: [{ values: SHEET_HEADER.map((h) => ({ userEnteredValue: { stringValue: h }, userEnteredFormat: { textFormat: { bold: true }, backgroundColor: COLOR.head, wrapStrategy: "WRAP", verticalAlignment: "MIDDLE" } })) }],
        fields: "userEnteredValue,userEnteredFormat(textFormat,backgroundColor,wrapStrategy,verticalAlignment)",
      },
    },
    ...widths.map((pixelSize, i) => ({
      updateDimensionProperties: { range: { sheetId: week.sheetId, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize }, fields: "pixelSize" },
    })),
  ];
}

/** Дописать строки в конец листа. */
export function appendRowsRequest(sheetId: number, rows: Array<{ values: Cell[] }>): GoogleSheetsRequest {
  return { appendCells: { sheetId, rows, fields: "userEnteredValue,userEnteredFormat(numberFormat,backgroundColor)" } };
}

/** Пустой лист новой таблицы («Лист1» / «Sheet1») — убираем при первой выгрузке. */
export function isDefaultSheetTitle(title: string): boolean {
  return /^(Лист|Sheet)\s?\d+$/i.test(title.trim());
}
