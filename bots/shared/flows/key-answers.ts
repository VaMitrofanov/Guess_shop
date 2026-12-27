/* ─────────────────────────────────────────────────────────────────────────────
   Ключ Roblox: короткие ответы вокруг него — одни на TG и ВК (27.12.2026).

   Сами шаги ключа — `gamepass-quest.ts`. Здесь то, что бот говорит, когда ключ
   пришёл без заказа, не целиком, раньше ника или уже не нужен. Было: абзац без
   заголовка и кнопок, а при нехватке права — лист с адресом формы и шагами.

   Чат поддержки (`pa-key.ts`) и чат WB кнопок не имеют: у них свои слова, со
   ссылкой в тексте (`keyNoOrderChatText`, `keyFixText`).
   ───────────────────────────────────────────────────────────────────────── */

import { KEY_RECHECK_LABEL, keyCreateVerdict } from "../gamepass-create-messages";
import { QUEST, keyFormRows } from "../gamepass-quest";
import type { BrokenKey } from "../key-extract";
import type { NoOrderKeyCheck } from "../key-no-order";
import { keyFixText, keyHtml, scopeHelp } from "../key-steps";
import { keyWaitOffersStoredRetry, type KeyAsk } from "../key-wait";
import { escapeHtml } from "../notify";
import { stepLines } from "../screen-look";
import { FLOW, type FlowButton, type FlowPlatform, type FlowScreen } from "./screen";

const buyButton = (tone: FlowButton["tone"]): FlowButton => ({ id: FLOW.startDirect, label: "💎 Купить напрямую", tone });
const forkButton = (id: string = QUEST.fork): FlowButton => ({ id, label: "↩️ Другой способ", tone: "secondary" });

/* ── Ключ без заказа ───────────────────────────────────────────────────── */

export interface NoOrderKey {
  /** Чей ключ — если Roblox назвал владельца. */
  nick: string | null;
  /** Ключ лёг на клиента: второй раз присылать не нужно. */
  saved: boolean;
  /** Что сказал Roblox о правах; нет проверки — о правах молчим. */
  check?: NoOrderKeyCheck;
}

/** Прислали ключ, а заказа ещё нет: что с ключом и откуда взять заказ. */
export function keyNoOrderScreen({ nick, saved, check = { kind: "unknown" } }: NoOrderKey): FlowScreen {
  if (check.kind === "dead") {
    const verdict = keyCreateVerdict(check.code);
    return { text: `🔑 <b>${verdict.title}</b>\n\n${keyHtml(verdict.text)}`, rows: keyFormRows() };
  }
  if (!saved) {
    return {
      text: [
        "🔑 <b>Ключ получили, а заказа к нему пока нет</b>",
        "",
        "Пришлите код с карты Wildberries — 7 букв и цифр, а потом ключ ещё раз.",
        "",
        "Карты нет? Робуксы можно купить и напрямую.",
      ].join("\n"),
      rows: [[buyButton("positive")]],
    };
  }
  const whose = nick ? ` Ключ от аккаунта <b>${escapeHtml(nick)}</b>, его сохранили.` : "";
  if (check.kind === "scope") {
    const two = scopeHelp(check.code, "вы").count > 1;
    return {
      text: [
        `🔧 <b>Ключу не хватает ${two ? "двух галочек" : "одной галочки"}</b>`,
        "",
        "Проще сделать новый ключ: в нашей форме всё уже отмечено. Пришлите его сюда — сохраним.",
        "",
        "Заказа пока тоже нет: пришлите код с карты Wildberries или купите напрямую.",
      ].join("\n"),
      rows: [...keyFormRows(), [buyButton("secondary")]],
    };
  }
  return {
    text: [
      `✅ <b>${check.kind === "ok" ? "Ключ подходит" : "Ключ сохранили"}</b>`,
      "",
      `Остался заказ: пришлите код с карты Wildberries — 7 букв и цифр. Или купите робуксы напрямую.`,
      "",
      `Игру и геймпасс сделаем сами.${whose}`,
    ].join("\n"),
    rows: [[buyButton("positive")]],
  };
}

/** То же для чата поддержки: кнопок там нет, поэтому ссылка на форму — в самом тексте. Без разметки. */
export function keyNoOrderChatText({ nick, saved, check = { kind: "unknown" } }: NoOrderKey): string {
  const ways = "Пришлите сюда код с карты Wildberries — 7 букв и цифр. Карты нет? Робуксы можно купить в боте @RobloxBankBot, кнопка «💎 Купить напрямую».";
  const whose = nick ? ` для аккаунта ${nick}` : "";
  if (check.kind === "dead") return `🔑 ${keyCreateVerdict(check.code).text}`;
  if (!saved) return `🔑 Ключ получили, а заказа к нему пока нет.\n\n${ways} Потом пришлите ключ ещё раз.`;
  if (check.kind === "scope") return `🔧 ${keyFixText(check.code)}\n\nИ ещё нужен заказ. ${ways}`;
  return `✅ ${check.kind === "ok" ? `Ключ${whose} подходит, сохранили его` : `Ключ${whose} сохранили`}.\n\nОстался заказ. ${ways}\n\nИгру и геймпасс сделаем сами, второй раз ключ присылать не нужно.`;
}

/* ── Ждём ключ, а пришло другое ────────────────────────────────────────── */

const CLOSED_WINDOW = "Окно с ключом уже закрыто? Сделайте новый — это минута.";
const BROKEN_TEXT: Record<BrokenKey, string> = {
  cut: `✂️ <b>Ключ пришёл не целиком</b>\n\nСкопируйте его ещё раз кнопкой <b>Copy Key To Clipboard</b> и пришлите одним сообщением.\n\n${CLOSED_WINDOW}`,
  ocr: `🔍 <b>В ключе перепутались буквы</b>\n\nТак бывает, если взять его с фото или скриншота. Скопируйте ключ кнопкой <b>Copy Key To Clipboard</b> и пришлите текстом.\n\n${CLOSED_WINDOW}`,
};

