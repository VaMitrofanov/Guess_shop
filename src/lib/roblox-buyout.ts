import { http } from "../../bots/shared/http";

const ROBLOX_UA = { "User-Agent": "Roblox/WinInet", Accept: "application/json" };

export class BuyoutError extends Error {
  status: number;

  constructor(message: string, status = 500) {
    super(message);
    this.name = "BuyoutError";
    this.status = status;
  }
}

export interface ResolvedGamepass {
  gamepassId: number;
  productId: number;
  name: string;
  price: number;
  sellerName: string;
  sellerId: number;
  isForSale: boolean;
  /** Цена, которую поставил продавец: региональная скидка её не меняет. */
  basePriceInRobux: number;
}

type RobloxProductInfo = {
  ProductId?: number;
  PriceInRobux?: number;
  UserBasePriceInRobux?: number;
  Name?: string;
  Creator?: {
    Name?: string;
    Id?: number;
    CreatorTargetId?: number;
  };
  IsForSale?: boolean;
};

export function parseGamepassId(raw: string): string | null {
  const value = String(raw ?? "").trim();
  return (
    value.match(/game-pass(?:es)?\/(\d+)/i)?.[1] ??
    value.match(/[?&]gamepassId=(\d+)/i)?.[1] ??
    value.match(/^\d+$/)?.[0] ??
    value.match(/(\d{4,})/)?.[1] ??
    null
  );
}

export async function resolveGamepass(raw: string): Promise<ResolvedGamepass> {
  const gpId = parseGamepassId(raw);
  if (!gpId) throw new BuyoutError("Невалидный ID геймпасса", 400);

  const infoUrls = [
    `https://apis.roblox.com/game-passes/v1/game-passes/${gpId}/product-info`,
    `https://apis.roproxy.com/game-passes/v1/game-passes/${gpId}/product-info`,
  ];
  let info: RobloxProductInfo | null = null;
  for (const url of infoUrls) {
    const r = await http(url, { headers: ROBLOX_UA, timeoutMs: 8_000 }).catch(() => null);
    if (r?.ok) {
      info = (await r.json().catch(() => null)) as RobloxProductInfo | null;
      break;
    }
  }

  if (!info?.ProductId) throw new BuyoutError("Геймпасс не найден", 404);

  const price = info.PriceInRobux ?? 0;
  return {
    gamepassId: Number(gpId),
    productId: info.ProductId,
    name: info.Name ?? "Gamepass",
    price,
    sellerName: info.Creator?.Name ?? "Unknown",
    sellerId: info.Creator?.Id ?? info.Creator?.CreatorTargetId ?? 0,
    isForSale: info.IsForSale ?? false,
    basePriceInRobux: info.UserBasePriceInRobux ?? price,
  };
}
