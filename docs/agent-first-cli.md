# RFC · FreeLoop CLI for agents and people

**Draft for discussion.** Baseline `50b3ac7` includes #15. The [survey](cli-survey.md) characterizes the CLI built from that commit. Every `freeloop api` example below is proposed. Do not run proposed writes against an older binary.

## The product test

Give a fresh agent a goal, a workspace and an installed binary. It should discover what is possible, explain the exact blocker, perform only authorized work, and verify the outcome. Interrupt it after any step. A new process should be able to establish what happened without the previous transcript, screen scraping, or repeating an uncertain external action.

A person gets the same operations through keyboard choices, previews and contextual explanations. For example, checking Codex and Agent Plan in `init` produces two independent actions with two outcomes. A failure of the second leaves the successful first action visible. Retrying offers just the incomplete work.

## What breaks today

The [37-case offline survey](cli-survey.md) used one empty home per command and a synthetic provider for selected cases. These are observations, not 37 distinct bugs. The survey is deliberately bounded to CLI behavior. It does not test production OAuth, service installation, external messages or billing.

| Observation | Consequence | First fix |
|---|---|---|
| `models init --dry-run --json` writes `models.json`. `trust allow --dry-run --json` writes `trust.json`. | A caller can change persistent state while requesting a preview. | Refuse unsupported flags before dispatch. Implement genuine offline previews only where advertised. |
| `provdiers --json` fails for missing credentials in an empty home. With a provider it creates a session and exits 0. `run hello --model --json` makes one fixture request despite a missing model value. The typo alone made zero requests. | A typo can become a successful, potentially billable invocation. | Validate the complete command first. Enter the REPL only on an explicit interactive route. |
| `version` works. `version --json` and `help` reach onboarding. `run --json` reports different input errors depending on provider availability. | Discovery and syntax validation depend on unrelated state. | Route meta commands and argument errors before loading the runtime. |
| `login --json` prints a picker and fails on EOF. `init --json` prints prose even on success. Feishu and upgrade reject `--json`. | Agents can wait for input or lose the result. | Guarantee a machine channel, including on a PTY and on every error path. |
| `sessions --json` reads saved history. `session list --json` requires a daemon. Jobs need a session directory. | Similar names hide different resources and prerequisites. | Describe storage, scope, live dependencies and accepted IDs. |
| `run --json` emits event lines ending in `turn_end` in the fixture. The kernel also returns a separate run stop reason. | A caller cannot infer run completion from the last model turn. | Emit a terminal run result and distinguish incomplete output. |

The code also shows that job polling advances a shared cursor by default, the daemon emits connection material at startup, and Feishu setup can begin before provider readiness is checked. Treat these as design constraints. Preserve intentional legacy protocols during migration.

## Working with the current build

Until a strict machine interface exists, use these explicit operations on `50b3ac7`. Keep separate decoders for the single-document and event-stream results. Check the exit code before consuming output and set a host-side deadline. Use a temporary home and workspace for any experiment with state changes. Never treat an undocumented flag as a safety guarantee.

| Goal | Existing command | Limitation |
|---|---|---|
| Identify build and available commands | `freeloop --version`, `freeloop --help` | Plain text. The version alone may identify multiple commits. |
| Inspect setup | `freeloop doctor`, `freeloop providers --json`, `freeloop login --list --json` | JSON document per invocation. Presence does not establish live access. |
| Check model configuration | `freeloop models list --json`, `freeloop models validate --json` | Inspect `exists`, `valid` and diagnostics independently. |
| Run once without saving defaults | `freeloop run --provider <id> --model <id> --prompt <text> --json` | Consumes model capacity. Read NDJSON and preserve stderr separately. The exit code alone does not prove completion. |
| Read background output again | `freeloop jobs poll <id> --session-dir <dir> --offset 0 --no-advance --json` | Store the returned next offset on the caller side. |
| Check bot access | `freeloop feishu doctor --profile <name>` | External probe. Text output. Native setup remains a separate human step. |

## One implementation, two entry points

| Audience | Entry point | Behavior |
|---|---|---|
| Human | `freeloop`, `init`, `login`, existing subcommands | Guide only on a terminal. Resolve missing choices with a picker. Show exact targets and changed values before broad changes. |
| Automation | `freeloop api <command path> [flags]` | Always noninteractive, even on a PTY. One versioned JSON result by default. Explicit opt-in to streaming. |
| Existing integrations | `run --json`, ACP, daemon, IM adapters | Preserve existing framing, startup and downstream compatibility. Share typed operations incrementally. |

