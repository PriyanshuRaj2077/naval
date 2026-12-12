export const KV_KEYS = Object.freeze({
  GOAL_5: "goal_5",
  GOAL_10: "goal_10",
  ME_CONTEXT: "me_context",
  LOGS: "logs",
  LEARNED_RULES: "learned_rules",
  CHAT_HISTORY: "chat_history",
});

const MAX_LOGS = 100;
const MAX_LEARNED_RULES = 100;
const MAX_CHAT_HISTORY = 10;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Formats a Date as an IST timestamp string (e.g. "2026-12-12 16:55 IST").
 *
 * @param {Date} [date]
 * @returns {string}
 */
export function formatIstTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute} IST`;
}

function assertKv(kv) {
  if (!kv) {
    throw new Error("KV binding MENTOR_KV is not configured.");
  }
  return kv;
}

async function readJson(kv, key, fallback) {
  const store = assertKv(kv);
  const raw = await store.get(key);
  if (raw == null) {
    return fallback;
  }

  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJson(kv, key, value) {
  const store = assertKv(kv);
  await store.put(key, JSON.stringify(value));
}

async function getTimestampedText(kv, key) {
  const value = await readJson(kv, key, null);
  if (!value || typeof value.text !== "string") {
    return null;
  }
  return value;
}

async function setTimestampedText(kv, key, text) {
  const record = {
    text,
    updatedAt: formatIstTimestamp(),
  };
  await writeJson(kv, key, record);
  return record;
}

async function appendCappedEntry(kv, key, text, maxEntries) {
  const existing = await readJson(kv, key, []);
  const list = Array.isArray(existing) ? existing : [];
  const now = new Date();
  const entry = {
    text,
    timestamp: formatIstTimestamp(now),
    createdAt: now.getTime(),
  };
  const updated = [...list, entry].slice(-maxEntries);
  await writeJson(kv, key, updated);
  return { entry, total: updated.length };
}

function parseEntryTimeMs(entry) {
  if (typeof entry?.createdAt === "number" && Number.isFinite(entry.createdAt)) {
    return entry.createdAt;
  }

  if (typeof entry?.timestamp !== "string") {
    return null;
  }

  const match = entry.timestamp.trim().match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})\s+IST$/);
  if (!match) {
    return null;
  }

  const [, year, month, day, hour, minute] = match;
  const parsed = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:00+05:30`);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Filters log entries to those recorded within the past `days` days relative to `referenceMs`.
 *
 * @param {Array<{ text?: string, timestamp?: string, createdAt?: number }>} logs
 * @param {number} [days]
 * @param {number} [referenceMs]
 * @returns {Array<{ text?: string, timestamp?: string, createdAt?: number }>}
 */
export function filterLogsLastDays(logs, days = 7, referenceMs = Date.now()) {
  if (!Array.isArray(logs) || logs.length === 0) {
    return [];
  }

  const cutoffMs = referenceMs - days * MS_PER_DAY;
  return logs.filter((entry) => {
    const entryMs = parseEntryTimeMs(entry);
    return entryMs !== null && entryMs >= cutoffMs && entryMs <= referenceMs + 60_000;
  });
}

export async function getGoal5(kv) {
  return getTimestampedText(kv, KV_KEYS.GOAL_5);
}

export async function setGoal5(kv, text) {
  return setTimestampedText(kv, KV_KEYS.GOAL_5, text);
}

export async function getGoal10(kv) {
  return getTimestampedText(kv, KV_KEYS.GOAL_10);
}

export async function setGoal10(kv, text) {
  return setTimestampedText(kv, KV_KEYS.GOAL_10, text);
}

export async function getMeContext(kv) {
  return getTimestampedText(kv, KV_KEYS.ME_CONTEXT);
}

export async function setMeContext(kv, text) {
  return setTimestampedText(kv, KV_KEYS.ME_CONTEXT, text);
}

export async function getLogs(kv) {
  const logs = await readJson(kv, KV_KEYS.LOGS, []);
  return Array.isArray(logs) ? logs : [];
}

export async function appendLog(kv, note) {
  return appendCappedEntry(kv, KV_KEYS.LOGS, note, MAX_LOGS);
}

export async function getLearnedRules(kv) {
  const rules = await readJson(kv, KV_KEYS.LEARNED_RULES, []);
  return Array.isArray(rules) ? rules : [];
}

export async function appendLearnedRule(kv, principle) {
  return appendCappedEntry(kv, KV_KEYS.LEARNED_RULES, principle, MAX_LEARNED_RULES);
}

/**
 * Deletes a rule by its 1-based index. Returns the removed entry or null if out of range.
 *
 * @param {KVNamespace} kv
 * @param {number} oneBasedIndex
 * @returns {Promise<{ removed: { text: string, timestamp: string }, remaining: number } | null>}
 */
export async function deleteLearnedRule(kv, oneBasedIndex) {
  const rules = await getLearnedRules(kv);
  const index = oneBasedIndex - 1;
  if (!Number.isInteger(index) || index < 0 || index >= rules.length) {
    return null;
  }

  const [removed] = rules.splice(index, 1);
  await writeJson(kv, KV_KEYS.LEARNED_RULES, rules);
  return { removed, remaining: rules.length };
}

export async function getChatHistory(kv) {
  const history = await readJson(kv, KV_KEYS.CHAT_HISTORY, []);
  return Array.isArray(history) ? history : [];
}

export async function appendChatHistory(kv, turn, existingHistory = null) {
  const history = Array.isArray(existingHistory) ? existingHistory : await getChatHistory(kv);
  const updated = [...history, turn].slice(-MAX_CHAT_HISTORY);
  await writeJson(kv, KV_KEYS.CHAT_HISTORY, updated);
  return updated;
}

export async function clearChatHistory(kv) {
  const store = assertKv(kv);
  await store.delete(KV_KEYS.CHAT_HISTORY);
}

export async function isUpdateSeen(kv, updateId) {
  const store = assertKv(kv);
  const existing = await store.get(`seen_${updateId}`);
  return existing !== null;
}

export async function markUpdateSeen(kv, updateId) {
  const store = assertKv(kv);
  await store.put(`seen_${updateId}`, "1", { expirationTtl: 300 });
}
