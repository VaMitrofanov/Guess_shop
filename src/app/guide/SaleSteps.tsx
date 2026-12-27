"use client";

/* ─────────────────────────────────────────────────────────────────────────────
   «Включи продажу и поставь цену» (28.10.2026).

   Сюда ведёт кнопка «📸 Где это в Roblox» из сообщения «💰 Продажа и цена»,
   которое админка шлёт покупателю (`?stage=sale`). Пасс у него уже есть, но
   снят с продажи или стоит не столько. Раздел статичный: проверка ника ему
   не нужна, поэтому стоит сверху сразу. Кадры — те же, что в шаге 4 гайда.
   ───────────────────────────────────────────────────────────────────────── */

import { needText, needsSplit, passPricesFor } from "@/lib/gamepass-plan";
import { SaleScreens } from "./guide-steps";

export default function SaleSteps({ amount }: { amount: number }) {
  // Больше 1500 R$ — несколько пассов, у каждого своя цена.
  const prices = amount > 0 ? passPricesFor(amount) : [];
  const priceChoice = [...new Set(prices)].join(" или ");
  return (
    <section className="wbi-rescue" id="sale">
      <span className="k">💰 Продажа и цена</span>
      <h3>Включите продажу и поставьте цену</h3>
      <p>
        Пасс есть, но мы не можем его выкупить, пока он <b>не продаётся</b> или стоит <b>другую сумму</b>.
        {prices.length === 0
          ? <> Цену каждого пасса назвал бот — поставьте ровно её.</>
          : needsSplit(amount)
            ? <> {needText(prices)}. Roblox забирает 30 %, и вместе с них вам придёт ровно {amount} R$.</>
            : <> Нужная цена — <b>{prices[0]} R$</b>: Roblox забирает 30 %, и вам придёт ровно {amount} R$.</>}
      </p>

      <ol className="wbi-ol">
        <li>Откройте свой геймпасс в Creator Hub.</li>
        <li>В меню пасса выберите <span className="wbi-pill">Sales</span> (на телефоне — через <span className="wbi-pill">☰</span> слева вверху).</li>
        <li>Включите <b>Item for sale</b> — ползунок станет синим.</li>
        <li>В поле <b>Price</b> впишите {priceChoice ? <b>{priceChoice}</b> : "цену из бота"}.</li>
        <li>Проверьте, что <b>Managed pricing</b> <b>ОТКЛЮЧЁН</b> — иначе Roblox сам поменяет цену.</li>
        <li>Нажмите синюю <b>Save Changes</b>.</li>
      </ol>

      <SaleScreens />

      <div className="wbi-ok" style={{ marginTop: 12 }}>
        <b>Сохранили?</b> Вернитесь в бота и пришлите ссылку на геймпасс — проверим и выкупим.
      </div>
    </section>
  );
}