`api` is a mode selected **before** the legacy parser. A dedicated first token makes the new contract distinguishable from combinations of flags older releases may ignore. Both renderers use one registry and the same action handlers. Do not ship two sets of business rules or a new server. A new installation advertises `api` in `--help`. Hosts must verify support with that read-only check and a valid `api describe` response before sending any new commands. Unsupported versions stop with an upgrade hint. Never retry a write by removing an unrecognized option.

### The first three calls

```sh
freeloop api describe
freeloop api status --goal feishu.up --profile dev --cwd /work/app
freeloop api describe feishu up
```

1. `describe` reads a static index without a provider, home initialization, plugin loading, network access, subprocesses or writes. Return CLI and protocol versions, command groups and short descriptions. `describe <path>` returns the exact input, output and error schemas, effects, dependencies, scope, examples, time bounds, retry rules and preview support. Use JSON Schema 2020-12 for objects, closed inputs and forward-compatible outputs. List only implemented operations.
2. `status` reports local observations relevant to a goal, in dependency order. Distinguish `missing`, `detected`, `configured`, `verified`, `failed` and `unknown`. A saved login cannot prove live access. Include `checkedAt`, evidence source and whether a check was skipped. Never resolve command-backed secrets or start plugins during discovery. Return all independent blockers in one response. A failed check does not erase other evidence.
3. `describe <path>` lets the caller obtain details only when needed. `next` contains typed operation IDs and safe arguments, never executable shell strings. The host validates them against the registry and its own authority. Remote tool output cannot grant permission.

A successful status query may report a blocked goal. Here `ok` means the query completed. Attempting the blocked action would instead return `action_required` or `error`.

```json
{
  "v": 1, "op": "status", "status": "ok",
  "data": {
    "goal": "feishu.up", "ready": false,
    "checks": [
      {"id":"provider", "state":"configured", "source":"env"},
      {"id":"larkCli", "state":"missing", "source":"path"},
      {"id":"bot", "state":"unknown", "reason":"CLI_MISSING"},
      {"id":"audience", "state":"missing"}
    ]
  },
  "next": [
    {"op":"feishu.install", "args":{"scope":"user"}, "effect":"install"},
    {"op":"feishu.up", "missing":["allowUserOrChat"], "effect":"service"}
  ]
}
```

## Contract for every operation

**Input.** Parse a known path, named flags and typed positionals, or a single JSON object with `--input -` or `--input-file`. Reject unknown flags, duplicate scalars, invalid enums, conflicting inputs and extra positionals before resolving any dependency. Exactly one consumer owns stdin. Secret values use a separately declared input channel or provider-owned flow. Reject ambiguous stdin use. No implicit reads, prompts, browser launches, installs, trust grants or account selection. No automatic provider fallback when pinned.

**Output.** stdout contains one UTF-8 JSON object including failure paths. stderr is reserved for optional redacted diagnostics. No color, banners, raw child output, update notices, bearer tokens or private reasoning in the machine protocol. Redirect or isolate extension and subprocess output at the adapter boundary. For an unparseable or missing terminal result, treat the effect as unknown. Consult recorded state before retrying.

| Exit | `status` | Caller behavior |
|---:|---|---|
| 0 | `ok` | Operation completed. Check `data.ready` for readiness queries. |
| 2 | `error` | Invalid input or unsupported operation. Correct using `field`, `allowed` and `describe`. |
| 3 | `action_required` | Obtain an explicit human decision or external authorization. No prompt on stdin. |
| 4 | `error` | Missing prerequisite or configuration conflict. Refresh state and replan. |
| 5 | `error` | Transient dependency failure. Respect retry policy and deadline. |
| 6 | `partial` | Some effects completed, work is incomplete or outcome is uncertain. Inspect individual results. |
| 1 / 130 | `error` / `cancelled` | Unexpected failure or acknowledged interruption. A hard kill may produce no result. |

