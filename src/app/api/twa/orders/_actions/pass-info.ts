import { netFromPrice } from "@/lib/gamepass-plan";
import { getGamepassById, getGamepassDetails } from "@/lib/roblox";
import type { PassCard } from "../../../../../../bots/shared/commands/passes";
import { normalizeParts, partsByPrice } from "../../../../../../bots/shared/gamepass-acceptance";
import { http } from "../../../../../../bots/shared/http";
import { parseGamepassCard } from "../../../../../../bots/shared/roblox-reads";

/** `live` — ответ первоисточника; `mirror` — кэширующее зеркало roproxy, только для справки. */
export type GpInfo = { price: number | null; isForSale: boolean; source: "live" | "mirror" };

const cache = new Map<string, GpInfo & { ts: number }>();
/** Кэш только для списков очереди; правка заказа всегда спрашивает заново (`fresh`). */
const TTL_MS = 2 * 60_000;

export async function getGpInfoCached(gpId: string, opts: { fresh?: boolean } = {}): Promise<GpInfo | null> {
  const hit = cache.get(gpId);
  if (!opts.fresh && hit && Date.now() - hit.ts < TTL_MS) return hit;

  const card = await getGamepassDetails(gpId).catch(() => null);
  if (card) {
    const info: GpInfo = { price: card.isActive ? card.price : null, isForSale: card.isActive, source: "live" };
    cache.set(gpId, { ...info, ts: Date.now() });
    return info;
  }
  try {
    const r = await http(`https://apis.roproxy.com/game-passes/v1/game-passes/${gpId}/product-info`, { timeoutMs: 6000, cache: "no-store" });
    const mirror = r.ok ? parseGamepassCard(await r.json(), gpId) : null;
    if (mirror) return { price: mirror.isActive ? mirror.price : null, isForSale: mirror.isActive, source: "mirror" };
  } catch { /* нет данных */ }
  return null;
}

/**
 * Пассы, вписанные оператором в новый заказ: живые цены и номинал каждой части.
 * Сумму прямого заказа задают сами пассы, у остальных набор обязан сойтись с
 * номиналом. Больше 1500 R$ на руки одним пассом — отказ с обеих сторон.
 */
export async function readManualPasses(ids: string[], order: { amount: number; direct: boolean }) {
  const cards = new Map(await Promise.all([...new Set(ids)].map(async (id) => [id, await getGpInfoCached(id, { fresh: true })] as const)));
  const passes: { gamepassId: string; price: number }[] = [];
  for (const id of ids) {
    const card = cards.get(id);
    if (!card?.price || !card.isForSale)
      return { ok: false as const, error: `Не удалось подтвердить цену геймпасса ${id} или он снят с продажи` };
    passes.push({ gamepassId: id, price: card.price });
  }
  const priceTotal = passes.reduce((sum, pass) => sum + pass.price, 0);
  const net = passes.map((pass) => ({ gamepassId: pass.gamepassId, amount: netFromPrice(pass.price) }));
  const amount = order.direct ? net.reduce((sum, part) => sum + part.amount, 0) : order.amount;
  const shape = order.direct && net.length > 1 ? normalizeParts(ids[0], net, amount) : partsByPrice(amount, passes);
  return shape.ok ? { ok: true as const, amount, priceTotal, parts: shape.parts } : { ok: false as const, error: shape.message };
}

/** Сколько ждём карточку: разбиение идёт у человека на глазах. */
const CARD_BUDGET_MS = 15_000;

/** Публичная карточка пасса — цена и продавец. С российского хоста Roblox отвечает не всегда: тогда `null`. */
export async function readPassCard(gamepassId: string): Promise<PassCard | null> {
  const card = await Promise.race([
    getGamepassById(gamepassId).catch(() => null),
    new Promise<null>((resolve) => { setTimeout(() => resolve(null), CARD_BUDGET_MS).unref?.(); }),
  ]);
  return card && {
    name: card.name ?? "Gamepass", price: card.price, sellerName: card.creatorName ?? null, isForSale: card.isForSale !== false,
  };
}
