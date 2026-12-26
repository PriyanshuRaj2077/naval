![Naval — Personal Mentor](assets/hero.svg)

## Why I Built This

Most AI chats suffer from two quiet flaws when you try to use them for real thinking: **amnesia** and **agreeableness**.

Every new thread starts from a blank slate—it forgets your 5-year plan, your blind spots, what you logged last Tuesday, and the principles you already decided to live by. Worse, default assistants are tuned to be polite and validating. They soften weak premises, praise half-baked ideas, and rarely push back when you are rationalizing low-leverage busywork.

I built **Naval** to fix both on $0/month infrastructure. It is a private, single-user Telegram mentor inspired by Naval Ravikant's public ideas and decision-making style—calm, direct, first-principles, and obsessed with leverage and clarity. It holds your personal context, long-term goals, daily logs, and learned rules inside private Cloudflare KV memory, pushes back when your reasoning is soft, and proactively audits your week every Sunday at 8:00 PM IST.

From an engineering standpoint, this project explores how far you can push a **stateful, resilient personal agent** using zero npm dependencies, native `fetch()`, Cloudflare Workers, Cloudflare KV, **GroqCloud**, and **Cloudflare Workers AI**—all free-tier providers committed to not training on your prompts. It is an AI agent built on existing open-weight LLM APIs and structured prompt engineering—not a custom-trained model.

> **Disclaimer:** This is a personal, non-commercial, educational project built strictly for self-use—not for sale and not affiliated with or endorsed by Naval Ravikant. It does not claim to be or impersonate Naval Ravikant, and it contains zero verbatim book text, podcast transcripts, or copyrighted material—only original paraphrased mental models written in plain language.

---

## Why This Is Better Than Generic AI Chats

| Dimension | Generic AI Chat | Naval (This Project) |
| --- | --- | --- |
| **Memory** | Resets every thread; you keep re-explaining your life and goals. | Persistent private state in Cloudflare KV (`goal_5`, `goal_10`, `me_context`, `logs`, `learned_rules`, rolling `chat_history`). |
| **Tone & Pushback** | Sycophantic by default—flatters, hedges, and validates excuses. | Explicit anti-sycophancy contract: cuts filler, challenges weak premises, asks 1–2 piercing questions. |
| **Mental Model Spine** | Generic self-help platitudes pulled randomly from training data. | Grounded in a curated 7-scenario operating manual distilled from Naval Ravikant's public frameworks plus your own `/learn` rules. |
| **Accountability** | Purely reactive—only thinks when you open the app and prompt it. | Proactive weekly Cron Trigger (`30 14 * * SUN` / 20:00 IST) compares the last 7 days of logged actions against your stated goals. |
| **Compounding Knowledge** | Insights from books or podcasts get buried in old chats. | `/learn <principle>` permanently injects your takeaways into every future answer and alignment review. |
| **Reliability** | One overloaded model or rate limit (`429`/`503`) breaks the turn. | Automatic multi-provider failover across GroqCloud (`gpt-oss-120b` → `gpt-oss-20b`) and Cloudflare Workers AI (`llama-3.3-70b` → `llama-3.1-8b`) with 8s timeouts and guaranteed diagnostic replies. |
| **Privacy** | Free consumer/API tiers often train on prompts or involve human review. | Zero-training stack: neither GroqCloud nor Cloudflare Workers AI trains on your inputs/outputs or retains prompts by default. |
| **Cost & Ownership** | Monthly subscription and provider-locked chat history. | Runs on Cloudflare's free tier; your goals, logs, and rules live in your own private KV namespace with zero third-party frameworks. |
| **Quote Integrity** | Freely invents fake quotes attributed to Naval Ravikant. | Strict anti-hallucination rules forbid fabricated quotes and require flagging when extrapolating beyond the playbook. |

---

## The Naval Ravikant Mental Model Backbone

All reasoning flows through `src/playbook.js` (`NAVAL_PLAYBOOK`)—a dense, 63-line operating manual written in original plain language across seven scenarios inspired by Naval Ravikant's public talks, podcasts, and essays:

