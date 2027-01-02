/**
 * ✋/🤖 «К выкупу»: кого RBXRUBY выкупит сам, а кого только руками (30.11.2026, владелец:
 * «чтобы админ при выкупе руками брал только те заказы, которые недоступны для руби»).
 * Долго нет продавца или денег (от добавления геймпасса) — заказ переходит к людям.
 */
import { canBuyNowCard, canBuyNowRow, rbxrubySplitOf, type RbxrubyBoardCardView } from "@/lib/rbxruby-view";

const H = 24;
const card = (plan: RbxrubyBoardCardView["plan"], ageH = 2) => ({ plan, ageH });

describe("rbxrubySplitOf", () => {
  it("уйдёт по потолку — RBXRUBY", () => {
    expect(rbxrubySplitOf(card({ kind: "ok", rate: 2.9, usd: 2.07, good: true, autoWhy: null, funded: true }), H)).toEqual({ auto: true, label: "уйдёт по 2.9", now: true });
  });

  it("правила не пускают сам — руками, с причиной", () => {
    const v = rbxrubySplitOf(card({ kind: "ok", rate: 3, usd: 2, good: true, autoWhy: "номинал 1500 R$ выключен в правилах", funded: true }), H);
    expect(v).toEqual({ auto: false, label: "сам не возьмёт: номинал 1500 R$ выключен в правилах" });
  });

  it("ждёт продавца — RBXRUBY, пока не прошли сутки; потом руками", () => {
    expect(rbxrubySplitOf(card({ kind: "wait", need: 2143, alt: 3.6, altUsd: 7.7 }, 5), H)).toEqual({ auto: true, label: "ждёт продавца (есть по 3.6)" });
    expect(rbxrubySplitOf(card({ kind: "wait", need: 2143, alt: null, altUsd: null }, 30), H)).toEqual({ auto: false, label: "нет продавца 24+ ч" });
  });

  it("нет денег на RBXRUBY — ждёт пополнения, после суток руками", () => {
    const plan = { kind: "ok" as const, rate: 3, usd: 2.15, good: true, autoWhy: null, funded: false };
    expect(rbxrubySplitOf(card(plan, 3), H).auto).toBe(true);
    expect(rbxrubySplitOf(card(plan, 25), H)).toEqual({ auto: false, label: "на RBXRUBY нет денег 24+ ч" });
  });

  it("проверка пасса не прошла — руками; у RBXRUBY — его; бронь админа — руками", () => {
    expect(rbxrubySplitOf(card({ kind: "manual", why: "игра скрыта — руками" }), H)).toEqual({ auto: false, label: "игра скрыта — руками" });
    expect(rbxrubySplitOf(card({ kind: "busy", why: "у RBXRUBY — ищет продавца" }), H).auto).toBe(true);
    expect(rbxrubySplitOf(card({ kind: "busy", why: "выкупает Demid" }), H).auto).toBe(false);
  });
});

describe("✨ можно выкупить сейчас (мерцание)", () => {
  const ok = (funded: boolean, autoWhy: string | null = null) => ({ plan: { kind: "ok" as const, rate: 2.9, usd: 2.07, good: true, autoWhy, funded } });

  it("карточка: продавец по потолку и хватает денег, правила пускают", () => {
    expect(canBuyNowCard(ok(true))).toBe(true);
    expect(canBuyNowCard(ok(false))).toBe(false);
    expect(canBuyNowCard(ok(true, "группа выключена в правилах"))).toBe(false);
    expect(canBuyNowCard({ plan: { kind: "wait", need: 715, alt: 3.6, altUsd: 2.6 } })).toBe(false);
  });

  it("строка плана: есть цена и не «нет денег»", () => {
    expect(canBuyNowRow({ usd: 2.07, funded: true })).toBe(true);
    expect(canBuyNowRow({ usd: 2.07 })).toBe(true);
    expect(canBuyNowRow({ usd: 2.07, funded: false })).toBe(false);
    expect(canBuyNowRow({ usd: null })).toBe(false);
    expect(canBuyNowRow(undefined)).toBe(false);
  });

  it("в разделении «уйдёт» помечено now", () => {
    expect(rbxrubySplitOf(card({ kind: "ok", rate: 2.9, usd: 2.07, good: true, autoWhy: null, funded: true }), H).now).toBe(true);
    expect(rbxrubySplitOf(card({ kind: "wait", need: 715, alt: null, altUsd: null }), H).now).toBeFalsy();
  });
});
