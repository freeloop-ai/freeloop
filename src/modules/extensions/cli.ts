import path from "node:path";
import { loadFreeloopSettings } from "../user-instructions/settings.js";
import {
  listProjectTrust,
  removeProjectTrust,
  resolveProjectTrust,
  setProjectTrust,
} from "./trust.js";

function printTrustHelp(): void {
  console.log(`Usage: freeloop trust <allow|deny|remove|list|status> [dir] [options]

Manage persistent project trust decisions (~/.freeloop/trust.json) governing
repository-local extensions (.freeloop/extensions and project settings.json extensions).

Subcommands:
  freeloop trust allow [dir] [--json]       Trust directory (defaults to --cwd or process.cwd())
  freeloop trust deny [dir] [--json]        Explicitly deny directory
  freeloop trust remove [dir] [--json]      Remove saved decision for directory
  freeloop trust list [--json]              List all saved trust decisions
  freeloop trust status [dir] [--json]      Show effective trust status for directory`);
}

export async function trustCommand(
  positionals: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  const sub = positionals[0];
  if (flags.help || !sub || sub === "help") {
    printTrustHelp();
    return;
  }

  const cwd = typeof flags.cwd === "string" ? path.resolve(flags.cwd) : process.cwd();
  const freeloopHome = typeof flags["freeloop-home"] === "string" ? path.resolve(flags["freeloop-home"]) : undefined;
  const json = Boolean(flags.json);
  const targetDir = positionals[1] ? path.resolve(cwd, positionals[1]) : cwd;

  if (sub === "allow" || sub === "deny") {
    const entry = setProjectTrust(targetDir, sub, { freeloopHome });
    if (json) {
      console.log(JSON.stringify(entry, null, 2));
      return;
    }
    console.log(`Saved project trust: ${entry.decision} ${entry.path}`);
    return;
  }

  if (sub === "remove" || sub === "rm" || sub === "clear") {
    const removed = removeProjectTrust(targetDir, { freeloopHome });
    if (json) {
      console.log(JSON.stringify({ path: targetDir, removed }, null, 2));
      return;
    }
    console.log(removed ? `Removed project trust entry for ${targetDir}` : `No saved trust entry for ${targetDir}`);
    return;
  }

  if (sub === "list") {
    const entries = listProjectTrust({ freeloopHome });
    if (json) {
      console.log(JSON.stringify(entries, null, 2));
      return;
    }
    if (entries.length === 0) {
      console.log("No saved project trust entries.");
      return;
    }
    for (const e of entries) {
      console.log(`- [${e.decision}] ${e.path} (${e.updatedAt})`);
    }
    return;
  }

  if (sub === "status") {
    const { settings } = loadFreeloopSettings({ freeloopHome, cwd: targetDir });
    const resolved = resolveProjectTrust(targetDir, {
      freeloopHome,
      defaultTrust: settings.defaultProjectTrust,
    });
    if (json) {
      console.log(JSON.stringify(resolved, null, 2));
      return;
    }
    const via = resolved.matchedPath ? ` (matched ${resolved.matchedPath})` : "";
    console.log(`${resolved.decision} (${resolved.source}${via}) -> ${resolved.canonicalCwd}`);
    if (resolved.error) {
      console.error(`[trust:error] ${resolved.error}`);
    }
    return;
  }

  throw new Error(`Unknown trust subcommand "${sub}". Expected: allow | deny | remove | list | status.`);
}
