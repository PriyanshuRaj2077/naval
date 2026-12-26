import { generateReply, getLastModelUsed, resolveModelChain } from "./llm.js";
import { buildSystemPrompt } from "./prompt.js";
import {
  appendLearnedRule,
  appendLog,
  clearChatHistory,
  deleteLearnedRule,
  getChatHistory,
  getGoal10,
  getGoal5,
  getLearnedRules,
  getLogs,
  getMeContext,
  setGoal10,
  setGoal5,
  setMeContext,
} from "./storage.js";

const HELP_TEXT = [
  "Naval Bot Commands:",
  "",
  "Goals:",
  "/setgoal5 <text> - Save your 5-year goals",
  "/goal5 - Show your saved 5-year goals",
  "/setgoal10 <text> - Save your 10-year goals",
  "/goal10 - Show your saved 10-year goals",
  "/goals - Show both 5-year and 10-year goals",
  "/review5 - Blunt Naval alignment check against your 5-year goals",
  "/review10 - Blunt Naval alignment check against your 10-year goals",
  "",
  "Personal Context:",
  "/setme <text> - Save your context, current focus, and blind spots",
  "/me - Show your saved personal context",
  "",
  "Logs:",
  "/log <note> - Append a dated log entry (IST)",
  "/logs - Show the 10 most recent log entries",
  "",
  "Learned Rules:",
  "/learn <principle> - Save a podcast or book takeaway",
  "/rules - List all saved rules (1-based)",
  "/delrule <number> - Delete a rule by its /rules number",
  "",
  "Session:",
  "/status - Show KV storage counts and active LLM model",
  "/reset - Clear chat history only (keeps goals, context, logs, and rules)",
  "/help - Show this command list",
].join("\n");

