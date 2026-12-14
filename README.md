![Naval — Personal AI Mentor](assets/hero.svg)

## Why I Built This

Generic AI chats forget who you are, what you are building, and what you committed to last week. This bot is a private thinking partner on Telegram that keeps your personal context, 5- and 10-year goals, daily logs, and learned principles in persistent memory—plus an automated Sunday review to keep you accountable.

Default AI assistants are also too agreeable and generic to challenge weak thinking. Giving the bot a distinct character and mindset—calm, direct, first-principles, and focused on leverage—makes it a much sharper mentor. It borrows that attitude as a persona without claiming to be or impersonate Naval Ravikant.

From an engineering standpoint, it was built to learn how to architect a stateful, single-user AI agent on $0/month infrastructure using Cloudflare Workers, Cloudflare KV, and the Gemini REST API. It is an AI agent powered by an existing LLM API and structured prompting, not a custom-trained LLM.

> **Disclaimer:** This is a personal, non-commercial, educational project built strictly for self-use—not for sale and not affiliated with or endorsed by Naval Ravikant. It does not claim to be Naval Ravikant and contains zero verbatim book text, podcast transcripts, or copyrighted material, relying only on original paraphrased mental models.

## Architecture & How It Works

Incoming Telegram updates arrive at a Cloudflare Worker webhook (`POST /`). Commands prefixed with `/` execute deterministically against Cloudflare KV (`MENTOR_KV`) in `src/commands.js`, while conversational messages load your stored goals, personal context, recent logs, learned rules, and rolling chat history in parallel and send them via native `fetch()` to the Gemini REST API (`generateContent`). To handle free-tier `429` rate limits and `503` busy responses without stalling, `src/llm.js` fails over automatically across the ordered `LLM_MODELS` fallback chain with a 12-second timeout per attempt. Every Sunday at 20:00 IST (`30 14 * * SUN`), a Cron Trigger runs a proactive weekly audit comparing your past 7 days of logged actions against your stated goals.

```text
Telegram Bot API (Webhook + X-Telegram-Bot-Api-Secret-Token)
        |
        v  POST /
Cloudflare Worker (src/index.js)
  |-- Slash commands (/) -----------------> src/commands.js ----+
  |-- Normal messages --------------------> src/prompt.js       |
  |                                           + src/llm.js ---->|---> Gemini REST API (LLM_MODELS fallback)
  |-- Cron (30 14 * * SUN / 20:00 IST) ---> Weekly Audit -------+
        |
        v
Cloudflare KV (MENTOR_KV: goal_5, goal_10, me_context, logs, learned_rules, chat_history, seen_<id>)
```

## Commands Reference

| Command | Behavior |
| --- | --- |
| `/setgoal5 <text>` | Saves 5-year goals (`goal_5`) with an IST timestamp. |
| `/goal5` | Prints your saved 5-year goals. |
| `/setgoal10 <text>` | Saves 10-year goals (`goal_10`) with an IST timestamp. |
| `/goal10` | Prints your saved 10-year goals. |
| `/goals` | Prints a summary of both 5-year and 10-year goals. |
| `/review5` | Runs a Gemini alignment check against `goal_5`, `me_context`, `learned_rules`, and recent `logs`. |
| `/review10` | Runs a Gemini alignment check against `goal_10`, `me_context`, `learned_rules`, and recent `logs`. |
| `/setme <text>` | Saves personal context, current focus, and blind spots (`me_context`). |
| `/me` | Prints your saved personal context. |
| `/log <note>` | Appends a dated IST entry to `logs` (capped at the latest 100 entries). |
| `/logs` | Prints the 10 most recent entries from `logs`. |
| `/learn <principle>` | Appends a takeaway to `learned_rules` (capped at the latest 100 entries). |
| `/rules` | Lists all saved `learned_rules` with 1-based numbering. |
| `/delrule <number>` | Removes a rule by its 1-based `/rules` number. |
| `/status` | Reports `goal_5`, `goal_10`, and `me_context` status, `logs`/`learned_rules`/`chat_history` counts, configured `LLM_MODELS` chain, and in-memory `last_model_used`. |
| `/reset` | Clears only `chat_history`; keeps goals, personal context, logs, and learned rules intact. |
| `/help` | Lists all available commands. |

## Project Structure

