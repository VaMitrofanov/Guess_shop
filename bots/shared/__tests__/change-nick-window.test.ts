import { createChangeNickWindow, nickChangeAllowedFor, CHANGE_NICK_WINDOW_MS } from "../change-nick-window";

describe("окно «Изменить заказ» (JDDR6UB)", () => {
  it("после кнопки заказ в очереди можно менять, выкупаемый — нет", () => {
    let t = 1_000;
    const w = createChangeNickWindow(() => t);
    expect(w.allows(42, "JDDR6UB", "PENDING")).toBe(false);
    w.open(42, "jddr6ub");
    expect(w.allows(42, "JDDR6UB", "PENDING")).toBe(true);
    expect(w.allows(42, "JDDR6UB", "IN_PROGRESS")).toBe(false);
    expect(w.allows(42, "JDDR6UB", "COMPLETED")).toBe(false);
    expect(w.allows(42, "OTHER00", "PENDING")).toBe(false);
    expect(w.allows(7, "JDDR6UB", "PENDING")).toBe(false);
    t += CHANGE_NICK_WINDOW_MS + 1;
    expect(w.allows(42, "JDDR6UB", "PENDING")).toBe(false);
  });

  it("кнопка открывается для всех статусов до выкупа", () => {
    for (const s of ["AWAITING_GAMEPASS", "REJECTED", "PENDING", "ERROR"]) expect(nickChangeAllowedFor(s)).toBe(true);
    for (const s of ["IN_PROGRESS", "COMPLETED"]) expect(nickChangeAllowedFor(s)).toBe(false);
  });
});
