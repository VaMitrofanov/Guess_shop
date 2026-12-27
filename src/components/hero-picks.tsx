"use client";

import { useState } from "react";
import styles from "@/app/storefront2.module.css";

/** Номинал выбран на первом экране — витрина кодов (`codes-store.tsx`) слушает это событие. */
export const PICK_CODE = "rb:pick-code";
/** `gift` — нажали кнопку «Подарить» или «Купить себе»; без него человек только выбирает номинал. */
export type CodePick = { denomination: number; gift?: boolean };
const tell = (detail: CodePick) => window.dispatchEvent(new CustomEvent(PICK_CODE, { detail }));

/**
 * 📱 Номинал, цена и кнопка на первом экране телефона (27.12.2026): до этого
 * каталог начинался только на третьем. На широком экране блок скрыт — там
 * прежние две кнопки.
 */
export default function HeroPicks({ packs, festive, instant }: {
  packs: { denomination: number; price: number }[];
  festive: boolean;
  instant: boolean;
}) {
  const [picked, setPicked] = useState(800);
  const pack = packs.find((item) => item.denomination === picked) ?? packs[0];
  if (!pack) return null;
  const amount = pack.denomination.toLocaleString("ru-RU");
  const price = `${pack.price.toLocaleString("ru-RU")} ₽`;
  return (
    <div className={styles.picks}>
      <div className={styles.pickRow} role="group" aria-label="Сколько Robux">
        {packs.map((item) => (
          <button
            key={item.denomination}
            type="button"
            aria-pressed={item === pack}
            onClick={() => { setPicked(item.denomination); tell({ denomination: item.denomination }); }}
          >
            <b>{item.denomination.toLocaleString("ru-RU")}</b>
            <span>{item.price.toLocaleString("ru-RU")} ₽</span>
          </button>
        ))}
      </div>
      <div className={festive ? styles.pickPair : styles.pickActions}>
        {festive ? (
          <>
            <a href="#gift" className={styles.buyCode} onClick={() => tell({ denomination: pack.denomination, gift: true })}><b>🎁 Подарить</b><span>{amount} Robux · {price}</span></a>
            <a href="#codes" className={styles.viaPass} onClick={() => tell({ denomination: pack.denomination, gift: false })}><b>Купить себе</b><span>{instant ? "код сразу" : "код на почту"}</span></a>
          </>
        ) : (
          <>
            <a href="#codes" className={styles.buyCode} onClick={() => tell({ denomination: pack.denomination, gift: false })}><b>Купить {amount} Robux</b><span>{price} · {instant ? "код сразу" : "код на почту"}</span></a>
            <a href="#calculator" className={styles.pickAlt}>Через геймпасс — дешевле, но с ожиданием</a>
          </>
        )}
      </div>
    </div>
  );
}
