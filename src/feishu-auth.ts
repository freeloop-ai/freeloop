import { execFile, spawnSync } from "node:child_process";

const installCommand = "npm install -g @larksuite/cli";
export class MissingCli extends Error {
  constructor() { super(`Install lark-cli on PATH with ${installCommand}`); }
}
class MissingProfile extends Error {}

export function checkBot(profile: string, run = (args: string[]) => spawnSync("lark-cli", args, {
  encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"],
})) {
  const name = `'${profile.replaceAll("'", "'\\''")}'`;
  const config = run(["config", "show", "--profile", profile]);
  if ((config.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") throw new MissingCli();
  if (config.status !== 0) {
    let missing = false;
    try { missing = JSON.parse(config.stderr)?.error?.subtype === "not_configured"; } catch { /* Unknown failures must not trigger creation. */ }
    if (missing) throw new MissingProfile(`Run freeloop feishu auth --profile ${name} in a terminal`);
    const reason = (config.error as NodeJS.ErrnoException | undefined)?.code ?? config.signal ?? config.status;
    throw new Error(`Cannot read profile (${reason}). Check lark-cli config show --profile ${name}`);
  }
  const endpoint = "/open-apis/bot/v3/info";
  const result = run(["api", "GET", endpoint, "--as", "bot", "--profile", profile]);
  if (result.status === 0) {
    let body;
    try { body = JSON.parse(result.stdout); } catch { /* Never echo raw API output. */ }
    if (body?.ok === true || body?.code === 0) {
      const id = body.data?.open_id ?? body.data?.bot?.open_id ?? body.bot?.open_id;
      if (typeof id === "string" && id.trim()) return [id.trim()];
      throw new Error("Bot API returned no open_id. Update lark-cli with npm install -g @larksuite/cli@latest and retry.");
    }
  }
  throw new Error(`Check bot access with lark-cli api GET ${endpoint} --as bot --profile ${name}`);
}

function installCli() {
  console.error(`Running ${installCommand} ...`);
  const result = spawnSync("npm", ["install", "-g", "@larksuite/cli"], { timeout: 180000, stdio: "ignore" });
  if (result.status !== 0) {
    const reason = (result.error as NodeJS.ErrnoException | undefined)?.code ?? result.signal ?? result.status;
    throw new Error(`Global install failed (${reason}). Check npm and permissions, then try ${installCommand}`);
  }
}

function createProfile(profile: string) {
  return new Promise<void>((resolve, reject) => {
    // lark-cli prints the verification URL on stderr before waiting for browser approval.
    // Forward only that line. Other output may include private configuration data.
    console.error("Requesting a Feishu authorization link ...");
    let pending = "", shown = false, linkTimedOut = false;
    const child = execFile("lark-cli", ["config", "init", "--new", "--name", profile], {
      timeout: 600000, maxBuffer: 256 * 1024,
    }, error => {
      clearTimeout(linkTimeout);
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
      if (linkTimedOut) return reject(new Error("No authorization link received. Check connectivity and update lark-cli before retrying."));
      if (error) return reject(new Error(`Bot setup failed (${error.signal ?? error.code}). Check lark-cli config init --help and retry freeloop feishu auth.`));
      resolve();
    });
    function cancel() { child.kill(); }
    const linkTimeout = setTimeout(() => { linkTimedOut = true; cancel(); }, 30000);
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    child.stdin?.end();
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      if (shown) return;
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const url = line.trim();
        if (/^https:\/\/open\.(?:feishu\.cn|larksuite\.com)\/page\/cli\?user_code=[\w%.-]+(?:&(?:lpv|ocv|from)=[\w%+.-]+)*$/.test(url)) {
          clearTimeout(linkTimeout);
          console.error(`Open this link to authorize your bot, then return here:\n${url}\nWaiting for approval ...`);
          shown = true;
          break;
        }
      }
    });
  });
}

type Prompt = (question: string) => Promise<string>;

export async function withCli<T>(action: () => T, prompt?: Prompt): Promise<T> {
  try { return action(); } catch (error) {
    if (!(error instanceof MissingCli) || !prompt ||
        !/^y(es)?$/i.test(await prompt(`lark-cli was not found. Install globally with ${installCommand}? [y/N] `))) throw error;
    installCli();
    try { return action(); } catch (retry) {
      if (retry instanceof MissingCli) throw new Error("Installation finished but lark-cli is still missing. Check the global npm bin directory on PATH.");
      throw retry;
    }
  }
}

export async function setupBot(profile: string, prompt?: Prompt) {
  try { return await withCli(() => checkBot(profile), prompt); } catch (error) {
    if (!(error instanceof MissingProfile) || !prompt ||
        !/^y(es)?$/i.test(await prompt(`Create a new Feishu bot for profile ${profile}? [y/N] `))) throw error;
    await createProfile(profile);
    return checkBot(profile);
  }
}
