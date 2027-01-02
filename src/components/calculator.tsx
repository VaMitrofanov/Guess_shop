"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Gamepad2, Loader2, LockKeyhole, WalletCards } from "lucide-react";
import { usePricing } from "@/hooks/usePricing";
import { CUSTOM_MIN, CUSTOM_MAX, isRetailAmount } from "@/lib/retail-pricing";
import { closingPasses, needPhrase, needsSplit, passPricesFor, passPricesText } from "@/lib/gamepass-plan";
import { passFitsOrder, rankSellableGamepasses, robuxForGamepassPrice } from "@/lib/gamepass-search-view";
import { codePriceTable } from "@/lib/codes-pricing";
import styles from "@/app/storefront.module.css";
import { trackSiteEvent } from "@/lib/site-track";

const PACKS = [500, 1000, 2000, 5000];
/** «ХИТ» у геймпасса — 1 000 (решение владельца 14.11.2026; у кодов — 800). */
const HIT_PACK = 1000;
const formatNumber = (n: number) => n.toLocaleString("ru-RU");
const formatCustomerRate = (rate: number) => rate.toLocaleString("ru-RU", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 3,
});

type LookupState = {
  status: "idle" | "loading" | "found" | "not-found" | "error";
  key?: string;
  account?: { username: string; displayName: string; avatarUrl?: string | null };
  passes?: Array<{ id: string | number; price: number; isForSale?: boolean }>;
};

