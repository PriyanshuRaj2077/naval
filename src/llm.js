const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
export const DEFAULT_LLM_MODELS = Object.freeze([
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
]);
export const DEFAULT_LLM_MODEL = DEFAULT_LLM_MODELS[0];
const DEFAULT_TIMEOUT_MS = 12000;
const FALLBACK_STATUSES = new Set([404, 429, 500, 502, 503, 504]);

let lastModelUsed = null;

export function getLastModelUsed() {
  return lastModelUsed;
}

export function resetLastModelUsedForTest() {
  lastModelUsed = null;
}

/**
 * Resolves the ordered, deduplicated Gemini fallback model chain from env.LLM_MODELS
 * and optional env.LLM_MODEL (prepended if not already first for backward compatibility).
 *
 * @param {Record<string, any>} [env]
 * @returns {string[]}
 */
export function resolveModelChain(env) {
  const configuredList =
    typeof env?.LLM_MODELS === "string"
      ? env.LLM_MODELS.split(",")
          .map((model) => model.trim())
          .filter(Boolean)
      : [];

  const singleModel = typeof env?.LLM_MODEL === "string" ? env.LLM_MODEL.trim() : "";
  const baseList = configuredList.length > 0 ? configuredList : [...DEFAULT_LLM_MODELS];
  const combined =
    singleModel && baseList[0] !== singleModel ? [singleModel, ...baseList] : baseList;

  const deduped = [];
  const seen = new Set();
  for (const model of combined) {
    if (!seen.has(model)) {
      seen.add(model);
      deduped.push(model);
    }
  }

  return deduped;
}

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

async function requestModel(apiKey, model, payload, timeoutMs) {
  const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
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
      return { ok: false, retryable: true, reason: `timeout (${timeoutMs}ms)` };
    }
    return {
      ok: false,
      retryable: true,
      reason: `network error (${error instanceof Error ? error.message : String(error)})`,
    };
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

    if (response.status === 401 || response.status === 403) {
      throw new LlmError(
        `Gemini auth/permission error (${response.status}): ${apiMessage}`,
        "Gemini rejected the API key or model access. Check LLM_API_KEY.",
      );
    }

    if (response.status === 400) {
      throw new LlmError(
        `Gemini bad request (400, model=${model}): ${apiMessage}`,
        "Gemini rejected the request (HTTP 400). Try shortening or rephrasing your message.",
      );
    }

    if (FALLBACK_STATUSES.has(response.status)) {
      return { ok: false, retryable: true, reason: String(response.status) };
    }

    throw new LlmError(
      `Gemini HTTP ${response.status} (model=${model}): ${apiMessage}`,
      `Gemini returned an error (HTTP ${response.status}). Try again shortly.`,
    );
  }

  const replyText = extractCandidateText(data);
  if (!replyText) {
    const emptyReason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || "empty response";
    return { ok: false, retryable: true, reason: emptyReason };
  }

  return { ok: true, text: replyText };
}

/**
 * Calls the Gemini REST API generateContent endpoint via native fetch(),
 * automatically failing over across the configured model chain on transient
 * errors (429, 500-504, 404, timeouts, network errors, or empty responses).
 *
 * @param {Record<string, any>} env
 * @param {{
 *   systemPrompt: string,
 *   chatHistory?: Array<Record<string, unknown>>,
 *   userMessage: string,
 *   timeoutMs?: number
 * }} params
 * @returns {Promise<{ text: string, modelUsed: string }>}
 */
export async function generateReply(
  env,
  { systemPrompt, chatHistory = [], userMessage, timeoutMs = DEFAULT_TIMEOUT_MS },
) {
  const apiKey = typeof env?.LLM_API_KEY === "string" ? env.LLM_API_KEY.trim() : "";
  if (!apiKey) {
    throw new LlmError(
      "Missing LLM_API_KEY environment secret.",
      "LLM API key is not configured. Set LLM_API_KEY in Worker secrets.",
    );
  }

  const models = resolveModelChain(env);
  const payload = {
    system_instruction: {
      parts: [{ text: systemPrompt }],
    },
    contents: buildGeminiContents(chatHistory, userMessage),
  };

  let lastReason = "unknown error";

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const nextModel = models[i + 1] ?? null;

    const result = await requestModel(apiKey, model, payload, timeoutMs);
    if (result.ok) {
      lastModelUsed = model;
      return { text: result.text, modelUsed: model };
    }

    lastReason = `${model}: ${result.reason}`;
    if (nextModel) {
      console.warn(`[LLM] ${model} failed (${result.reason}), trying ${nextModel}...`);
    } else {
      console.error(`[LLM] ${model} failed (${result.reason}); no fallback models left.`);
    }
  }

  throw new LlmError(
    `All ${models.length} Gemini models failed (${lastReason}).`,
    `All ${models.length} models are temporarily unavailable or rate-limited (last: ${lastReason}). Please try again in a moment.`,
  );
}