Stable fields are `v`, `op`, `status`, optional `data`, `error`, `next`, `changes` and `operationId`. Error codes are namespaced constants. Human messages are explanatory and may change. A retry hint is `never`, `safe`, `after_check` or `after_user`. Additive fields are compatible. Breaking changes require a new protocol version and negotiation. Bound inputs and outputs. Default lists to 25 items with opaque continuation cursors tied to filters. Return truncation flags and references for large artifacts. Default local inspections to 5 seconds and external probes to 30 seconds. Long tasks advertise their own limits and cancellation behavior.

```json
{
  "v":1, "op":"feishu.auth", "status":"action_required", "operationId":"op_42",
  "error":{"code":"AUTH.USER_REQUIRED", "retry":"after_user"},
  "data":{"profile":"dev", "handoff":"native_terminal"},
  "next":[{"op":"feishu.doctor", "args":{"profile":"dev"}, "effect":"probe"}]
}
```

**Streaming.** `api run --stream` emits NDJSON with an operation ID and monotonic sequence numbers. Send exactly one `result` record when the process can finish normally, even on caught errors. Report `completed`, `cancelled`, `max_turns`, `truncated`, `timeout` or `failed` based on both run and model stop reasons. Preserve completed turn counts, artifacts and session ID. `turn_end` is never a run result. If a connection drops, a persistent host may support `operations get` and replay by cursor. A standalone process without durable replay must advertise that limitation. Do not automatically resubmit a prompt.

## Five end-to-end journeys

### 1. A clean machine can reach its first answer

```sh
freeloop api status --goal run
freeloop api login --provider openai --method api-key --key-stdin
freeloop api models resolve --provider openai --model example --cwd /work/app
freeloop api run --provider openai --model example --prompt 'Summarize this workspace'
```

These are separate example invocations. The host supplies the key on stdin only for the second command. If an environment-based provider is ready, skip persistence entirely. Report the source and account approval required for local Codex reuse. Keep discovery read-only. An Agent Plan gateway check uses an explicit probe. Show catalog origin and freshness. A static catalog cannot establish access or invalidate an unlisted ID. Any paid test request is an explicit operation. Smoke checks are opt-in when they can incur cost.

### 2. Change one default without surprising other projects

```sh
freeloop api config explain --cwd /work/app
freeloop api config set --scope project --cwd /work/app --provider agent-plan --model agent-plan/kept --dry-run
freeloop api config set --scope project --cwd /work/app --provider agent-plan --model agent-plan/kept --if-revision r17
freeloop api models resolve --cwd /work/app
```

Resolve each field separately across CLI, project, user and automatic routing. Report the effective value, source file, winning key, legacy aliases, shadowed values and warnings. Show whether a user-level change actually affects the current project. `models resolve` uses the same router as the next run, reports the requested and selected target, and performs no inference. Call-scoped flags need no file mutation.

An offline preview returns a redacted diff, touched paths, dependencies, expected effective values and a revision of relevant local state. It performs no writes, subprocesses or network calls. Apply rechecks the revision under a write lock and uses atomic file replacement. On concurrent changes return `CONFIG.CONFLICT` and preserve both edits. A second identical request returns `changed:false`. For `scope=both`, require an explicit choice, validate both targets first and return per-file outcomes. A failure after one replacement is `partial`. Never claim cross-file atomicity or silently overwrite a subsequent edit on rollback.

### 3. Bring a Feishu bot online

| Stage | Agent operation | Evidence needed to move on |
|---|---|---|
| Inspect | `status --goal feishu.up --profile dev` | CLI availability, resolved profile and source, chosen workspace, provider, audience and service manager. Missing values are listed together. |
| Prepare | `feishu install --scope user` | Explicit installation intent, local path, version and successful rediscovery in another process. |
| Authorize | `feishu auth --profile dev` | A verified bot identity or a handoff to a person. Use native setup for a missing profile. Never create an app implicitly. |
| Verify | `feishu doctor --profile dev` | Bot API reachability and independent check results. A successful API call alone cannot prove event delivery. |
| Start | `feishu up --profile dev --allow-user <id>` | Recheck prerequisites, preview service and audience changes, reconcile current state. Do not widen access to make setup pass. |
| Observe | `feishu status --profile dev` | Distinguish service installed, running, streams ready and actual inbound delivery observed. Include the last failure and a bounded log cursor. |

