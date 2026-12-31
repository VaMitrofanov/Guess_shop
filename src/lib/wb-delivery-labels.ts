import type { WbDeliveryStage, WbFunnelStep } from "../../bots/shared/wb-delivery-policy";

/** Operator-facing wording for the DBS console, shared by the TWA queue and the
 * desktop journal. Both surfaces render the same DTO, so they must not invent
 * their own vocabulary — an order called "Ждём код" in one place and "Запрошен
 * код" in the other reads as two different states to the person on shift. */

export const WB_STAGE_LABEL: Record<WbDeliveryStage, string> = {
  attention: "Нужна проверка",
  new: "Новый",
  chat_ready: "Чат открыт",
  waiting_code: "Ждём код",
  code_received: "Код получен",
  gate_ready: "Гейт готов",
  link_sent: "Ссылка отправлена",
  ready_receive: "Закрыть на WB",
  in_bot: "В нашем боте",
  stalled: "Покупатель пропал",
  complete: "Завершён",
  cancelled: "Отменён",
};

/** Stages that owe the operator an action right now. The urgent tab and its
 * badge both read this, so the count can never disagree with the list. */
export const WB_URGENT_STAGES: readonly WbDeliveryStage[] = [
  "attention",
  "code_received",
  "gate_ready",
  "ready_receive",
];

/** Stages that are over: nothing to do, safe to file away. */
export const WB_TERMINAL_STAGES: readonly WbDeliveryStage[] = ["complete", "cancelled"];

/** «В работе» grouped by who owes the next move. A flat list made an order
 * waiting on a game pass look identical to one waiting on our own code, which
 * is the whole reason the tab was hard to read. Every non-terminal stage must
 * belong to exactly one section — a stage missing here would vanish from the
 * queue entirely. */
export const WB_QUEUE_SECTIONS = [
  {
    id: "ours",
    title: "Наш ход",
    hint: "требуют действия прямо сейчас",
    stages: ["attention", "code_received", "gate_ready", "ready_receive"],
  },
  {
    id: "buyer",
    title: "Ждём покупателя",
    hint: "мяч на стороне WB-чата",
    stages: ["new", "chat_ready", "waiting_code"],
  },
  {
    id: "bot",
    title: "В нашем боте",
    hint: "код выдан, покупатель идёт по воронке",
    stages: ["link_sent", "in_bot"],
  },
  /* Отдельная секция, а не хвост предыдущей: «идёт по воронке» и «не открыл
     код вторые сутки» требуют разных действий, а выглядели одинаково. Не в
     «Нашем ходе» намеренно — 11 вечно-красных карточек убивают доверие к
     срочной вкладке быстрее, чем помогают (тот же урок, что с `800code`). */
  {
    id: "stalled",
    title: "Пропали",
    hint: "код выдан, покупатель молчит — нужен живой человек",
    stages: ["stalled"],
  },
] as const satisfies readonly { id: string; title: string; hint: string; stages: readonly WbDeliveryStage[] }[];

/** Where the buyer stands inside our own funnel after the gate goes out. This
 * is the detail «В нашем боте» was hiding. */
export const WB_FUNNEL_LABEL: Record<WbFunnelStep, string> = {
  not_activated: "Код не активирован",
  instruction: "Читает инструкцию",
  nick_given: "Ник получен",
  ready_buyout: "Геймпасс есть · к выкупу",
  buying: "Выкупается",
  done: "Выкуплен",
  rejected: "Отклонён",
  failed: "Ошибка выкупа",
  awaiting_payment: "Ждёт оплату",
};

/** One-line answer to "what do I do with this?" for the funnel steps that need
 * a human. Steps that resolve themselves are deliberately absent. */
export const WB_FUNNEL_HINT: Partial<Record<WbFunnelStep, string>> = {
  not_activated: "Покупатель ещё не открыл ссылку из чата WB",
  instruction: "Ждём ник Roblox от покупателя",
  nick_given: "Ждём подтверждение геймпасса",
  ready_buyout: "Ждёт в очереди выкупа",
  failed: "Разберите заказ во вкладке «Заказы»",
};

const WB_GATE_STATE_LABEL: Record<string, string> = {
  NOT_ISSUED: "Не выпущен",
  ISSUED: "Выпущен",
  SENDING: "Отправляется",
  SENT: "Отправлен покупателю",
  SEND_UNKNOWN: "Исход отправки неизвестен",
  REVOKED: "Аннулирован",
  SERVED_EXTERNALLY: "Выдан вне системы",
};


/** WB's own vocabulary for the marketplace side of the order. */
const WB_SUPPLIER_STATUS_LABEL: Record<string, string> = {
  new: "Новый",
  confirm: "На сборке",
  deliver: "В доставке",
  receive: "Получен",
  sold: "Продан",
  cancel: "Отменён",
  canceled: "Отменён",
  cancel_client: "Отменён покупателем",
  canceled_by_client: "Отменён покупателем",
  declined_by_client: "Отказ при получении",
  // WB's own wording for "the courier could not reach the buyer".
  cancel_missed_call: "Отменён: не дозвонились",
  canceled_by_missed_call: "Отменён: не дозвонились",
  defect: "Брак",
  reject: "Отклонён",
  complete: "Завершён",
  completed: "Завершён",
  waiting: "Ожидает",
  sorted: "Отсортирован",
  ready_for_pickup: "Готов к выдаче",
};

