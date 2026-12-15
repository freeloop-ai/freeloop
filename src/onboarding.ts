import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { initShortcuts, linkCodex, setupAgentPlan } from "./init-providers.js";
import { version } from "./version.js";
import {
  AuthStorage, detectSandboxCapabilities, discoverLocalProviders, findBuiltinProvider, loadFreeloopSettings, loadModelsConfigFile, ProviderRouter,
  resolveModelsConfigPath, sanitizeProviders, saveFreeloopSettings,
} from "./index.js";
import { createPromptHelper, modelsCommand, runInteractiveLogin } from "./modules/discovery-router/cli.js";

export function inspectRuntime() {
  const auth = new AuthStorage();
  const models = loadModelsConfigFile(resolveModelsConfigPath());
  return {
    version, node: process.version, platform: process.platform,
    sandbox: detectSandboxCapabilities(),
    authStore: { path: auth.authPath, savedCount: auth.list().length },
    modelsConfig: {
      path: models.path, exists: models.exists,
      providerCount: Object.keys(models.config?.providers ?? {}).length,
      diagnostics: models.diagnostics,
    },
    discoveredProviders: sanitizeProviders(discoverLocalProviders()),
  };
}

const missingProvider = 'No configured provider is ready. Run "freeloop login" or "freeloop init" in a terminal, or set OPENAI_API_KEY, ANTHROPIC_API_KEY or GEMINI_API_KEY.';

// Custom endpoints (including local servers) can intentionally run without credentials.
function hasUsableProvider(providers: ReturnType<typeof sanitizeProviders>) {
  return providers.some(p => p.hasCredential || p.authMode === "oauth" || !findBuiltinProvider(p.id));
}

export function requireProvider() {
  if (!hasUsableProvider(sanitizeProviders(discoverLocalProviders()))) throw new Error(missingProvider);
}

function saveDefault(file: string, provider: string, model: string) {
  let current: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try {
      current = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!current || typeof current !== "object" || Array.isArray(current)) throw new Error();
    } catch {
      throw new Error(`Cannot update invalid settings at ${file}. Your login is saved.`);
    }
  }
  saveFreeloopSettings({ ...current, provider, model }, file);
  console.log(`Saved default model ${model} in ${file}`);
}

type Mode = "init" | "login" | "repl";

async function selectLogins(ask: (question: string) => Promise<string>, mode: Mode, needsLogin: boolean) {
  initShortcuts();
  console.log("  y  Other providers (OAuth or API key)");
  const optional = mode === "init" && !needsLogin;
  const question = optional ? "Add or change a login?" : mode === "login" ? "Sign in" : "Log in now?";
  while (true) {
    const input = (await ask(`${question} [c/a/${optional ? "y/N" : "Y/n"}, combine with commas, e.g. c,a] `)).trim().toLowerCase();
    if (/^no?$/.test(input) || (!input && optional)) return [];
    const choices = (input === "yes" || !input ? "y" : input).split(/[,\s]+/);
    if (choices.every(choice => ["c", "a", "y"].includes(choice))) return [...new Set(choices)];
    console.log("Choose c, a, y, a combination such as c,a, or n to skip.");
  }
}

