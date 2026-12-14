const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
export const DEFAULT_LLM_MODELS = Object.freeze([
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemma-4-31b-it",
]);
export const DEFAULT_LLM_MODEL = DEFAULT_LLM_MODELS[0];
const DEFAULT_TIMEOUT_MS = 8000;
const FALLBACK_STATUSES = new Set([404, 429, 500, 502, 503, 504]);

let lastModelUsed = null;

export function getLastModelUsed() {
  return lastModelUsed;
}

export function resetLastModelUsedForTest() {
  lastModelUsed = null;
}

/**
 * Resolves the ordered, deduplicated Gemini/Gemma fallback model chain from env.LLM_MODELS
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

function buildPayloadForModel(model, systemPrompt, chatHistory, userMessage) {
  const contents = buildGeminiContents(chatHistory, userMessage);

  // Gemma models on v1beta reject `system_instruction` with HTTP 400; inline it into the first user turn.
  if (model.toLowerCase().startsWith("gemma") && systemPrompt) {
    const inlinedContents = contents.map((turn, idx) => {
      if (idx === 0 && turn.role === "user") {
        const originalText = turn.parts.map((part) => part.text).join("\n");
        return {
          role: "user",
          parts: [{ text: `System Instructions:\n${systemPrompt}\n\n---\n\n${originalText}` }],
        };
      }
      return turn;
    });

    return { contents: inlinedContents };
  }

  return {
    system_instruction: {
      parts: [{ text: systemPrompt }],
    },
    contents,
  };
}

function stripThoughtTags(text) {
  return text.replace(/<thought>[\s\S]*?<\/thought>/gi, "").trim();
}

function extractCandidateText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) {
    return "";
  }
  const combined = parts
    .filter((part) => !part?.thought && typeof part?.text === "string")
    .map((part) => part.text)
    .join("");
  return stripThoughtTags(combined);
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
      return { ok: false, reason: `timeout (${timeoutMs}ms)` };
    }
    return {
      ok: false,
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
        `Error: Gemini rejected the API key or access (${response.status}). Check LLM_API_KEY.`,
      );
    }

    if (response.status === 400) {
      throw new LlmError(
        `Gemini bad request (400, model=${model}): ${apiMessage}`,
        `Error: Gemini rejected the request (400 on ${model}).`,
      );
    }

    if (FALLBACK_STATUSES.has(response.status)) {
      return { ok: false, reason: String(response.status) };
    }

    throw new LlmError(
      `Gemini HTTP ${response.status} (model=${model}): ${apiMessage}`,
      `Error: Gemini returned HTTP ${response.status} on ${model}.`,
    );
  }

  const replyText = extractCandidateText(data);
  if (!replyText) {
    const emptyReason = data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || "empty response";
    return { ok: false, reason: emptyReason };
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
      "Error: LLM_API_KEY is not configured in Worker secrets.",
    );
  }

  const models = resolveModelChain(env);
  const attempts = [];

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const nextModel = models[i + 1] ?? null;
    const payload = buildPayloadForModel(model, systemPrompt, chatHistory, userMessage);

    const result = await requestModel(apiKey, model, payload, timeoutMs);
    if (result.ok) {
      lastModelUsed = model;
      return { text: result.text, modelUsed: model };
    }

    attempts.push(`${model}: ${result.reason}`);
    if (nextModel) {
      console.warn(`[LLM] ${model} failed (${result.reason}), trying ${nextModel}...`);
    } else {
      console.error(`[LLM] ${model} failed (${result.reason}); no fallback models left.`);
    }
  }

  const summary = attempts.join("; ");
  throw new LlmError(
    `All ${models.length} models failed (${summary}).`,
    `Error: All ${models.length} models failed (${summary}).`,
  );
}