const AUDIT_LABEL: Record<string, string> = {
  ORDER_SYNCED: "Заказ синхронизирован",
  DELIVERY_CODE_REQUESTED: "Запрошен код получения",
  DELIVERY_CODE_CAPTURED: "Код получения принят",
  DELIVERY_CODE_RECHECK_ASKED: "WB тянет — попросили перепроверить код, повторы идут",
  DELIVERY_CODE_REJECTED: "WB отклонил код — просим у покупателя новый",
  DELIVERY_CODE_EXPIRED: "Код получения истёк",
  GATE_CODE_ISSUED: "Выпущен код гейта",
  GATE_SEND_STARTED: "Началась отправка гейта",
  GATE_LINK_SENT: "Гейт отправлен покупателю",
  GATE_MANUALLY_MARKED_SENT: "Гейт отмечен отправленным вручную",
  GATE_SERVED_EXTERNALLY: "Отмечен как выданный вне системы",
  AUTO_GATE_ISSUED_AND_SENT: "Авто-гейт выпущен и отправлен",
  AUTO_GATE_SEND_FAILED: "Авто-гейт не отправлен",
  GATE_NOT_ISSUED: "Доставка закрыта, а код не выдан",
  WB_CONFIRM_SUCCEEDED: "Сборка подтверждена",
  WB_DELIVER_SUCCEEDED: "Передан в доставку",
  WB_RECEIVE_SUCCEEDED: "Доставка закрыта на WB",
  WB_STATUS_MUTATION_FAILED: "WB отклонил смену статуса",
  CHAT_MESSAGE_SENT: "Сообщение отправлено",
  CHAT_SEND_FAILED: "WB отклонил отправку",
  CHAT_MIRROR_FAILED: "Сообщение не отражено в истории",
  BUYER_NAME_RESOLVED: "Имя покупателя получено",
  WB_ORDER_CANCELLED: "WB отменил заказ",
  INTERNAL_ORDER_CREATED: "Заказ на выкуп создан вручную",
  GATE_REVOKED: "Код гейта аннулирован",
  GATE_REMINDER_SENT: "Напоминание покупателю",
  BUYER_CLAIM_SEEN: "Покупатель открыл заявку на возврат",
  BUYER_CLAIM_RESOLVED: "Заявка на возврат решена",
  CLAIM_KEPT_BY_ADMIN: "Заявку на возврат оставили открытой",
  CLAIM_REJECTED_BY_ADMIN: "Возврат отклонили",
  CLAIM_APPROVED_BY_ADMIN: "Возврат одобрили",
  BUYER_SIGNED_IN: "Покупатель вошёл на сайт",
  BUYER_LINKED: "Покупатель привязан к заказу",
  WB_TO_BOT: "Бот позвал покупателя к себе",
  CHAT_PASS_RETRY: "Воркер разбирает пасс из чата, заказа по которому нет",
  CHAT_PASS_DECIDED: "Пасс из чата разобран",
  AI_CHAT_REPLIED: "ИИ ответил в чате WB",
  AI_CHAT_TO_BOT: "ИИ ответил в боте покупателя",
  AI_CHAT_ESCALATED: "ИИ передал вопрос человеку",
  AI_CHAT_IGNORED: "ИИ решил не отвечать",
  AI_CHAT_FAILED: "ИИ не смог ответить",
  AI_CHAT_SEND_FAILED: "Ответ ИИ не дошёл до чата",
  AI_CHAT_DRY: "ИИ подготовил ответ, но не отправлял",
  AI_CHAT_MANUAL_ON: "ИИ в чате выключен — отвечает человек",
  AI_CHAT_MANUAL_OFF: "ИИ в чате снова отвечает",
  ROBUX_ETA_ANSWERED: "Бот ответил, когда придут робуксы",
  COURIER_QUESTION_ANSWERED: "Бот ответил про курьера",
  PENDING_CHECKIN: "Бот написал, что робуксы в Pending",
  CHAT_API_KEY: "Покупатель прислал ключ",
  CHAT_EVENT_SKIPPED: "Сообщение из чата не разобрали",
  TG_REPLY_SENT: "Ответили в чат WB из Telegram",
  MANUAL_CHAT_ALERTED: "Позвали человека в чат",
  DELIVERY_CODE_ACKED: "Бот ответил, что код получен",
  DELIVERY_CODE_FROM_SIBLING: "Код получения взят из соседнего чата",
  SIBLING_CODE_REJECTED: "Код из соседнего чата не подошёл",
  AUTO_RECEIVE_HELD: "Доставку закрывает человек",
  WB_AUTO_SHIP_FAILED: "WB не принял сборку или доставку",
  GATE_RESENT: "Гейт отправлен повторно",
  GATE_UNDELIVERED: "Гейт не дошёл до покупателя",
  CANCEL_REQUESTED: "Запрошена отмена",
  CANCEL_RESUMED: "Отмена снята, продолжаем",
  CANCEL_CODE_HELD: "Код для отмены получен",
};

/** Never show a raw enum to the operator; an unmapped type degrades to readable
 * words instead of SCREAMING_SNAKE_CASE. */
export function wbAuditLabel(type: string): string {
  return AUDIT_LABEL[type] ?? type.toLowerCase().replaceAll("_", " ");
}

export function wbGateStateLabel(state: string): string {
  return WB_GATE_STATE_LABEL[state] ?? state;
}

export function wbSupplierStatusLabel(status: string): string {
  return WB_SUPPLIER_STATUS_LABEL[status?.toLowerCase()] ?? status ?? "—";
}
