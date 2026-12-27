"use client";
import { useEffect, useRef, useState } from "react";
import { C, MONO } from "./theme";
import { haptic } from "./haptics";
import { toast } from "./Toast";
import BottomSheet from "./BottomSheet";
import { AskBuyerForm, GamepassToolRows, KeyCreateForm } from "./GamepassTools";
import type { GamepassToolId } from "@/lib/gamepass-tools";
import { isPassPrice, needsSplit, netFromPrice, partAmountOf } from "@/lib/gamepass-plan";

/* ─────────────────────────────────────────────────────────────────────────────
   OrderSheet — один лист заказа: и создание, и правка.

   Раньше это были две модалки с одинаковыми полями и разными правами. Правка —
   строгое подмножество создания (номинал, ник, геймпасс), но жила отдельно и
   без поиска пассов и живой проверки цены, которые в создании уже работали.
   Хуже другое: введённый код, который уже занят живым заказом, был ТУПИКОМ —
   красная строка «по коду уже есть заказ», и дальше закрывай форму, ищи заказ
   в списке, открывай правку.

   Теперь у формы есть ЦЕЛЬ (`target`): «новый заказ» или конкретный заказ. Когда
   введённое совпадает с живым заказом, лист показывает найденное и предлагает
   выходы — но **не переключается сам**: второй заказ на тот же код или пасс
   иногда заводят осознанно, и молчаливый увод в правку однажды сломал бы именно
   такой случай (решение владельца 31.08: «переключаться по кнопке, лишний клик
   нам на руку»).

   Сервер все совпадения уже возвращает (`manual-validate`) — их просто выбрасывали
   в текст ошибки.
   ───────────────────────────────────────────────────────────────────────── */

export interface RebindUser {
  id: string;
  tgId: string | null;
  vkId: string | null;
  username: string | null;
  name: string | null;
  robloxUsername: string | null;
}

/** Живой заказ, на который наткнулась форма. Ровно то, что нужно шапке-цели. */
export interface MatchedOrder {
  orderId: string;
  wbCode: string;
  status: string;
  amount: number;
  robloxUsername: string | null;
  gamepassUrl: string | null;
  isDirectOrder: boolean;
  unpaidDirect: boolean;
  heldAt: string | null;
  heldReason: string | null;
  /** `edit-order` живёт только в PENDING / AWAITING_GAMEPASS / ERROR / REJECTED. */
  editable: boolean;
  client: string | null;
  createdAt: string | null;
  pendingAt: string | null;
  /** Заметка целиком: правится только человеческая часть, аудит сохраняется. */
  adminNote?: string | null;
  /** Источник заказа — тоже поле карточки, а не отдельная операция. */
  orderSource?: string | null;
}

interface ManualValidation {
  code?: { ok: boolean; error?: string; denomination?: number; claimedBy?: RebindUser | null; existing?: MatchedOrder | null; frozen?: boolean; dbs?: boolean };
  gamepass?: {
    error?: string;
    gamepassId?: string;
    livePrice?: number | null;
    /** `mirror` — цена из кэширующего зеркала: первоисточник Roblox не ответил. */
    priceSource?: "live" | "mirror" | null;
    isForSale?: boolean | null;
    expected?: number | null;
    /** Заказ больше 1500 R$ на руки: одним пассом не закрыть — сервер откажет. */
    refusal?: string | null;
    /** Вписан набор: номиналы частей, когда они сошлись с заказом. */
    set?: number[];
    priceMismatch?: boolean;
    sellerMatch?: boolean | null;
    existing?: MatchedOrder | null;
  };
  nick?: { matches?: MatchedOrder[] };
  wbOrder?: {
    wbOrderId?: string;
    buyerName?: string | null;
    denomination?: number | null;
    priceKopecks?: number | null;
    supplierStatus?: string;
    gateCode?: string | null;
    cancelled?: boolean;
    error?: string;
    existing?: MatchedOrder | null;
  };
}

/** Результат поиска геймпассов по нику внутри листа. */
interface FoundPass {
  gamepassId: number;
  name: string;
  price: number;
  existingOrder?: { wbCode: string; status: string } | null;
}

export type CreateOrderMode = "manual" | "direct";

const STATUS_LABEL: Record<string, { label: string; color: string }> = {
  PENDING:          { label: "К выкупу",     color: C.green },
  IN_PROGRESS:      { label: "Выкупается",   color: C.green },
  AWAITING_GAMEPASS:{ label: "Ждёт ссылку",  color: C.yellow },
  ERROR:            { label: "Ошибка",       color: C.red },
  REJECTED:         { label: "Отменён",      color: C.red },
  COMPLETED:        { label: "Готово",       color: C.green },
  AWAITING_PAYMENT: { label: "Ждёт оплату",  color: C.blue },
  PAYMENT_PENDING:  { label: "Ждёт оплату",  color: C.blue },
};

/** Человеческая часть заметки: машинные строки начинаются с `[МЕТКА]`.
 *  Правило общее с сайтом и с блоком «Первым делом» — иначе одно и то же поле
 *  на телефоне и на сайте показывало бы разный текст. */
function humanNoteOf(note: string | null | undefined): string {
  return (note ?? "")
    .split("\n")
    .map(line => line.trim())
    .filter(line => line && !line.startsWith("["))
    .join(" · ");
}

/** Источники заказа для правки. `WB_DBS` обязателен: заказ из доставки иначе
 *  «чинился» на неверный источник. */
const SOURCE_OPTIONS = [
  ["WB", "Wildberries"],
  ["WB_DBS", "WB DBS"],
  ["DIRECT", "Прямой"],
  ["MANUAL", "Ручной"],
] as const;

function statusMeta(status: string) {
  return STATUS_LABEL[status] ?? { label: status, color: C.textSecondary };
}

/* 16px — не вкусовщина: ниже этого порога iOS зумит страницу при фокусе, а
   после зума геометрия шторки уезжает и экран «дёргается». */
const inputStyle: React.CSSProperties = {
  width: "100%", background: C.elevated, border: "none", borderRadius: 10,
  color: "#fff", fontSize: 16, padding: "12px", outline: "none",
  fontFamily: "inherit", boxSizing: "border-box",
};

const lockedStyle: React.CSSProperties = {
  ...inputStyle, background: "rgba(255,255,255,0.04)", color: C.textTertiary,
  display: "flex", alignItems: "center", gap: 8,
};

/** Строка-выход из карточки найденного заказа. Визуал из варианта 2 «Найден
    заказ»: не кнопки в ряд, а список действий — читается сверху вниз и не
    заставляет выбирать между двумя одинаковыми на вид прямоугольниками. */
function ActionRow({ icon, label, hint, tone = "plain", onClick, disabled }: {
  icon: string; label: string; hint?: string;
  tone?: "plain" | "primary" | "ice"; onClick: () => void; disabled?: boolean;
}) {
  const color = tone === "primary" ? C.blue : tone === "ice" ? C.ice : C.textPrimary;
  return (
    <button
      type="button"
      className="twa-press-sm"
      onClick={onClick}
      disabled={disabled}
      style={{
        display: "flex", alignItems: "center", gap: 9, width: "100%",
        padding: "10px 11px", borderRadius: 10, border: "none", textAlign: "left",
        background: tone === "primary" ? "rgba(10,132,255,0.16)"
          : tone === "ice" ? "rgba(100,210,255,0.14)" : "rgba(255,255,255,0.06)",
        color, fontFamily: "inherit", cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <span style={{ fontSize: 15, flexShrink: 0 }}>{icon}</span>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: "block", fontSize: 14, fontWeight: 600 }}>{label}</span>
        {hint && <span style={{ display: "block", fontSize: 14, color: C.textTertiary, marginTop: 1 }}>{hint}</span>}
      </span>
      <span style={{ color: C.textTertiary, fontSize: 16, flexShrink: 0 }}>›</span>
    </button>
  );
}