- `assets/hero.svg` — Self-contained editorial SVG banner with Base64-embedded portrait.
- `src/index.js` — Cloudflare Worker `fetch()` webhook handler and `scheduled()` Sunday weekly audit handler.
- `src/commands.js` — Deterministic slash-command router plus `/review5`, `/review10`, and `/status`.
- `src/llm.js` — Native `fetch()` Gemini REST API client (`v1beta` `generateContent`) with automatic `LLM_MODELS` multi-model fallback and `LLM_MODEL` backward compatibility.
- `src/playbook.js` — Original paraphrased mental models operating manual (`NAVAL_PLAYBOOK`).
- `src/prompt.js` — Dynamic system prompt builder injecting `NAVAL_PLAYBOOK`, anti-sycophancy/anti-hallucination rules, and KV ground truth.
- `src/storage.js` — `MENTOR_KV` helpers, IST (`Asia/Kolkata`) timestamps, 7-day log filtering, retention caps, and webhook deduplication keys.
- `src/telegram.js` — Telegram `sendMessage` (HTML escaping and 4000-character chunking) and `sendChatAction` helpers.
- `wrangler.example.jsonc` — Template Wrangler configuration with a placeholder `MENTOR_KV` ID, `LLM_MODELS` fallback chain, and Sunday cron trigger.
- `wrangler.jsonc` — Deployment Wrangler configuration containing only `MENTOR_KV` binding ID, Sunday cron trigger, and non-secret `LLM_MODELS` var.
- `.dev.vars.example` — Template environment variables for local `wrangler dev`.
- `.gitignore` — Excludes `.dev.vars`, `.wrangler/`, `node_modules/`, and `corpus/`.
- `LICENSE` — Repository license.

## Self-Hosting Setup

1. **Create a Telegram bot:** Message `@BotFather`, run `/newbot` for `TELEGRAM_BOT_TOKEN`, and run `/setjoingroups` -> `Disable` to block group invites. Look up your numeric user chat ID for `ALLOWED_CHAT_ID`, and generate a random webhook token (`A-Z`, `a-z`, `0-9`, `_`, `-`) for `TELEGRAM_SECRET_TOKEN`.
2. **Create `MENTOR_KV` and configure Wrangler:**
   ```bash
   cp wrangler.example.jsonc wrangler.jsonc
   npx wrangler kv namespace create MENTOR_KV
   ```
   Paste the returned namespace `id` into `wrangler.jsonc` under `kv_namespaces`. Customize `"LLM_MODELS"` under `"vars"` if you want a different ordered fallback chain (defaults to `gemini-4-hydrogen,gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite`; if `LLM_MODEL` is also set, it is prepended automatically). For local testing, copy `.dev.vars.example` to `.dev.vars`.
3. **Upload Worker secrets:**
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put ALLOWED_CHAT_ID
   npx wrangler secret put LLM_API_KEY
   npx wrangler secret put TELEGRAM_SECRET_TOKEN
   ```
4. **Deploy and register the webhook:**
   ```bash
   npx wrangler deploy
   curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{
       "url": "https://<YOUR_WORKER_NAME>.<YOUR_SUBDOMAIN>.workers.dev",
       "secret_token": "<TELEGRAM_SECRET_TOKEN>",
       "drop_pending_updates": true
     }'
   ```

## Privacy & Security

- **Single-user chat lock:** Any update whose `message.chat.id` does not match `String(env.ALLOWED_CHAT_ID)` returns `200 OK` silently without KV writes or LLM calls.
- **Webhook secret verification:** Every `POST` request validates `X-Telegram-Bot-Api-Secret-Token` against `env.TELEGRAM_SECRET_TOKEN` using constant-time SHA-256 digest comparison (`401` on mismatch).
- **Retry deduplication:** Processed `update_id` values are recorded in `MENTOR_KV` as `seen_<update_id>` with a 300-second TTL to prevent duplicate replies on webhook retries.
- **Private KV memory:** All personal goals, context, logs, learned rules, and conversation turns remain in private Cloudflare KV (`MENTOR_KV`), never in Git.

## Photo Attribution

Hero banner portrait adapted from [Naval Ravikant in 2011](https://commons.wikimedia.org/wiki/File:Naval_Ravikant_in_2011.jpg) by Kris Krug via Wikimedia Commons, licensed under [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/).
