import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setupBot } from "../src/feishu-auth.js";
import { feishuCommand } from "../src/feishu-cli.js";

let dir: string;
function script(name: string, body: string) {
  writeFileSync(join(dir, name), `#!/bin/sh\ncd "$PATH" || exit 1\n${body}\n`, { mode: 0o755 });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "feishu-auth-"));
  vi.stubEnv("PATH", dir);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  script("npm", 'echo "$*" >install; /bin/mv stub lark-cli');
  script("stub", `echo "$*" >>calls
case "$1 $2" in
  'config show') [ -f ready ] || { echo '{"error":{"subtype":"not_configured"}}' >&2; exit 3; } ;;
  'config init') echo private; echo private >&2
    echo '  https://open.feishu.cn/page/cli?user_code=TEST&lpv=1.0.100&ocv=1.0.100&from=cli' >&2
    echo ok >ready ;;
  'api GET') echo '{"code":0,"bot":{"open_id":"self"}}' ;;
  *) exit 1 ;;
esac`);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it("confirms global installation and profile creation separately, then rechecks bot access", async () => {
  const prompt = vi.fn().mockResolvedValue("yes");
  expect(await setupBot("team", prompt)).toEqual(["self"]);
  expect(prompt.mock.calls.map(([text]) => text)).toEqual([expect.stringContaining("npm install -g @larksuite/cli"), expect.stringContaining("team")]);
  expect(readFileSync(join(dir, "install"), "utf8").trim()).toBe("install -g @larksuite/cli");
  expect(readFileSync(join(dir, "calls"), "utf8").trim().split("\n")).toEqual([
    "config show --profile team", "config init --new --name team", "config show --profile team",
    "api GET /open-apis/bot/v3/info --as bot --profile team",
  ]);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining("user_code=TEST&lpv=1.0.100&ocv=1.0.100&from=cli"));
  expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("private"));
  await feishuCommand(["auth", "--profile", "team"]);
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining("bot API reachable"));
});

it("never installs unattended or on a default no", async () => {
  await expect(setupBot("team")).rejects.toThrow("npm install");
  await expect(setupBot("team", async () => "")).rejects.toThrow("npm install");
  expect(existsSync(join(dir, "install"))).toBe(false);
});

it("stops after declining creation, or when an existing configuration is unreadable", async () => {
  const prompt = vi.fn().mockResolvedValueOnce("y").mockResolvedValue("n");
  await expect(setupBot("team", prompt)).rejects.toThrow("feishu auth");
  expect(existsSync(join(dir, "ready"))).toBe(false);
  script("lark-cli", "exit 3");
  await expect(setupBot("team", prompt)).rejects.toThrow("config show");
  expect(prompt).toHaveBeenCalledTimes(2);
});

it.each([[1, "Global install failed"], [0, "still missing"]] as const)("does not loop after npm exits %s", async (status, message) => {
  script("npm", `exit ${status}`);
  const prompt = vi.fn().mockResolvedValue("y");
  await expect(setupBot("team", prompt)).rejects.toThrow(message);
  expect(prompt).toHaveBeenCalledTimes(1);
});

it("keeps failed registrations private and cleans up signal listeners", async () => {
  script("lark-cli", `if [ "$2" = show ]; then echo '{"error":{"subtype":"not_configured"}}' >&2; exit 3; fi
    echo 'https://open.feishu.cn/page/cli?user_code=TEST&unexpected=private' >&2
    echo private >&2; exit 7`);
  const listeners = () => [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
  const before = listeners();
  await expect(setupBot("team", async () => "yes")).rejects.toThrow("Bot setup failed (7)");
  expect(listeners()).toEqual(before);
  expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("private"));
});

function profileStub() {
  vi.stubEnv("LARK_CLI_PROFILE", undefined);
  vi.stubEnv("LARKSUITE_CLI_PROFILE", undefined);
  script("lark-cli", `echo "$*" >>calls
case "$1 $2" in
  'profile list') echo '[{"name":"dev","active":true,"user":"private"},{"name":"prod","active":false}]' ;;
  'profile use') [ "$3" = -- ] && [ "$4" != unknown ] || exit 2 ;;
  'config show') exit 0 ;;
  'api GET') echo '{"code":0,"bot":{"open_id":"self"}}' ;;
  *) exit 1 ;;
esac`);
}

it("lists only profile names and supports named selection and toggle-back", async () => {
  profileStub();
  await feishuCommand(["profile", "list"]);
  expect(console.log).toHaveBeenCalledWith("dev (current)");
  expect(console.log).toHaveBeenCalledWith("prod");
  expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining("private"));
  vi.stubEnv("LARK_CLI_PROFILE", "override");
  await feishuCommand(["profile", "use", "dev"]);
  await feishuCommand(["profile", "use", "-"]);
  expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Environment override: override"));
  await expect(feishuCommand(["profile", "use", "unknown"])).rejects.toThrow("profile use failed");
  const calls = readFileSync(join(dir, "calls"), "utf8").split("\n");
  expect(calls.filter(call => call.startsWith("profile use"))).toEqual(["profile use -- dev", "profile use -- -", "profile use -- unknown"]);
});

it("resolves explicit, legacy environment, native environment and saved profiles in order", async () => {
  profileStub();
  await feishuCommand(["doctor"]);
  vi.stubEnv("LARKSUITE_CLI_PROFILE", "native");
  await feishuCommand(["doctor"]);
  vi.stubEnv("LARK_CLI_PROFILE", "legacy");
  await feishuCommand(["auth"]);
  await feishuCommand(["auth", "--profile", "explicit"]);
  const calls = readFileSync(join(dir, "calls"), "utf8").split("\n");
  expect(calls.filter(call => call === "profile list")).toHaveLength(1);
  expect(calls.filter(call => call.startsWith("config show"))).toEqual(
    ["dev", "native", "legacy", "explicit"].map(name => `config show --profile ${name}`));
});

it("uses default only for an empty list and rejects unreadable selections", async () => {
  profileStub();
  script("lark-cli", `echo "$*" >>calls
if [ "$1" = profile ]; then echo '[]'; else echo '{"code":0,"bot":{"open_id":"self"}}'; fi`);
  await feishuCommand(["doctor"]);
  expect(readFileSync(join(dir, "calls"), "utf8")).toContain("config show --profile default");
  script("lark-cli", `echo '[{"name":"dev","active":false}]'`);
  await expect(feishuCommand(["doctor"])).rejects.toThrow("No unique current profile");
  script("lark-cli", "echo private");
  await expect(feishuCommand(["doctor"])).rejects.toThrow("Unexpected lark-cli profile list output");
});

it("rejects invalid profile operations without running lark-cli", async () => {
  profileStub();
  for (const args of [[], ["list", "extra"], ["use"], ["use", "  "], ["use", "dev", "prod"], ["list", "--profile", "prod"]]) {
    await expect(feishuCommand(["profile", ...args])).rejects.toThrow("Usage:");
  }
  expect(existsSync(join(dir, "calls"))).toBe(false);
});
