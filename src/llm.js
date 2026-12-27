const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
export const DEFAULT_LLM_MODELS = Object.freeze([
  "groq:openai/gpt-oss-120b",
  "groq:openai/gpt-oss-20b",
  "cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  "cf:@cf/meta/llama-3.1-8b-instruct",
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
 * Parses a "provider:model" entry. Entries without a provider prefix default to "groq"
 * (or "cf" if they start with "@cf/").
 *
 * @param {string} raw
 * @returns {{ provider: "groq" | "cf", model: string, id: string } | null}
 */
export function parseModelSpec(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) {
    return null;
  }

  const colonIdx = value.indexOf(":");
  if (colonIdx > 0) {
    const prefix = value.slice(0, colonIdx).trim().toLowerCase();
    const model = value.slice(colonIdx + 1).trim();
    if (!model) {
      return null;
    }
    if (prefix === "groq") {
      return { provider: "groq", model, id: `groq:${model}` };
    }
    if (prefix === "cf" || prefix === "workers-ai" || prefix === "cloudflare") {
      return { provider: "cf", model, id: `cf:${model}` };
    }
    return null;
  }

  if (value.startsWith("@cf/")) {
    return { provider: "cf", model: value, id: `cf:${value}` };
  }

  return { provider: "groq", model: value, id: `groq:${value}` };
}

/**
 * Resolves the ordered, deduplicated fallback model chain from env.LLM_MODELS
 * (comma-separated "provider:model" entries) with privacy-first defaults.
 *
 * @param {Record<string, any>} [env]
 * @returns {Array<{ provider: "groq" | "cf", model: string, id: string }>}
 */
export function resolveModelChain(env) {
  const configured =
    typeof env?.LLM_MODELS === "string"
      ? env.LLM_MODELS.split(",")
          .map((entry) => parseModelSpec(entry))
          .filter(Boolean)
      : [];

  const baseList =
    configured.length > 0
      ? configured
      : DEFAULT_LLM_MODELS.map((entry) => parseModelSpec(entry)).filter(Boolean);

  const deduped = [];
  const seen = new Set();
  for (const spec of baseList) {
    if (!seen.has(spec.id)) {
      seen.add(spec.id);
      deduped.push(spec);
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
 * Converts system prompt, stored chat_history, and the current user message
 * into OpenAI-compatible `{ role, content }` messages shared by Groq and Workers AI.
 *
 * @param {string} systemPrompt
 * @param {Array<Record<string, unknown>>} chatHistory
 * @param {string} userMessage
 * @returns {Array<{ role: "system" | "user" | "assistant", content: string }>}
 */
export function buildMessages(systemPrompt, chatHistory, userMessage) {
  const messages = [];

  if (typeof systemPrompt === "string" && systemPrompt.trim()) {
    messages.push({ role: "system", content: systemPrompt });
  }

  if (Array.isArray(chatHistory)) {
    for (const item of chatHistory) {
      if (!item || typeof item !== "object") {
        continue;
      }

      if (typeof item.user === "string" || typeof item.assistant === "string") {
        if (typeof item.user === "string" && item.user.trim()) {
          messages.push({ role: "user", content: item.user });
        }
        if (typeof item.assistant === "string" && item.assistant.trim()) {
          messages.push({ role: "assistant", content: item.assistant });
        }
        continue;
      }

      if (typeof item.content === "string" && item.content.trim()) {
        const role = item.role === "assistant" || item.role === "model" ? "assistant" : "user";
        messages.push({ role, content: item.content });
      }
    }
  }

  messages.push({
    role: "user",
    content: String(userMessage ?? "").trim(),
  });

  return messages;
}

function cleanPlainText(text) {
  return String(text ?? "")
    .replace(/<thought>[\s\S]*?<\/thought>/gi, "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*[-*_]{3,}[ \t]*$/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractGroqText(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return cleanPlainText(content);
  }
  if (Array.isArray(content)) {
    return cleanPlainText(
      content
        .map((part) => (typeof part?.text === "string" ? part.text : ""))
        .join(""),
    );
  }
  return "";
}

function extractWorkersAiText(result) {
  if (typeof result === "string") {
    return cleanPlainText(result);
  }
  if (typeof result?.response === "string") {
    return cleanPlainText(result.response);
  }
  const choiceText = result?.choices?.[0]?.message?.content;
  if (typeof choiceText === "string") {
    return cleanPlainText(choiceText);
  }
  return "";
}

async function requestGroq(apiKey, model, messages, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const payload = {
    model,
    messages,
  };

  if (model.toLowerCase().includes("gpt-oss")) {
    payload.reasoning_effort = "medium";
    payload.include_reasoning = false;
  }

  let response;
  try {
    response = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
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
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        skipProvider: true,
        reason: `auth error (${response.status})`,
      };
    }

    if (FALLBACK_STATUSES.has(response.status) || response.status === 400) {
      const apiMessage = data?.error?.message ? `: ${data.error.message}` : "";
      return { ok: false, reason: `${response.status}${apiMessage}`.slice(0, 120) };
    }

    return { ok: false, reason: String(response.status) };
  }

  const replyText = extractGroqText(data);
  if (!replyText) {
    const finishReason = data?.choices?.[0]?.finish_reason || "empty response";
    return { ok: false, reason: finishReason };
  }

  return { ok: true, text: replyText };
}

async function requestWorkersAi(aiBinding, model, messages, timeoutMs) {
  let timer;
  try {
    const result = await Promise.race([
      aiBinding.run(model, { messages }),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`timeout (${timeoutMs}ms)`);
          err.name = "AbortError";
          reject(err);
        }, timeoutMs);
      }),
    ]);

    const replyText = extractWorkersAiText(result);
    if (!replyText) {
      return { ok: false, reason: "empty response" };
    }
    return { ok: true, text: replyText };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { ok: false, reason: `timeout (${timeoutMs}ms)` };
    }
    return {
      ok: false,
      reason: error instanceof Error ? error.message.slice(0, 120) : String(error),
    };
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Generates a reply across privacy-first, zero-training providers (GroqCloud and
 * Cloudflare Workers AI), failing over immediately on errors, rate limits,
 * missing credentials, timeouts, or empty responses.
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
  const models = resolveModelChain(env);
  const messages = buildMessages(systemPrompt, chatHistory, userMessage);
  const groqApiKey = typeof env?.GROQ_API_KEY === "string" ? env.GROQ_API_KEY.trim() : "";
  const aiBinding = env?.AI && typeof env.AI.run === "function" ? env.AI : null;

  const attempts = [];
  const disabledProviders = new Set();

  for (let i = 0; i < models.length; i++) {
    const { provider, model, id } = models[i];
    const nextSpec = models[i + 1] ?? null;

    if (disabledProviders.has(provider)) {
      continue;
    }

    let result;
    if (provider === "groq") {
      if (!groqApiKey) {
        disabledProviders.add("groq");
        attempts.push(`${id}: GROQ_API_KEY not set`);
        console.warn(`[LLM] Skipping Groq models (GROQ_API_KEY not set).`);
        continue;
      }
      result = await requestGroq(groqApiKey, model, messages, timeoutMs);
    } else if (provider === "cf") {
      if (!aiBinding) {
        disabledProviders.add("cf");
        attempts.push(`${id}: AI binding not configured`);
        console.warn(`[LLM] Skipping Cloudflare Workers AI models (env.AI binding missing).`);
        continue;
      }
      result = await requestWorkersAi(aiBinding, model, messages, timeoutMs);
    } else {
      continue;
    }

    if (result.ok) {
      lastModelUsed = id;
      return { text: result.text, modelUsed: id };
    }

    attempts.push(`${id}: ${result.reason}`);
    if (result.skipProvider) {
      disabledProviders.add(provider);
    }

    if (nextSpec) {
      console.warn(`[LLM] ${id} failed (${result.reason}), trying next fallback...`);
    } else {
      console.error(`[LLM] ${id} failed (${result.reason}); no fallback models left.`);
    }
  }

  const summary = attempts.length > 0 ? attempts.join("; ") : "no configured providers available";
  throw new LlmError(
    `All LLM providers failed (${summary}).`,
    `Error: All LLM models failed (${summary}).`,
  );
}