/** Карточка найденного заказа + выходы из неё. */
function MatchCard({ found, title, tone, children }: {
  found: MatchedOrder; title: string; tone: "warn" | "info"; children: React.ReactNode;
}) {
  const meta = statusMeta(found.status);
  const border = tone === "warn" ? "rgba(255,159,10,0.3)" : "rgba(10,132,255,0.3)";
  const bg = tone === "warn" ? "rgba(255,159,10,0.09)" : "rgba(10,132,255,0.09)";
  return (
    /* Совпадение приходит через 500 мс после ввода и раздвигает шторку. Без
       проявления это читается как рывок; с ним — как ответ формы. */
    <div className="twa-fade-up" style={{ border: `1px solid ${border}`, background: bg, borderRadius: 13, padding: "10px 11px" }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: tone === "warn" ? C.orange : C.blue }}>{title}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 6, flexWrap: "wrap" }}>
        <span style={{ fontFamily: MONO, fontSize: 14, fontWeight: 700, color: C.textPrimary }}>{found.wbCode}</span>
        <span style={{
          fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 999,
          background: `${meta.color}2a`, color: meta.color,
        }}>{meta.label}</span>
        <span style={{ fontSize: 14, color: C.textSecondary }}>{found.amount.toLocaleString("ru-RU")} R$</span>
      </div>
      <div style={{ fontSize: 14, color: C.textTertiary, marginTop: 3 }}>
        {[found.robloxUsername, found.client].filter(Boolean).join(" · ") || "клиент не привязан"}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 9 }}>{children}</div>
    </div>
  );
}

