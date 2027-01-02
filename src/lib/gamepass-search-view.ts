
import { isRetailAmount } from "./retail-pricing";
import { acceptablePrices, isPassPrice, needsSplit, netFromPrice } from "./gamepass-plan";

type SearchableGamepass = {
  price: number;
  isForSale?: boolean;
};

/**
 * Закрывает ли ОДИН пасс с такой ценой весь заказ. Больше 1500 R$ на руки —
 * никогда: там нужен набор (`needsSplit`), и касса собирает его сама.
 */
export const passFitsOrder = (price: number, amount: number): boolean =>
  !needsSplit(amount) && isPassPrice(Number(price), amount);

/**
 * Converts an existing Roblox pass price back into the exact net amount the
 * customer can buy through the storefront after Roblox's 30% fee. `null` — такого
 * заказа нет: сумма вне диапазона или пасс крупнее 1500 R$ на руки.
 */
export function robuxForGamepassPrice(price: number): number | null {
  const gross = Math.trunc(Number(price));
  if (!Number.isFinite(gross) || gross <= 0) return null;
  const net = netFromPrice(gross);
  return isRetailAmount(net) && passFitsOrder(gross, net) ? net : null;
}

/**
 * Search-first storefront policy: hide unavailable passes, keep every sellable
 * result, and put the closest price (normally the ready pass) first. У заказа
 * больше 1500 R$ нужных цен несколько — ближе тот, что ближе к любой из них.
 */
export function rankSellableGamepasses<T extends SearchableGamepass>(passes: T[], amount: number): T[] {
  const wanted = acceptablePrices(amount);
  const distance = (pass: T) => Math.min(...wanted.map((price) => Math.abs(Number(pass.price) - price)));
  return passes
    .filter((pass) => pass.isForSale !== false && Number(pass.price) > 0)
    .sort((a, b) => distance(a) - distance(b));
}