1. **Choosing Work, Careers & Building Wealth** — Specific knowledge, play-to-you asymmetry, permissionless leverage (code and media), zero-marginal-cost scaling, visible accountability, ownership over renting time, positive-sum games over status contests, high-value time filtering, compounding relationships, and high-integrity partner selection.
2. **Leveraging AI & Modern Tools** — High-agency AI multiplication while keeping taste, problem selection, truth-seeking, and final accountability human; quality over volume; compact, high-ownership systems.
3. **Learning, Craft & Mastery** — 10,000 iterations over 10,000 passive hours, durable first principles over weekly trends, authentic curiosity over willpower, reading for depth, shipping to expose blind spots, and explaining simply.
4. **High-Stakes Decisions & Risk** — Ambiguity tie-breaker (hesitation means no), hard-path tie-breaker (pick short-term discomfort when two options look equal), inversion before chasing upside, asymmetric bets, calendar autonomy, and defaulting to no.
5. **Mistakes, Ego & Pivoting** — Pride as the most expensive trait, willingness to restart from zero, dropping guilt immediately, clean post-mortems, objective problem-solving over identity brooding, reset speed, and truth over comfort.
6. **Envy, Social Noise & Self-Scoring** — The 100% life-swap test for envy, single-player internal scorecard, reputation over vanity, curating peers, and quiet confidence.
7. **Desire, Happiness & Meaning** — Desire as self-made unhappiness, choosing one deliberate aim, happiness as a trainable skill, freedom as the real dividend, meaning via curiosity and freedom, physical health as the base, and daily stillness.

Every reply also receives your saved `/learn` rules as live additions to the reasoning backbone, so the mentor sharpens as your reading and podcast notes accumulate.

---

## Architecture & Request Lifecycle

Zero npm dependencies, plain ES modules, native `fetch()`. The Worker handles Telegram webhooks asynchronously so slow upstream LLM responses never cause Telegram retries or silent drops.

```text
Telegram Bot API (Webhook POST + X-Telegram-Bot-Api-Secret-Token)
        |
        v
Cloudflare Worker (src/index.js)
  1. Verify secret header (constant-time SHA-256 compare -> 401 on mismatch)
  2. Enforce ALLOWED_CHAT_ID lock (silent 200 OK for anyone else)
  3. Deduplicate update_id via KV seen_<id> (300s TTL; non-fatal if KV fails)
  4. Return 200 OK immediately; process work inside ctx.waitUntil(...)
        |
        +--> sendChatAction("typing") (non-fatal)
        |
        +--> Starts with "/" ? ---> src/commands.js (deterministic KV ops, /review5, /review10, /status)
        |
        +--> Normal message ------> Parallel Promise.all() read from MENTOR_KV
        |                           -> src/prompt.js (Playbook + Guardrails + Ground Truth)
        |                           -> src/llm.js (GroqCloud -> Cloudflare Workers AI, 8s timeout)
        |                           -> src/telegram.js (HTML escape, 4000-char chunks, 400 plain-text retry)
        |                           -> Append turn to chat_history (capped at 10)
        |
        +--> Cron Trigger (30 14 * * SUN / 20:00 IST)
                                    -> Filter logs from past 7 days
                                    -> Weekly Naval audit via src/llm.js
                                    -> Send directly to ALLOWED_CHAT_ID
```

### Privacy-First Multi-Provider Failover (`src/llm.js`)

Instead of relying on a free tier that trains on your prompts or putting all eggs in one API, `src/llm.js` fails over across two independent, zero-training providers with an `8000ms` timeout per attempt:

```text
1. groq:openai/gpt-oss-120b                      (primary — sharp, ~500 tok/s, no training)
2. groq:openai/gpt-oss-20b                       (fast Groq fallback)
3. cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast   (built-in Workers AI — zero API key, zero retention)
4. cf:@cf/meta/llama-3.1-8b-instruct             (lightweight Workers AI fallback for high-usage days)
```

- **Fail over immediately** (no same-model retry loop) on `400`, `404`, `429`, `500`, `502`, `503`, `504`, timeouts, network errors, or empty responses.
- **Provider isolation:** If `GROQ_API_KEY` is missing or returns `401`/`403`, Groq models are skipped for that turn and the request falls straight through to Cloudflare Workers AI (`env.AI`) so your bot still replies.
- **Clean output extraction:** Passes `include_reasoning: false` for Groq `gpt-oss` models and strips any `<thought>` / `<think>` blocks before sending replies to Telegram.
- **No silent drops:** Every unexpected error or full-chain failure is caught and sent back to Telegram as a concise `Error: ...` diagnostic summarizing each attempted model.

### Telegram Delivery Resilience (`src/telegram.js`)

- Escapes HTML entities safely for `parse_mode: "HTML"`.
- Automatically splits long outputs at natural boundaries (`\n\n`, `\n`, space) while guaranteeing both raw and HTML-escaped lengths stay within 4000 characters and never splitting UTF-16 surrogate pairs.
- Logs Telegram's full HTTP status and error body on failure; if Telegram rejects `parse_mode` with HTTP `400`, automatically retries once as plain text.

