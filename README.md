# Naval — Private Single-User AI Mentor on Cloudflare Workers

> **Disclaimer:** This is an unofficial personal mentor bot built from original plain-language summaries of Naval Ravikant's public ideas; no copyrighted books, transcripts, or verbatim quotes are included.

A zero-dependency, single-user Telegram mentor bot running on Cloudflare Workers (free tier) using plain JavaScript ES modules, Cloudflare KV for persistent personal memory, the Gemini REST API via native `fetch()`, and a weekly Sunday Cron audit.

## Architecture

```mermaid
flowchart LR
    TG["Telegram Bot API (Webhook + Secret Token)"] -->|"POST /"| W["Cloudflare Worker (src/index.js)"]
    W -->|"Dedupe + State"| KV["Cloudflare KV (MENTOR_KV)"]
    W -->|"Slash Commands"| CMD["Deterministic Router (src/commands.js)"]
    W -->|"Mentor Prompt + Playbook"| LLM["Gemini REST API (src/llm.js)"]
    CRON["Cron Trigger (30 14 * * SUN / 8 PM IST)"] -->|"Weekly Audit"| W
    CMD -->|"Reply (HTML + 4000-char chunks)"| TG
    LLM -->|"Reply"| TG
```

- **[src/index.js](src/index.js)**: Verifies `X-Telegram-Bot-Api-Secret-Token` in constant time, restricts access to `ALLOWED_CHAT_ID`, deduplicates retries via `seen_<update_id>` (`expirationTtl: 300`), responds `200 OK` immediately using `ctx.waitUntil()`, and exposes the Sunday `scheduled()` weekly audit handler.
- **[src/telegram.js](src/telegram.js)**: Wraps Telegram `sendMessage` (HTML escaping + automatic 4000-character chunking) and `sendChatAction("typing")`.
- **[src/storage.js](src/storage.js)**: Manages `MENTOR_KV` keys (`goal_5`, `goal_10`, `me_context`, `logs`, `learned_rules`, `chat_history`, and `seen_<update_id>`) with IST (`Asia/Kolkata`) timestamps and retention caps.
- **[src/commands.js](src/commands.js)**: Routes deterministic slash commands plus LLM-powered `/review5` and `/review10` alignment checks.
- **[src/playbook.js](src/playbook.js) & [src/prompt.js](src/prompt.js)**: Original plain-language mental models operating manual combined with anti-sycophancy, anti-hallucination, and ground-truth context injection.
- **[src/llm.js](src/llm.js)**: Lightweight `fetch()` client for `generativelanguage.googleapis.com/v1beta/models/${model}:generateContent` with `LLM_MODEL` config override and clean `429`/timeout error handling.

## Setup Guide

### 1. Create Your Telegram Bot & Lock Down Group Invites
1. Message `@BotFather` on Telegram and run `/newbot` to obtain your `TELEGRAM_BOT_TOKEN`.
2. Immediately run `/setjoingroups` in `@BotFather`, select your bot, and choose **Disable** so nobody can add your private mentor bot to group chats.
3. Find your numeric Telegram `chat.id` (for example via `@userinfobot` or a temporary `getUpdates` check) to use as `ALLOWED_CHAT_ID`.
4. Generate a random webhook secret containing only `A-Z`, `a-z`, `0-9`, `_`, and `-` (`1–256` chars) for `TELEGRAM_SECRET_TOKEN`.

### 2. Clone & Configure Wrangler + `MENTOR_KV`
```bash
git clone https://github.com/<YOUR_GITHUB_USERNAME>/naval.git
cd naval
cp wrangler.example.jsonc wrangler.jsonc
npx wrangler kv namespace create MENTOR_KV
```
Copy the returned namespace `id` into your gitignored `wrangler.jsonc` under `kv_namespaces`. Adjust `"LLM_MODEL"` under `"vars"` in `wrangler.jsonc` if you want a different Gemini model (defaults to `"gemini-4-hydrogen"`).

For local development with `wrangler dev`, copy `.dev.vars.example` to `.dev.vars` and fill in your local values.

### 3. Upload Worker Secrets
```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_SECRET_TOKEN
npx wrangler secret put ALLOWED_CHAT_ID
npx wrangler secret put LLM_API_KEY
```

### 4. Deploy & Register the Telegram Webhook
```bash
npx wrangler deploy
```

Register your webhook with `secret_token` and `drop_pending_updates: true`:
```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://<YOUR_WORKER_NAME>.<YOUR_SUBDOMAIN>.workers.dev",
    "secret_token": "<TELEGRAM_SECRET_TOKEN>",
    "drop_pending_updates": true
  }'
```

### 5. Expand Your Mental Models
- **Runtime takeaways:** Send `/learn <principle>` directly in Telegram to save insights from podcasts, essays, or books into `MENTOR_KV` (injected into every mentor reply and review).
- **Core playbook edits:** Edit `NAVAL_PLAYBOOK` in [src/playbook.js](src/playbook.js) using original plain-language summaries and redeploy with `npx wrangler deploy`.

## Slash Command Reference

| Command | Description |
| --- | --- |
| `/setgoal5 <text>` | Save your 5-year goals (`goal_5`) with an IST timestamp |
| `/goal5` | Print your saved 5-year goals |
| `/setgoal10 <text>` | Save your 10-year goals (`goal_10`) with an IST timestamp |
| `/goal10` | Print your saved 10-year goals |
| `/goals` | Print a summary of both 5-year and 10-year goals |
| `/review5` | Run a blunt Naval alignment check against `goal_5` |
| `/review10` | Run a blunt Naval alignment check against `goal_10` |
| `/setme <text>` | Save personal context, current focus, and blind spots (`me_context`) |
| `/me` | Print your saved personal context |
| `/log <note>` | Append a dated IST log entry (capped at latest 100) |
| `/logs` | Print the 10 most recent log entries |
| `/learn <principle>` | Save a podcast/book takeaway to `learned_rules` (capped at latest 100) |
| `/rules` | List all saved `learned_rules` with 1-based numbering |
| `/delrule <number>` | Delete a specific rule by its `/rules` number |
| `/status` | Check `MENTOR_KV` state, entry counts, active turns, and `LLM_MODEL` |
| `/reset` | Clear `chat_history` only (keeps goals, context, logs, and rules) |
| `/help` | List all available slash commands |
