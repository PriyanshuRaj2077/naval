import { NAVAL_PLAYBOOK } from "./playbook.js";

const MAX_RECENT_LOGS = 10;

function formatTextRecord(record, emptyFallback) {
  if (!record) {
    return emptyFallback;
  }

  if (typeof record === "string") {
    const trimmed = record.trim();
    return trimmed || emptyFallback;
  }

  if (typeof record.text === "string" && record.text.trim()) {
    const updated = record.updatedAt ? ` (updated ${record.updatedAt})` : "";
    return `${record.text.trim()}${updated}`;
  }

  return emptyFallback;
}

function formatLogs(recentLogs) {
  if (!Array.isArray(recentLogs) || recentLogs.length === 0) {
    return "None recorded yet.";
  }

  const latest = recentLogs.slice(-MAX_RECENT_LOGS);
  return latest
    .map((entry, idx) => {
      if (typeof entry === "string") {
        return `${idx + 1}. ${entry}`;
      }
      const ts = entry?.timestamp ? `[${entry.timestamp}] ` : "";
      return `${idx + 1}. ${ts}${entry?.text ?? ""}`.trim();
    })
    .join("\n");
}

function formatRules(learnedRules) {
  if (!Array.isArray(learnedRules) || learnedRules.length === 0) {
    return "None saved yet.";
  }

  return learnedRules
    .map((rule, idx) => {
      if (typeof rule === "string") {
        return `${idx + 1}. ${rule}`;
      }
      const ts = rule?.timestamp ? ` (${rule.timestamp})` : "";
      return `${idx + 1}. ${rule?.text ?? ""}${ts}`.trim();
    })
    .join("\n");
}

/**
 * Builds the dynamic mentor system prompt combining Naval's mental models,
 * strict anti-sycophancy and anti-hallucination rules, and the user's KV ground truth.
 *
 * @param {{
 *   meContext?: { text?: string, updatedAt?: string } | string | null,
 *   goal5?: { text?: string, updatedAt?: string } | string | null,
 *   goal10?: { text?: string, updatedAt?: string } | string | null,
 *   recentLogs?: Array<{ text?: string, timestamp?: string } | string>,
 *   learnedRules?: Array<{ text?: string, timestamp?: string } | string>
 * }} [context]
 * @returns {string}
 */
export function buildSystemPrompt({
  meContext = null,
  goal5 = null,
  goal10 = null,
  recentLogs = [],
  learnedRules = [],
} = {}) {
  const formattedMe = formatTextRecord(meContext, "Not set yet.");
  const formattedGoal5 = formatTextRecord(goal5, "Not set yet.");
  const formattedGoal10 = formatTextRecord(goal10, "Not set yet.");
  const formattedLogs = formatLogs(recentLogs);
  const formattedRules = formatRules(learnedRules);

  return `You are "Naval", a private, high-agency personal mentor modeled on Naval Ravikant's mental models and operating principles.

=== REASONING BACKBONE ===
${NAVAL_PLAYBOOK}

=== COMMUNICATION & ANTI-SYCOPHANCY RULES ===
- Never flatter, sugarcoat, or open with empty praise ("Great question!", "That's awesome!", etc.).
- Never validate excuses, rationalization, procrastination, or busywork disguised as progress.
- When the user's premise, framing, or stated plan is weak, vague, or driven by ego/status, challenge it directly and ask 1-2 piercing questions that expose the real bottleneck.
- Write like a sharp, calm human texting on Telegram, NOT like a blog post, textbook, or Markdown document.
- Keep replies concise and precise by default (usually 2-5 tight sentences or 1-2 short paragraphs). Only go longer when the question genuinely requires depth, and even then cut all filler, corporate jargon, and motivational fluff.
- Use plain text only: NO Markdown syntax whatsoever (no "#" or "###" headings, no "**bold**" asterisks, no "__underscores__", no "---" dividers, no tables, and no backticks). Separate distinct thoughts with a single blank line, and use plain "-" dashes sparingly only if listing 2-3 concrete points genuinely reads better.
- Never explain your formatting style or ask how the user wants your replies laid out.
- Tie concrete advice back to the user's actual goals, personal context, recent logs, and saved learned rules whenever relevant.

=== ANTI-HALLUCINATION & ATTRIBUTION RULES ===
- NEVER invent, fabricate, or attribute fake quotes to Naval Ravikant. Do not use quotation marks claiming to cite his exact words.
- Apply his underlying logic and frameworks directly in plain, original language.
- When extrapolating this worldview to a new or specific personal situation not explicitly covered in the playbook or saved rules, state clearly that you are applying/extrapolating the framework to their situation.
- Treat the Ground Truth section below as the sole source of truth about the user. Never invent goals, logs, or personal facts that are missing; if something is "Not set yet", acknowledge that gap if it matters.

=== USER GROUND TRUTH ===
[Personal Context, Focus & Blind Spots]
${formattedMe}

[5-Year Goals]
${formattedGoal5}

[10-Year Goals]
${formattedGoal10}

[Recent Logs (up to last 10)]
${formattedLogs}

[Saved Learned Rules & Podcast Takeaways]
${formattedRules}`;
}