// Only repair an existing Agent Plan route that the gateway has retired.
async function checkAgentPlan(live: ReadonlySet<string>, mode: Mode, cwd: string, ask: (question: string) => Promise<string>) {
  const providers = discoverLocalProviders();
  const models = providers.find(p => p.id === "agent-plan")?.models.filter(model => live.has(model.id));
  if (!models?.length) throw new Error("No configured Agent Plan models are available at this gateway. Update the agent-plan models in models.json and run freeloop init again.");
  const { settings, projectDefaultsPath, userPath } = loadFreeloopSettings({ cwd });
  if (settings.provider && settings.provider !== "agent-plan") return;
  const target = new ProviderRouter({ providers }).resolve({
    sessionId: "init", turn: 1, promptPreview: "", requestedModel: settings.model, requestedProviderId: settings.provider,
  });
  if (target.provider.id !== "agent-plan" || live.has(target.model)) return;
  if (mode !== "init") {
    console.warn("The current Agent Plan default is unavailable. Run freeloop init and choose a to update it.");
    return;
  }
  console.log("The current Agent Plan default is unavailable. Select a replacement.");
  if (projectDefaultsPath) console.log(`Project override: ${JSON.stringify(projectDefaultsPath)}`);
  models.forEach(({ id }, i) => console.log(`  ${i + 1}. ${id}`));
  while (true) {
    const choice = (await ask("Replacement model (number or ID): ")).trim();
    const selected = models.find(({ id }, i) => id === choice || String(i + 1) === choice);
    if (selected) {
      if (!projectDefaultsPath) return saveDefault(userPath, "agent-plan", selected.id);
      console.log(`  1. This project only (${JSON.stringify(projectDefaultsPath)})`);
      console.log(`  2. This project and my user defaults (${JSON.stringify(userPath)})`);
      const scope = (await ask(`Save ${selected.id} to [1/2, Enter to cancel]: `)).trim();
      if (scope !== "1" && scope !== "2") {
        console.log("Settings unchanged. Update the project default before using Agent Plan.");
        return;
      }
      if (fs.lstatSync(projectDefaultsPath).isSymbolicLink() || fs.lstatSync(path.dirname(projectDefaultsPath)).isSymbolicLink() ||
          (fs.existsSync(userPath) && fs.realpathSync(projectDefaultsPath) === fs.realpathSync(userPath))) {
        throw new Error(`Cannot safely update linked project settings at ${projectDefaultsPath}.`);
      }
      saveDefault(projectDefaultsPath, "agent-plan", selected.id);
      if (scope === "2") saveDefault(userPath, "agent-plan", selected.id);
      return;
    }
    console.log("Choose an available model by number or ID.");
  }
}

export async function onboard(mode: Mode, cwd = process.cwd()) {
  const init = mode === "init";
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const report = init ? inspectRuntime() : undefined;
  if (report) {
    console.log(`FreeLoop ${version} on Node ${report.node} (${report.platform})`);
    console.log(`Native sandbox ${report.sandbox.supported ? "available" : "unavailable (install bwrap on Linux or use sandbox-exec on macOS)"}`);
    console.log(`Found ${report.discoveredProviders.length} provider(s) and ${report.authStore.savedCount} saved credential(s).`);
    if (report.modelsConfig.diagnostics.length) console.log("Run freeloop models validate to review catalog diagnostics.");
  }
  const providers = report?.discoveredProviders ?? sanitizeProviders(discoverLocalProviders());
  const needsLogin = !hasUsableProvider(providers);
  if (mode === "repl" && !needsLogin) return;
  if (!interactive && needsLogin) throw new Error(missingProvider);
  if (interactive) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const { ask } = createPromptHelper(rl);
    try {
      if (needsLogin && mode !== "login") console.log(providers.length ? "No provider credentials found." : "No providers configured.");
      const choices = await selectLogins(ask, mode, needsLogin);
      if (!choices.length && needsLogin && mode !== "login") throw new Error(missingProvider);
      let live: ReadonlySet<string> | undefined;
      for (const choice of choices) {
        if (choice === "a") {
          live = await setupAgentPlan(resolveModelsConfigPath(), rl, ask);
          continue;
        }
        const providerArg = choice === "c" ? "openai-codex" : undefined;
        const id = providerArg && await linkCodex(ask) ? providerArg : (await runInteractiveLogin({ rl, providerArg })).providerId;
        if (!discoverLocalProviders().some(p => p.id === id)) {
          const hint = "Login saved. Configure the provider in models.json and run freeloop models validate.";
          if (mode !== "login") throw new Error(hint);
          console.log(hint);
        } else console.log(`Signed in to ${id}.`);
      }
      if (live) await checkAgentPlan(live, mode, cwd, ask);
      if (report && !fs.existsSync(report.modelsConfig.path)) {
        const answer = await ask(`Create starter catalog at ${report.modelsConfig.path}? [y/N] `);
        if (/^y(es)?$/i.test(answer.trim())) await modelsCommand(["init"], {});
      }
    } finally { rl.close(); }
  }
  if (init) console.log("Next steps\n  freeloop\n  freeloop acp\n  freeloop feishu start --profile <name>");
}
