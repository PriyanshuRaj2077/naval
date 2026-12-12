import { handleCommand } from "./commands.js";
import { generateReply } from "./llm.js";
import { buildSystemPrompt } from "./prompt.js";
import {
  appendChatHistory,
  formatIstTimestamp,
  getChatHistory,
  getGoal10,
  getGoal5,
  getLearnedRules,
  getLogs,
  getMeContext,
} from "./storage.js";
import { sendChatAction, sendMessage } from "./telegram.js";

const SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token";

/**
 * Constant-time string comparison using fixed-length SHA-256 digests so neither
 * content nor secret length is leaked through timing.
 *
 * @param {string | null | undefined} provided
 * @param {string | null | undefined} expected
 * @returns {Promise<boolean>}
 */
async function timingSafeEqual(provided, expected) {
  if (
    typeof provided !== "string" ||
    typeof expected !== "string" ||
    provided.length === 0 ||
    expected.length === 0
  ) {
    return false;
  }

  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);

  const a = new Uint8Array(providedHash);
  const b = new Uint8Array(expectedHash);
  let diff = 0;

  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }

  return diff === 0;
}

async function handleChatMessage(env, chatId, userMessage) {
  const [meContext, goal5, goal10, recentLogs, learnedRules, chatHistory] = await Promise.all([
    getMeContext(env.MENTOR_KV),
    getGoal5(env.MENTOR_KV),
    getGoal10(env.MENTOR_KV),
    getLogs(env.MENTOR_KV),
    getLearnedRules(env.MENTOR_KV),
    getChatHistory(env.MENTOR_KV),
  ]);

  const systemPrompt = buildSystemPrompt({
    meContext,
    goal5,
    goal10,
    recentLogs,
    learnedRules,
  });

  const reply = await generateReply(env, {
    systemPrompt,
    chatHistory,
    userMessage,
  });

  await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, reply);

  await appendChatHistory(
    env.MENTOR_KV,
    {
      user: userMessage,
      assistant: reply,
      timestamp: formatIstTimestamp(),
    },
    chatHistory,
  );
}

/**
 * Processes an authorized Telegram text message asynchronously after returning 200 OK.
 *
 * @param {Record<string, any>} env
 * @param {string} chatId
 * @param {string} text
 * @returns {Promise<void>}
 */
async function handleMessage(env, chatId, text) {
  try {
    await sendChatAction(env.TELEGRAM_BOT_TOKEN, chatId, "typing");

    const trimmed = text.trim();
    if (trimmed.startsWith("/")) {
      const reply = await handleCommand(env, trimmed);
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, reply);
      return;
    }

    await handleChatMessage(env, chatId, trimmed);
  } catch (error) {
    console.error("Failed to process Telegram message:", error instanceof Error ? error.message : String(error));
    const userMessage = error?.userMessage || "Something went wrong processing that message.";
    try {
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, userMessage);
    } catch {
      // Ignore secondary send errors in background handler.
    }
  }
}

export default {
  /**
   * Cloudflare Worker fetch handler for Telegram webhook updates.
   *
   * @param {Request} request
   * @param {Record<string, any>} env
   * @param {{ waitUntil: (promise: Promise<unknown>) => void }} ctx
   * @returns {Promise<Response>}
   */
  async fetch(request, env, ctx) {
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    const secretHeader = request.headers.get(SECRET_HEADER);
    const isAuthorized = await timingSafeEqual(secretHeader, env.TELEGRAM_SECRET_TOKEN);
    if (!isAuthorized) {
      return new Response("Unauthorized", { status: 401 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    const message = update?.message;
    const chatId = message?.chat?.id != null ? String(message.chat.id) : "";
    const allowedChatId = env.ALLOWED_CHAT_ID != null ? String(env.ALLOWED_CHAT_ID).trim() : "";

    if (!allowedChatId || chatId !== allowedChatId) {
      return new Response("OK", { status: 200 });
    }

    if (typeof message?.text !== "string" || message.text.length === 0) {
      return new Response("OK", { status: 200 });
    }

    ctx.waitUntil(handleMessage(env, chatId, message.text));
    return new Response("OK", { status: 200 });
  },
};
