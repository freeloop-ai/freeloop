import type { FreeLoopModule } from "../../core/types.js";
import type { McpBridgeManager } from "./manager.js";

export type {
  McpOAuthTokenEntry,
  McpStdioServerConfig,
  McpHttpServerConfig,
  McpServerConfig,
  McpServerSummary,
  McpToolInfo,
  McpContentBlock,
  McpCallToolResult,
  McpResourceInfo,
  McpReadResourceResult,
  McpConfigLoadOptions,
} from "./types.js";
export { loadMcpServers, loadOAuthTokenStore, parseMcpConfigObject, normalizeAcpMcpServers, collectMcpSecrets } from "./config.js";
export { McpClient } from "./client.js";
export { McpBridgeManager, handleMcpRpc, startMcpLoopbackServer, type McpLoopbackHandle } from "./manager.js";
export { mcpCommand, formatMcpCallResult, formatMcpReadResource } from "./cli.js";

export interface McpBridgeModuleOptions {
  cliCommand?: string;
}

/**
 * Optional opt-in MCP prompt-fragment module for custom hosts.
 * Not attached by default in FreeLoop CLI/runtime because dynamic server lists in the
 * system prompt invalidate prompt caches; prefer on-demand discovery via `freeloop mcp --help`.
 */
export function createMcpBridgeModule(
  manager: McpBridgeManager,
  options: McpBridgeModuleOptions = {},
): FreeLoopModule {
  const cli = options.cliCommand ?? "freeloop";
  return {
    name: "mcp-bridge",
    promptFragment() {
      const names = manager.getServerNames();
      if (names.length === 0) return undefined;
      return [
        `MCP servers available: ${names.join(", ")}.`,
        `Discover tools on demand with \`${cli} mcp tools <server>\`, inspect schemas with \`${cli} mcp tools <server> <tool> --schema\`, and invoke with \`${cli} mcp call <server> <tool> '<json-args>'\`.`,
      ].join(" ");
    },
  };
}
