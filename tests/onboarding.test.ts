import { execFile, spawn, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";
import { once } from "node:events";
import { findAgentPlan, hasCodexClient } from "../src/init-providers.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let home: string;
const cli = path.resolve("dist/cli.js");
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "fl-onboarding-")); });
afterEach(() => { fs.rmSync(home, { force: true, recursive: true }); });
const env = () => ({ HOME: home, FREELOOP_HOME: home, PATH: process.env.PATH, FREELOOP_AGENT_PLAN_PORT: "0" });
const terminal = ["--import", "data:text/javascript,process.stdin.isTTY=process.stdout.isTTY=true"];

it.each([[], ["init"], ["-p", "hi"], ["run", "hi"], ["acp"], ["daemon"]].map(args => ({ args })))(
  "fails promptly without credentials or prompts for $args", ({ args }) => {
    for (const tty of args.length && args[0] !== "init" ? [false, true] : [false]) {
      const result = spawnSync(process.execPath, [...(tty ? terminal : []), cli, ...args], {
        cwd: home, env: env(), encoding: "utf8", timeout: 4000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("freeloop login");
      expect(result.stdout).not.toContain("Log in now?");
      expect(fs.existsSync(path.join(home, "sessions"))).toBe(false);
    }
  },
);

async function interact(args: string[], steps: [string, string][], extraEnv: NodeJS.ProcessEnv = {}) {
  const child = spawn(process.execPath, [...terminal, cli, ...args], { cwd: home, env: { ...env(), ...extraEnv }, timeout: 6000 });
  let output = "", errors = "";
  child.stdout.setEncoding("utf8").on("data", data => {
    output += data;
    if (steps.length && output.includes(steps[0]![0])) {
      const answer = steps.shift()![1];
      child.stdin.write(answer + "\n");
      if (answer === "/exit") child.stdin.end();
    }
  });
  child.stderr.on("data", data => { errors += data; });
  const code = await new Promise(resolve => child.once("close", resolve));
  expect(code, errors + output).toBe(0);
  expect(steps).toHaveLength(0);
  expect(output).not.toContain("fixture-key");
  return output;
}

const login = (): [string, string][] => [
  ["Log in now?", ""], ["Provider (number or ID)", "openai"], ["Enter API key", "fixture-key"],
];

it("logs in on first terminal launch, saves the selection and enters the REPL", async () => {
  const settings = path.join(home, "settings.json");
  fs.writeFileSync(settings, JSON.stringify({ maxTurns: 4, other: true }));
  const output = await interact([], [...login(), ["Default model (", "1"], ["freeloop>", "/exit"]]);
  const saved = JSON.parse(fs.readFileSync(settings, "utf8"));
  expect(saved).toMatchObject({ maxTurns: 4, other: true, model: expect.any(String) });
  expect(output).toContain(`Saved default model ${saved.model}`);
  expect(await interact([], [["freeloop>", "/exit"]])).not.toContain("Log in now?");
});

it("runs init through login and optional catalog creation without overwriting it on rerun", async () => {
  const output = await interact(["init"], [...login(), ["Default model (", ""], ["Create starter catalog", "yes"]]);
  expect(output).toContain("Native sandbox");
  expect(output).toContain("freeloop acp");
  expect(output).toContain("freeloop feishu start");
  expect(fs.existsSync(path.join(home, "settings.json"))).toBe(false);
  const catalog = path.join(home, "models.json");
  expect(fs.existsSync(catalog)).toBe(true);
  const existing = '{"providers":{}}';
  fs.writeFileSync(catalog, existing);
  expect(await interact(["init"], [])).not.toContain("Create starter catalog");
  expect(fs.readFileSync(catalog, "utf8")).toBe(existing);
});

it("offers login for a built-in catalog entry that has no credential", async () => {
  const file = path.join(home, "models.json");
  const catalog = JSON.stringify({ providers: { openai: {} } });
  fs.writeFileSync(file, catalog);
  const output = await interact(["init"], [...login(), ["Default model (", ""]]);
  expect(output).toContain("No provider credentials found");
  expect(fs.readFileSync(file, "utf8")).toBe(catalog);
});

it("prompts in the REPL for a built-in provider without credentials", async () => {
  fs.writeFileSync(path.join(home, "models.json"), JSON.stringify({ providers: { openai: {} } }));
  const output = await interact([], [...login(), ["Default model (", ""], ["freeloop>", "/exit"]]);
  expect(output).toContain("No provider credentials found");
  expect(output).toContain("Signed in to openai");
});

it("rejects unauthenticated built-ins before starting a headless session or server", () => {
  fs.writeFileSync(path.join(home, "models.json"), JSON.stringify({ providers: { openai: {} } }));
  for (const args of [[], ["-p", "hello"], ["acp"], ["daemon"]]) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: home, env: env(), encoding: "utf8", timeout: 4000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("freeloop login");
    expect(result.stdout).toBe("");
    expect(fs.existsSync(path.join(home, "sessions"))).toBe(false);
  }
});

it("accepts a custom local endpoint without a key in init and the REPL", async () => {
  const local = { baseUrl: "http://127.0.0.1:11434/v1", api: "openai-completions", models: [{ id: "local-test" }] };
  fs.writeFileSync(path.join(home, "models.json"), JSON.stringify({ providers: { local } }));
  expect(await interact(["init"], [])).not.toContain("Log in now?");
  expect(await interact([], [["freeloop>", "/exit"]])).not.toContain("Log in now?");
});

it("finds a Codex installation without running it and keeps regular login available", async () => {
  const marker = path.join(home, "executed");
  fs.writeFileSync(path.join(home, process.platform === "win32" ? "codex.cmd" : "codex"),
    `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o700 });
  expect(hasCodexClient({ PATH: home }, home)).toBe(true);
  expect(hasCodexClient({ PATH: "." }, home)).toBe(false);
  const output = await interact(["init"], [...login(), ["Default model (", ""], ["Create starter catalog", "n"]], { PATH: home });
  expect(output).toContain("Codex CLI detected");
  expect(output).toContain("Signed in to openai");
  expect(fs.existsSync(marker)).toBe(false);
});

it("takes the Codex shortcut to method selection without opening a browser or reading a login", async () => {
  fs.mkdirSync(path.join(home, ".codex"));
  fs.writeFileSync(path.join(home, ".codex", "config.toml"), "");
  const child = spawn(process.execPath, [...terminal, cli, "init"], {
    cwd: home, env: { ...env(), PATH: "" }, timeout: 4000,
  });
  let output = "", selected = false;
  child.stdout.on("data", data => {
    output += data;
    if (!selected && output.includes("Log in now?")) {
      selected = true;
      child.stdin.write("c\n");
    }
    if (output.includes("Method [1]")) child.kill();
  });
  await once(child, "close");
  expect(output).toContain("openai-codex");
  expect(output).toContain("device code");
  expect(output).not.toContain("Provider (number or ID)");
  expect(fs.existsSync(path.join(home, "auth.json"))).toBe(false);
});

it("only saves confirmed Agent Plan chat models, preserving gateway IDs and existing files", async () => {
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url} ${req.headers.authorization ?? "anonymous"}`);
    if (req.method === "POST") {
      let body = "";
      req.on("data", chunk => { body += chunk; });
      req.on("end", () => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ choices: [{ message: { content: JSON.parse(body).model }, finish_reason: "stop" }] }));
      });
      return;
    }
    res.end(JSON.stringify({ data: [
      { id: "other/model" }, { id: "agent-plan/bad\nname" }, { id: "agent-plan/unsupported", native_endpoints: ["/v1/responses"] },
      { id: "agent-plan/test", context_window: 32000, max_output_tokens: 4096, baseUrl: "https://example.invalid", headers: { x: "!ignored" } },
      { id: "agent-plan/test" },
    ] }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    const port = String(address.port);
    const extra = { FREELOOP_AGENT_PLAN_PORT: port };
    const declined = spawn(process.execPath, [...terminal, cli, "init"], { cwd: home, env: { ...env(), ...extra }, timeout: 4000 });
    declined.stdout.on("data", data => { if (data.toString().includes("Log in now?")) declined.stdin.write("n\n"); });
    expect((await once(declined, "close"))[0]).toBe(1);
    expect(fs.existsSync(path.join(home, "models.json"))).toBe(false);
    const output = await interact(["init"], [["Log in now?", "a"], ["Default model (", "1"]], extra);
    expect(output).toContain(`Agent Plan at http://127.0.0.1:${port}/v1`);
    expect(output).not.toContain("Create starter catalog");
    const file = path.join(home, "models.json");
    const saved = fs.readFileSync(file, "utf8");
    expect(JSON.parse(saved).providers["agent-plan"]).toEqual({
      name: "Agent Plan", api: "openai-chat", baseUrl: `http://127.0.0.1:${port}/v1`,
      models: [{ id: "agent-plan/test", input: ["text"], reasoning: false, contextWindow: 32000, maxOutputTokens: 4096 }],
    });
    expect(JSON.parse(fs.readFileSync(path.join(home, "settings.json"), "utf8")).model).toBe("agent-plan/test");
    expect(fs.existsSync(path.join(home, "auth.json"))).toBe(false);
    expect(await interact(["init"], [], extra)).not.toContain("Log in now?");
    expect(fs.readFileSync(file, "utf8")).toBe(saved);
    const turn = await promisify(execFile)(process.execPath, [cli, "-p", "echo model"], { cwd: home, env: env(), timeout: 4000 });
    expect(turn.stdout).toContain("agent-plan/test");
    expect(requests).toEqual(["GET /v1/models anonymous", "GET /v1/models anonymous", "POST /v1/chat/completions anonymous"]);
  } finally {
    server.close();
  }
});

it("falls back on absent, malformed, oversized and incompatible catalogs", async () => {
  for (const body of ["invalid", " ".repeat(262145) + '{"data":[{"id":"agent-plan/test"}]}', '{"data":[{"id":"other/model"}]}']) {
    expect(await findAgentPlan("1234", async () => new Response(body))).toBeUndefined();
  }
  expect(await findAgentPlan("1234", async () => { throw new Error("offline"); })).toBeUndefined();
  expect(await findAgentPlan("1234", async () => new Response("", { status: 401 }))).toBeUndefined();
});
