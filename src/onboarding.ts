import fs from "node:fs";
import readline from "node:readline";
import { initShortcuts, linkCodex, setupAgentPlan } from "./init-providers.js";
import { version } from "./version.js";
import {
  AuthStorage, detectSandboxCapabilities, discoverLocalProviders, findBuiltinProvider, loadFreeloopSettings, loadModelsConfigFile, ProviderRouter,
  resolveModelsConfigPath, resolveUserSettingsPath, sanitizeProviders, saveFreeloopSettings,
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

function saveDefault(model: string) {
  const file = resolveUserSettingsPath();
  let current: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    try {
      current = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!current || typeof current !== "object" || Array.isArray(current)) throw new Error();
    } catch {
      throw new Error(`Cannot update invalid settings at ${file}. Your login is saved.`);
    }
  }
  if (model.startsWith("openai-codex/") || model.startsWith("agent-plan/")) delete current.provider;
  saveFreeloopSettings({ ...current, model }, file);
  console.log(`Saved default model ${model} in ${file}`);
}

export async function onboard(mode: "init" | "repl", currentModel?: string) {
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
  if (!init && !needsLogin) return currentModel;
  if (!interactive && needsLogin) throw new Error(missingProvider);
  if (interactive) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const { ask } = createPromptHelper(rl);
    try {
      if (init) initShortcuts();
      const reason = providers.length ? "No provider credentials found." : "No providers configured.";
      const question = needsLogin ? `${reason} Log in now? [${init ? "Y/n/c/a" : "Y/n"}] ` : "Add or change a login? [y/N/c/a] ";
      const answer = (await ask(question)).trim().toLowerCase();
      if (needsLogin || !/^(n|no)?$/.test(answer)) {
        let id: string;
        let liveModels: ReadonlySet<string> | undefined;
        if (report && answer === "a") {
          liveModels = await setupAgentPlan(report.modelsConfig.path, rl, ask);
          id = "agent-plan";
        } else if (init && answer === "c" && await linkCodex(ask)) {
          id = "openai-codex";
        } else {
          const providerArg = init && answer === "c" ? "openai-codex" : undefined;
          if (!providerArg && !/^(y|yes)?$/.test(answer)) throw new Error(missingProvider);
          id = (await runInteractiveLogin({ rl, providerArg })).providerId;
        }
        const configured = discoverLocalProviders();
        const provider = configured.find(p => p.id === id);
        if (!provider) throw new Error("Login saved. Configure the provider in models.json and run freeloop models validate.");
        if (answer !== "a") console.log(`Signed in to ${provider.id}.`);
        const models = liveModels ? provider.models.filter(model => liveModels.has(model.id)) : provider.models;
        if (liveModels && !models.length) {
          throw new Error("No configured Agent Plan models are available at this gateway. Update the agent-plan models in models.json and run freeloop init again.");
        }
        if ((init || !currentModel) && models.length) {
          // Enter keeps settings intact, so check the route a fresh CLI process would use.
          let requireChoice = false;
          if (liveModels) {
            const { settings } = loadFreeloopSettings({ cwd: process.cwd() });
            if (!settings.provider || settings.provider === id) {
              const target = new ProviderRouter({ providers: configured }).resolve({
                sessionId: "init", turn: 1, promptPreview: "", requestedModel: settings.model, requestedProviderId: settings.provider,
              });
              requireChoice = target.provider.id === id && !liveModels.has(target.model);
            }
          }
          if (requireChoice) console.log("The current Agent Plan default is unavailable. Select a replacement.");
          models.forEach(({ id }, i) => console.log(`  ${i + 1}. ${id}`));
          while (true) {
            const prompt = requireChoice ? "Default model (number or ID, required): " : "Default model (number or ID, Enter for auto): ";
            const choice = (await ask(prompt)).trim();
            if (!choice && !requireChoice) break;
            const selected = models.find(({ id }, i) => id === choice || String(i + 1) === choice);
            if (!selected) {
              console.log(requireChoice ? "Choose an available model by number or ID." : "Select a listed model or press Enter.");
              continue;
            }
            currentModel = id === "openai-codex" ? `${id}/${selected.id}` : selected.id;
            saveDefault(currentModel);
            break;
          }
        }
      }
      if (report && !fs.existsSync(report.modelsConfig.path)) {
        const answer = await ask(`Create starter catalog at ${report.modelsConfig.path}? [y/N] `);
        if (/^y(es)?$/i.test(answer.trim())) await modelsCommand(["init"], {});
      }
    } finally { rl.close(); }
  }
  if (init) console.log("Next steps\n  freeloop\n  freeloop acp\n  freeloop feishu start --profile <name>");
  return currentModel;
}
