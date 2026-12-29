# Hotel Rate Comparator using Temporal Workflows

A clean full-stack application that compares hotel rates across multiple suppliers in parallel using **Temporal Workflows**, **Node.js + Express (TypeScript)**, **React (Vite + TypeScript)**, and **Jest**.

- **Open/Closed by design:** Add a new supplier in one object inside `backend/src/config.ts`. Change price/tie-break rules in 3 lines inside `backend/src/utils/compare.ts`.

---

## Folder Structure

```text
.
├── backend/
│   ├── src/
│   │   ├── api/server.ts          # Express API (/health, POST /api/search-hotels) + mock routes
│   │   ├── mock/suppliers.ts      # /supplierA/hotels & /supplierB/hotels simulation endpoints
│   │   ├── temporal/
│   │   │   ├── activities.ts      # Outbound HTTP calls, smart retries, cancellation propagation
│   │   │   ├── worker.ts          # Temporal Worker polling the task queue
│   │   │   └── workflows.ts       # Parallel Promise.allSettled orchestration
│   │   ├── utils/
│   │   │   ├── compare.ts         # Pure price-comparison & deterministic tie-breaking logic
│   │   │   └── validation.ts      # City trimming, date validation, hotel payload sanitizing
│   │   ├── config.ts              # Centralized supplier list, 5s timeouts, retry policy
│   │   └── types.ts               # Shared TypeScript interfaces
│   ├── tests/                     # Jest unit, activity, workflow, and API tests
│   ├── jest.config.js
│   ├── package.json
│   └── tsconfig.json
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   │   ├── ResultCard.tsx     # Winner card, empty state, error state, supplier breakdown
│   │   │   └── SearchForm.tsx     # Form + validation + Cancel button + optional demo panel
│   │   ├── App.tsx                # Fetch lifecycle + AbortController cancellation
│   │   ├── main.tsx               # React entrypoint
│   │   ├── styles.css             # Minimal clean CSS (no framework bloat)
│   │   └── types.ts               # Frontend API response interfaces
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   └── vite.config.ts             # Vite dev server proxying /api -> Express
├── docker-compose.yml             # Optional Temporal dev server container
├── .env.example                   # Environment variable template
└── package.json                   # Root workspace scripts
```

---

## Prerequisites

- **Node.js 22 LTS** recommended (`.nvmrc` is set to `22`). Temporal TypeScript SDK v1.28+ supports Node `>=20.3.0`.
- **npm 10+**
- **Temporal Dev Server** (choose **Option A** or **Option B** below).

---

## Exact Step-by-Step Setup

### 1. Install Dependencies

From the repository root:

```bash
npm install
```

### 2. Configure Environment (Optional)

Copy `.env.example` to `.env` if you want to customize ports, Temporal address, or task queue:

```bash
cp .env.example .env
```

Default values work out of the box for local development:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` | Express API & mock supplier port |
| `TEMPORAL_ADDRESS` | `localhost:7233` | Temporal gRPC server address |
| `TEMPORAL_NAMESPACE` | `default` | Temporal namespace |
| `TEMPORAL_TASK_QUEUE` | `hotel-rate-search` | Shared task queue name |
| `SUPPLIER_BASE_URL` | `http://localhost:4000` | Base URL for mock supplier endpoints |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed frontend origin |
| `VITE_API_BASE_URL` | `http://localhost:4000` | Vite dev server proxy target |

### 3. Start the Temporal Dev Server

**Option A — Temporal CLI (Recommended):**

```bash
# macOS (Homebrew)
brew install temporal

# Start Temporal server (gRPC on :7233, Web UI on :8233)
temporal server start-dev
```

**Option B — Docker Compose:**

```bash
docker compose up -d
```

Open the Temporal Web UI at `http://localhost:8233` to inspect running and completed workflows.

### 4. Start Frontend, Backend API, and Temporal Worker

Run all three together from the root directory:

```bash
npm run dev
```

Or run them in separate terminals if you prefer separate logs:

```bash
npm run dev:backend   # Express API + mock suppliers on http://localhost:4000
npm run dev:worker    # Temporal Worker polling "hotel-rate-search"
npm run dev:frontend  # React UI on http://localhost:5173
```

Verify the API is up:

```bash
curl http://localhost:4000/health
```

Then open `http://localhost:5173` in your browser!

---

## Available Root Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Runs Express API, Temporal Worker, and React Frontend together |
| `npm run dev:backend` | Runs Express API + mock supplier routes with hot reload |
| `npm run dev:worker` | Runs Temporal Worker with hot reload |
| `npm run dev:frontend` | Runs Vite React dev server |
| `npm run test` | Runs the complete Jest test suite (unit, activity, workflow, API) |
| `npm run typecheck` | Runs `tsc --noEmit` across backend and frontend |
| `npm run build` | Compiles backend TypeScript and builds frontend production bundle |

