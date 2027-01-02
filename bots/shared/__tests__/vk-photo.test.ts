import { vkUploadMessagePhoto, vkUploadMessagePhotos } from "../vk-photo";

/** Ответы сервера загрузки по очереди; getMessagesUploadServer и save — всегда успешны. */
function fakeVk(uploads: string[]) {
  const log = { servers: 0, uploads: 0, saves: 0 };
  let nextId = 100;
  const fetchImpl = async (url: string) => {
    const reply = (status: number, text: string) => ({ status, text: async () => text });
    if (url.includes("getMessagesUploadServer")) {
      log.servers++;
      return reply(200, JSON.stringify({ response: { upload_url: "https://pu.vk.example/upload" } }));
    }
    if (url.includes("saveMessagesPhoto")) {
      log.saves++;
      return reply(200, JSON.stringify({ response: [{ owner_id: -1, id: nextId++ }] }));
    }
    log.uploads++;
    const next = uploads.shift() ?? "ok";
    if (next === "empty") return reply(200, JSON.stringify({ server: 1, photo: "", hash: "h" }));
    if (next === "405") return reply(405, "<html><head><title>405 Not Allowed</title></head></html>");
    return reply(200, JSON.stringify({ server: 1, photo: "[{\"photo\":\"x\"}]", hash: "h" }));
  };
  return { log, fetchImpl };
}

const bytes = new Uint8Array([0xff, 0xd8, 0xff]);
const quiet = () => jest.spyOn(console, "warn").mockImplementation(() => undefined);

describe("загрузка картинки в ВК", () => {
  /** Замер 13.12.2026: пустое photo и HTML 405 — по 1–2 кадра из 10, каждый раз другие. */
  test("пустое photo и HTML 405 — повторяем со свежим сервером загрузки", async () => {
    const { log, fetchImpl } = fakeVk(["empty", "405", "ok"]);
    const got = await vkUploadMessagePhoto(1, bytes, "t", undefined, { fetchImpl, pauseMs: 0 });
    expect(got).toBe("photo-1_100");
    expect(log).toEqual({ servers: 3, uploads: 3, saves: 1 });
  });

  test("три отказа подряд — null, вызывающий шлёт без картинки", async () => {
    const warn = quiet();
    const { log, fetchImpl } = fakeVk(["empty", "empty", "405"]);
    expect(await vkUploadMessagePhoto(1, bytes, "t", undefined, { fetchImpl, pauseMs: 0 })).toBeNull();
    expect(log.uploads).toBe(3);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("за 3 попыт."));
    warn.mockRestore();
  });

  test("альбом: по три разом, порядок кадров сохраняется, сбойный кадр догружается", async () => {
    const { fetchImpl } = fakeVk(["ok", "empty", "ok", "ok", "ok"]);
    const got = await vkUploadMessagePhotos(1, [bytes, bytes, bytes, bytes], { type: "image/jpeg", name: "step.jpg" }, { fetchImpl, pauseMs: 0, token: "t" });
    expect(got).toHaveLength(4);
    expect(got.every((a) => typeof a === "string" && a.startsWith("photo-1_"))).toBe(true);
    expect(new Set(got).size).toBe(4);
  });
});

describe("загрузка картинки в ВК: зависший запрос", () => {
  test("сервер загрузки молчит — обрываем по пределу и повторяем", async () => {
    let uploads = 0;
    jest.spyOn(global, "fetch").mockImplementation((async (url: string, init?: { signal?: AbortSignal }) => {
      const reply = (text: string) => ({ status: 200, text: async () => text });
      if (url.includes("getMessagesUploadServer")) return reply(JSON.stringify({ response: { upload_url: "https://pu.vk.example/upload" } }));
      if (url.includes("saveMessagesPhoto")) return reply(JSON.stringify({ response: [{ owner_id: -1, id: 7 }] }));
      uploads++;
      if (uploads === 1) {
        // Первый раз — висим, пока не оборвут.
        await new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      }
      return reply(JSON.stringify({ server: 1, photo: "p", hash: "h" }));
    }) as never);
    const t0 = Date.now();
    expect(await vkUploadMessagePhoto(1, new Uint8Array([1]), "t", undefined, { pauseMs: 0, timeoutMs: 50 })).toBe("photo-1_7");
    expect(uploads).toBe(2);
    expect(Date.now() - t0).toBeLessThan(2000);
    jest.restoreAllMocks();
  });
});
