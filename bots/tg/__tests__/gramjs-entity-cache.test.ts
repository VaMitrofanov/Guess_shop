import { StringSession } from "telegram/sessions";
import { EntityRowsById, dedupeSessionEntities } from "../gramjs-entity-cache";

/** 13.12.2026: OOM раз в ~38 ч — Set строк сущностей GramJS не схлопывал повторы. */
describe("кэш сущностей GramJS", () => {
  it("хранит одну строку на id, свежая заменяет старую", () => {
    const rows = new EntityRowsById();
    for (let i = 0; i < 10_000; i++) rows.add(["-1001", 1, "nick", null, `Имя ${i}`]);
    rows.add(["42", 7, "other", null, "Другой"]);
    expect(rows.size).toBe(2);
    expect([...rows].find((r) => r[0] === "-1001")?.[4]).toBe("Имя 9999");
  });

  it("подменяет кэш настоящей сессии и сохраняет то, что в нём было", () => {
    const session = new StringSession("") as unknown as { _entities: Iterable<unknown[]> & { add(r: unknown[]): unknown; size: number } };
    session._entities.add(["5", 1, "a", null, "A"]);
    dedupeSessionEntities(session);
    expect(session._entities).toBeInstanceOf(EntityRowsById);
    // Так GramJS пополняет кэш: каждый ответ — новые массивы с теми же id.
    for (let i = 0; i < 500; i++) session._entities.add(["5", 1, "a", null, "A"]);
    expect(session._entities.size).toBe(1);
    // И так ищет: перебором for…of.
    let found = 0;
    for (const row of session._entities) if (row[0] === "5") found++;
    expect(found).toBe(1);
  });

  it("повторная подмена ничего не теряет", () => {
    const session = { _entities: new Set<unknown[]>([["1", 1, null, null, "x"]]) };
    dedupeSessionEntities(session);
    const first = session._entities;
    dedupeSessionEntities(session);
    expect(session._entities).toBe(first);
  });
});