> **Note:** Running `npm run test` does **not** require a separately running Temporal server — workflow tests spin up Temporal's built-in ephemeral test server via `@temporalio/testing`.

---

## Tested Scenarios

All 10 mandatory scenarios and extra edge cases are automated in `backend/tests/`:

| # | Scenario | Expected Outcome | Where Tested |
| --- | --- | --- | --- |
| 1 | Supplier A cheaper | Return Supplier A's hotel | `compare.test.ts`, `workflows.test.ts` |
| 2 | Supplier B cheaper | Return Supplier B's hotel | `compare.test.ts`, `workflows.test.ts` |
| 3 | Both return same rate (Tie) | Deterministic tie-break: Supplier A wins | `compare.test.ts`, `workflows.test.ts` |
| 4 | Supplier A fails, B succeeds | Return Supplier B's hotel | `compare.test.ts`, `workflows.test.ts` |
| 5 | Both suppliers fail | Return structured error (HTTP 502) | `compare.test.ts`, `workflows.test.ts`, `api.test.ts` |
| 6 | One returns empty `[]` | Use the available result | `compare.test.ts`, `workflows.test.ts` |
| 7 | Both return empty `[]` | Return `"No hotels found"` | `compare.test.ts`, `workflows.test.ts`, `api.test.ts` |
| 8 | One supplier takes >5s | Timeout/cancel slow activity at 5s; return fast result | `workflows.test.ts` |
| 9 | Supplier A fails 2x then succeeds | Succeeds on attempt 3 (`maximumAttempts: 3`) | `workflows.test.ts`, `api.test.ts` |
| 10 | User cancels mid-way | Stops workflow gracefully & cancels in-flight activities | `workflows.test.ts`, `activities.test.ts`, `api.test.ts` |
| + | Non-retryable 4xx / malformed JSON | Fails on attempt 1 without wasting retries | `activities.test.ts`, `workflows.test.ts` |
| + | Negative/invalid hotel prices | Filtered out safely without crashing | `compare.test.ts`, `activities.test.ts` |
| + | Missing city / bad dates | Rejected with HTTP 400 + inline form validation | `compare.test.ts`, `api.test.ts` |
| + | Client disconnect / tab close | Triggers `workflowHandle.cancel()` on backend | `api.test.ts` |

### Quick Demo Examples

In the browser (`http://localhost:5173`), default cities produce deterministic rates:
- `Delhi` &rarr; Supplier A cheaper (₹4,200 vs ₹4,650)
- `Mumbai` &rarr; Supplier B cheaper (₹5,100 vs ₹5,800)
- `Goa` &rarr; Exact tie (₹6,500 vs ₹6,500 &rarr; Supplier A wins)

Expand **Demo Simulation Options (Optional)** in the form to simulate `slow` (>5s), `flaky` (2x fail then succeed), `error` (HTTP 500), `empty` (`[]`), `bad-request` (HTTP 400), `malformed` JSON, or `invalid-prices`.

Or hit mock suppliers directly with `curl`:

```bash
curl "http://localhost:4000/supplierA/hotels?city=Delhi&mode=slow&delayMs=7000"
curl -H "x-mock-mode: flaky" "http://localhost:4000/supplierA/hotels?city=Delhi"
curl "http://localhost:4000/supplierB/hotels?city=Mumbai&mode=empty"
```

---

## Known Limitations & Assumptions

- **Currency:** All prices are assumed to be in **INR** (`₹`). No live currency conversion is performed.
- **Comparison rule:** Compares the **cheapest single hotel offer overall** across all suppliers rather than grouping identical hotels across suppliers by canonical ID.
- **Tie-breaking:** When prices are equal, lower supplier `priority` wins (`Supplier A` has `priority: 1`, `Supplier B` has `priority: 2`), followed by `supplierId`, then `hotelId` for total determinism.
- **Activity timeout budget:** Both `startToCloseTimeout` and `scheduleToCloseTimeout` default to `5 seconds`. Fast transient 500 retries (200ms + 400ms backoff) finish well inside 5 seconds, while a supplier hanging past 5 seconds stops immediately at 5 seconds rather than retrying for 15 seconds.
- **Mock supplier state:** The `flaky` simulation counter is stored in memory inside `backend/src/mock/suppliers.ts` and resets automatically after the succeeding request or when the API restarts.
- **No persistence or authentication:** This demo focuses on Temporal workflow orchestration, resilience, cancellation, and clean code structure; there is no database or user auth layer.
- **Test coverage note:** Mock supplier tests and activity cancellation tests run against real local HTTP sockets, while Temporal workflow tests use Temporal's time-skipping test server (`@temporalio/testing`).