/** `codePrices` — цены кодов по текущему курсу (главная считает их на сервере). */
export default function Calculator({ codePrices = codePriceTable() }: { codePrices?: Record<number, number> }) {
  const [robux, setRobux] = useState("1000");
  const [enteredName, setEnteredName] = useState<string | null>(null);
  const username = enteredName ?? "";
  const [attempt, setAttempt] = useState(0);
  const [lookup, setLookup] = useState<LookupState>({ status: "idle" });
  const { loading, getPrice, getBreakdown } = usePricing();
  const amount = Number(robux);
  const validAmount = /^\d+$/.test(robux) && isRetailAmount(amount);
  const price = getPrice(validAmount ? amount : 0);
  const breakdown = getBreakdown(validAmount ? amount : 0);
  const normalizedUsername = username.trim();
  const validUsername = /^[A-Za-z0-9_]{3,20}$/.test(normalizedUsername);
  // Roblox возвращает все пассы ника. Смена суммы меняет только локальный подбор.
  const lookupKey = validUsername && validAmount ? normalizedUsername : "";
  const result: LookupState = !lookupKey ? { status: "idle" }
    : lookup.key === lookupKey ? lookup : { status: "loading" };
  const passes = rankSellableGamepasses(result.passes ?? [], validAmount ? amount : 0);
  const matchingPasses = passes.filter((pass) => validAmount && passFitsOrder(pass.price, amount));
  // Больше 1500 R$ — заказ из нескольких пассов: готов, когда выставлен весь набор.
  const setReady = validAmount && needsSplit(amount)
    && closingPasses(amount, passes.map((pass) => ({ gamepassId: String(pass.id), name: "", price: Number(pass.price) }))) !== null;
  const status = result.status !== "found" ? result.status
    : !passes.length ? "no-passes" : matchingPasses.length || setReady ? "ready" : "wrong-price";
  const canContinue = status !== "idle" && status !== "loading" && status !== "not-found";
  const accountFound = result.status === "found";
  const nicknameError = username && !validUsername ? "Нужно 3–20 латинских букв, цифр или _."
    : status === "not-found" ? "Такой аккаунт не найден. Проверьте ник в профиле Roblox." : "";

  useEffect(() => {
    fetch("/api/account/me")
      .then((response) => (response.ok ? response.json() : null))
      .then((account) => {
        if (account?.robloxUsername) setEnteredName((current) => current ?? account.robloxUsername);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!lookupKey) return;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      controller.abort();
      setLookup({ status: "error", key: lookupKey });
    }, 15_000);
    const timer = window.setTimeout(async () => {
      setLookup({ status: "loading", key: lookupKey });
      try {
        const response = await fetch(`/api/roblox/gamepasses?query=${encodeURIComponent(lookupKey)}`, { signal: controller.signal });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || !data.success) {
          setLookup({ status: "error", key: lookupKey });
          return;
        }
        if (data.userExists === false) {
          setLookup({ status: "not-found", key: lookupKey });
          return;
        }
        setLookup({
          status: "found", key: lookupKey,
          account: data.account ?? { username: lookupKey, displayName: lookupKey },
          passes: Array.isArray(data.gamepasses) ? data.gamepasses : [],
        });
      } catch {
        if (!controller.signal.aborted) setLookup({ status: "error", key: lookupKey });
      } finally {
        window.clearTimeout(timeout);
      }
    }, 550);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [lookupKey, attempt]);

  const checkoutHref = `/checkout?amount=${amount}&username=${encodeURIComponent(normalizedUsername)}${matchingPasses.length === 1 ? `&gamepassId=${encodeURIComponent(matchingPasses[0].id)}` : ""}`;
  const guideHref = `/guide?source=site&flow=order&amount=${amount}&username=${encodeURIComponent(normalizedUsername)}`;
  // Выбрать на оформлении нечего (все пассы мельче 100 или крупнее 1500 R$ на руки) — сразу в инструкцию.
  const needsGuide = status === "no-passes" || status === "error"
    || (status === "wrong-price" && !passes.some((pass) => robuxForGamepassPrice(pass.price) !== null));

  return (
    <div className={styles.calculator}>
      <label className={styles.fieldLabel} htmlFor="robux-amount">Сколько Robux нужно?</label>
      <div className={styles.amountField}>
        <input
          id="robux-amount"
          inputMode="numeric"
          min={CUSTOM_MIN}
          max={CUSTOM_MAX}
          step={1}
          aria-invalid={!validAmount}
          aria-describedby={!validAmount ? "calculator-amount-note" : undefined}
          type="number"
          value={robux}
          onChange={(event) => setRobux(event.target.value)}
        />
        <span>R$</span>
      </div>
      {!validAmount && (
        <p id="calculator-amount-note" className={styles.fieldError} role="status">
          Введите целое число от {CUSTOM_MIN} до {CUSTOM_MAX.toLocaleString("ru-RU")} R$.
        </p>
      )}
      <div className={styles.packGrid}>
        {PACKS.map((pack) => (
          <button
            key={pack}
            type="button"
            aria-pressed={amount === pack}
            className={`${amount === pack ? styles.packActive : styles.pack} ${styles.packTall}`}
            onClick={() => { setRobux(String(pack)); trackSiteEvent("gp_amount", pack); }}
          >
            {pack === HIT_PACK && <span className={styles.packHit}>ХИТ</span>}
            <b>{pack.toLocaleString("ru-RU")}</b>
            <small>{loading ? "…" : `${getPrice(pack).toLocaleString("ru-RU")} ₽`}</small>
            {amount === pack && <Check size={13} className={styles.packTick} />}
          </button>
        ))}
      </div>

      <div className={styles.priceSummary}>
        <div className={styles.total} aria-live="polite"><span>К оплате</span><strong>{!validAmount ? "—" : loading ? "…" : `${price.toLocaleString("ru-RU")} ₽`}</strong></div>
        {validAmount && <details>
          <summary>Как рассчитана цена?</summary>
          <div><span>Количество</span><strong>{amount.toLocaleString("ru-RU")} R$</strong></div>
          <div><span>Комиссия Roblox</span><strong>Учтена в цене пасса</strong></div>
          {!loading && amount > 0 && (
            <p className={styles.tierNote}>Ваш курс: {formatCustomerRate(breakdown.rubPerRobux)} ₽/R$</p>
          )}
          <a href="#codes" className={styles.codeBridge}>
            {codePrices[amount] ? `Кодом — ${codePrices[amount].toLocaleString("ru-RU")} ₽, зато сразу на баланс →` : "Кодом — сразу на баланс, без геймпасса →"}
          </a>
        </details>}
      </div>
      <label className={styles.nicknameLabel} htmlFor="calculator-username">Ник в Roblox</label>
      <div className={`${styles.nicknameField} ${accountFound ? styles.nicknameFieldReady : ""}`}>
        <Gamepad2 size={20} />
        <input
          id="calculator-username"
          value={username}
          onChange={(event) => setEnteredName(event.target.value.trim())}
          placeholder="Введите ник Roblox"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={!!nicknameError}
          aria-describedby={nicknameError ? "calculator-username-note" : undefined}
        />
        {accountFound && <Check size={19} />}
      </div>
      {nicknameError && <p id="calculator-username-note" className={styles.fieldError} role="status">{nicknameError}</p>}
      {status !== "idle" && status !== "not-found" && (
        <div className={styles.robloxLookup} role="status">
          {status === "loading" ? (
            <>
              <span className={styles.lookupIcon}><Loader2 size={20} className={styles.lookupSpin} /></span>
              <div><strong>Проверяем аккаунт и геймпассы…</strong></div>
            </>
          ) : status === "error" ? (
            <div>
              <strong>Не удалось проверить аккаунт</strong>
              <button type="button" className={styles.retryLookup} onClick={() => {
                setLookup({ status: "loading", key: lookupKey });
                setAttempt((n) => n + 1);
              }}>Попробовать ещё раз</button>
            </div>
          ) : (
            <>
              <span className={styles.lookupAvatar}>
                {result.account?.avatarUrl ? <img src={result.account.avatarUrl} alt="" /> : <Gamepad2 size={21} />}
              </span>
              <div>
                <strong>{result.account?.displayName} · @{result.account?.username}</strong>
                <small>{status === "ready" ? (setReady ? "Нужные геймпассы уже есть." : "Есть геймпасс по нужной цене.")
                  : status === "wrong-price" ? (needsSplit(amount)
                    ? `На ${formatNumber(amount)} R$ ${needPhrase(passPricesFor(amount))}.`
                    : "Цена отличается. Можно выбрать другой номинал или создать геймпасс.")
                  : "Геймпассов в продаже нет. Инструкция поможет создать свой."}</small>
              </div>
              {status === "ready" ? <Check size={20} /> : <WalletCards size={20} />}
            </>
          )}
        </div>
      )}
      {canContinue ? (
        <Link href={needsGuide ? guideHref : checkoutHref} onClick={() => trackSiteEvent("gp_checkout", amount)} className={styles.checkoutAction}>
          {needsGuide ? "Продолжить по инструкции" : status === "wrong-price" ? "Выбрать найденный геймпасс" : "Проверить и оформить"} <ArrowRight size={18} />
        </Link>
      ) : (
        <button type="button" disabled className={styles.checkoutActionDisabled}>
          {!validAmount ? "Укажите количество Robux" : status === "loading" ? "Идёт проверка…" : nicknameError ? "Проверьте ник" : "Введите ник для проверки"}
        </button>
      )}
      {status === "wrong-price" && !needsGuide && (
        <Link href={guideHref} className={styles.lookupGuideLink}>По инструкции — {passPricesText(amount)}</Link>
      )}
      <p className={styles.securityNote}><LockKeyhole size={13} /> Пароль Roblox не потребуется</p>
    </div>
  );
}
