// 启动电脑上已登录的官方命令行程序（Claude Code、Codex、Antigravity），用量算在用户自己的订阅里。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { emptyDir } from "../paths.ts";
import { ProviderError } from "./types.ts";

const IDLE_TIMEOUT_MS = 180_000;

export function findTool(name: "claude" | "codex" | "agy"): string | undefined {
  const file = process.platform === "win32" ? `${name}.exe` : name;
  const dirs = [
    join(homedir(), ".local", "bin"),
    ...(process.env.PATH ?? "").split(delimiter),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
  return dirs.filter(Boolean).map((dir) => join(dir, file)).find((path) => existsSync(path));
}

/**
 * 只传必要的环境变量。特别是不传 ANTHROPIC_API_KEY 和 GEMINI_API_KEY，
 * 否则这些程序会改用 API 密钥按量扣费，而不是用订阅。
 */
export function cleanEnv(): NodeJS.ProcessEnv {
  const keep = [
    "HOME", "USER", "LOGNAME", "PATH", "LANG", "TMPDIR", "SHELL",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
    "USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot", "TEMP", "TMP",
  ];
  return Object.fromEntries(keep.filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
}

/** 程序可能把 "@文件路径" 换成文件内容，所以转义。只能用于 JSON 文本：\u0040 在 JSON 里就是 @。 */
export const escapeMentions = (json: string) => json.replaceAll("@", "\\u0040");

interface CliRun {
  file: string;
  args: string[];
  /** 发给程序的一条消息，会写成一行 JSON。 */
  input: object;
  signal: AbortSignal;
  /** 在哪个文件夹里启动，默认是一个空文件夹。 */
  cwd?: string;
  /** 环境变量，默认只传必要的几个。 */
  env?: NodeJS.ProcessEnv;
  /** 多久没有任何输出就当作卡住。 */
  idleMs?: number;
  /** 程序启动不了时用的错误代码。 */
  failCode: string;
  /** 程序每输出一行 JSON 就调用一次。 */
  onEvent: (event: any) => void;
}

/** 运行到程序退出，返回它的报错文字。中途被 signal 停掉时正常返回，由调用的地方判断。 */
export async function runCli(
  { file, args, input, signal, cwd = emptyDir, env = cleanEnv(), idleMs = IDLE_TIMEOUT_MS, failCode, onEvent }: CliRun,
): Promise<string> {
  const child = spawn(file, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });

  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-2000); });
  child.stdin.on("error", () => {}); // 进程提前退出时，由下面的退出处理报告原因
  const exited = new Promise<void>((resolve, reject) => {
    child.on("error", (error) => reject(new ProviderError(failCode, error.message)));
    child.on("close", () => resolve());
  });
  exited.catch(() => {});

  const kill = () => child.kill();
  signal.addEventListener("abort", kill, { once: true });
  if (signal.aborted) kill();
  let timedOut = false;
  const onIdle = () => { timedOut = true; kill(); };
  let idle = setTimeout(onIdle, idleMs);

  try {
    child.stdin.end(JSON.stringify(input) + "\n");
    for await (const line of createInterface({ input: child.stdout })) {
      clearTimeout(idle);
      idle = setTimeout(onIdle, idleMs);
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      onEvent(event);
    }
    await exited;
  } finally {
    clearTimeout(idle);
    signal.removeEventListener("abort", kill);
  }
  if (timedOut && !signal.aborted) throw new ProviderError("timeout");
  return stderr;
}
