import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FreeLoopKernel } from "./core/kernel.js";
import type { FreeLoopModule, ModelTransport, ProviderConfig, ReasoningEffort } from "./core/types.js";
import { collectKnownSecrets, createDiscoveryRouterModule, discoverLocalProviders } from "./modules/discovery-router/index.js";
import {
  collectMcpSecrets,
  loadMcpServers,
  McpBridgeManager,
  startMcpLoopbackServer,
  type McpLoopbackHandle,
  type McpServerConfig,
} from "./modules/mcp-bridge/index.js";
import { createMeterXRayModule } from "./modules/meter-xray/index.js";
import { createSandboxGuardModule, type CommandGuardian, type SandboxMode } from "./modules/sandbox-guard/index.js";
import { createTreeSessionModule } from "./modules/tree-session/index.js";
import {
  createExtensionHostModule,
  ExtensionRegistry,
  type ExtensionDiagnostic,
  type ExtensionLoadResult,
} from "./modules/extensions/index.js";
import { createUserInstructionsModule, loadFreeloopSettings, resolveFreeloopHome } from "./modules/user-instructions/index.js";
import { HttpModelTransport } from "./providers/http-transport.js";

export interface AssembleKernelParams {
  sessionId: string;
  sessionDir: string;
  cwd: string;
  model?: string;
  providerId?: string;
  reasoningEffort?: ReasoningEffort;
  promptCacheKey?: string | "auto";
  contextWindow?: number;
  maxTurns?: number;
  sandboxMode: SandboxMode;
  guardian?: CommandGuardian;
  allowNetwork?: boolean;
  extraEnv?: Record<string, string>;
  extraSecrets?: string[];
  extraModules?: FreeLoopModule[];
  providers?: ProviderConfig[];
  transport?: ModelTransport;
  /** Override `~/.freeloop` root directory when loading user-global `AGENTS.md`. */
  freeloopHome?: string;
  /** Enable or disable loading user-global `~/.freeloop/AGENTS.md` (default: true). */
  loadUserInstructions?: boolean;
  /** Enable or disable hierarchical project `AGENTS.md` / `APPEND_SYSTEM.md` discovery (default: true). */
  loadProjectInstructions?: boolean;
}

export interface AssembledKernel {
  kernel: FreeLoopKernel;
  discoveryRouter: ReturnType<typeof createDiscoveryRouterModule>;
  treeMod: ReturnType<typeof createTreeSessionModule>;
  meterMod: ReturnType<typeof createMeterXRayModule>;
}

/**
 * Assemble a ready-to-run FreeLoopKernel with the default host modules
 * (discovery-router, sandbox-guard, tree-session, meter-xray).
 * Keeps systemPrompt static by default; dynamic capabilities are exposed via
 * environment/RPC and discovered on demand rather than injected into resident context.
 */
export function assembleKernel(params: AssembleKernelParams): AssembledKernel {
  const providers = params.providers ?? discoverLocalProviders({ freeloopHome: params.freeloopHome });
  const discoveryRouter = createDiscoveryRouterModule({ providers });
  const sandboxGuard = createSandboxGuardModule({
    sandboxMode: params.sandboxMode,
    guardian: params.guardian,
    allowNetwork: params.allowNetwork,
    envPolicy: { inherit: "all", excludeDefaultSecrets: true, set: params.extraEnv },
    suppressRawOutput: Boolean(params.extraSecrets?.length),
    knownSecrets: () => [...collectKnownSecrets(discoveryRouter.router.listProviders()), ...(params.extraSecrets ?? [])],
  });
  const treeMod = createTreeSessionModule(params.sessionDir, params.sessionId);
  const meterMod = createMeterXRayModule({
    sessionDir: params.sessionDir,
    contextWindow: params.contextWindow,
  });
  const userInstructionsMod = createUserInstructionsModule({
    freeloopHome: params.freeloopHome,
    cwd: params.cwd,
    enabled: params.loadUserInstructions,
    includeProjectAgents: params.loadProjectInstructions,
  });
  const resolvedCacheKey =
    params.promptCacheKey === "auto" ? params.sessionId : params.promptCacheKey;

  const kernel = new FreeLoopKernel({
    cwd: params.cwd,
    sessionDir: params.sessionDir,
    sessionId: params.sessionId,
    transport:
      params.transport ??
      new HttpModelTransport({
        oauthTokenStorePath: path.join(resolveFreeloopHome({ freeloopHome: params.freeloopHome }), "oauth-tokens.json"),
        authStorePath: path.join(resolveFreeloopHome({ freeloopHome: params.freeloopHome }), "auth.json"),
      }),
    requestedModel: params.model,
    requestedProviderId: params.providerId,
    reasoningEffort: params.reasoningEffort,
    promptCacheKey: resolvedCacheKey,
    maxTurns: params.maxTurns,
    modules: [
      discoveryRouter,
      sandboxGuard,
      treeMod,
      meterMod,
      userInstructionsMod,
      ...(params.extraModules ?? []),
    ],
  });

  return { kernel, discoveryRouter, treeMod, meterMod };
}