export default function OrderSheet({
  token, onDone, onClose, initialClient, initialGamepassUrl, initialNick, initialAmount, mode = "manual", initialTarget, initialWbOrderId,
}: {
  token: string;
  onDone: () => void;
  onClose: () => void;
  initialClient?: RebindUser;
  initialGamepassUrl?: string;
  initialNick?: string;
  initialAmount?: number;
  mode?: CreateOrderMode;
  /** Открыть сразу в правке — из ✏️ на карточке заказа. */
  initialTarget?: MatchedOrder | null;
  /** Открыть с подставленным номером заказа WB — из консоли доставки. */
  initialWbOrderId?: string;
}) {
  const isDirect = mode === "direct";

  /** Цель листа: `null` — новый заказ, иначе правим этот. */
  const [target, setTarget] = useState<MatchedOrder | null>(initialTarget ?? null);
  const editing = target !== null;
  /** Номинал не правится: у прямого он привязан к оплате, у выкупленного по нему посчитана прибыль. */
  const amountLocked = !!target && (target.isDirectOrder || target.status === "COMPLETED");

  const [wbCode, setWbCode] = useState("");
  /* В правке поля стартуют ЗНАЧЕНИЯМИ ЗАКАЗА, а не пустыми.
     Пустой формой правка выглядела как «сотри всё»: `dirtyEdit` сразу считал
     номинал и геймпасс изменёнными, кнопка обещала «Сохранить · номинал,
     геймпасс», а запрос уходил с `amount: 0` и пустой ссылкой. Сервер
     заворачивал его по `amount > 0` (у прямого заказа номинал не шлётся вовсе —
     там правка молча снимала пасс и ник). На телефоне этого никто не видел:
     до 05.09 форма открывалась под карточкой. Те же значения подставляет
     `switchToOrder` — расходиться им нельзя. */
  const [amount, setAmount] = useState(
    initialTarget ? String(initialTarget.amount) : initialAmount ? String(initialAmount) : "",
  );
  const [nick, setNick] = useState(initialTarget?.robloxUsername ?? initialNick ?? "");
  const [gpInput, setGpInput] = useState(initialTarget?.gamepassUrl ?? initialGamepassUrl ?? "");
  const [note, setNote] = useState(humanNoteOf(initialTarget?.adminNote));
  /** Номер заказа WB/DBS: четвёртый способ назвать тот же заказ. */
  const [wbOrderId, setWbOrderId] = useState(initialWbOrderId ?? "");
  /** Форма заведения клиента, которого нет в базе. */
  const [newClientOpen, setNewClientOpen] = useState(false);
  const [newTg, setNewTg] = useState("");
  const [newVk, setNewVk] = useState("");
  const [newName, setNewName] = useState("");
  const [notify, setNotify] = useState(true);
  /** DBS без TG и ВК: оператор явно решил, что клиент есть только в чате WB. */
  const [noClient, setNoClient] = useState(false);
  /** Кто, скорее всего, клиент — по нику Roblox (профиль, прошлые заказы). */
  const [hintsFor, setHintsFor] = useState<{ nick: string; users: Array<RebindUser & { reason?: string }> }>({ nick: "", users: [] });
  const [client, setClient] = useState<RebindUser | null>(initialClient ?? null);
  const [clientQuery, setClientQuery] = useState("");
  const [clientResults, setClientResults] = useState<RebindUser[]>([]);
  const [searching, setSearching] = useState(false);
  const [valid, setValid] = useState<ManualValidation>({});
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [gpFound, setGpFound] = useState<FoundPass[]>([]);
  /** Прямой заказ: сумму задают выбранные пассы; больше 1500 R$ — набором. */
  const [directPasses, setDirectPasses] = useState<FoundPass[]>([]);
  const [gpSearching, setGpSearching] = useState(false);
  const [gpSearchMsg, setGpSearchMsg] = useState("");
  /** Источник заказа в режиме правки (в создании он выводится из кода). */
  const [source, setSource] = useState<string>(initialTarget?.orderSource ?? "WB");
  /* 🎮 Инструменты геймпасса — те же, что в карточке заказа и на сайте.
     До 19.10.2026 лист заказа знал только поле ссылки и поиск по нику: ключ
     покупателя, которым заказ закрывается за минуту, здесь было не вставить,
     хотя правят заказ чаще всего именно отсюда (владелец, 19.10.2026). */
  const [tool, setTool] = useState<GamepassToolId | null>(null);
  const nickRef = useRef<HTMLInputElement | null>(null);
  const gpRef = useRef<HTMLInputElement | null>(null);
  const [dup, setDup] = useState<{ wbCode: string; status: string } | null>(null);
  /** Совпадения, которые менеджер осознанно проигнорировал: «всё равно создать». */
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const searchDebounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  const validateDebounce = useRef<ReturnType<typeof setTimeout>>(undefined);

  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

  /** Переключиться на найденный заказ, подставив его поля. */
  function switchToOrder(found: MatchedOrder) {
    haptic.impact("light");
    setTarget(found);
    setNote(humanNoteOf(found.adminNote));
    setSource(found.orderSource ?? "WB");
    setWbCode("");
    setAmount(String(found.amount));
    setNick(found.robloxUsername ?? "");
    setGpInput(found.gamepassUrl ?? "");
    setGpFound([]);
    setGpSearchMsg("");
    setDup(null);
  }

  function backToCreate() {
    haptic.select();
    setTarget(null);
    setDup(null);
  }

  function ignoreMatch(key: string) {
    haptic.select();
    setIgnored(prev => new Set(prev).add(key));
  }

  // Поиск клиента — только при создании: смена клиента у существующего заказа
  // это `rebind` со своими проверками, а не поле формы.
  useEffect(() => {
    if (editing || clientQuery.trim().length < 2) { setClientResults([]); return; }
    clearTimeout(searchDebounce.current);
    searchDebounce.current = setTimeout(async () => {
      setSearching(true);
      try {
        const r = await fetch("/api/twa/orders", {
          method: "POST", headers,
          body: JSON.stringify({ action: "search-users", query: clientQuery.trim() }),
        });
        const d = await r.json();
        if (r.ok && d.users) setClientResults(d.users);
      } catch {}
      setSearching(false);
    }, 300);
    return () => clearTimeout(searchDebounce.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientQuery, token, editing]);

  /* Подсказка «кто клиент» по нику (13.12.2026): ручной заказ DBS без клиента
     ложился на служебную учётку, и бот у покупателя «не видел заказ». */
  const hintNick = nick.trim().replace(/^@/, "");
  const clientHints = !editing && !client && hintNick.length >= 3 && hintsFor.nick === hintNick ? hintsFor.users : [];
  useEffect(() => {
    const nickTrim = nick.trim().replace(/^@/, "");
    if (editing || client || nickTrim.length < 3) return;
    const t = setTimeout(async () => {
      try {
        const r = await fetch("/api/twa/orders", {
          method: "POST", headers,
          body: JSON.stringify({ action: "client-suggestions", nick: nickTrim }),
        });
        const d = await r.json();
        if (r.ok && Array.isArray(d.users)) setHintsFor({ nick: nickTrim, users: d.users });
      } catch {}
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nick, client, editing, token]);

  // Живая валидация. В режиме правки она нужна ровно так же: цена геймпасса и
  // его занятость проверяются теми же правилами — раньше правка их не звала и
  // молча принимала пасс не той цены, а всплывало это прайс-гардом при выкупе.
  useEffect(() => {
    const codeTrim = wbCode.trim();
    const gpTrim = gpInput.trim();
    const nickTrim = nick.trim();
    setDup(null);
    const wbTrim = wbOrderId.replace(/\D/g, "");
    if (!codeTrim && !gpTrim && !wbTrim && nickTrim.length < 3) { setValid({}); return; }
    clearTimeout(validateDebounce.current);
    validateDebounce.current = setTimeout(async () => {
      setChecking(true);
      try {
        const r = await fetch("/api/twa/orders", {
          method: "POST", headers,
          body: JSON.stringify({
            action: "manual-validate",
            wbCode: codeTrim, gamepassUrl: gpTrim, wbOrderId: wbTrim, direct: isDirect && !editing,
            robloxUsername: nickTrim, amount: Number(amount) || undefined,
          }),
        });
        const d = await r.json();
        if (r.ok) setValid(d);
      } catch {}
      setChecking(false);
    }, 500);
    return () => clearTimeout(validateDebounce.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wbCode, gpInput, nick, amount, wbOrderId, token]);

  const codeState = wbCode.trim() ? valid.code : undefined;
  const gpState = gpInput.trim() ? valid.gamepass : undefined;
  const wbState = wbOrderId.replace(/\D/g, "") ? valid.wbOrder : undefined;
  // Номинал знает тот, кто назвал заказ: карточка доставки, код с карты или
  // менеджер руками — в таком порядке, потому что именно так его знает сервер.
  const effAmount = wbState?.denomination ?? (codeState?.ok && codeState.denomination ? codeState.denomination : (Number(amount) || null));
  /** Тот ли это пасс: под весь заказ до 1500 R$ или частью набора под заказ больше. */
  const passFits = (price: number) => effAmount != null
    && (needsSplit(effAmount) ? partAmountOf(price, effAmount) !== null : isPassPrice(price, effAmount));

  /* ── Совпадения, которые показываем как развилку ───────────────────────── */
  const codeMatch = !editing && codeState?.existing && !ignored.has(`code:${codeState.existing.orderId}`)
    ? codeState.existing : null;
  const gpMatch = gpState?.existing
    && gpState.existing.orderId !== target?.orderId
    && !ignored.has(`gp:${gpState.existing.orderId}`)
    ? gpState.existing : null;
  const wbOrderMatch = !editing && valid.wbOrder?.existing && !ignored.has(`wb:${valid.wbOrder.existing.orderId}`)
    ? valid.wbOrder.existing : null;
  const nickMatches = !editing && !codeMatch && !gpMatch && !wbOrderMatch
    ? (valid.nick?.matches ?? []).filter(m => !ignored.has(`nick:${m.orderId}`))
    : [];

  /* ── Что можно нажать ──────────────────────────────────────────────────── */
  const frozen = editing && !!target?.heldAt;
  const dirtyEdit = editing && !!target && (
    (!amountLocked && (Number(amount) || 0) !== target.amount) ||
    gpInput.trim() !== (target.gamepassUrl ?? "") ||
    nick.trim() !== (target.robloxUsername ?? "") ||
    note.trim() !== humanNoteOf(target.adminNote) ||
    source !== (target.orderSource ?? "WB")
  );
  const editChanges = editing && target ? [
    !amountLocked && (Number(amount) || 0) !== target.amount ? "номинал" : null,
    nick.trim() !== (target.robloxUsername ?? "") ? "ник" : null,
    gpInput.trim() !== (target.gamepassUrl ?? "") ? "геймпасс" : null,
    note.trim() !== humanNoteOf(target.adminNote) ? "заметка" : null,
    source !== (target.orderSource ?? "WB") ? "источник" : null,
  ].filter(Boolean) as string[] : [];

  /** Заказ доставки DBS: назван номером заказа WB или кодом гейта DBS. */
  const isDbs = !editing && !isDirect && (Boolean(wbState && !wbState.error) || codeState?.dbs === true);
  /* Отказ сервера, названный до нажатия. Уже стоящий пасс и выкупленный заказ
     не трогаем: правят заметку, а не состав. */
  const passUntouched = editing && (target?.status === "COMPLETED" || gpInput.trim() === (target?.gamepassUrl ?? ""));
  const passRefusal = passUntouched ? null
    : editing && gpState?.set ? "Набор ставится целиком: «🧩 Разбить выкуп» в карточке заказа"
      : gpState?.refusal ?? null;
  const missing: string[] = [];
  if (!editing) {
    if (isDirect) {
      if (!client) missing.push("клиент");
      if (!nick.trim()) missing.push("ник");
      if (!directPasses.length) missing.push("геймпасс");
    } else {
      if (!effAmount) missing.push("номинал, код или номер заказа WB");
      if (isDbs && !client && !noClient) missing.push("клиент (или «Только чат WB»)");
      if (wbCode.trim() && codeState?.ok !== true && !codeState?.existing) missing.push("рабочий код");
      if (wbState?.error) missing.push("рабочий номер заказа WB");
    }
    if (gpInput.trim() && gpState?.error) missing.push("верная ссылка на геймпасс");
    if (passRefusal) missing.push("пассы, которыми заказ закрывается");
  }

  const canSubmit = busy ? false
    : editing ? (!frozen && dirtyEdit && !gpState?.error && !passRefusal)
      : missing.length === 0;

  function userLabel(u: RebindUser) {
    const platform = u.tgId ? "TG" : u.vkId ? "VK" : "—";
    const name = u.username ? `@${u.username}` : u.name || u.tgId || u.vkId || u.id.slice(-6);
    return { platform, name };
  }

  /** Завести клиента, которого нет в базе. Без этого заказ вешался на служебного
      `admin`, и уведомления такому «клиенту» уже не уходили никогда. */
  async function createClient() {
    const tg = newTg.replace(/\D/g, "");
    const vk = newVk.replace(/\D/g, "");
    if (!tg && !vk) { toast("Нужен Telegram ID или VK ID", "error"); return; }
    setBusy(true);
    haptic.impact("light");
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST", headers,
        body: JSON.stringify({ action: "create-client", tgId: tg || undefined, vkId: vk || undefined, name: newName.trim() || undefined }),
      });
      const d = await r.json();
      if (!r.ok) { haptic.notify("error"); toast(d.error ?? "Не удалось создать клиента", "error"); return; }
      haptic.notify("success");
      setClient(d.user);
      setNewClientOpen(false);
      setNewTg(""); setNewVk(""); setNewName("");
      toast(d.existed ? "Клиент уже был в базе — привязал" : "Клиент заведён", "success");
    } catch { toast("Ошибка сети", "error"); }
    finally { setBusy(false); }
  }

  async function searchPassesByNick() {
    const q = nick.trim();
    if (!q || gpSearching) return;
    setGpSearching(true); setGpSearchMsg(""); setGpFound([]);
    haptic.impact("light");
    try {
      const r = await fetch("/api/twa/roblox-account/purchase", {
        method: "POST", headers,
        body: JSON.stringify({ action: "search-by-username", username: q }),
      });
      const d = await r.json();
      if (!r.ok) { setGpSearchMsg(d.error ?? "Ошибка поиска"); return; }
      if (d.username && d.username !== q) setNick(d.username);
      const passes: FoundPass[] = d.gamepasses ?? [];
      setGpFound(passes);
      if (passes.length === 0) setGpSearchMsg(d.msg ?? "For-sale геймпассы не найдены");
    } catch { setGpSearchMsg("Ошибка сети"); }
    finally { setGpSearching(false); }
  }

  function pickDirect(picked: FoundPass[]) {
    setDirectPasses(picked);
    setGpInput(picked.map(gp => `https://www.roblox.com/game-pass/${gp.gamepassId}`).join(" "));
    setAmount(String(picked.reduce((sum, gp) => sum + netFromPrice(gp.price), 0)));
  }

  /** Привязать введённый геймпасс к найденному заказу (не создавая нового). */
  async function attachToOrder(found: MatchedOrder) {
    const raw = gpInput.trim();
    if (!raw || busy) return;
    if (!window.confirm(`Привязать этот геймпасс к заказу ${found.wbCode}? Заказ уйдёт в очередь выкупа.`)) return;
    setBusy(true);
    haptic.impact("light");
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST", headers,
        body: JSON.stringify({ action: "attach-gamepass", orderId: found.orderId, gamepassId: raw }),
      });
      const d = await r.json();
      if (!r.ok) { haptic.notify("error"); toast(d.error ?? "Не удалось привязать", "error"); return; }
      haptic.notify("success");
      toast(`Геймпасс привязан к ${found.wbCode} — заказ к выкупу`, "success");
      onDone();
    } catch { toast("Ошибка сети", "error"); }
    finally { setBusy(false); }
  }

  async function saveEdit(force = false) {
    if (!target || !canSubmit) return;
    setBusy(true);
    haptic.impact("light");
    try {
      const payload: Record<string, unknown> = {
        action: "edit-order", orderId: target.orderId,
        gamepassUrl: gpInput.trim(),
        robloxUsername: nick.trim(),
        // Заметка и источник правятся тем же запросом: две правки одного
        // заказа двумя вызовами дают две строки аудита и шанс забыть вторую.
        note: note.trim(),
        orderSource: source,
      };
      if (!amountLocked) payload.amount = Number(amount) || 0;
      if (force) payload.force = true;
      const r = await fetch("/api/twa/orders", { method: "POST", headers, body: JSON.stringify(payload) });
      const d = await r.json();
      if (r.status === 409 && d.existing) { haptic.notify("warning"); setDup(d.existing); return; }
      if (!r.ok) { haptic.notify("error"); toast(d.error ?? "Ошибка", "error"); return; }
      haptic.notify("success");
      toast(`${target.wbCode} — сохранено (${editChanges.join(", ")})`, "success");
      onDone();
    } catch { toast("Ошибка сети", "error"); }
    finally { setBusy(false); }
  }

  async function create(force = false) {
    if (!canSubmit) return;
    setBusy(true);
    haptic.impact("light");
    try {
      const r = await fetch("/api/twa/orders", {
        method: "POST", headers,
        body: JSON.stringify({
          action: "create-manual",
          direct: isDirect, confirmedPassPrice: isDirect ? directPasses.reduce((sum, gp) => sum + gp.price, 0) : undefined,
          wbCode: wbCode.trim() || undefined,
          wbOrderId: wbOrderId.replace(/\D/g, "") || undefined,
          amount: Number(amount) || undefined,
          clientUserId: client?.id ?? undefined,
          robloxUsername: nick.trim() || undefined,
          gamepassUrl: gpInput.trim() || undefined,
          note: note.trim() || undefined,
          notify: !isDirect && notify && !!client,
          noClient: isDbs && !client && noClient ? true : undefined,
          force,
        }),
      });
      const d = await r.json();
      if (r.status === 409 && d.existing) { haptic.notify("warning"); setDup(d.existing); return; }
      if (!r.ok) { haptic.notify("error"); toast(d.error ?? "Ошибка", "error"); return; }
      haptic.notify("success");
      const created = d.order;
      let msg = `${isDirect ? "Прямой заказ" : "Заказ"} ${created.wbCode} создан · ${created.status === "PENDING" ? "К выкупу" : "Ждёт геймпасс"}`;
      if (!isDirect && notify && client) {
        msg += d.notified ? ` · клиент уведомлён (${String(d.notified).toUpperCase()})` : " · увед НЕ доставлен";
      }
      toast(msg, d.notified === null && !isDirect && notify && client ? "error" : "success");
      onDone();
    } catch { toast("Ошибка сети", "error"); }
    finally { setBusy(false); }
  }

  const warn = (text: string, color: string = C.orange) => (
    <div style={{ fontSize: 14, color, lineHeight: 1.35 }}>{text}</div>
  );

  /* Кнопки живут в закреплённом футере шторки: при открытой клавиатуре они
     остаются на экране, а не уезжают вместе с прокруткой полей. */
  const footer = (
    <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="twa-press" onClick={onClose} disabled={busy}
          style={{ flex: 1, minHeight: 48, borderRadius: 12, border: "none", background: C.elevated, color: C.textSecondary, fontSize: 15, fontWeight: 500, cursor: "pointer", fontFamily: "inherit" }}>
          Отмена
        </button>
        <button className="twa-press"
          onClick={() => {
            if (editing && target) {
              const diff = [
                nick.trim() !== (target.robloxUsername ?? "") && "Ник: "+(target.robloxUsername || "—")+" → "+(nick.trim() || "—"),
                gpInput.trim() !== (target.gamepassUrl ?? "") && "Пасс: "+(target.gamepassUrl || "—")+" → "+(gpInput.trim() || "—"),
                !amountLocked && Number(amount)!==target.amount && "Номинал: "+target.amount+" → "+amount,
                source!==(target.orderSource ?? "WB") && "Источник: "+target.orderSource+" → "+source,
              ].filter(Boolean);
              if (!diff.length || window.confirm(["Изменить "+target.wbCode+"?",...diff].join("\n"))) void saveEdit(!!dup);
            } else if (!isDirect || window.confirm("Оплата получена? Заказ сразу попадёт в выкуп.\n"+(client?.name || client?.username || client?.tgId || client?.vkId)+" · "+nick+" · "+amount+" R$ · ID "+directPasses.map(gp => gp.gamepassId).join(" + "))) void create(!!dup);
          }}
          disabled={!canSubmit}
          style={{
            flex: 2, minHeight: 48, borderRadius: 12, border: "none",
            background: dup ? C.orange : editing ? C.blue : C.accent, color: "#fff",
            fontSize: 15, fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
            opacity: canSubmit ? 1 : 0.45,
          }}>
          {busy ? "…"
            : dup ? (editing ? "Сохранить всё равно" : "Создать всё равно")
              : editing
                ? (editChanges.length ? `Сохранить · ${editChanges.join(", ")}` : "Сохранить")
                : isDirect ? "Создать и поставить на выкуп" : "Создать заказ"}
        </button>
      </div>
      {/* Кнопка объясняет, почему она серая: раньше она просто гасла. */}
      {!canSubmit && !busy && (
        <div style={{ fontSize: 14, color: C.textTertiary, textAlign: "center" }}>
          {frozen ? "заказ заморожен — сначала сними заморозку"
            : editing ? "измени номинал, ник или геймпасс"
              : `не хватает: ${missing.join(", ")}`}
        </div>
      )}
    </div>
  );

  return (
    <BottomSheet
      open
      onClose={() => { if (!busy) onClose(); }}
      ariaLabel={editing ? "Правка заказа" : "Новый заказ"}
      className="twa-form-sheet"
      footer={footer}
    >
      <div className="rb-editor" style={{ padding: "0 16px 4px", display: "flex", flexDirection: "column", gap: 11 }}>
          <h2>{editing ? "Настройки заказа" : "Новый заказ"}</h2>
          {/* Шапка-цель — единственный заголовок листа. Раньше над ней стоял
              ещё и «＋ Новый заказ», и одно и то же было написано дважды. */}
          <div style={{
            display: "flex", alignItems: "center", gap: 8,
            padding: "8px 11px", borderRadius: 11, fontSize: 14,
            background: frozen ? "rgba(100,210,255,0.12)" : editing ? "rgba(10,132,255,0.14)" : "rgba(255,255,255,0.05)",
            border: `1px solid ${frozen ? "rgba(100,210,255,0.3)" : editing ? "rgba(10,132,255,0.32)" : "transparent"}`,
            color: frozen ? C.ice : editing ? "#8ac4ff" : C.textSecondary,
          }}>
            {editing && target ? (
              <>
                <span>{frozen ? "❄️" : "✎"}</span>
                <span>{frozen ? "Заморожен" : "Правлю"} <b style={{ fontFamily: MONO }}>{target.wbCode}</b> · {statusMeta(target.status).label}</span>
                {!initialTarget && (
                  <button type="button" onClick={backToCreate}
                    style={{ marginLeft: "auto", background: "transparent", border: "none", color: C.textTertiary, fontSize: 14, cursor: "pointer", fontFamily: "inherit" }}>
                    ✕ к новому
                  </button>
                )}
              </>
            ) : (
              <>
                <span>＋</span>
                <span>Новый заказ</span>
                <span style={{ marginLeft: "auto", color: C.textTertiary, fontSize: 14 }}>цель</span>
              </>
            )}
          </div>

          {!editing && (
            <div style={{ fontSize: 14, color: C.textTertiary, lineHeight: 1.35 }}>
              {isDirect
                ? "Найди геймпасс по нику и выбери юзера, с которым общался."
                : "Введи код, ник или ссылку. Если это уже существующий заказ — предложу открыть его."}
            </div>
          )}

          {/* ❄️ Заморозка бьёт всё: правка выключена целиком. Иначе форма стала
              бы чёрным ходом мимо заморозки — поправил ник, и заказ снова
              выглядит рабочим. Разморозка — отдельный осознанный шаг. */}
          {frozen && target && (
            <div style={{
              border: `1px solid ${C.ice}55`, background: `${C.ice}14`,
              borderRadius: 13, padding: "10px 11px",
            }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: C.ice }}>Заморожен — правка выключена</div>
              <div style={{ fontSize: 14, color: C.textSecondary, marginTop: 4, lineHeight: 1.35 }}>
                {target.heldReason ?? "причина не указана"}
              </div>
              <div style={{ fontSize: 14, color: C.textTertiary, marginTop: 6 }}>
                Снять заморозку можно в карточке заказа — там же видно, кто и когда её поставил.
              </div>
            </div>
          )}

          {/* Совпадение по коду — развилка, а не ошибка. */}
          {codeMatch && (
            <MatchCard found={codeMatch} tone="warn" title={`Код ${wbCode.trim()} уже занят`}>
              <ActionRow
                icon="✎" tone="primary"
                label={codeMatch.editable ? "Править этот заказ" : "Правка недоступна в этом статусе"}
                hint={codeMatch.editable ? "поля подставятся сами" : "открой карточку заказа в списке"}
                disabled={!codeMatch.editable}
                onClick={() => switchToOrder(codeMatch)}
              />
              <ActionRow
                icon="＋" label="Всё равно создать новый"
                hint="осознанный второй заказ на тот же код"
                onClick={() => ignoreMatch(`code:${codeMatch.orderId}`)}
              />
            </MatchCard>
          )}

          {/* Совпадение по геймпассу — три выхода, включая привязку. */}
          {gpMatch && (
            <MatchCard found={gpMatch} tone="warn" title="Этот геймпасс уже в заказе">
              <ActionRow
                icon="✎" tone="primary"
                label={gpMatch.editable ? "Править тот заказ" : "Правка недоступна в этом статусе"}
                disabled={!gpMatch.editable}
                onClick={() => switchToOrder(gpMatch)}
              />
              {!editing && (
                <ActionRow
                  icon="📎" tone="ice" label="Привязать пасс к тому заказу"
                  hint="заказ уйдёт в очередь выкупа"
                  disabled={busy}
                  onClick={() => void attachToOrder(gpMatch)}
                />
              )}
              <ActionRow
                icon="＋" label={editing ? "Оставить пасс здесь" : "Всё равно создать новый"}
                onClick={() => ignoreMatch(`gp:${gpMatch.orderId}`)}
              />
            </MatchCard>
          )}

          {/* Ник — не ключ: совпадений может быть несколько, поэтому список. */}
          {nickMatches.length > 0 && (
            <div className="twa-fade-up" style={{ border: "1px solid rgba(10,132,255,0.3)", background: "rgba(10,132,255,0.09)", borderRadius: 13, padding: "10px 11px" }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: C.blue }}>
                У ника {nickMatches.length === 1 ? "есть заказ" : `${nickMatches.length} заказа`}
              </div>
              <div style={{ fontSize: 14, color: C.textTertiary, marginTop: 3 }}>Выбери, если правишь один из них</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 8 }}>
                {nickMatches.map(match => {
                  const meta = statusMeta(match.status);
                  return (
                    <button key={match.orderId} type="button" className="twa-press-sm"
                      disabled={!match.editable}
                      onClick={() => switchToOrder(match)}
                      style={{
                        display: "flex", alignItems: "center", gap: 8, width: "100%",
                        padding: "8px 10px", borderRadius: 10, border: "none", cursor: match.editable ? "pointer" : "default",
                        background: "rgba(255,255,255,0.06)", textAlign: "left", fontFamily: "inherit",
                        opacity: match.editable ? 1 : 0.5,
                      }}>
                      <span style={{ fontFamily: MONO, fontSize: 14, fontWeight: 700, color: C.textPrimary }}>{match.wbCode}</span>
                      <span style={{ fontSize: 9.5, fontWeight: 700, padding: "2px 6px", borderRadius: 999, background: `${meta.color}2a`, color: meta.color }}>{meta.label}</span>
                      <span style={{ marginLeft: "auto", fontSize: 14, color: C.textSecondary }}>{match.amount.toLocaleString("ru-RU")}</span>
                    </button>
                  );
                })}
                <ActionRow icon="＋" label="Это новый заказ — продолжить"
                  onClick={() => nickMatches.forEach(m => ignoreMatch(`nick:${m.orderId}`))} />
              </div>
            </div>
          )}

          {/* Номер заказа WB / DBS — четвёртый вход в тот же заказ. Связь идёт
              через код гейта, поэтому номер просто разворачивается в него. */}
          {!editing && !isDirect && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <input
                value={wbOrderId}
                onChange={e => setWbOrderId(e.target.value.replace(/\D/g, "").slice(0, 12))}
                placeholder="Номер заказа WB / DBS (опц.)"
                inputMode="numeric"
                style={{ ...inputStyle, fontFamily: MONO }}
              />
              {valid.wbOrder?.error && !valid.wbOrder.existing && warn(`✖ ${valid.wbOrder.error}`, C.red)}
              {valid.wbOrder && !valid.wbOrder.error && valid.wbOrder.gateCode && (
                <div style={{ fontSize: 14, color: C.green, lineHeight: 1.35 }}>
                  ✓ {valid.wbOrder.buyerName ?? "покупатель без имени"} · номинал <b>{valid.wbOrder.denomination} R$</b>
                  <span style={{ color: C.textTertiary }}> · код <b style={{ fontFamily: MONO }}>{valid.wbOrder.gateCode}</b></span>
                </div>
              )}
            </div>
          )}

          {/* По номеру заказа WB нашёлся уже созданный заказ на выкуп. */}
          {wbOrderMatch && (
            <MatchCard found={wbOrderMatch} tone="warn" title={`По заказу WB #${wbOrderId} выкуп уже открыт`}>
              <ActionRow
                icon="✎" tone="primary"
                label={wbOrderMatch.editable ? "Править этот заказ" : "Правка недоступна в этом статусе"}
                disabled={!wbOrderMatch.editable}
                onClick={() => switchToOrder(wbOrderMatch)}
              />
              <ActionRow icon="＋" label="Всё равно создать новый"
                onClick={() => ignoreMatch(`wb:${wbOrderMatch.orderId}`)} />
            </MatchCard>
          )}

          {/* Код ВБ. В правке — ключ заказа, менять нечем. */}
          {editing && target ? (
            <div style={lockedStyle}>
              <span style={{ fontFamily: MONO, letterSpacing: 2 }}>{target.wbCode}</span>
              <span style={{ marginLeft: "auto", fontSize: 10.5 }}>🔒 ключ заказа</span>
            </div>
          ) : !isDirect && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <input
                value={wbCode}
                onChange={e => setWbCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 7))}
                placeholder="Код ВБ (опц., 7 символов)"
                autoCapitalize="characters" autoCorrect="off" spellCheck={false}
                style={{ ...inputStyle, fontFamily: MONO, letterSpacing: 2 }}
              />
              {codeState && !codeState.ok && !codeState.existing && warn(`✖ ${codeState.error}`, codeState.frozen ? C.ice : C.red)}
              {codeState?.ok && (
                <div style={{ fontSize: 14, color: C.green }}>
                  ✓ Номинал <b>{codeState.denomination} R$</b>
                  {codeState.claimedBy && (
                    <span style={{ color: C.textTertiary }}>{" · активирован: "}{userLabel(codeState.claimedBy).name}</span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Клиент. В правке — под замком: смена клиента это rebind. */}
          {editing && target ? (
            <div style={lockedStyle}>
              <span>{target.client ?? "клиент не привязан"}</span>
              <span style={{ marginLeft: "auto", fontSize: 10.5 }}>🔒 смена — «Перепривязать»</span>
            </div>
          ) : client ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8, background: "rgba(255,255,255,0.06)", borderRadius: 10, padding: "9px 12px" }}>
              <span style={{
                fontSize: 14, fontWeight: 800, color: "#fff",
                background: userLabel(client).platform === "TG" ? "#229ED9" : "#0077FF",
                borderRadius: 4, padding: "3px 6px", flexShrink: 0,
              }}>{userLabel(client).platform}</span>
              <span style={{ flex: 1, fontSize: 15, fontWeight: 600, color: C.textPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {userLabel(client).name}
              </span>
              <button onClick={() => setClient(null)} style={{ background: "transparent", border: "none", color: C.textTertiary, fontSize: 17, cursor: "pointer", padding: 2 }}>✕</button>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <input
                value={clientQuery}
                onChange={e => setClientQuery(e.target.value)}
                placeholder={isDirect ? "Юзер: @username, имя или ID" : isDbs ? "Клиент: @username, имя, ID" : "Клиент (опц.): @username, имя, ID"}
                style={inputStyle}
              />
              {searching && <div style={{ fontSize: 14, color: C.textTertiary }}>Поиск…</div>}
              {clientHints.length > 0 && !clientQuery.trim() && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <div style={{ fontSize: 14, color: C.textSecondary }}>Похоже, это клиент:</div>
                  {clientHints.map(u => {
                    const lbl = userLabel(u);
                    return (
                      <button key={u.id} type="button" className="twa-press-sm"
                        onClick={() => { haptic.impact("light"); setClient(u); setNoClient(false); }}
                        style={{
                          display: "flex", alignItems: "center", gap: 8, width: "100%",
                          padding: "9px 12px", borderRadius: 10, border: `1px solid ${C.accent}44`, cursor: "pointer",
                          background: "rgba(167,139,250,0.09)", textAlign: "left", fontFamily: "inherit",
                        }}>
                        <span style={{
                          fontSize: 14, fontWeight: 800, color: "#fff",
                          background: lbl.platform === "TG" ? "#229ED9" : lbl.platform === "VK" ? "#0077FF" : C.elevated,
                          borderRadius: 4, padding: "3px 6px", flexShrink: 0,
                        }}>{lbl.platform}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 600, color: C.textPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{lbl.name}</div>
                          {u.reason && <div style={{ fontSize: 14, color: C.textTertiary }}>{u.reason}</div>}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
              {isDbs && (
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, color: noClient ? C.orange : C.textSecondary, cursor: "pointer" }}>
                  <input type="checkbox" checked={noClient} onChange={e => { haptic.select(); setNoClient(e.target.checked); }} />
                  Только чат WB — нет ни Telegram, ни ВК
                </label>
              )}
              {!newClientOpen && (
                <button type="button" className="twa-press-sm" onClick={() => { haptic.select(); setNewClientOpen(true); }}
                  style={{
                    alignSelf: "flex-start", background: "transparent", border: "none", padding: "2px 0",
                    color: C.accent, fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
                  }}>
                  ＋ Клиента нет в базе — завести по TG / VK ID
                </button>
              )}
              {newClientOpen && (
                <div className="twa-fade-up" style={{ display: "flex", flexDirection: "column", gap: 6, padding: "10px 11px", borderRadius: 12, background: "rgba(167,139,250,0.09)", border: `1px solid ${C.accent}44` }}>
                  <div style={{ fontSize: 14, color: C.textSecondary, lineHeight: 1.35 }}>
                    Заказ без клиента вешается на служебного юзера — уведомления такому «клиенту» не уйдут.
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input value={newTg} onChange={e => setNewTg(e.target.value.replace(/\D/g, ""))}
                      placeholder="Telegram ID" inputMode="numeric" style={{ ...inputStyle, fontFamily: MONO }} />
                    <input value={newVk} onChange={e => setNewVk(e.target.value.replace(/\D/g, ""))}
                      placeholder="VK ID" inputMode="numeric" style={{ ...inputStyle, fontFamily: MONO }} />
                  </div>
                  <input value={newName} onChange={e => setNewName(e.target.value)} placeholder="Имя (опц.)" style={inputStyle} />
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="button" className="twa-press-sm" onClick={() => { setNewClientOpen(false); }}
                      style={{ flex: 1, padding: "9px", borderRadius: 9, border: "none", background: C.elevated, color: C.textSecondary, fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>
                      Отмена
                    </button>
                    <button type="button" className="twa-press-sm" onClick={() => void createClient()}
                      disabled={busy || (!newTg && !newVk)}
                      style={{
                        flex: 2, padding: "9px", borderRadius: 9, border: "none", background: C.accent, color: "#fff",
                        fontSize: 14, fontWeight: 700, cursor: "pointer", fontFamily: "inherit",
                        opacity: busy || (!newTg && !newVk) ? 0.45 : 1,
                      }}>
                      Завести клиента
                    </button>
                  </div>
                </div>
              )}
              {clientResults.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 150, overflowY: "auto" }}>
                  {clientResults.map(u => {
                    const lbl = userLabel(u);
                    return (
                      <button key={u.id} className="twa-press-sm"
                        onClick={() => { haptic.impact("light"); setClient(u); setClientQuery(""); setClientResults([]); if (u.robloxUsername && !nick) setNick(u.robloxUsername); }}
                        style={{
                          display: "flex", alignItems: "center", gap: 8, width: "100%",
                          padding: "9px 12px", borderRadius: 10, border: "none", cursor: "pointer",
                          background: "rgba(255,255,255,0.06)", textAlign: "left",
                        }}>
                        <span style={{
                          fontSize: 14, fontWeight: 800, color: "#fff",
                          background: lbl.platform === "TG" ? "#229ED9" : lbl.platform === "VK" ? "#0077FF" : C.elevated,
                          borderRadius: 4, padding: "3px 6px", flexShrink: 0,
                        }}>{lbl.platform}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 14, fontWeight: 600, color: C.textPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{lbl.name}</div>
                          {u.robloxUsername && <div style={{ fontSize: 14, color: C.textTertiary }}>🎮 {u.robloxUsername}</div>}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {(editing || (!isDirect && !codeState?.ok && !wbState?.denomination)) && <span className="rb-label">Клиенту, R$</span>}
          {!editing && !isDirect && !codeState?.ok && !wbState?.denomination &&
            <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
              {[300,500,1000,1500].map(value=><button type="button" key={value}
                style={{border:0,background:amount===String(value)?C.accent:C.elevated,color:amount===String(value)?C.bg:C.textPrimary,padding:10,borderRadius:10,flex:1}}
                onClick={()=>setAmount(String(value))}>{value}</button>)}
            </div>}
          {/* Номинал. У прямого привязан к оплате — сервер откажет, поэтому замок. */}
          {(editing ? !amountLocked : !isDirect && !codeState?.ok && !wbState?.denomination) ? (
            <input
              aria-label="Клиенту, R$" value={amount}
              onChange={e => setAmount(e.target.value.replace(/\D/g, ""))}
              placeholder="Номинал R$"
              inputMode="numeric"
              disabled={frozen}
              style={{ ...inputStyle, opacity: frozen ? 0.5 : 1 }}
            />
          ) : editing && target && amountLocked ? (
            <div style={lockedStyle}>
              <span>{target.amount.toLocaleString("ru-RU")} R$</span>
              <span style={{ marginLeft: "auto", fontSize: 10.5 }}>🔒 {target.isDirectOrder ? "привязан к оплате" : "заказ выкуплен"}</span>
            </div>
          ) : null}
          {editing && target?.status === "COMPLETED" && (
            <div style={{ fontSize: 14, color: C.textTertiary, lineHeight: 1.35 }}>
              Заказ останется выкупленным — правится только запись. Выкупить на новый пасс: «···» → «🔁 Перевыкуп».
            </div>
          )}

          <span className="rb-label">Ник Roblox</span>
          {/* Ник + поиск его for-sale пассов. В правке он теперь тоже есть —
              раньше поиск жил только в создании, и при снятом пассе новую ссылку
              приходилось искать где-то ещё и приносить руками. */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", gap: 6 }}>
              <input
                ref={nickRef}
                aria-label="Ник Roblox" value={nick}
                onChange={e => { setNick(e.target.value); setGpFound([]); setGpSearchMsg(""); setDirectPasses([]); }}
                placeholder={isDirect ? "Ник Roblox — сначала найди геймпасс" : "Ник Roblox или ссылка на профиль"}
                autoCapitalize="off" autoCorrect="off" spellCheck={false}
                disabled={frozen}
                style={{ ...inputStyle, flex: 1, width: "auto", minWidth: 0, opacity: frozen ? 0.5 : 1 }}
              />
              <button
                className="twa-press-sm"
                onClick={searchPassesByNick}
                disabled={gpSearching || frozen || nick.trim().length < 2}
                title="Найти for-sale геймпассы этого ника"
                style={{
                  flexShrink: 0, padding: "0 14px", border: "none", borderRadius: 10,
                  background: nick.trim().length >= 2 && !frozen ? C.accent : C.elevated, color: "#fff",
                  fontSize: 15, fontWeight: 600, cursor: gpSearching ? "default" : "pointer",
                  opacity: gpSearching || frozen || nick.trim().length < 2 ? 0.5 : 1,
                  fontFamily: "inherit", transition: "all 0.2s",
                }}
              >
                {gpSearching ? "…" : "🔍"}
              </button>
            </div>
            {gpSearchMsg && <div style={{ fontSize: 14, color: C.textTertiary }}>{gpSearchMsg}</div>}
            {gpFound.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 170, overflowY: "auto" }}>
                {gpFound.map(gp => {
                  const direct = isDirect && !editing;
                  const priceOk = direct ? directPasses.includes(gp) : passFits(gp.price);
                  return (
                    <button key={gp.gamepassId} className="twa-press-sm" aria-pressed={direct ? priceOk : undefined}
                      onClick={() => {
                        haptic.impact("light");
                        // Прямой заказ бывает набором — список остаётся открытым.
                        if (direct) { pickDirect(priceOk ? directPasses.filter(one => one !== gp) : [...directPasses, gp]); return; }
                        setGpInput(`https://www.roblox.com/game-pass/${gp.gamepassId}`);
                        if (!editing) setAmount(String(netFromPrice(gp.price)));
                        setGpFound([]); setGpSearchMsg("");
                      }}
                      style={{
                        display: "flex", alignItems: "center", gap: 8, width: "100%",
                        padding: "9px 12px", borderRadius: 10, border: "none", cursor: "pointer",
                        background: "rgba(255,255,255,0.06)", textAlign: "left",
                      }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 14, fontWeight: 600, color: C.textPrimary, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{gp.name}</div>
                        {gp.existingOrder && (
                          <div style={{ fontSize: 14, color: C.orange }}>📦 уже в заказе {gp.existingOrder.wbCode}</div>
                        )}
                      </div>
                      <span style={{ flexShrink: 0, fontSize: 14, fontWeight: 600, color: priceOk ? C.green : C.textSecondary }}>
                        {priceOk && "✓ "}{gp.price.toLocaleString("ru-RU")} R$
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* ── 🎮 Геймпасс заказа: одно меню на всех поверхностях ──────────
              Список, имена и предусловия — из `@/lib/gamepass-tools`, того же
              модуля, что рисует это меню в карточке TWA и на сайте. «Ссылка» и
              «Пассы ника» здесь — это поля ниже, поэтому инструмент просто
              переводит на них курсор; разбивка живёт в карточке заказа, и
              строки для неё тут нет (её обработчик не передан). */}
          {editing && target && !frozen && (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <GamepassToolRows
                order={{
                  id: target.orderId,
                  wbCode: target.wbCode,
                  amount: target.amount,
                  status: target.status,
                  heldAt: target.heldAt,
                  isDirectOrder: target.isDirectOrder,
                  unpaidDirect: target.unpaidDirect,
                  robloxUsername: target.robloxUsername,
                }}
                active={tool}
                compact
                handlers={{ key: true, link: true, nick: true, ask: true }}
                onPick={id => {
                  if (id === "key") { setTool(prev => (prev === "key" ? null : "key")); return; }
                  if (id === "ask") { setTool(prev => (prev === "ask" ? null : "ask")); return; }
                  setTool(null);
                  if (id === "link") { gpRef.current?.focus(); gpRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }
                  if (id === "nick") {
                    nickRef.current?.focus();
                    nickRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
                    if (nick.trim().length >= 2) void searchPassesByNick();
                  }
                }}
              />
              {tool === "key" && (
                <KeyCreateForm
                  order={{
                    id: target.orderId,
                    wbCode: target.wbCode,
                    amount: target.amount,
                    status: target.status,
                    robloxUsername: target.robloxUsername,
                  }}
                  token={token}
                  onDone={() => { setTool(null); onDone(); }}
                  onClose={() => setTool(null)}
                />
              )}
              {tool === "ask" && (
                <AskBuyerForm key={target.orderId} order={{ id: target.orderId }} token={token} onClose={() => setTool(null)} />
              )}
            </div>
          )}

          <span className="rb-label">Ссылка или ID геймпасса</span>
          {/* Геймпасс */}
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <input
              ref={gpRef}
              aria-label="Ссылка или ID геймпасса" value={gpInput}
              onChange={e => { setGpInput(e.target.value); if (isDirect) setDirectPasses([]); }}
              readOnly={isDirect && !editing}
              disabled={frozen}
              placeholder={isDirect && !editing ? "Выбери геймпасс из результатов поиска" : "Геймпасс: ссылка или ID"}
              autoCapitalize="off" autoCorrect="off" spellCheck={false}
              style={{ ...inputStyle, opacity: frozen ? 0.5 : 1 }}
            />
            {gpState?.error && warn(`✖ ${gpState.error}`, C.red)}
            {passRefusal && warn(`✖ ${passRefusal}`, C.red)}
            {gpState && !gpState.error && (
              <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                {gpState.livePrice != null && (
                  <div style={{ fontSize: 14, color: gpState.priceMismatch ? C.orange : C.green }}>
                    {gpState.priceMismatch
                      ? `⚠️ Цена ГП ${gpState.livePrice} R$ ≠ расчётной ${gpState.expected} R$`
                      : `✓ Цена ГП ${gpState.livePrice} R$${gpState.expected ? ` (ожидается ${gpState.expected})` : ""}`}
                  </div>
                )}
                {gpState.priceSource === "mirror" && warn("⚠️ Цена из зеркала Roblox — может быть устаревшей")}
                {gpState.isForSale === false && warn("⚠️ Геймпасс сейчас не в продаже")}
                {gpState.sellerMatch === false && warn("⚠️ Пасс не найден среди for-sale пассов этого ника")}
              </div>
            )}
            {/* Место под строку проверки зарезервировано: иначе она появляется и
                исчезает на каждом нажатии клавиши и трясёт всю шторку. */}
            <div style={{ minHeight: 15, fontSize: 14, color: C.textTertiary }}>{checking ? "Проверяю…" : ""}</div>
            {isDirect && !editing && directPasses.length > 0 && !passRefusal && (
              <div style={{ fontSize: 14, color: C.green }}>
                ✓ Клиенту: <b>{amount} R$</b> · {directPasses.length > 1 ? "цены пассов" : "цена пасса"} {directPasses.map(gp => gp.price.toLocaleString("ru-RU")).join(" + ")} R$
              </div>
            )}
            {!isDirect && !editing && (gpState?.set?.length ?? 0) > 1 && (
              <div style={{ fontSize: 14, color: C.green }}>✓ Набор {gpState!.set!.join(" + ")} R$</div>
            )}
          </div>

          <span className="rb-label">Заметка команды</span>
          {/* Заметка есть и в правке: карточка заказа правится одним окном, а
              не «поля здесь, заметка в другом месте». Машинный аудит при этом
              сохраняется — сервер получает только человеческую часть. */}
          <input
            aria-label="Заметка команды" value={note}
            onChange={e => setNote(e.target.value)}
            disabled={frozen}
            placeholder={editing ? "Заметка: зачем правим, что не так" : "Заметка (опц.)"}
            style={{ ...inputStyle, opacity: frozen ? 0.5 : 1 }}
          />
          {editing && humanNoteOf(target?.adminNote) !== (target?.adminNote ?? "").trim() && (
            <div style={{ fontSize: 14, color: C.textTertiary, marginTop: -4 }}>
              Машинный аудит заметки сохранится
            </div>
          )}

          {/* Источник — поле карточки, а не отдельная операция. */}
          {editing && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span style={{ fontSize: 14, color: C.textTertiary }}>Источник заказа</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {SOURCE_OPTIONS.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className="twa-press-sm"
                    disabled={frozen}
                    onClick={() => { haptic.select(); setSource(id); }}
                    style={{
                      padding: "8px 12px", borderRadius: 10, fontSize: 14, fontWeight: 600, cursor: "pointer",
                      border: `1px solid ${source === id ? C.accent : "transparent"}`,
                      background: source === id ? `${C.accent}22` : C.elevated,
                      color: source === id ? C.accent : C.textSecondary,
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {source === "DIRECT" && !target?.isDirectOrder && (
                <span style={{ fontSize: 14, color: C.textTertiary }}>
                  Станет прямым: встанет первым в «К выкупу», оплата считается подтверждённой
                </span>
              )}
            </div>
          )}
          {!editing && !isDirect && client && (
            <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", userSelect: "none" }}>
              <input type="checkbox" checked={notify} onChange={e => setNotify(e.target.checked)} style={{ width: 18, height: 18, accentColor: C.accent }} />
              <span style={{ fontSize: 14, color: C.textSecondary }}>
                Уведомить клиента («код активирован → заказ в очереди»)
              </span>
            </label>
          )}

          {dup && (
            <div style={{ padding: "9px 12px", background: `${C.orange}18`, borderRadius: 10, fontSize: 14, color: C.orange, lineHeight: 1.4 }}>
              ⚠️ На этот геймпасс уже есть активный заказ <b style={{ fontFamily: MONO }}>{dup.wbCode}</b> ({dup.status}).
              Нажми «{editing ? "Сохранить всё равно" : "Создать всё равно"}», если это осознанный повтор.
            </div>
          )}
      </div>
    </BottomSheet>
  );
}
