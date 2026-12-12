import { createHeldApiKeyStore, createKeyOwnerSwitchStore } from "../held-api-key";

/** С 27.11.2026 ключ в памяти бессрочный: живёт до привязки пасса или drop. */
describe("held api key", () => {
  it("отдаёт ключ без срока", () => {
    const store = createHeldApiKeyStore();
    store.hold(7, "secret-key");
    expect(store.get(7)).toBe("secret-key");
    expect(store.get("7")).toBe("secret-key");
  });

  it("drop стирает ключ сразу", () => {
    const store = createHeldApiKeyStore();
    store.hold(1, "k");
    store.drop(1);
    expect(store.get(1)).toBeNull();
  });
});

/** 11.12.2026: ключ с другого аккаунта ждёт одну кнопку, 15 минут, один раз. */
describe("key owner switch", () => {
  it("take отдаёт и стирает", () => {
    const store = createKeyOwnerSwitchStore();
    store.hold(5, { key: "k", owner: "Main_Acc" });
    expect(store.take(5)).toEqual({ key: "k", owner: "Main_Acc" });
    expect(store.take(5)).toBeNull();
  });

  it("протухает по сроку", () => {
    const store = createKeyOwnerSwitchStore(-1);
    store.hold(5, { key: "k", owner: "Main_Acc" });
    expect(store.take(5)).toBeNull();
  });
});
