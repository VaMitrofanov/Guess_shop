/** События, которые бот слушает: `message_reply` — пауза от живого менеджера и «+бот», `group_join` — гейт подписки. */
const EVENTS = ["message_new", "message_reply", "group_join"] as const;

interface LongPollGroups {
  getLongPollSettings(params: { group_id: number }): Promise<{ is_enabled?: unknown; events?: object }>;
  setLongPollSettings(params: Record<string, unknown> & { group_id: number }): Promise<unknown>;
}

/**
 * Включить нужные события Bots Long Poll. Всё уже включено — ничего не пишем:
 * 27.12.2026 ВК отказал в записи с «api_version 5.131», хотя настройки стояли верные.
 */
export async function ensureLongPoll(groups: LongPollGroups, groupId: number): Promise<string> {
  const now = await groups.getLongPollSettings({ group_id: groupId });
  const events = (now.events ?? {}) as Record<string, unknown>;
  const missing = EVENTS.filter((event) => !events[event]);
  if (now.is_enabled && !missing.length) return "события включены";
  await groups.setLongPollSettings({ group_id: groupId, enabled: true, ...Object.fromEntries(EVENTS.map((event) => [event, true])) });
  return `включили ${missing.join(", ") || "Long Poll"}`;
}
