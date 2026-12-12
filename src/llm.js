const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
export const DEFAULT_LLM_MODEL = "gemini-4-hydrogen";
const DEFAULT_TIMEOUT_MS = 25000;

export class LlmError extends Error {
  /**
   * @param {string} message Internal log-safe error message
   * @param {string} userMessage Short helpful message safe to send to Telegram
   */
  constructor(message, userMessage) {
    super(message);
    this.name = "LlmError";
    this.userMessage = userMessage;
  }
}

/**
 * Converts stored chat_history entries into Gemini API `contents` format.
 * Supports both `{ user, assistant }` turn pairs and `{ role, content }` items.
 *
 * @param {Array<Record<string, unknown>>} chatHistory
 * @param {string} userMessage
 * @returns {Array<{ role: "user" | "model", parts: Array<{ text: string }> }>}
 */
export function buildGeminiContents(chatHistory, userMessage) {
  const contents = [];

  if (Array.isArray(chatHistory)) {
    for (const item of chatHistory) {
      if (!item || typeof item !== "object") {
        continue;
      }

      if (typeof item.user === "string" || typeof item.assistant === "string") {
        if (typeof item.user === "string" && item.user.trim()) {
          contents.push({ role: "user", parts: [{ text: item.user }] });
        }
        if (typeof item.assistant === "string" && item.assistant.trim()) {
          contents.push({ role: "model", parts: [{ text: item.assistant }] });
        }
        continue;
      }

      if (typeof item.content === "string" && item.content.trim()) {
        const role = item.role === "assistant" || item.role === "model" ? "model" : "user";
        contents.push({ role, parts: [{ text: item.content }] });
      }
    }
  }

  contents.push({
    role: "user",
    parts: [{ text: String(userMessage ?? "").trim() }],
  });

  return contents;
}

function extractCandidateText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return "";
  }
  return parts
    .map((part) => (typeof part?.text === "string" ? part.text : ""))
    .join("")
    .trim();
}

/**
 * Calls the Gemini REST API generateContent endpoint via native fetch().
 *
 * @param {Record<string, any>} env
 * @param {{
 *   systemPrompt: string,
 *   chatHistory?: Array<Record<string, unknown>>,
 *   userMessage: string,
 *   timeoutMs?: number
 * }} params
 * @returns {Promise<string>}
 */
export async function generateReply(env, { systemPrompt, chatHistory = [], userMessage, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const apiKey = typeof env?.LLM_API_KEY === "string" ? env.LLM_API_KEY.trim() : "";
  if (!apiKey) {
    throw new LlmError(
      "Missing LLM_API_KEY environment secret.",
      "LLM API key is not configured. Set LLM_API_KEY in Worker secrets.",
    );
  }

  const configuredModel = typeof env?.LLM_MODEL === "string" ? env.LLM_MODEL.trim() : "";
  const model = configuredModel || DEFAULT_LLM_MODEL;
  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;

  const payload = {
    system_instruction: {
      parts: [{ text: systemPrompt }],
    },
    contents: buildGeminiContents(chatHistory, userMessage),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new LlmError(
        `Gemini request timed out after ${timeoutMs}ms (model=${model}).`,
        "Gemini timed out before replying. Try again in a moment.",
      );
    }
    throw new LlmError(
      `Gemini network failure: ${error instanceof Error ? error.message : String(error)}`,
      "Could not reach Gemini right now. Try again shortly.",
    );
  } finally {
    clearTimeout(timer);
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const apiMessage = data?.error?.message || `HTTP ${response.status}`;

    if (response.status === 429) {
      throw new LlmError(
        `Gemini rate limit (429): ${apiMessage}`,
        "Rate limit hit (429). Wait a few seconds and try again.",
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new LlmError(
        `Gemini auth/permission error (${response.status}): ${apiMessage}`,
        "Gemini rejected the API key or model access. Check LLM_API_KEY and LLM_MODEL.",
      );
    }

    if (response.status === 404) {
      throw new LlmError(
        `Gemini model not found (404, model=${model}): ${apiMessage}`,
        `Model "${model}" was not found. Check LLM_MODEL in your config.`,
      );
    }

    throw new LlmError(
      `Gemini HTTP ${response.status}: ${apiMessage}`,
      `Gemini returned an error (HTTP ${response.status}). Try again shortly.`,
    );
  }

  const replyText = extractCandidateText(data);
  if (!replyText) {
    const finishReason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || "empty";
    throw new LlmError(
      `Gemini returned empty text (reason=${finishReason}).`,
      "Gemini returned an empty response. Try rephrasing your message.",
    );
  }

  return replyText;
}
