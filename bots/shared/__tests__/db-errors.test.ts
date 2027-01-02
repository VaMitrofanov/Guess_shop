import { isDbUnavailable, isWriteConflict, retryOnConflict } from "../db-errors";

const fail = (code: string, message = "ошибка") => Object.assign(new Error(message), { code });

it("нет связи с базой отличается от плохого значения", () => {
  for (const code of ["P1001", "P1017", "P2024", "ECONNREFUSED", "57P01"]) expect(isDbUnavailable(fail(code))).toBe(true);
  expect(isDbUnavailable(new Error("timeout exceeded when trying to connect"))).toBe(true);
  for (const code of ["P2002", "P2025", "P2034", "22003"]) expect(isDbUnavailable(fail(code))).toBe(false);
  expect(isDbUnavailable(null)).toBe(false);
});

it("столкновение транзакций повторяется, остальное — нет", async () => {
  const run = jest.fn().mockRejectedValueOnce(fail("P2034")).mockRejectedValueOnce(fail("40001")).mockResolvedValue("готово");
  await expect(retryOnConflict(run)).resolves.toBe("готово");
  expect(run).toHaveBeenCalledTimes(3);

  const other = jest.fn().mockRejectedValue(fail("P2002"));
  await expect(retryOnConflict(other)).rejects.toMatchObject({ code: "P2002" });
  expect(other).toHaveBeenCalledTimes(1);

  const always = jest.fn().mockRejectedValue(fail("P2034"));
  await expect(retryOnConflict(always, 2)).rejects.toMatchObject({ code: "P2034" });
  expect(always).toHaveBeenCalledTimes(2);
  expect(isWriteConflict(fail("P2034"))).toBe(true);
});