function askText(ask: KeyAsk, canRetry: boolean): string {
  switch (ask) {
    case "universe":
    case "gamepass":
      return `⏳ <b>Ждём ключ со всеми галочками</b>\n\nПроще сделать новый: в нашей форме всё уже отмечено. Пришлите его сюда — и продолжим.${canRetry ? `\n\nПоправили прежний? Нажмите «${KEY_RECHECK_LABEL}».` : ""}`;
    case "game_link":
      return ["🎮 <b>Ждём ссылку на вашу игру</b>", "", ...stepLines([
        "На сайте Roblox откройте <b>Creator Hub</b> → <b>Creations</b> и нажмите на свою игру",
        "Скопируйте адрес страницы и пришлите сюда",
      ]), "", "Или пришлите новый ключ."].join("\n");
    case "key":
      return "🤔 <b>Это не похоже на ключ</b>\n\nКлюч — длинная строка без пробелов. Скопируйте его целиком кнопкой <b>Copy Key To Clipboard</b> и пришлите сюда.";
  }
}

/** Бот ждёт ключ, а пришло не то: что не так и чем продолжить. Просим то же, о чём просил последний отказ. */
export function keyWaitScreen(o: {
  ask: KeyAsk;
  /** Ключ у нас: после правки его можно проверить кнопкой. */
  saved: boolean;
  /** Пришёл ключ, но порченый (`brokenKeyOf`). */
  broken?: BrokenKey | null;
  /** Прямой заказ: у его шага ключа свои кнопки (как у `questKeyFailScreen`). */
  direct?: { retry: string; back: string };
}): FlowScreen {
  const canRetry = keyWaitOffersStoredRetry(o.ask, o.saved);
  return {
    text: o.broken ? BROKEN_TEXT[o.broken] : askText(o.ask, canRetry),
    rows: [
      ...keyFormRows(),
      [...(canRetry ? [{ id: o.direct?.retry ?? QUEST.keyStored, label: KEY_RECHECK_LABEL, tone: "secondary" as const }] : []), forkButton(o.direct?.back)],
    ],
  };
}

/** Порченый ключ, когда ждали не его: шага ключа нет, кнопок шага — тоже. */
export const brokenKeyScreen = (broken: BrokenKey): FlowScreen => ({ text: BROKEN_TEXT[broken], rows: keyFormRows() });

/* ── Ключ принят, но дальше — не создание ──────────────────────────────── */

/** Пассы по этому ключу уже есть, заказ в очереди. */
export const keyServedScreen = (): FlowScreen => ({
  text: "✅ <b>Всё уже готово</b>\n\nГеймпасс по вашему ключу создан, заказ в очереди на выкуп. Как выкупим — сразу напишем.",
  rows: [[{ id: FLOW.status, label: "📊 Мой заказ", tone: "primary" }]],
});

/** Пассы создаются прямо сейчас другой попыткой (`key-claim.ts`). */
export const keyBusyScreen = (): FlowScreen => ({
  text: "🔑 <b>Уже создаём геймпасс</b>\n\nДелать ничего не нужно — напишем, как будет готово.",
});

/** Разговор ведёт менеджер (`key-quiet.ts`): о ключе с клиентом говорит он. */
export const keyToManagerScreen = (platform: FlowPlatform): FlowScreen => ({
  text: `🔑 <b>Ключ получили</b>\n\nС вами сейчас на связи менеджер: он посмотрит ключ и ответит ${platform === "TG" ? "в личных сообщениях" : "здесь"}.`,
});

/** Ключ прислали, а заказов несколько; список — следующим сообщением. */
export const keyWhichOrderScreen = (): FlowScreen => ({
  text: "🔑 <b>Для какого заказа этот ключ?</b>\n\nВыберите заказ ниже и пришлите ключ ещё раз.",
});

/** Ключ есть, а на чей аккаунт создавать — не знаем. */
export const keyNickFirstScreen = (): FlowScreen => ({
  text: "🔑 <b>Ключ получили, остался ник</b>\n\nПришлите свой ник в Roblox, а потом ключ ещё раз.",
});

/** В заказе ник, которого в Roblox нет. */
export const keyNickMissingScreen = (nick: string): FlowScreen => ({
  text: `🤷 <b>Ника ${escapeHtml(nick)} в Roblox нет</b>\n\nПришлите свой ник — он в профиле после знака @, а потом ключ ещё раз.`,
});

/** Roblox не ответил: повторить то же действие чуть позже. */
export const keyRobloxDownScreen = (again: "key" | "button"): FlowScreen => ({
  text: `⏳ <b>Roblox сейчас не отвечает</b>\n\n${again === "key" ? "Пришлите ключ ещё раз через минуту." : "Нажмите ту же кнопку ещё раз через минуту."}`,
});

/** Кнопка просит прошлый ключ, а его у нас уже нет. */
export const keyGoneScreen = (): FlowScreen => ({
  text: "🔑 <b>Прошлого ключа у нас уже нет</b>\n\nПришлите ключ ещё раз или выберите другой способ.",
  rows: [[forkButton()]],
});

/** Владелец ключа согласился получить робуксы, но его аккаунт в Roblox не открылся. */
export const keyOwnerMissingScreen = (nick: string): FlowScreen => ({
  text: `🤷 <b>Аккаунт ${escapeHtml(nick)} в Roblox не открылся</b>\n\nПришлите ключ от другого аккаунта или выберите другой способ.`,
  rows: [[forkButton()]],
});
