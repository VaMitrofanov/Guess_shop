/** ★ Карточка «Избранного» на главной (30.11.2026): статус коротко и цветом, заметка без машинных строк. */
import { favoriteCard, favoriteState } from "@/lib/favorites-view";

describe("favoriteState", () => {
  it("заморозка сильнее статуса, поднятый — «первый в очереди»", () => {
    expect(favoriteState({ status: "PENDING", heldAt: "2026-11-30T00:00:00Z" }).label).toBe("❄ заморожен");
    expect(favoriteState({ status: "PENDING", priorityAt: "2026-11-30T00:00:00Z" }).label).toBe("↑ первый в очереди");
    expect(favoriteState({ status: "PENDING" }).label).toBe("к выкупу");
    expect(favoriteState({ status: "COMPLETED" }).label).toBe("✓ выкуплен");
  });
});

describe("favoriteCard", () => {
  it("заметка — только строки человека", () => {
    const c = favoriteCard({
      id: "o1", wbCode: "ABC1234", amount: 500, status: "PENDING", robloxUsername: "nick",
      createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
      adminNote: "[РАЗБИВКА 1500+500]\nждёт ответа в ВК\n[ЦЕНА-СТОП x]",
    });
    expect(c.note).toBe("ждёт ответа в ВК");
    expect(c.nick).toBe("nick");
    expect(c.age).toBe("3 ч");
  });
});