A person may finish native setup outside the original process. The agent rechecks the named profile instead of repeating app creation. For providers with a resumable flow, bind an opaque operation ID to the actor, target, expiry and requested action. The ID identifies progress only. Authorization still belongs to the provider or host. Expiry, denial and cancellation are distinct outcomes. No outbound test messages without explicit authorization.

### 4. Recover from interrupted work

Expose saved history and live daemon sessions separately through `sessions list --source saved|live`. Resolve job scope by session ID and report which directory was used. Read job output with caller-provided offsets and `nextOffset`, without advancing a shared cursor. Keep poll, wait, cancel and fetch-result separate. Bound every wait. For side effects such as session spawn, peer send and service changes, accept an idempotency key tied to actor, operation and normalized arguments. Persist a bounded receipt before dispatch. A repeated key with different arguments conflicts. After a crash or ambiguous remote response, reconcile with the destination or return `partial` with `outcome:unknown`. Local receipts alone cannot guarantee exactly-once remote execution.

### 5. Discover tools and operate within a host

`describe` distinguishes static built-ins, project extensions, MCP tools, peers and daemon-only capabilities. Report `requires` such as a live daemon, a session directory, explicit project trust or a connected MCP server. Listing local configuration must not launch a configured executable. Active discovery is separate. Reuse MCP tool schemas and existing ACP/daemon transports. Preserve the authority of the caller, tool approvals and user identity boundaries. Require explicit operation intent for trust changes, upgrades, sending messages, terminating jobs and exposing a service. A machine-mode flag grants no permission.

## Implementation order and acceptance gates

| Slice | Code and behavior | Release gate |
|---|---|---|
| 0 · Stop accidental effects | `src/cli-args.ts`, `src/cli.ts`, module parsers. Reject unknown flags and commands, missing values and conflicting output modes. Route help/version early. Explicit prompt input stays available through `run` and `-p`. Reject unsupported previews on every mutator. | Repeat the characterization cases. No typo, help, invalid input or rejected preview creates files, starts a session, calls providers or changes trust. Confirm existing supported positional forms and extension dispatch before tightening parsing. |
| 1 · Discover and diagnose | Add `src/cli/` dispatcher, per-module command metadata, typed results and a single output writer. Deliver `api describe`, `status`, provider/model listing, `config explain` and `models resolve`. Generate help and schema from the same definitions. | A blank-home agent can explain all local blockers and the effective route with bounded output, no model and no network. PTY and pipe results agree. |
| 2 · Configure and verify | Extract setup actions from `onboarding.ts`, `init-providers.ts`, discovery-router and settings. Add explicit login methods, typed handoffs, scope-aware preview/apply, and `api run` final results. The existing picker renders the same operations. | Test clean first run, credentials already present, stale project override, partial multi-provider setup, interrupted auth, user cancellation, max turns and a failed second write. Verify the next request with a local fixture. |
| 3 · Feishu lifecycle | Separate `feishu-cli.ts` preflight, installation, authorization, service reconciliation and health. Reuse `feishu-auth.ts` and profile resolution. | Test missing npm, missing CLI, declined setup, existing app, no audience, no provider, failed service start and repeated `up` without duplicate effects. Use fake binaries and a real terminal smoke test. |
| 4 · Long-running and external work | Jobs, session mesh, peer exchange, MCP, extensions, trust and upgrades. Add effect classifications, cursors, bounded receipts and reconciliation only where supported. | Two readers do not interfere. A timeout after an external action never triggers an unverified duplicate. Existing ACP, daemon and IM framing remains unchanged. |

Start with slices 0 and 1 plus one vertical path from missing provider to a verified fixture answer. Avoid a flag-day rewrite. Each migrated operation owns a small definition alongside its module with path, inputs, effects, scopes, prerequisites, offline preview policy, handler and verification. The runtime passes explicit context and cancellation into handlers. Only adapters touch readline and output streams. Keep the microkernel, resident model prompt and tool surface unchanged. Add no runtime dependencies.

For each operation run a shared contract suite with empty and configured homes, pipe and PTY input, invalid arguments, timeout, cancellation and repeated invocation. Assert stdout framing and exit code together, compare side effects against the declaration, inject canary values to check redaction, and verify successful changes from a fresh process. CI should reject a newly exposed operation without a schema, effect declaration, failure fixture and documented recovery path. Track completion of the five journeys, unexpected prompts, unintended writes, duplicate effects and manual interventions. Count required consent separately from avoidable workarounds.
