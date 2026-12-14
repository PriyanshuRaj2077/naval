const TELEGRAM_API_BASE = "https://api.telegram.org";
const DEFAULT_MAX_CHUNK_LENGTH = 4000;

/**
 * Escapes special characters for Telegram HTML parse mode.
 *
 * @param {string} text
 * @returns {string}
 */
export function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Splits plain text into chunks where both the raw chunk and its HTML-escaped
 * form stay within maxLength characters, preserving word/line boundaries when possible.
 *
 * @param {string} text
 * @param {number} [maxLength]
 * @returns {string[]}
 */
export function chunkText(text, maxLength = DEFAULT_MAX_CHUNK_LENGTH) {
  const input = String(text ?? "");
  if (!input) {
    return [];
  }

  const chunks = [];
  let remaining = input;

  while (remaining.length > 0) {
    if (remaining.length <= maxLength && escapeHtml(remaining).length <= maxLength) {
      chunks.push(remaining);
      break;
    }

    const splitIndex = findSplitIndex(remaining, maxLength);
    chunks.push(remaining.slice(0, splitIndex));
    remaining = remaining.slice(splitIndex).replace(/^[ \t]+/, "");
    if (remaining.startsWith("\n")) {
      remaining = remaining.slice(1);
    }
  }

  return chunks;
}

/**
 * Finds the best split offset <= maxLength (in UTF-16 code units) whose
 * HTML-escaped prefix also fits within maxLength, avoiding splitting surrogate pairs.
 *
 * @param {string} text
 * @param {number} maxLength
 * @returns {number}
 */
function findSplitIndex(text, maxLength) {
  // Binary search the largest prefix index whose raw and escaped lengths fit.
  let low = 1;
  let high = Math.min(text.length, maxLength);
  let bestFit = 1;

  while (low <= high) {
    const mid = (low + high) >> 1;
    const candidate = text.slice(0, mid);
    if (escapeHtml(candidate).length <= maxLength) {
      bestFit = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  // Avoid splitting a UTF-16 surrogate pair.
  if (bestFit > 1 && isHighSurrogate(text.charCodeAt(bestFit - 1))) {
    bestFit -= 1;
  }

  // Prefer natural break points within the fitting window.
  const window = text.slice(0, bestFit);
  const minNaturalBreak = Math.floor(bestFit * 0.5);

  for (const separator of ["\n\n", "\n", " "]) {
    const idx = window.lastIndexOf(separator);
    if (idx >= minNaturalBreak) {
      return idx;
    }
  }

  return bestFit;
}

function isHighSurrogate(codeUnit) {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

/**
 * Calls a Telegram Bot API method with a JSON body.
 *
 * @param {string} botToken
 * @param {string} method
 * @param {Record<string, unknown>} payload
 * @returns {Promise<unknown>}
 */
async function callTelegramApi(botToken, method, payload) {
  if (!botToken) {
    throw new Error("Missing Telegram bot token.");
  }

  const response = await fetch(`${TELEGRAM_API_BASE}/bot${botToken}/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const rawBody = await response.text();
  let data = null;
  try {
    data = JSON.parse(rawBody);
  } catch {
    data = null;
  }

  if (!response.ok || !data?.ok) {
    console.error(`[Telegram] ${method} failed (HTTP ${response.status}): ${rawBody}`);
    const description = data?.description ?? (rawBody || `HTTP ${response.status}`);
    const err = new Error(`Telegram API ${method} failed: ${description}`);
    err.status = response.status;
    err.description = description;
    throw err;
  }

  return data.result;
}

/**
 * Sends a text message to a Telegram chat using HTML parse mode and automatic
 * 4000-character chunking, falling back to plain text if Telegram rejects parse_mode.
 *
 * @param {string} botToken
 * @param {string | number} chatId
 * @param {string} text
 * @param {{ escape?: boolean, disableWebPagePreview?: boolean, replyToMessageId?: number }} [options]
 * @returns {Promise<unknown[]>}
 */
export async function sendMessage(botToken, chatId, text, options = {}) {
  const {
    escape = true,
    disableWebPagePreview = true,
    replyToMessageId,
  } = options;

  const normalized = typeof text === "string" ? text.trim() : String(text ?? "").trim();
  if (!normalized) {
    throw new Error("Cannot send an empty message to Telegram.");
  }

  const chunks = escape ? chunkText(normalized, DEFAULT_MAX_CHUNK_LENGTH) : [normalized];
  const results = [];

  for (let i = 0; i < chunks.length; i++) {
    const rawChunk = chunks[i];
    const bodyText = escape ? escapeHtml(rawChunk) : rawChunk;
    if (!bodyText) {
      continue;
    }

    const payload = {
      chat_id: chatId,
      text: bodyText,
      parse_mode: "HTML",
      disable_web_page_preview: disableWebPagePreview,
    };

    if (i === 0 && replyToMessageId != null) {
      payload.reply_to_message_id = replyToMessageId;
    }

    try {
      results.push(await callTelegramApi(botToken, "sendMessage", payload));
    } catch (error) {
      if (error?.status === 400) {
        console.warn("[Telegram] sendMessage rejected parse_mode (400), retrying as plain text...");
        const plainPayload = {
          chat_id: chatId,
          text: rawChunk,
          disable_web_page_preview: disableWebPagePreview,
        };
        if (i === 0 && replyToMessageId != null) {
          plainPayload.reply_to_message_id = replyToMessageId;
        }
        results.push(await callTelegramApi(botToken, "sendMessage", plainPayload));
      } else {
        throw error;
      }
    }
  }

  return results;
}

/**
 * Sends a chat action (defaults to "typing") to a Telegram chat.
 *
 * @param {string} botToken
 * @param {string | number} chatId
 * @param {string} [action]
 * @returns {Promise<unknown>}
 */
export async function sendChatAction(botToken, chatId, action = "typing") {
  return callTelegramApi(botToken, "sendChatAction", {
    chat_id: chatId,
    action,
  });
}
