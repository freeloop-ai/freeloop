# freeloop

TypeScript microkernel rewrite of [FreeHand](https://github.com/microsoft/FreeHand)'s minimal model-facing agent harness — keeping the model-facing loop razor-thin (~200-word prompt, single `bash` tool, self-editable `$FREELOOP_SESSION/transcript.json`, per-turn meter) while shipping production host-side capabilities as decoupled pluggable modules.

## Design Principle: Closed-to-Change Microkernel

`src/core/` is **closed to modification** and strictly forbidden from importing any business module under `src/modules/` (enforced by automated architecture tests):

- **`src/modules/detached-jobs/`** — Live inspection, incremental polling (`freeloop jobs poll --wait`), and process-group control for long-running bash commands detached to background on user `steer`.
- **`src/core/`** — Minimal ReAct loop, `transcript.json` SHA-256 self-edit adoption & `last_good` rollback, ~200-word descriptive prompt, and typed `FreeLoopModule` extension points.
- **`src/modules/discovery-router/`** — Pi-aligned provider authentication (`~/.freeloop/auth.json`, `freeloop login/logout`) and custom model catalog (`~/.freeloop/models.json`, `freeloop models`, plus standard provider env vars) with unprefixed provider IDs, Virtual Models, and cooldown failover with prompt-cache sticky affinity.
- **`src/modules/sandbox-guard/`** — Codex-inspired OS native zero-container sandbox (Linux `bwrap` / macOS `sandbox-exec`), shell environment secret stripping, output secret masking, and static + extensible guardian command checks.
- **`src/modules/tree-session/`** — Pi-inspired append-only JSONL tree sessions (`checkout`, sibling branches, `fork`).
- **`src/modules/meter-xray/`** — Per-turn token/cache/cost/elapsed meter and Context Edit X-Ray timeline.
- **`src/modules/protocol-acp/`** — ACP v1 NDJSON server over stdio for editors & workbenches (Zed, JetBrains, Orca, T3, BotMux), including live `session/set_model` and `session/set_config_option` (`model`, `reasoning_effort`). `session/prompt` and `session/steer` preserve ACP `resource_link` blocks in order as JSON text references, including the name and URI. The ACP adapter does not open the target. History replay returns these references as text.
- **`src/modules/protocol-daemon/`** — Daemon-first control plane (HTTP JSON-RPC + SSE event streams on TCP or Unix socket) for multi-client observation and takeover.
- **`src/modules/protocol-im/`** — Host-agnostic IM / chat-bridge event adapter (`progress`, `tool_activity`, `approval_required`, `context_pruned`, `final`, `error`).
- **`src/modules/mcp-bridge/`** — Host-side MCP client & bridge (`stdio` + Streamable HTTP/SSE + OAuth token refresh) with progressive-disclosure `freeloop mcp` CLI, authenticated loopback/daemon RPC, and ACP `mcpServers` support.
- **`src/modules/user-instructions/`** — Optional user-global `~/.freeloop/AGENTS.md` (`$FREELOOP_HOME/AGENTS.md`, following symlinks) snapshotted once per session to preserve prompt cache stability (zero overhead when absent).
- **`src/modules/multimodal/`** — Multimodal image input support (local PNG/JPEG/GIF/WEBP files, `file://`, `data:`, and HTTP(S) URLs) across `openai-responses`, `openai-chat`, and `anthropic-messages`, exposed via CLI `--image`, ACP v1 `image` blocks (`promptCapabilities.image = true`), and Daemon `images`.

Feishu replaces Linux and macOS home prefixes such as `/home/alice` and `/Users/alice` with `~` and masks recognizable credentials in card text, native progress events, and outbound messages before display. Progress cards show assistant prose after the model turn completes so that credentials split across streaming updates can be recognized. Personal-send confirmation shows the masked message that will be sent.

The Feishu bridge learns names from admitted chats in memory. For persistence across restarts, pass `--mentions-file <path>` to `freeloop feishu start` or `up`. Use a separate private JSON file per bot profile. It stores chat IDs, participant open IDs, names and aliases. Ambiguous names stay as plain text.

### Context meter

`ctx` uses the latest valid provider total (or input, cache reads, cache writes and output summed once) plus estimates for subsequent messages. Without a valid baseline, including after a history rewrite, the meter estimates the current prompt, tools and messages. Text uses roughly four characters per token and each image counts as 1,200 estimated tokens regardless of encoding. The separate cold-replay warning tracks serialized bytes. Estimates do not affect billing or cache statistics.

## Releases

Use Node.js 22 or later. Install the published CLI package from npm (the command name stays `freeloop`):

```bash
npm install --global @freeloop-ai/cli &&
  freeloop --version
```

Or install directly from a GitHub Release tarball (set `tag` to a listed tag from `gh release list`, for example `v0.1.0`):

```bash
tag=v0.1.0
archive="freeloop-ai-cli-${tag#v}.tgz"
gh release download "$tag" --pattern "$archive" &&
  npm install --global "./$archive" &&
  freeloop --version
```

If no release is available yet, [build from source](#from-source).

Maintainers publish by pushing a `vX.Y.Z` (or prerelease `vX.Y.Z-rc.N`) tag pointing to a commit on `main` whose `package.json` version matches the tag. The release workflow builds and tests that commit, smoke-tests the `@freeloop-ai/cli` tarball (verifying the `freeloop` binary and package exports), publishes `@freeloop-ai/cli` to npm with provenance via npm Trusted Publishing (`latest` for stable tags, `next` for prereleases), and attaches the verified tarball to the GitHub Release.

## Quick Start

After installation, run `freeloop` in a terminal. If no providers are configured, FreeLoop offers OAuth or API key login, lets you save a default model in `~/.freeloop/settings.json`, and opens the REPL. Press Enter at the model prompt to keep automatic selection.

By default, a run has no turn limit. To bound unattended runs, pass `--max-turns 100` or set `"maxTurns": 100` in `~/.freeloop/settings.json`. The CLI flag takes precedence. Each model turn counts once, including the final reply, even when it requests multiple tools.

For a guided environment check, run `freeloop init`. It checks the runtime, sandbox and providers, offers login when needed, and can create a starter `~/.freeloop/models.json` for a local server. Existing catalogs are preserved. A configured local provider can work without an API key.

When interactive `freeloop init` needs a provider, press Enter at **Log in now?** for the full list. Two shortcuts can appear. Neither is selected by default.

- **`c` — OpenAI Codex.** If the Codex executable or configuration is present, go straight to browser or device-code authorization for FreeLoop. Detection does not run Codex, read its credentials or imply an active login.
- **`a` — Agent Plan.** Without an existing catalog or saved Agent Plan credential, init checks `http://127.0.0.1:42532/v1/models` without credentials. Choose `a` only if you trust the displayed local gateway to receive prompts. This creates `models.json` with a snapshot of its `agent-plan/` chat models. Keep that gateway running for inference. FreeLoop does not install or start it. Set `FREELOOP_AGENT_PLAN_PORT` to select another local port or `0` to disable the check.

For scripts, `-p`, ACP and daemon mode, configure a provider first with `freeloop login` or an environment variable such as `OPENAI_API_KEY`. These modes exit with an error when no providers are configured.

### From source

```bash
pnpm install
pnpm run build
pnpm test

# Inspect runtime, OS sandbox backend, and configured providers
node dist/cli.js doctor
node dist/cli.js providers

# Run a headless task inside a Linux bwrap / macOS Seatbelt workspace-write sandbox
node dist/cli.js -p "Inspect this repository and summarize its test setup" --sandbox workspace-write

# Inspect context self-edits and session tree
node dist/cli.js xray <sessionId>

# Run ACP v1 server over stdio or Daemon App-Server
node dist/cli.js acp
node dist/cli.js daemon --port 4180
```

ACP clients can use `session/set_title` to rename a live or stored session without sending a prompt. A rename before the first prompt preserves the working directory for subsequent `--continue` runs.

## Feishu QA for pull requests

Relevant PRs can run shared-room smoke checks for final cards, native replies, and cancellation. The check reports evidence on the PR; contributors do not need access to the room. See [trigger rules and runner setup](scripts/feishu-smoke/README.md).

## Feishu conversations

Supervised deployments can opt into [upgrade result cards](scripts/feishu-host/README.md#5-opt-into-upgrade-result-cards) for hot reloads, cold starts and automatic rollbacks. The optional bridge hook `withTurnContext` carries the originating thread into host tools.

After `freeloop login`, run this from a persistent workspace on Linux or macOS.

```sh
freeloop feishu up
```

`up` (alias `install`) checks `lark-cli`, the profile and the bot open ID before registering a systemd user service or launchd login agent. To set up or verify a bot without starting a service, run `freeloop feishu auth [--profile my-bot]`.

In a terminal, both commands offer to run `npm install -g @larksuite/cli` if `lark-cli` is missing. Installation requires explicit confirmation and a global npm bin directory on `PATH`. If the profile is missing, confirm creation separately and open the displayed authorization link. The command waits while `lark-cli` saves the bot configuration, then verifies the bot open ID. Existing profiles are reused. This authorizes a bot only. Enable and publish the event subscriptions described below in the app console.

`up` also prompts for your Feishu open ID if no chats are wired. Without a terminal, neither command installs software or creates a profile. For unattended setup, configure the profile first and supply a filter or wired chats.

```sh
freeloop feishu auth --profile dev    # Create or verify a named bot
freeloop feishu profile list          # Show the saved selection and any environment override
freeloop feishu profile use dev       # Change the shared lark-cli default
freeloop feishu profile use -         # Return to the previous profile
```

Bot and service commands select the first available value from `--profile`, `LARK_CLI_PROFILE`, `LARKSUITE_CLI_PROFILE`, and the current lark-cli profile. An empty profile list uses `default`. If you previously relied on the literal `default` name, pass `--profile default` to keep targeting it. Profile changes apply to future commands in both CLIs. Running services keep their original profile and log. Use `freeloop feishu status --profile dev` to address one explicitly.

If multiple bots share a chat, give each profile a distinct `--sessions-dir` to keep conversation histories separate. Repeating `up` replaces the startup options for that profile, including filters. The service uses the current directory, Node and CLI paths, `PATH` and optional `FREELOOP_HOME`. Use persistent provider credentials or configure them in the service environment. Rerun `up` if you move the installation.

```sh
freeloop feishu status           # State, PID and recent log lines
freeloop feishu logs -f -n 100   # Follow ~/.freeloop/logs/feishu-<profile>.log
freeloop feishu restart          # Reuse saved options
freeloop feishu stop             # Stop and disable automatic startup
freeloop feishu uninstall        # Remove the service and keep logs
```

The service restarts after exit and starts at login. For Linux startup before login, check user lingering with your administrator. Without a systemd user session or macOS GUI login, use `freeloop feishu start` in the foreground or inside `tmux`. Run `freeloop feishu doctor` to check bot access separately.

Enable the bot, grant permission to receive messages and send replies, configure long connections for `im.message.receive_v1` and `card.action.trigger`, and publish the app. Doctor checks the profile and bot API. Startup requires the bot open ID to distinguish mentions and ignore its own messages. If the CLI omits it, run `npm install -g @larksuite/cli@latest`. Verify event delivery by mentioning the bot and responding to an approval card.

By default only wired chats in `~/.freeloop/chats.json` are accepted, with access limited to their collaborators (empty means all members). For a fresh setup, use `freeloop feishu up --profile my-bot --allow-user <actorId>` with your Feishu open ID. Explicit filters replace bindings. `--allow-user` alone permits those users across chats, `--allow-chat` alone permits all members of those chats, and supplying both requires both to match. Repeat either flag for more IDs. The same checks apply to card clicks.

The default sandbox is `workspace-write` unless disabled in a binding. Use `--no-net` to block shell networking. Commands require card approval. Run `freeloop feishu --help` for paths and overrides. The CLI retries dropped streams with exponential backoff up to 60 seconds and retains recent event IDs. Ctrl-C or SIGTERM stops both streams and cancels outstanding work.

### Reading missed group messages

Other bots can reply without triggering a receive event. In a Feishu CLI group session, the agent can use the standalone Bash command `read_unseen_scope_messages` when a discussion appears incomplete. The command is listed in `freeloop feishu --help` and `FREELOOP_FEISHU_HISTORY_COMMAND`. It takes no arguments, requires normal command approval, and reads as the bot. The active turn determines the thread or group timeline. Treat returned messages as external discussion, including messages from people who cannot start a turn.

The CLI starts turns without listing history. Explicit quotes and attachments still use their usual lookups. The first read covers the latest 50 rows. Repeat while `hasMore` is true to drain batches of up to 20 messages. Subsequent reads stop at the previous read position. Each batch is in chronological order, with recent batches first. The bridge tracks up to 256 scopes in memory and revisits pending cards, including one older card per call. It skips recognized progress cards and returns a changed card again when its visible text changes. Restarting clears the cursors. If Feishu returns `230027`, check `im:message.group_msg` and publish the permission change. The bridge reports this warning at most once every five minutes.

When a reply quotes an image or rich post, `LarkCliMessenger` attaches the quoted images before any images in the reply. If only some images load, quoting the message again retries the missing images. The attachment count covers the images attempted in that turn. Custom messengers can supply `imageKeys` via `getMessage` and implement `downloadResource`.

Embedded hosts retain automatic thread context when their messenger implements `listThreadMessages`. For on-demand reads with `LarkCliMessenger` or `FeishuOpenApiClient`, set `historyMode` to `"on-demand"` and register `createFeishuHistoryModule(context.readUnseenScopeMessages)` in `assembleKernel`'s `extraModules` when the session context supplies the callback. It is available only for groups and runs during an active turn.

### Advanced embedding with connectBot

`FeishuSessionBridge` gives each chat or thread a stable kernel session. The bot updates one Schema 2.0 progress card as tools run, flushes command approvals immediately, and replaces progress with a structured final answer. Send `/stop`, `/model <id>`, or another message to steer or queue work. Model selections from `/model` and the model picker apply to subsequent turns in all threads of that chat. Running turns keep their model. Wired groups save the selection in `ChatBindingStore` (`~/.freeloop/chats.json` by default). New sessions receive it in `context.binding.model`, including after a restart. Direct messages and bridges without wiring keep selections in memory only until the bridge restarts. Hosts can supply `listProviders` and `onImportProvider` to offer `/providers` opt-in buttons.

Native CoT progress messages are enabled by default when supported. Send `/cot` to check the setting, `/cot off` to use progress cards, or `/cot on` to restore native messages. The change applies to subsequent turns across all threads in the chat. Wired groups save it in `chats.json`. Direct messages and bridges without wiring keep it in memory until restart. Reactions, approvals and final replies remain available.

To disable native CoT for every chat, add `--no-native-cot` to `freeloop feishu start`, `up` or `install` (or set `nativeCot: false` on `FeishuSessionBridge`). Chat commands cannot override this setting. Omit the flag on the next `start` or `up` to restore chat preferences.

Configure a bot profile with `freeloop feishu auth` and enable the `im.message.receive_v1` and `card.action.trigger` events for the app. `LarkCliMessenger` uses `lark-cli api` with the configured profile, `--as bot`, and a JSON request on stdin to send, reply to, and patch cards. `LarkCliEventSource` starts a local `lark-cli event consume` process for each stream. If either child exits unexpectedly, the source stops both consumers and reports the exit through `onError` (default: `console.error`). The host controls reconnection and backoff. This works without a public webhook or raw application credentials in the host. `FeishuOpenApiClient` is an optional headless messenger for hosts that manage application credentials directly.

`bridge.attachEventSource(source)` routes messages through raw `onEvent` observation, parsing, authorization, `FeishuInbox` admission and bridge dispatch. Direct `bridge.handleMessage` calls use the same inbox. Supply `botIds` for this bot. With no IDs, no mention qualifies as a self mention. A group command addressed elsewhere stops before the host handler or group wiring. Legacy posts with ambiguous mentions and no original body or structured positions cannot invoke commands. Completing a wiring offer resumes the admitted message internally.

The inbox retains the last 1,024 `(chatId, messageId)` pairs in memory across reconnects. A claim precedes async work and survives handler failure. Missing IDs bypass deduplication. A new bridge or process starts empty. Card callbacks use a separate source-local event ID cache. Standalone `source.start` uses its own inbox. When forwarding to a bridge, pass the original message object to reuse its admission facts. Cloning or serializing creates a fresh input.

```ts
import path from "node:path";
import {
  ApprovalGate, createIMApprovalGuardian, createSandboxGuardModule,
  FeishuSessionBridge, FreeLoopKernel, LarkCliEventSource,
  type FreeLoopKernelOptions, type PersonalTransport,
} from "@freeloop-ai/cli";

export function connectBot(root: string, kernel: FreeLoopKernelOptions, profile: string, botIds: string[],
  authorize: (chatId: string, actorId: string) => boolean, personalTransport?: PersonalTransport) {
  const gate = new ApprovalGate();
  const bridge = new FeishuSessionBridge({
    profile, gate, personalTransport,
    createSession(sessionId) {
      const guardian = createIMApprovalGuardian(gate);
      return new FreeLoopKernel({ ...kernel, sessionId, sessionDir: path.join(root, sessionId),
        modules: [...(kernel.modules ?? []), createSandboxGuardModule({ guardian })],
      });
    },
  });
  bridge.attachEventSource(new LarkCliEventSource({ profile, botIds, authorize, onError: console.error }));
  return bridge; // Call bridge.stop() to close both event consumers.
}
```

For personal messages, inject the account owner's `PersonalTransport`. The host owns the account session and its sending policy. The CLI profile handles bot traffic only. Scope `authorize` to chats and operators permitted to act for that owner. Hosts forwarding events directly to `handleMessage` or `handleCardCallback` must apply the same policy before dispatch.

Call `await bridge.sendAsMe({ sessionId, chatId, to, text })` to resolve a recipient and show the full draft on a bot card. For a thread, also supply `threadId` and the bot reply anchor `replyToMessageId`. The personal message's own reply context uses `replyTo` and `replyInThread`. Pass `ownerActorId` to restrict confirmation to a specific operator. During an active turn the bridge defaults to its sender for drafts and command approvals. The owner can send once, always allow the resolved recipient, or cancel. A new pending draft replaces the previous one for that session. A pending confirmation expires after two minutes by default. The standing allowlist lives in memory on that bridge and can be inspected with `listPersonalTargetAllowlist()` or changed with `revokePersonalTargetAllowlist(id)`.

For headless use, emit ChatBridge events or render a final card locally. `TurnSnapshotTracker` retains the latest 24 steps, six diffs and eight artifacts. Schema 2.0 cards fit a 28,000-byte UTF-8 budget. Personal drafts that cannot be displayed in full fail before confirmation.

```sh
node dist/cli.js run --im-json "Summarize the changes"
node dist/cli.js run --feishu-json "Summarize the changes" > card.json
```

### Peer exchange

A host can attach a `PeerExchangeBroker` to `FreeLoopDaemon` as `peerBroker`. No static peer allowlist is required: supply `defaultChatId` or `chatId` via `peerContext(sessionId)` so any colleague in the same chat can be addressed by name, platform ID, or open chat message (observed participants and optional `resolvePeers` / `peers` entries enrich mention resolution and routing overrides). `peerContext(sessionId)` also supplies the trusted owner and confirmation chat for gated sends. Scoped session credentials can list known peers, ask a question, watch an exchange, or send a one-way message.

```sh
freeloop peer list --json
freeloop peer ask --to reviewer,editor --prompt "Which sections need changes?" --wait-for any --wait-ms 5000
freeloop peer watch --exchange "$exchange_id" --wait-for all
freeloop peer tell --to editor --prompt "The draft is ready."
```

The CLI uses `FREELOOP_DAEMON_URL`, `FREELOOP_DAEMON_TOKEN`, and `FREELOOP_SESSION_ID`, with `--url`, `--token`, and `--from` overrides. A multi-peer ask targets one chat. Continue a thread with `--exchange`. Results include framed external replies and the names of pending peers.

For Feishu, inject `createFeishuPeerTransport({ messenger, personalGate, approvalGate })` and `createFeishuPeerReplySource(messenger)`. Pass the source's `onPeerMessage` and `shouldCapturePeer: msg => broker.shouldCapturePeer(msg)` to the event source. Bind `onPeerWake: (id, item) => daemon.mesh.deliverWake(id, item)` for asynchronous answers. `auto` checks bot membership before choosing a channel. Personal messages use the owner's `PersonalSendGate`, and exceeding the shared budget requires fresh approval even for an allowlisted recipient.

### Session mesh

`src/modules/session-mesh/` coordinates live sessions in one daemon. When the daemon listens on TCP, it sets `FREELOOP_DAEMON_URL`, `FREELOOP_SESSION_ID`, and a unique `FREELOOP_DAEMON_TOKEN` in each session's bash environment. The sandbox guard injects these values after filtering inherited secrets and masks the token in completed bash output. Token-bearing daemon sessions publish the completed tool result and suppress raw bash output chunks. The session CLI uses them automatically. The token permits list, peek, ask, and spawn RPCs under the session's own identity. Existing mesh rules apply, including the restriction on spawning grandchildren.

For administrative access from an external shell, use the TCP URL and admin token printed at daemon startup (`--url` and `--token`). Supply `--from` to select a caller when using the admin token.

```sh
freeloop session list --json
freeloop session spawn --name reviewer --prompt "Review the pending diff"
freeloop session peek reviewer --turns 2
freeloop session ask reviewer "Which files need attention?"
freeloop session ask reviewer --urgent --wait-ms 5000 "Summarize now"
```

Targets accept an ID, unique prefix or unique name. Peek returns up to eight recent prompt/answer pairs, the active prompt and recent notes. It reads `transcript.json` when live history is short. A parent peek consumes matching buffered replies from that child. Asynchronous asks and child reports wake the caller after its current turn, with accumulated replies in one prompt. A positive `--wait-ms` requests a synchronous answer and suppresses the wake even on timeout. Only a direct parent may interrupt a child. An asynchronous child question steers a busy parent when the kernel supports steering. Otherwise the question wakes the parent after its active turn. In both cases the child receives a consult reply. Spawn inherits the parent's working directory unless `--cwd` is given. Use `--no-report-back` for silent completion. Each caller defaults to ten consults and three spawns per rolling hour. Children cannot spawn further children.

Hosts can use `daemon.mesh` or construct a `SessionMesh` with a session factory. Submit ordinary prompts via `mesh.runTurn` to share the serial queue. Pass `meshOptions.dispatchTurn(sessionId, prompt, meta)` to `FreeLoopDaemon` to render wakes through a host UI. The hook owns execution of that wake and returns the kernel's run result. Invoke the host runner directly inside the hook to avoid queuing behind the same wake. The job queue and wake buffer each default to 64 entries per session. A full job queue rejects new work. A full wake buffer evicts its oldest item. Hosts can adjust `maxQueueSize` and `maxWakeBufferSize` and observe failed wake, consult, and spawn turns via `onError`. Live registrations, quotas and pending work last for the daemon's lifetime.

### MCP bridge

`src/modules/mcp-bridge/` connects `freeloop` to external Model Context Protocol (MCP) servers (`stdio` and Streamable HTTP/SSE with optional OAuth 2.0 refresh) without expanding the microkernel's single `bash` tool surface.

- **Configuration**: Auto-loads `~/.freeloop/mcp.json` and `<cwd>/.freeloop/mcp.json` (`mcpServers` / `servers` format), or explicit `--mcp-config <path>` (`FREELOOP_MCP_CONFIG`) and `--mcp-oauth-tokens <path>` (`FREELOOP_MCP_OAUTH_TOKENS`). ACP hosts can also pass `mcpServers` in `session/new` and `session/load` (`agentCapabilities.mcpCapabilities.http = true`).
- **Zero resident context & credential isolation**: Sessions keep the base `systemPrompt` strictly static (no dynamic MCP server list is injected into resident context by default, protecting prompt caches). Capabilities are discovered on demand via `freeloop mcp --help` and routed through an authenticated loopback (`FREELOOP_MCP_URL` / `FREELOOP_MCP_TOKEN`) or daemon (`FREELOOP_DAEMON_URL` / `FREELOOP_DAEMON_TOKEN`) RPC bridge. Upstream MCP OAuth tokens and headers stay on the host and are masked by `sandbox-guard`.
- **Embeddable runtime API**: Hosts can also import `assembleKernel`, `startMcpSessionRuntime`, and `resolveSessionDir` directly from `@freeloop-ai/cli` (`src/runtime.ts`) without spawning the CLI.
- **Binary media spill**: Base64 `image`, `audio`, and binary resource payloads returned by `freeloop mcp call` / `read` are automatically decoded and saved to disk (`--output-dir`, `$FREELOOP_SESSION/mcp-media/`, or a private temp dir), printing only the file path and size so large media never bloat model context.

```sh
freeloop mcp servers
freeloop mcp tools <server>
freeloop mcp tools <server> <tool> --schema
freeloop mcp call <server> <tool> '{"arg":"value"}'
freeloop mcp resources <server>
freeloop mcp read <server> <uri>
```

## Acknowledgments

`freeloop` draws architectural inspiration from:

- [FreeHand](https://github.com/microsoft/FreeHand) — minimal model-facing harness (~200-word system prompt, single `bash` tool, self-editable transcript).
- [pi](https://github.com/earendil-works/pi) (MIT) — JSONL tree sessions, virtual model routing, hierarchical `AGENTS.md` / `settings.json`, parallel tool execution, and agent extensibility patterns.
- [Codex CLI](https://github.com/openai/codex) — OS-native zero-container sandboxing (`bwrap` / `sandbox-exec`).