function parseCommand(text) {
  const trimmed = String(text ?? "").trim();
  const match = trimmed.match(/^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
  if (!match) {
    return null;
  }

  return {
    name: match[1].toLowerCase(),
    args: (match[2] ?? "").trim(),
  };
}

function formatGoalSection(label, record, setHint) {
  if (!record) {
    return `${label}:\nNot set yet. Use ${setHint}`;
  }
  return `${label} (updated ${record.updatedAt}):\n${record.text}`;
}

async function runGoalReview(env, horizon) {
  const kv = env.MENTOR_KV;
  const isFiveYear = horizon === 5;
  const [meContext, goal, recentLogs, learnedRules] = await Promise.all([
    getMeContext(kv),
    isFiveYear ? getGoal5(kv) : getGoal10(kv),
    getLogs(kv),
    getLearnedRules(kv),
  ]);

  if (!goal) {
    return `No ${horizon}-year goals saved yet. Set them with /setgoal${horizon} <text> first.`;
  }

  const systemPrompt = buildSystemPrompt({
    meContext,
    ...(isFiveYear ? { goal5: goal } : { goal10: goal }),
    recentLogs,
    learnedRules,
  });

  const userMessage = `Run a blunt Naval alignment check on my ${horizon}-year goals against my personal context, recent logs, and saved learned rules. Call out where my actions, leverage, or blind spots contradict my ${horizon}-year goal, identify busywork or status games to drop, and end with 1-2 piercing questions.`;

  const { text } = await generateReply(env, {
    systemPrompt,
    chatHistory: [],
    userMessage,
  });

  return text;
}

/**
 * Handles deterministic slash commands before any AI routing.
 *
 * @param {Record<string, any>} env
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function handleCommand(env, text) {
  const parsed = parseCommand(text);
  if (!parsed) {
    return "Invalid command format. Send /help to see available commands.";
  }

  const kv = env.MENTOR_KV;
  const { name, args } = parsed;

  switch (name) {
    case "setgoal5": {
      if (!args) {
        return "Usage: /setgoal5 <your 5-year goals>";
      }
      const saved = await setGoal5(kv, args);
      return `Saved 5-year goals (${saved.updatedAt}).\n\n${saved.text}`;
    }

    case "goal5": {
      const goal = await getGoal5(kv);
      if (!goal) {
        return "No 5-year goals saved yet. Set them with /setgoal5 <text>.";
      }
      return `5-Year Goals (updated ${goal.updatedAt}):\n\n${goal.text}`;
    }

    case "setgoal10": {
      if (!args) {
        return "Usage: /setgoal10 <your 10-year goals>";
      }
      const saved = await setGoal10(kv, args);
      return `Saved 10-year goals (${saved.updatedAt}).\n\n${saved.text}`;
    }

    case "goal10": {
      const goal = await getGoal10(kv);
      if (!goal) {
        return "No 10-year goals saved yet. Set them with /setgoal10 <text>.";
      }
      return `10-Year Goals (updated ${goal.updatedAt}):\n\n${goal.text}`;
    }

    case "goals": {
      const [goal5, goal10] = await Promise.all([getGoal5(kv), getGoal10(kv)]);
      return [
        formatGoalSection("5-Year Goals", goal5, "/setgoal5 <text>"),
        "",
        formatGoalSection("10-Year Goals", goal10, "/setgoal10 <text>"),
      ].join("\n");
    }

    case "review5": {
      return runGoalReview(env, 5);
    }

    case "review10": {
      return runGoalReview(env, 10);
    }

    case "setme": {
      if (!args) {
        return "Usage: /setme <your personal context, current focus, blind spots>";
      }
      const saved = await setMeContext(kv, args);
      return `Saved personal context (${saved.updatedAt}).\n\n${saved.text}`;
    }

    case "me": {
      const me = await getMeContext(kv);
      if (!me) {
        return "No personal context saved yet. Set it with /setme <text>.";
      }
      return `Personal Context (updated ${me.updatedAt}):\n\n${me.text}`;
    }

    case "log": {
      if (!args) {
        return "Usage: /log <note>";
      }
      const { entry, total } = await appendLog(kv, args);
      return `Logged (${entry.timestamp}) [total stored: ${total}]:\n${entry.text}`;
    }

    case "logs": {
      const logs = await getLogs(kv);
      if (logs.length === 0) {
        return "No log entries yet. Add one with /log <note>.";
      }
      const recent = logs.slice(-10).reverse();
      const lines = recent.map((entry, idx) => `${idx + 1}. [${entry.timestamp}] ${entry.text}`);
      return `Recent Logs (latest ${recent.length} of ${logs.length}):\n\n${lines.join("\n")}`;
    }

    case "learn": {
      if (!args) {
        return "Usage: /learn <principle or takeaway>";
      }
      const { entry, total } = await appendLearnedRule(kv, args);
      return `Saved rule #${total} (${entry.timestamp}):\n${entry.text}`;
    }

    case "rules": {
      const rules = await getLearnedRules(kv);
      if (rules.length === 0) {
        return "No learned rules saved yet. Add one with /learn <principle>.";
      }
      const lines = rules.map((rule, idx) => `${idx + 1}. ${rule.text} (${rule.timestamp})`);
      return `Learned Rules (${rules.length}):\n\n${lines.join("\n")}`;
    }

    case "delrule": {
      if (!/^\d+$/.test(args)) {
        return "Usage: /delrule <number> (use /rules to see rule numbers).";
      }
      const ruleNumber = Number(args);
      const result = await deleteLearnedRule(kv, ruleNumber);
      if (!result) {
        return `Rule #${ruleNumber} not found. Use /rules to check valid numbers.`;
      }
      return `Deleted rule #${ruleNumber}: "${result.removed.text}". Remaining rules: ${result.remaining}.`;
    }

    case "status": {
      const [goal5, goal10, meContext, logs, learnedRules, chatHistory] = await Promise.all([
        getGoal5(kv),
        getGoal10(kv),
        getMeContext(kv),
        getLogs(kv),
        getLearnedRules(kv),
        getChatHistory(kv),
      ]);

      const modelChain = resolveModelChain(env).map((spec) => spec.id);
      const lastModel = getLastModelUsed();
      const groqConfigured = typeof env?.GROQ_API_KEY === "string" && env.GROQ_API_KEY.trim().length > 0;
      const aiBound = Boolean(env?.AI && typeof env.AI.run === "function");

      return [
        "Naval Bot Status:",
        "",
        `- goal_5: ${goal5 ? `Populated (updated ${goal5.updatedAt})` : "Not set"}`,
        `- goal_10: ${goal10 ? `Populated (updated ${goal10.updatedAt})` : "Not set"}`,
        `- me_context: ${meContext ? `Populated (updated ${meContext.updatedAt})` : "Not set"}`,
        `- logs: ${logs.length} / 100`,
        `- learned_rules: ${learnedRules.length} / 100`,
        `- chat_history: ${chatHistory.length} / 10 turns`,
        `- GROQ_API_KEY: ${groqConfigured ? "Configured" : "Not set (using Workers AI fallback)"}`,
        `- WORKERS_AI: ${aiBound ? "Bound" : "Not configured"}`,
        `- LLM_MODELS: ${modelChain.join(", ")}`,
        `- last_model_used: ${lastModel || "none yet (cold isolate)"}`,
      ].join("\n");
    }

    case "reset": {
      await clearChatHistory(kv);
      return "Chat history cleared. Goals, personal context, logs, and learned rules were kept intact.";
    }

    case "help": {
      return HELP_TEXT;
    }

    default: {
      return `Unknown command: /${name}. Send /help to see available commands.`;
    }
  }
}