---

## Persistent Memory Schema (`MENTOR_KV`)

All personal state lives in a single Cloudflare KV namespace bound as `MENTOR_KV`.

| KV Key | Format | Retention / Notes |
| --- | --- | --- |
| `goal_5` | `{ text, updatedAt }` | Saved 5-year goals with IST (`Asia/Kolkata`) timestamp. |
| `goal_10` | `{ text, updatedAt }` | Saved 10-year goals with IST timestamp. |
| `me_context` | `{ text, updatedAt }` | Personal context, current focus, and known blind spots. |
| `logs` | `Array<{ text, timestamp, createdAt }>` | Daily action/thought logs; capped at latest **100** entries. Filtered to the last 7 days for Sunday audits. |
| `learned_rules` | `Array<{ text, timestamp, createdAt }>` | Saved principles and podcast/book takeaways; capped at latest **100** entries. |
| `chat_history` | `Array<{ user, assistant, timestamp }>` | Rolling short-term conversation turns; capped at latest **10** turns. Cleared alone by `/reset`. |
| `seen_<update_id>` | `"1"` | Webhook retry deduplication key with `expirationTtl: 300` (5 minutes). |

---

## Typical Workflow

1. **Seed your ground truth once:**
   - `/setme <who you are, what you're building, recurring blind spots>`
   - `/setgoal5 <concrete 5-year outcomes>`
   - `/setgoal10 <10-year direction and freedom targets>`
2. **Capture signal as you go:**
   - `/log Shipped v1 webhook fix instead of rewriting CSS`
   - `/learn When undecided between two equal paths, choose the harder short-term option`
3. **Think out loud:** Send any normal message to challenge a decision, untangle procrastination, or stress-test a tradeoff against your saved goals and rules.
4. **Review & audit:** Run `/review5` or `/review10` anytime for a blunt alignment check—or let the Sunday 8:00 PM IST Cron Trigger call out drift, status games, and low-leverage busywork with three blunt questions for the week ahead.
5. **Check health:** Send `/status` to inspect KV population, entry counts, active `LLM_MODELS`, and the in-memory `last_model_used`.

---

## Commands Reference

| Command | Behavior |
| --- | --- |
| `/setgoal5 <text>` | Saves 5-year goals (`goal_5`) with an IST timestamp. |
| `/goal5` | Prints your saved 5-year goals. |
| `/setgoal10 <text>` | Saves 10-year goals (`goal_10`) with an IST timestamp. |
| `/goal10` | Prints your saved 10-year goals. |
| `/goals` | Prints a summary of both 5-year and 10-year goals. |
| `/review5` | Runs a blunt alignment check against `goal_5`, `me_context`, `learned_rules`, and recent `logs`. |
| `/review10` | Runs a blunt alignment check against `goal_10`, `me_context`, `learned_rules`, and recent `logs`. |
| `/setme <text>` | Saves personal context, current focus, and blind spots (`me_context`). |
| `/me` | Prints your saved personal context. |
| `/log <note>` | Appends a dated IST entry to `logs` (capped at the latest 100 entries). |
| `/logs` | Prints the 10 most recent entries from `logs`. |
| `/learn <principle>` | Appends a takeaway to `learned_rules` (capped at the latest 100 entries). |
| `/rules` | Lists all saved `learned_rules` with 1-based numbering. |
| `/delrule <number>` | Removes a rule by its 1-based `/rules` number. |
| `/status` | Reports `goal_5`, `goal_10`, and `me_context` status, `logs`/`learned_rules`/`chat_history` counts, `GROQ_API_KEY` & `WORKERS_AI` status, configured `LLM_MODELS` chain, and in-memory `last_model_used`. |
| `/reset` | Clears only `chat_history`; keeps goals, personal context, logs, and learned rules intact. |
| `/help` | Lists all available commands. |

---

## Project Structure

