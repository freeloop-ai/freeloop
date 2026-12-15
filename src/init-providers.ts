import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ModelSpec } from "./core/types.js";
import { AuthStorage } from "./modules/discovery-router/index.js";

// Check installation hints without executing PATH entries or opening account files.
export function hasCodexClient(env = process.env, home = os.homedir()): boolean {
  const dir = env.CODEX_HOME?.trim() || path.join(home, ".codex");
  if (path.isAbsolute(dir) && fs.existsSync(path.join(dir, "config.toml"))) return true;
  const names = process.platform === "win32" ? ["codex.exe", "codex.cmd"] : ["codex"];
  return (env.PATH ?? "").split(path.delimiter).some(entry => path.isAbsolute(entry) && names.some(name => {
    const file = path.join(entry, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  }));
}

const MAX_CATALOG_BYTES = 256 * 1024;
const MAX_MODELS = 128;

function tokenLimit(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 100_000_000 ? value : undefined;
}

function agentPlanModels(catalog: unknown) {
  if (!catalog || typeof catalog !== "object" || !("data" in catalog) || !Array.isArray(catalog.data)) return [];
  const models: ModelSpec[] = [];
  const seen = new Set<string>();
  for (const item of catalog.data as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" ||
        !/^agent-plan\/[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,155}$/.test(row.id) || seen.has(row.id)) continue;
    if (row.owned_by !== undefined && row.owned_by !== "agent-plan") continue;
    if (Array.isArray(row.native_endpoints) && !row.native_endpoints.includes("/v1/chat/completions")) continue;
    // Allow only model metadata. Never accept endpoints, headers or executable config from the catalog.
    seen.add(row.id);
    models.push({
      id: row.id,
      input: ["text"],
      reasoning: row.reasoning === true,
      contextWindow: tokenLimit(row.context_window ?? row.context_length),
      maxOutputTokens: tokenLimit(row.max_output_tokens),
    });
    if (models.length >= MAX_MODELS) break;
  }
  return models;
}

/** Optional loopback discovery for interactive init only. No redirects or credential lookup. */
export async function findAgentPlan(port = process.env.FREELOOP_AGENT_PLAN_PORT ?? "42532", request = fetch) {
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) return;
  const baseUrl = `http://127.0.0.1:${Number(port)}/v1`;
  try {
    const res = await request(`${baseUrl}/models`, { redirect: "error", signal: AbortSignal.timeout(1500) });
    if (!res.body) return;
    if (!res.ok || Number(res.headers.get("content-length")) > MAX_CATALOG_BYTES) {
      await res.body.cancel();
      return;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.byteLength;
      if (size > MAX_CATALOG_BYTES) return;
      chunks.push(chunk);
    }
    const models = agentPlanModels(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if (models.length) return { name: "Agent Plan", api: "openai-chat", baseUrl, models };
  } catch {
    // An absent, busy or incompatible local gateway must not block ordinary login.
    return;
  }
}

export async function initShortcuts(catalog: { exists: boolean; path: string }) {
  const codex = hasCodexClient();
  const agent = !catalog.exists && !new AuthStorage().has("agent-plan") ? await findAgentPlan() : undefined;
  if (codex || agent) console.log("  Y  Show all providers (default)");
  if (codex) console.log("  c  Codex CLI detected. Authorize FreeLoop separately with ChatGPT.");
  if (agent) console.log(`  a  Agent Plan at ${agent.baseUrl} (${agent.models.length} models). Save in models.json and send prompts to this gateway.`);
  return {
    codex,
    choices: `Y/n${codex ? "/c" : ""}${agent ? "/a" : ""}`,
    saveAgentPlan: agent && (() => {
      if (new AuthStorage().has("agent-plan")) throw new Error("Agent Plan credentials changed during setup. Run init again.");
      fs.mkdirSync(path.dirname(catalog.path), { recursive: true, mode: 0o700 });
      const data = JSON.stringify({ providers: { "agent-plan": agent } }, null, 2);
      fs.writeFileSync(catalog.path, `${data}\n`, { flag: "wx", mode: 0o600 });
      console.log(`Saved Agent Plan gateway in ${catalog.path}.`);
    }),
  };
}