export function resolveSessionDir(
  sessionsRoot: string,
  sessionId?: string,
): { sessionId: string; sessionDir: string } {
  fs.mkdirSync(sessionsRoot, { recursive: true });
  const id = sessionId?.trim() || `fl_${crypto.randomBytes(5).toString("hex")}`;
  const dir = path.join(sessionsRoot, id);
  fs.mkdirSync(dir, { recursive: true });
  return { sessionId: id, sessionDir: dir };
}

export interface StartMcpSessionRuntimeOptions {
  cwd: string;
  configPath?: string;
  oauthTokensPath?: string;
  extraServers?: McpServerConfig[];
}

export interface McpSessionRuntime {
  manager: McpBridgeManager;
  loopback: McpLoopbackHandle;
  extraEnv: Record<string, string>;
  extraSecrets: string[];
  close: () => Promise<void>;
}

/**
 * Load configured MCP servers for a session and start an authenticated loopback RPC bridge.
 * Upstream credentials stay on the host and are returned in `extraSecrets` for masking;
 * no resident system-prompt fragment is injected by default.
 */
export async function startMcpSessionRuntime(
  options: StartMcpSessionRuntimeOptions,
): Promise<McpSessionRuntime | undefined> {
  const servers = loadMcpServers({
    configPath: options.configPath,
    oauthTokensPath: options.oauthTokensPath,
    cwd: options.cwd,
    extraServers: options.extraServers,
  });
  if (servers.length === 0) return undefined;
  const manager = new McpBridgeManager(servers);
  const loopback = await startMcpLoopbackServer(manager);
  return {
    manager,
    loopback,
    extraEnv: {
      FREELOOP_MCP_URL: loopback.url,
      FREELOOP_MCP_TOKEN: loopback.token,
    },
    extraSecrets: [loopback.token, ...collectMcpSecrets(servers)],
    close: async () => {
      await loopback.close();
      await manager.close();
    },
  };
}

export interface SessionExtensionsRuntimeOptions {
  cwd: string;
  freeloopHome?: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  enabled?: boolean;
  /** Explicit trust override: true (--approve/--allow-project-extensions), false (--no-approve), or undefined (use trust.json). */
  allowProjectExtensions?: boolean;
  /** Extra CLI/host extension paths (e.g. from -e / --extension). Relative paths resolve against extraPathsBaseDir (defaulting to cwd). */
  extraPaths?: string[];
  /** Base directory for resolving relative extraPaths (CLI/ACP/Daemon pass startup cwd so session cwd cannot hijack -e). */
  extraPathsBaseDir?: string;
  /** Lazily load extensions on kernel onSessionStart (for synchronous session hosts like Daemon). */
  autoLoad?: boolean;
  onHookError?: (extName: string, hook: string, error: unknown) => void;
  /** Optional callback for error diagnostics produced during lazy `autoLoad` (e.g. Daemon session startup). */
  onLoadError?: (diagnostic: ExtensionDiagnostic) => void;
}

export interface SessionExtensionsRuntime {
  registry: ExtensionRegistry;
  module: FreeLoopModule;
  load: () => Promise<ExtensionLoadResult>;
  reload: () => Promise<ExtensionLoadResult>;
  close: () => Promise<void>;
}

/**
 * Create a unified extensions/hooks runtime for CLI, ACP, or Daemon sessions.
 * Loads user-global extensions (`~/.freeloop/extensions` + user `settings.json` extensions + explicit `-e` paths)
 * and gates repository-local extensions (`<cwd>/.freeloop/extensions` + project `settings.json` extensions)
 * behind `~/.freeloop/trust.json` and user-global `defaultProjectTrust`.
 */
export function createSessionExtensionsRuntime(
  options: SessionExtensionsRuntimeOptions,
): SessionExtensionsRuntime | undefined {
  if (options.enabled === false) return undefined;
  const loadedSettings = loadFreeloopSettings({
    cwd: options.cwd,
    freeloopHome: options.freeloopHome,
    homeDir: options.homeDir,
    env: options.env,
  });
  const extraBase = options.extraPathsBaseDir ?? options.cwd;
  const extraPaths = (options.extraPaths ?? [])
    .filter((p) => p.trim().length > 0)
    .map((p) => path.resolve(extraBase, p));
  const registry = new ExtensionRegistry({
    cwd: options.cwd,
    freeloopHome: options.freeloopHome,
    homeDir: options.homeDir,
    env: options.env,
    paths: [...loadedSettings.userExtensions, ...extraPaths],
    projectPaths: loadedSettings.projectExtensions,
    allowProjectExtensions: options.allowProjectExtensions,
    defaultProjectTrust: loadedSettings.settings.defaultProjectTrust,
  });
  const module = createExtensionHostModule(registry, {
    onHookError: options.onHookError,
    onLoadError: options.onLoadError,
    autoLoad: options.autoLoad,
  });
  return {
    registry,
    module,
    load: () => registry.load(),
    reload: () => {
      const refreshed = loadFreeloopSettings({
        cwd: options.cwd,
        freeloopHome: options.freeloopHome,
        homeDir: options.homeDir,
        env: options.env,
      });
      return registry.reload({
        paths: [...refreshed.userExtensions, ...extraPaths],
        projectPaths: refreshed.projectExtensions,
        defaultProjectTrust: refreshed.settings.defaultProjectTrust,
      });
    },
    close: () => registry.dispose(),
  };
}