- `assets/hero.svg` — Self-contained editorial SVG banner with Base64-embedded portrait.
- `src/index.js` — Cloudflare Worker `fetch()` webhook handler (`ctx.waitUntil`) and `scheduled()` Sunday weekly audit handler.
- `src/commands.js` — Deterministic slash-command router plus `/review5`, `/review10`, and `/status`.
- `src/llm.js` — Native `fetch()` GroqCloud client + Cloudflare Workers AI (`env.AI`) fallback with 8s per-model timeout, provider skipping, and reasoning-tag stripping.
- `src/playbook.js` — Original paraphrased 7-scenario mental models operating manual (`NAVAL_PLAYBOOK`).
- `src/prompt.js` — Dynamic system prompt builder combining `NAVAL_PLAYBOOK`, anti-sycophancy/anti-hallucination rules, and KV ground truth.
- `src/storage.js` — `MENTOR_KV` helpers, IST (`Asia/Kolkata`) formatting, 7-day log filtering, retention caps, and webhook deduplication keys.
- `src/telegram.js` — Telegram `sendMessage` (HTML escaping, 4000-character chunking, plain-text retry on `400`) and `sendChatAction` helpers.
- `wrangler.example.jsonc` — Template Wrangler configuration with a placeholder `MENTOR_KV` ID, `AI` binding, `LLM_MODELS` fallback chain, and Sunday cron trigger.
- `wrangler.jsonc` — Deployment Wrangler configuration containing only the `MENTOR_KV` binding ID, `AI` binding, Sunday cron trigger, and non-secret `LLM_MODELS` var.
- `.dev.vars.example` — Template environment variables for local `wrangler dev`.
- `.gitignore` — Excludes `.dev.vars`, `.wrangler/`, `node_modules/`, and `corpus/`.
- `LICENSE` — Repository license.

---

## Self-Hosting Setup

1. **Create a Telegram bot:** Message `@BotFather`, run `/newbot` to get `TELEGRAM_BOT_TOKEN`, and run `/setjoingroups` → `Disable` so nobody can add your private mentor bot to a group. Look up your numeric user chat ID for `ALLOWED_CHAT_ID`, and generate a random webhook token containing **only** `A-Z`, `a-z`, `0-9`, `_`, and `-` (`1–256` chars) for `TELEGRAM_SECRET_TOKEN`.
2. **Create `MENTOR_KV` and configure Wrangler:**
   ```bash
   cp wrangler.example.jsonc wrangler.jsonc
   npx wrangler kv namespace create MENTOR_KV
   ```
   Paste the returned namespace `id` into `wrangler.jsonc` under `kv_namespaces`. The `"ai": { "binding": "AI" }` block enables Cloudflare Workers AI automatically (10,000 free Neurons/day, no key needed). Customize `"LLM_MODELS"` under `"vars"` using comma-separated `groq:<model>` or `cf:<model>` entries (defaults to `groq:openai/gpt-oss-120b,groq:openai/gpt-oss-20b,cf:@cf/meta/llama-3.3-70b-instruct-fp8-fast,cf:@cf/meta/llama-3.1-8b-instruct`). For local testing, copy `.dev.vars.example` to `.dev.vars`.
3. **Upload Worker secrets:**
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put ALLOWED_CHAT_ID
   npx wrangler secret put GROQ_API_KEY
   npx wrangler secret put TELEGRAM_SECRET_TOKEN
   ```
   *(If you skip `GROQ_API_KEY`, the bot still runs immediately using Cloudflare Workers AI.)*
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
5. **Verify locally (optional):** To test the Sunday weekly audit handler without waiting for Sunday:
   ```bash
   npx wrangler dev --test-scheduled
   curl "http://localhost:8787/cdn-cgi/local/scheduled?cron=30+14+*+*+SUN"
   ```

*(If you ever change your Cloudflare `workers.dev` subdomain, re-run `setWebhook` with the new URL—Telegram does not update it automatically.)*

---

## Privacy & Security

- **Single-user chat lock:** Any update whose `message.chat.id` does not match `String(env.ALLOWED_CHAT_ID)` returns `200 OK` silently with zero KV writes or LLM calls.
- **Constant-time webhook auth:** Every `POST` request verifies `X-Telegram-Bot-Api-Secret-Token` against `env.TELEGRAM_SECRET_TOKEN` using constant-time SHA-256 digest comparison (`401` on mismatch).
- **Retry deduplication:** Processed `update_id` values are stored in `MENTOR_KV` as `seen_<update_id>` with a 300-second TTL so Telegram retries never trigger duplicate replies.
- **Private KV memory:** All personal goals, context, logs, learned rules, and conversation turns stay inside your private Cloudflare KV namespace (`MENTOR_KV`), never in Git.
- **Zero-training inference:** Both GroqCloud and Cloudflare Workers AI commit not to train on API prompts or outputs on their free tiers.
- **Zero-secret logging:** API keys, bot tokens, and webhook secrets are never logged—failover diagnostics print only provider/model IDs and HTTP status codes.

---

## Photo Attribution

Hero banner portrait adapted from [Naval Ravikant in 2011](https://commons.wikimedia.org/wiki/File:Naval_Ravikant_in_2011.jpg) by Kris Krug via Wikimedia Commons, licensed under [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/).
