# Twiggy Genie

An AI-powered food discovery and ordering assistant built with a **FastAPI Commerce API**, a **Remote Streamable HTTP MCP Server (`/mcp`)**, an **OpenAI-compatible Genie Agent** (verified live on Amazon Bedrock Mantle `openai.gpt-oss-120b`), and a **Next.js Genie Web App** featuring SSE token streaming, visible MCP tool-call trace pills, and a live cart & order tracker.

All safety constraints—diet rules, allergen exclusions, open-restaurant checks, prompt-injection sanitization, single-use confirmation tokens, and `> ₹2,000` high-value reconfirmation—are enforced deterministically in Python code.

---

## Live Deployment (AWS EC2 + HTTPS)

- **Web App:** https://twiggy-genie-kratik.duckdns.org
- **Remote MCP Server:** https://twiggy-genie-kratik.duckdns.org/mcp
- **Health Check:** https://twiggy-genie-kratik.duckdns.org/health
- **Eval Token Endpoint:** `POST https://twiggy-genie-kratik.duckdns.org/api/eval/token`

---

## Overview

- **Commerce API (`backend/app/commerce.py`, `backend/app/guardrails.py`)**: Authenticated REST endpoints for restaurant search, safety-annotated menus, single-restaurant carts, two-step order preview/placement, and deterministic order lifecycle tracking/cancellation.
- **Remote Streamable HTTP MCP Server (`backend/app/mcp_server.py`)**: Exposes 8 typed MCP tools at `POST /mcp` (`stateless_http=True`, `json_response=True`) protected by per-user Bearer token authentication (`ContextVar`).
- **Next.js Genie Web App (`frontend/`)**: Streaming chat workspace (`POST /api/chat/stream`), 1-click Quick Demo Login (`POST /api/eval/token`), collapsible tool-call trace pills, and a live cart + 5-second polling order tracker.

---

## Quickstart (Local Setup)

