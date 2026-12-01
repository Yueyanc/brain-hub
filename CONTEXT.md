# Brain Hub — Domain Context & Architectural Invariants

> Single source of truth for vocabulary, boundaries, and non-negotiable engineering invariants.

## 1. Domain Glossary

- **Task**: A unit of work displayed on the 3-column Kanban board (`planned` | `in_progress` | `done`), ordered by integer `position` within each column. Can originate from `manual` (web UI), `chat` (Brain Chat), `feishu` (bot/IM message), or `trigger` (spawned by another completed task).
- **TaskTrigger**: A declarative post-completion rule attached to a `Task` (`event: 'on_complete'`).
  - Kinds:
    - `notify_feishu`: Send a message to a specific Feishu user or group chat as `user` or `bot`.
    - `run_ai_agent`: Dispatch a follow-up prompt to the online local Antigravity `brain-node` (or cloud AI engine).
    - `create_followup_task`: Spawn a downstream `Task` card in `planned` (or `in_progress`).
    - `webhook`: POST structured JSON payload to an HTTP endpoint.
  - Execution modes:
    - `confirm` (default): Transitioning a task to `done` creates a `pending_confirm` `TriggerRun` and opens the confirmation drawer so the user can review/edit before executing.
    - `auto`: Transitioning a task to `done` executes immediately in the background with toast feedback.
- **TriggerRun**: An immutable audit + execution record of one `TaskTrigger` firing. Carries a unique `idempotencyKey`.
- **ChannelAdapter**: Narrow interface isolating external IM channels (`feishu` today, `wecom` tomorrow) from core domain logic.
- **BrainNode**: An outbound WebSocket client (`apps/node-agent` / Antigravity Sidecar) connecting from the user's workstation to Brain Hub using `NODE_TOKEN`. Never proxies Google OAuth credentials; only receives task/chat turn instructions and returns results.
- **BrainSession / BrainTurn**: Persistent conversation threads in the Brain Chat drawer, optionally linked to a local `antigravityConversationId`, citing specific `Task` IDs, and grounded with FTS5/CJK search hits from synced Feishu messages & docs.
- **FeishuSyncService / Knowledge Base**: Dual-mode Feishu ingestion engine (`@larksuiteoapi/node-sdk` `WSClient` in OpenAPI mode, `lark-cli event consume` in local mode, plus cursor-based incremental polling for whitelisted chats & cloud docs). Persists `feishu_messages`, `feishu_docs`, `feishu_doc_chunks`, and `sync_cursors` in SQLite (Migration v2) and auto-extracts actionable requests into Kanban tasks with pre-bound confirmable reply triggers.

## 2. Core Invariants

1. **Single Contract Source (`@brain-hub/protocol`)**:
   All REST DTOs, SSE events, and Hub ↔ Node WSS frames are validated by Zod schemas in `packages/protocol`. Never duplicate shapes across packages.
2. **Domain-Scoped Modules Only**:
   No catch-all `utils.ts`, `helpers.ts`, or `common.ts` files. Every module owns one concrete responsibility.
3. **Idempotent & Atomic Trigger Execution**:
   - Dragging a task `done → in_progress → done` must NEVER re-notify a recipient if a run for that trigger already `succeeded` or is `running`.
   - Dragging a task back out of `done` cancels any still-`pending_confirm` run so re-completing later cleanly prompts again.
   - Confirming a `pending_confirm` run uses an atomic SQL CAS update (`WHERE id = ? AND status = 'pending_confirm'`) so double-clicks or concurrent tabs can never double-send.
   - Explicit re-runs allocate a new manual idempotency key.
4. **Decoupled Mutations & External Side Effects**:
   Task CRUD and drag transitions commit synchronously to SQLite and broadcast SSE immediately; external calls (Feishu API, webhooks, Antigravity node turns) execute asynchronously and report status back via `trigger.run.updated` SSE events.
5. **Generation-Isolated Node Registry**:
   Every WebSocket connection from a `BrainNode` receives a monotonically increasing `generation`. Closing an older socket must never evict a newer active connection for the same `nodeId`.
6. **Single-Point Authentication**:
   All `/api/*` routes (except `/api/health` and `/api/auth/*`) pass through the central auth guard. Node WebSocket upgrades verify `NODE_TOKEN` before registering.

## 3. Monorepo Layout

- `packages/protocol`: Zod schemas & TypeScript contracts.
- `packages/db`: Node 24 built-in `node:sqlite` (WAL + FTS5), versioned migrations, and domain repositories.
- `apps/server`: Fastify + `ws` control plane, trigger workflow engine, Feishu adapter, SSE broadcaster, and static web hosting.
- `apps/web`: React 19 + Vite + Tailwind CSS v4 3-column Kanban workspace, trigger confirmation drawer, Brain Chat drawer, and settings modal.
- `apps/node-agent`: Outbound WSS client bridging Brain Hub turns to local Antigravity (`ConversationService` / `agentapi` + transcript reader).
