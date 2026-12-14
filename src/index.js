import { handleCommand } from "./commands.js";
import { generateReply } from "./llm.js";
import { buildSystemPrompt } from "./prompt.js";
import {
  appendChatHistory,
  filterLogsLastDays,
  formatIstTimestamp,
  getChatHistory,
  getGoal10,
  getGoal5,
  getLearnedRules,
  getLogs,
  getMeContext,
  isUpdateSeen,
  markUpdateSeen,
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

  const { text: reply } = await generateReply(env, {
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
    try {
      await sendChatAction(env.TELEGRAM_BOT_TOKEN, chatId, "typing");
    } catch (typingError) {
      console.warn(
        "Failed to send typing indicator:",
        typingError instanceof Error ? typingError.message : String(typingError),
      );
    }

    const trimmed = text.trim();
    if (trimmed.startsWith("/")) {
      const reply = await handleCommand(env, trimmed);
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, reply);
      return;
    }

    await handleChatMessage(env, chatId, trimmed);
  } catch (error) {
    console.error("Failed to process Telegram message:", error instanceof Error ? error.message : String(error));
    const detail = error?.userMessage || (error instanceof Error ? error.message : String(error));
    const diagnostic = detail.startsWith("Error:") ? detail : `Error: ${detail}`;
    try {
      await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, diagnostic);
    } catch (sendError) {
      console.error(
        "Failed to send diagnostic message to Telegram:",
        sendError instanceof Error ? sendError.message : String(sendError),
      );
    }
  }
}

async function runWeeklyAudit(event, env) {
  const chatId = env.ALLOWED_CHAT_ID != null ? String(env.ALLOWED_CHAT_ID).trim() : "";
  if (!chatId || !env.TELEGRAM_BOT_TOKEN) {
    console.error("Weekly audit skipped: ALLOWED_CHAT_ID or TELEGRAM_BOT_TOKEN is missing.");
    return;
  }

  try {
    const referenceMs =
      typeof event?.scheduledTime === "number" && Number.isFinite(event.scheduledTime)
        ? event.scheduledTime
        : Date.now();

    const [meContext, goal5, goal10, learnedRules, allLogs] = await Promise.all([
      getMeContext(env.MENTOR_KV),
      getGoal5(env.MENTOR_KV),
      getGoal10(env.MENTOR_KV),
      getLearnedRules(env.MENTOR_KV),
      getLogs(env.MENTOR_KV),
    ]);

    const weeklyLogs = filterLogsLastDays(allLogs, 7, referenceMs);
    const formattedWeeklyLogs =
      weeklyLogs.length > 0
        ? weeklyLogs.map((entry, idx) => `${idx + 1}. [${entry.timestamp}] ${entry.text}`).join("\n")
        : "No logs recorded in the past 7 days.";

    const systemPrompt = buildSystemPrompt({
      meContext,
      goal5,
      goal10,
      recentLogs: weeklyLogs,
      learnedRules,
    });

    const userMessage = [
      `Run my weekly Sunday Naval audit (as of ${formatIstTimestamp(new Date(referenceMs))}).`,
      "",
      "Logs from the past 7 days:",
      formattedWeeklyLogs,
      "",
      "Compare my stated 5-year and 10-year goals against my actual logged actions over the last 7 days. Call out any status games, ego defense, avoidance, or low-leverage busywork, and end with 3 blunt questions for next week.",
    ].join("\n");

    const { text: audit } = await generateReply(env, {
      systemPrompt,
      chatHistory: [],
      userMessage,
    });

    await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, audit);
  } catch (error) {
    console.error("Failed to run weekly Naval audit:", error instanceof Error ? error.message : String(error));
    if (error?.userMessage) {
      try {
        await sendMessage(env.TELEGRAM_BOT_TOKEN, chatId, `Weekly audit error: ${error.userMessage}`);
      } catch {
        // Ignore secondary send errors in scheduled handler.
      }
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

    const text = typeof message?.text === "string" ? message.text.trim() : "";
    if (!text) {
      return new Response("OK", { status: 200 });
    }

    if (env.MENTOR_KV && update?.update_id != null) {
      try {
        const seen = await isUpdateSeen(env.MENTOR_KV, update.update_id);
        if (seen) {
          return new Response("OK", { status: 200 });
        }
        await markUpdateSeen(env.MENTOR_KV, update.update_id);
      } catch (dedupeError) {
        console.warn(
          "Webhook dedupe check failed, continuing:",
          dedupeError instanceof Error ? dedupeError.message : String(dedupeError),
        );
      }
    }

    ctx.waitUntil(handleMessage(env, chatId, text));
    return new Response("OK", { status: 200 });
  },

  /**
   * Cloudflare Worker Cron Trigger handler for the Sunday 8:00 PM IST weekly Naval audit.
   *
   * @param {{ cron?: string, scheduledTime?: number }} event
   * @param {Record<string, any>} env
   * @param {{ waitUntil: (promise: Promise<unknown>) => void }} ctx
   */
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runWeeklyAudit(event, env));
  },
};