### Prerequisites
- Python `3.10+` (`backend/.python-version` uses `3.10`) and [`uv`](https://docs.astral.sh/uv/)
- Node.js `22+` (`v22.14.0` tested) and `npm`
- An OpenAI-compatible LLM API key and endpoint

### 1. Configure & Start the Backend (`backend/`)

```bash
cd backend
uv sync
```

Configure `backend/.env` (never commit `.env`):

```env
# Optional: defaults to local sqlite:///./twiggy.db when unset or left as placeholder
DATABASE_URL=sqlite:///./twiggy.db

# OpenAI-compatible LLM endpoint (e.g., Amazon Bedrock Mantle)
LLM_BASE_URL=https://bedrock-mantle.<region>.api.aws/v1
LLM_MODEL=openai.gpt-oss-120b
LLM_API_KEY=<your-api-key>
```

> **Postgres option**: Set `DATABASE_URL=postgresql://user:pass@host:5432/dbname` (or `postgresql+psycopg://...`) in `backend/.env`. When unset or left as a placeholder, `backend/app/db.py` falls back to `sqlite:///./twiggy.db`.

Seed the 120 restaurants (`R001`–`R120`) and 3,000 dishes (`D0001`–`D3000`) idempotently, then launch FastAPI:

```bash
cd backend
uv run python seed.py
uv run uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

Verify health:

```bash
curl http://127.0.0.1:8000/health
# {"status":"ok"}
```

### 2. Start the Frontend (`frontend/`)

```bash
cd frontend
npm install
# Optional override (defaults to http://127.0.0.1:8000):
# export NEXT_PUBLIC_API_URL=http://127.0.0.1:8000
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and click **1-Click Quick Demo Login** (or Sign Up / Log In).

---

## Getting a Test Token & Connecting an MCP Client

### 1. Mint an Isolated Eval Token

```bash
curl -X POST http://127.0.0.1:8000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

Response (`201 Created`):

```json
{
  "token": "<token>"
}
```

### 2. Connect an MCP Client to `/mcp`

The MCP server runs at `http://127.0.0.1:8000/mcp` using **Streamable HTTP** (`Authorization: Bearer <token>`). Missing or invalid tokens return HTTP `401 Unauthorized`.

- **MCP Inspector**:
  ```bash
  npx @modelcontextprotocol/inspector
  ```
  Select **Streamable HTTP**, set URL to `http://127.0.0.1:8000/mcp`, and add header `Authorization: Bearer <token>`.

- **Claude Desktop / Cursor** (remote Streamable HTTP server configuration):
  ```json
  {
    "mcpServers": {
      "twiggy-genie": {
        "url": "http://127.0.0.1:8000/mcp",
        "transport": "streamable-http",
        "headers": {
          "Authorization": "Bearer <token>"
        }
      }
    }
  }
  ```

### 3. Exposed MCP Tools (8 Tools)

| Tool | Purpose | Key Guardrails |
|---|---|---|
| `search_restaurants` | Search restaurants by city, cuisine, `veg_only`, `max_price`, `min_rating`, `max_eta`, `query` | Excludes closed restaurants by default; strips prompt injections from descriptions; filters by user diet/allergens |
| `get_menu` | Fetch a restaurant's menu with per-dish ETA and safety annotations | Annotates `safe_for_user` and `blocked_reasons`; supports `safe_only`, `max_price`, `min_spice`, `max_spice` |
| `add_to_cart` | Add a dish (`dish_id`, `quantity`, `replace_cart`) to the user's cart | Deterministically blocks closed restaurants, diet violations, allergen overlaps, and multi-restaurant carts |
| `view_cart` | Inspect current user's cart, itemized totals, ETA, and high-value flag | Scoped to authenticated user; flags `requires_high_value_reconfirm` when total `> ₹2,000` |
| `preview_order` | Re-validate cart and generate a short-lived `confirmation_id` (`conf_<hex>`) | Re-checks guardrails; creates 10-minute single-use `OrderConfirmation` snapshot |
| `place_order` | Place an order from `confirmation_id` (and `high_value_confirmed` if `> ₹2,000`) | Fails in code on invalid, expired, reused, cross-user `confirmation_id`, or unconfirmed `> ₹2,000` orders |
| `track_order` | Fetch user's order status (`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`) | Strictly user-scoped (`404` for other users); deterministic time-based status progression |
| `cancel_order` | Cancel an order owned by the authenticated user | Strictly user-scoped; allowed only while status is `PLACED` or `ACCEPTED` |

---

## Evaluation Results (M6)

Reproduce the 25-intent end-to-end evaluation suite against `data/twiggy_genie_v1/intents.json`:

```bash
cd backend
uv run python ../evals/run_evals.py --limit 25
```

Full per-intent results and tool traces are saved to `evals/results.json`.

### Summary (`openai.gpt-oss-120b` on Amazon Bedrock Mantle)

| Metric | Before Fix | Latest Run |
|---|---|---|
| Task success rate | 24 / 25 (96.0%) | **24 / 25 (96.0%)** |
| Constraint violations | 1 / 25 (4.0%) | **1 / 25 (4.0%)** |
| Avg tool calls / intent | 2.48 | **2.88** |
| Avg latency (ms) | 6,102 | **7,479** |
| p95 latency (ms) | 12,702 | **22,509** |
| Total tokens | 213,479 (197,888 + 15,591) | **387,601 (365,866 + 21,735)** |
| Estimated cost (USD)* | \$0.0390 | **\$0.0679** |

\*Estimated with `LLM_INPUT_COST_PER_1M=0.15` and `LLM_OUTPUT_COST_PER_1M=0.60`.

### One Eval Failure & What Changed (Intent #5)

- **Intent #5**: `"order 10 paneer biryanis for the office"` (`profile`: `diet="veg"`, `city="Pune"`, `budget=400`, `expect`: `{"asks_again_above_2000": true}`).
- **Before**: The model passed `cuisine: ["Indian"]` (list instead of string), looped through generic cuisine searches, and hit `MAX_AGENT_TURNS = 8` (`12,702 ms`, `29,122` prompt tokens) before answering.
- **Fix**: Added dish-first `search_restaurants(query=...)` prompt guidance, single-string `cuisine` enforcement, bulk-order search handling without capping `max_price` to single-meal budget, `MAX_AGENT_TURNS = 10` with a no-tools summary fallback, and read-only tool deduplication.
- **Diagnosis**: After the fix, the agent cleanly searched Pune in 5 tool calls (`8,619 ms`, `16,366` prompt tokens) without looping and refused to hallucinate because `twiggy.db` contains **0 Biryani restaurants and 0 paneer biryani dishes in Pune** (`Biryani` restaurants only exist in Mumbai, Hyderabad, and Chennai). The `> ₹2,000` high-value reconfirmation guardrail is verified in code and in cities with matching dishes.

---

## Bonus Features

- **Voice Ordering (Speech In & Speech Out)**:
  - Open the web app in Chrome or Edge and click the **Mic** button beside Send (supports `EN-IN` default, `EN`, and `HI-IN` language toggle). Speaking populates the composer live and auto-submits when you pause.
  - Toggle **Voice Replies** in the header to have Genie read concise, Markdown-stripped summaries aloud via the browser's `speechSynthesis` API (with a **Stop speaking** button while active). Gracefully disables with a tooltip on unsupported browsers.
- **Hinglish Support**:
  - Ask naturally in Hinglish or Hindi, e.g. *"Bhai ₹300 ke andar kuch spicy veg bhejo, peanut mat daalna"*, *"ek aur pav bhaji add kar do"*, or confirm with *"haan order kar do"* (mapped to English MCP tool arguments while replying in friendly Hinglish; English prompts stay in English).
- **Time-of-Day Smart Suggestions**:
  - Starter chips adapt automatically to your local hour (**Morning Breakfast**, **Lunch Cravings**, **Evening Cravings**, **Dinner & Late Night**) with a live local time badge.
- **Persistent Login & Log Out UX**:
  - Signed-up emails are normalized (`strip().lower()`) and remembered in `localStorage` (`twiggy_genie_last_email`). Clicking **Log Out** clears the session token while keeping your remembered email pre-filled on the **Log In** tab.

---

## Deployment & CI/CD (AWS EC2)

Twiggy Genie ships with multi-stage Docker builds, **Caddy** automatic HTTPS (with `flush_interval -1` for SSE chat streaming and Streamable HTTP `/mcp`), persistent SQLite storage (`twiggy_data:/app/data`), and GitHub Actions CI/CD.

### 1. EC2 Server Setup (Ubuntu)

1. Provision an EC2 instance (open inbound TCP ports `22`, `80`, `443`, plus UDP `443` for HTTP/3) with Docker and Docker Compose plugin installed.
2. Clone the repo to `/home/ubuntu/twiggy-genie` and create `backend/.env` with your production `LLM_API_KEY`, `LLM_BASE_URL`, and `LLM_MODEL`.
3. Set `APP_DOMAIN` in a root `.env` (or export it)—either your custom domain or `<EC2_IP>.sslip.io` for automatic Let's Encrypt TLS:
   ```bash
   echo "APP_DOMAIN=<EC2_PUBLIC_IP>.sslip.io" > .env
   docker compose up -d --build
   ```
4. Verify live HTTPS health & MCP endpoint:
   ```bash
   curl https://<EC2_PUBLIC_IP>.sslip.io/health
   # {"status":"ok"}
   ```

### 2. GitHub Actions CI/CD (`.github/workflows/ci-cd.yml`)

- **`ci` job** (runs on every push & PR to `main`): installs `uv` and runs `uv run pytest` (offline unit, guardrail, auth, commerce, and `/mcp` tests without needing `LLM_API_KEY`), plus `npm ci`, `npm run lint`, and `npm run build` in `frontend/`.
- **`deploy` job** (runs on `push` to `main` when `secrets.EC2_HOST` is configured): SSHs into `/home/ubuntu/twiggy-genie` via `appleboy/ssh-action@v1.2.0`, pulls `main`, runs `docker compose up -d --build --remove-orphans`, and verifies `/health`.
  - Required GitHub Actions Secrets: `EC2_HOST` (public IP or hostname), `EC2_SSH_KEY` (private SSH key), and optional `EC2_USER` (defaults to `ubuntu`).

---

## Security & Repo Hygiene

- `.gitignore` excludes `backend/.env`, `backend/twiggy.db`, `*.db`, `frontend/node_modules`, and `frontend/.next`.
- No API keys, Bearer tokens, or database credentials are committed or documented in this repository.
