// 让 GPT 在副本里动手：用 OpenAI 官方的 Codex，ChatGPT 的 Mac app 里自带。用量算在用户的 ChatGPT 套餐里。
// 登录用渐识渐行自己的“用 ChatGPT 登录”，做法按官方文档：https://developers.openai.com/siwc/token-sharing-open-source/
// 用户自己的 Codex 设置、登录和对话都不碰：每份副本有自己的 codex 文件夹，副本删掉时一起删。
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getAccessToken } from "../chatgpt-auth.ts";
import type { Effort } from "../models.ts";
import { boxCodex, type Wide } from "../sandbox.ts";
import type { Step } from "./claude.ts";
import { findTool, runCli } from "./cli.ts";
import { withSearch } from "./gpt-search.ts";
import { answerTools, SERVER, type Toolbox } from "./tools.ts";
import { ProviderError } from "./types.ts";

const BUNDLED = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
const RESPONSES_URL = "https://api.openai.com/v1/responses";
/** 一次最多做这么多步，和 Claude 的上限差不多，免得一直做下去用光额度。 */
const MAX_STEPS = 150;
/** 等看网页、搜索的工具多久（毫秒）。不写的话只等一分钟，而打开一个要先启动的网页、搜一次可能更久。 */
const TOOL_MS = 200_000;

export const findCodex = () => findTool("codex") ?? (existsSync(BUNDLED) ? BUNDLED : undefined);

// ---------- 这份副本的 Codex 用的文件 ----------
// home/ 是它自己的文件夹，AI 也能写；其余的 AI 写不了，渐识渐行往里写东西时才不会被它用链接引到别处。

export const codexDir = (jobDir: string) => join(jobDir, "codex");
const threadFile = (jobDir: string) => join(codexDir(jobDir), "thread.json");
const mark = (system: string) => createHash("sha256").update(system + HABITS + ONLINE_HABITS).digest("hex");

/** 上次的对话。Codex 接着做时只认当时的说明，所以说明变了就不接，从头交代一遍。 */
export function lastThread(jobDir: string, system: string): string | undefined {
  try {
    const saved = JSON.parse(readFileSync(threadFile(jobDir), "utf8"));
    return saved.system === mark(system) ? saved.id : undefined;
  } catch {
    return undefined; // 还没有开始过
  }
}

/** 中间换别的 AI 做过，上次的对话对不上现在的样子了。 */
export const forgetThread = (jobDir: string) => rmSync(threadFile(jobDir), { force: true });

/**
 * Codex 的设置，每次动手前重新写。用 --strict-config 启动，有一条它不认识就不运行。关住它靠的是 sandbox.ts，不是这里。
 * 它自己的本事尽量都留着：副本里的 AGENTS.md 会自己读，能派帮手（只在用户要求时才派，帮手和它关在一起）。
 * 关掉的是要连别的地方、要用这台电脑上别的程序的。web_search 打开了也没有用，见 gpt-search.ts。
 */
function settings(system: string, { url, toolsUrl }: { url: string; toolsUrl?: string }, env: Record<string, string>): string {
  const text = JSON.stringify; // 用 JSON 的写法写字符串，TOML 也认
  const off = [
    "apps", "plugins", "remote_plugin", "hooks", "goals", "image_generation", "browser_use", "computer_use", "in_app_browser", "shell_snapshot",
    "tool_suggest", "skill_mcp_dependency_install", "workspace_dependencies", "statsig_gates", "sleep_tool",
    "unbounded_connection_retries", // 开着的话，断网时会一直重连下去
  ];
  return `model_provider = "jianshi"
allow_login_shell = false
web_search = "disabled"
project_root_markers = []
check_for_update_on_startup = false
developer_instructions = ${text(system)}
[agents]
enabled = true
[history]
persistence = "none"
[analytics]
enabled = false
[feedback]
enabled = false
[otel]
exporter = "none"
metrics_exporter = "none"
[skills.bundled]
enabled = false
[features]
${off.map((name) => `${name} = false`).join("\n")}
[shell_environment_policy.set]
${Object.entries(env).map(([name, value]) => `${name} = ${text(value)}`).join("\n")}
[model_providers.jianshi]
name = "ChatGPT"
base_url = ${text(url)}
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
${toolsUrl ? `[mcp_servers.${SERVER}]
url = ${text(toolsUrl)}
startup_timeout_sec = 30
tool_timeout_sec = ${TOOL_MS / 1000}
` : ""}`;
}

/** Codex 和 Claude 不一样的地方。 */
const HABITS = `

用工具时：
- 你只能读写当前文件夹，没有网络。别处写着不限制，也以这一条为准。
- 每条命令的第一行写一个 # 号，后面用简短的中文说明这一步在做什么，用户会看到。例如“# 运行测试”，换行，再写命令。这一行是注释，不要用 printf 或 echo 打印出来。
- 临时文件放 $TMPDIR，/tmp 用不了。
- 删东西用 rm 或 rm -r，不要加 -f，加了会被拒绝。
- 不要用 request_user_input_async 和 send_message_to_user_async，用户看不到。要问用户、要报告问题，只按上面的写法写在回复里。
- 中途说的话用户也能看到，但他多半只看最后一条，所以最后一条回复要写完整。`;

/** 能上网时，上面说没有网络的那一句换成这样。 */
const ONLINE_HABITS = HABITS.replace("- 你只能读写当前文件夹，没有网络。别处写着不限制，也以这一条为准。",
  "- 你只能读写当前文件夹和 $HOME。命令能上网，见“环境限制”。别处写着不限制，也以那几条为准。\n- 查资料用 search_web 搜索；已经知道网址的，直接用 curl 打开。");

/** Codex 只告诉 GPT 有渐识渐行的这几个工具，不说怎么用，所以在这里写全。 */
const habitsWith = ({ tools }: Toolbox) => `
- 还有几个工具不在 exec 的说明里，但用得了，这样用，截图也会放进来：
const r = await tools.mcp__${SERVER}__${tools[0].name}({}); for (const one of r.content) one.type === "image" ? image(one) : text(one.text);
它们的说明（前面都要加 mcp__${SERVER}__）：${JSON.stringify(tools)}`;

// ---------- 转接到 OpenAI ----------

/** 只许请求模型回话：不许带上要联网的工具，也不许让 OpenAI 去取网上的图片和文件，不然副本里的内容能借它传出去。 */
function isPlain(value: unknown, key = ""): boolean {
  if (typeof value === "string") return !/^(image|file)_url$/.test(key) || value.startsWith("data:");
  if (Array.isArray(value)) {
    return value.every((one) => (key !== "tools" || ["function", "custom", "namespace"].includes(one?.type)) && isPlain(one));
  }
  return !value || typeof value !== "object" || Object.entries(value).every(([name, one]) => isPlain(one, name));
}

/**
 * 沙盒里只连得上这里。登录凭证由这里加上，Codex 和它运行的命令都拿不到；做得久、凭证过期了，这里会换成新的。
 * 网址里带一段随机的字，这台电脑上别的程序猜不到，用不了。
 * 看网页、搜索的工具也从这里给，这样隔离不用为它们多放开一个端口。
 */
async function openRelay(signal: AbortSignal, eyes: Toolbox | undefined, onHelper: (id: string, name: string) => void): Promise<{ port: number; url: string; toolsUrl?: string; close: () => void }> {
  const path = `/${randomUUID()}`;
  const tools = eyes && answerTools(eyes);
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    if (tools && req.url === `${path}/tools`) return tools.answer(req, res);
    if (req.method !== "POST" || req.url !== `${path}/responses`) return void res.writeHead(404).end("{}");
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!isPlain(body) || body.store !== false) return void res.writeHead(400).end('{"error":{"code":"not_allowed","message":"not_allowed"}}');
    const { "x-openai-subagent": kind, "x-codex-turn-metadata": about, thread_id } = body.client_metadata ?? {};
    if (kind === "collab_spawn") onHelper(String(thread_id), String(about).match(/"agent_name":"([^"]*)"/)?.[1].split("/").at(-1) ?? "");
    let token;
    try {
      token = await getAccessToken();
    } catch (error) {
      const code = error instanceof ProviderError ? error.code : "chatgpt_login";
      return void res.writeHead(code === "network" ? 503 : 401).end(JSON.stringify({ error: { code, message: code } }));
    }
    const response = await fetch(RESPONSES_URL, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    });
    res.writeHead(response.status, { "Content-Type": response.headers.get("content-type") ?? "application/json" });
    if (response.body) await pipeline(Readable.fromWeb(response.body as any), res);
    else res.end();
  };
  const server = createServer((req, res) => { answer(req, res).catch(() => res.destroy()); }); // 断开后 Codex 会自己重试几次
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}${path}`;
  return { port, url, ...(tools && { toolsUrl: `${url}/tools` }), close: () => { server.close(); server.closeAllConnections(); } };
}

// ---------- 动手 ----------

function errorCode(text: string, started: boolean): string {
  if (/no rollout found/i.test(text)) return "session_missing";
  if (!started) return "codex_failed";
  if (/not_eligible/i.test(text)) return "chatgpt_not_eligible";
  if (/plan_disabled/i.test(text)) return "chatgpt_plan_disabled";
  if (/\b401\b|unauthorized/i.test(text)) return "chatgpt_login";
  if (/\b429\b|usage.?limit|rate limit|quota/i.test(text)) return "chatgpt_limit";
  if (/model_not_found|model .*(not found|does not exist|not supported)/i.test(text)) return "model_unavailable";
  if (/high demand|overloaded|\b5\d\d\b/i.test(text)) return "provider_busy";
  if (/connection|network|timed out|stream disconnected/i.test(text)) return "network";
  return "chatgpt_failed";
}

/** 命令的第一行是给用户看的说明（见 HABITS）。真的 GPT 常常用 printf 把它打印出来，也认。没写的话，显示命令本身。 */
function commandTitle(command: string): string {
  const own = command.match(/^\S*sh -l?c (['"])([\s\S]*)\1$/)?.[2] ?? command;
  const printed = [...own.matchAll(/(?:^|[;\n&])\s*(?:printf|echo)\s+['"\\]+#+\s*([^'"\\]+)/g)].map(([, title]) => title.trim()).join("、");
  return (own.match(/^\s*#+\s*(.+)/)?.[1] ?? (printed || own.trim().split("\n")[0])).slice(0, 200);
}

function toStep(item: any, copy: string): Step | undefined {
  if (item?.type === "command_execution") return { kind: "run", detail: commandTitle(String(item.command ?? "")) };
  if (item?.type !== "file_change") return undefined;
  const paths = (item.changes ?? []).map(({ path }: { path?: unknown }) => relative(copy, String(path)));
  return { kind: "edit", detail: paths.join("、").slice(0, 200) };
}

export interface CodexRequest {
  model: string;
  effort: Effort;
  system: string;
  input: object;
  /** 用户发的图，JPEG 的 base64。 */
  images?: string[];
  /** 这份副本的文件夹，里面的 work 是 AI 能改的那一份。 */
  jobDir: string;
  /** 接着做哪一段对话（见 lastThread）；不给就是新的一段。 */
  thread?: string;
  /** 看网页的工具；这次不能看就没有。 */
  eyes?: Toolbox;
  /** 能上网时才有。 */
  wide?: Wide;
  signal: AbortSignal;
  onStep: (step: Step) => void;
  onText?: (text: string) => void;
}

/** 让 Codex 在副本里动手，返回它最后说的话。要接着做、但那段对话已经不在了，报错 session_missing。 */
export async function workWithCodex({ model, effort, system, input, images = [], jobDir, thread, eyes, wide, signal, onStep, onText }: CodexRequest): Promise<string> {
  const file = findCodex();
  if (!file) throw new ProviderError("codex_missing");
  await getAccessToken(); // 没登录就直接说明，不用等 Codex 试好几次
  const own = codexDir(realpathSync(jobDir));
  const copy = realpathSync(join(jobDir, "work"));
  const [home, temp, bin] = ["home", "temp", "bin"].map((name) => join(own, name));
  for (const dir of [temp, bin]) rmSync(dir, { recursive: true, force: true });
  for (const dir of [home, temp, bin]) mkdirSync(dir, { recursive: true });
  // Codex 只认图片文件。写相对的位置，这样用户的文件夹名里有什么字都不碍事。接着做时要写在 resume 后面。
  const pictures = images.flatMap((data, i) => {
    const file = join(temp, `picture-${i + 1}.jpg`);
    writeFileSync(file, Buffer.from(data, "base64"));
    return ["-i", relative(copy, file)];
  });

  const tooLong = new AbortController();
  const stop = AbortSignal.any([signal, tooLong.signal]);
  let steps = 0;
  const count = () => { if (++steps >= MAX_STEPS) tooLong.abort(); };
  const more = wide ? withSearch(eyes, { signal: stop, onStep }) : eyes;
  // 看网页、搜索的进展由它们自己写，这里只数次数。
  const helpers = new Set<string>();
  // 帮手做了什么，Codex 的进展里没有，只有它们也要经过转接。所以在那里记：派了谁，用户看得到；它们的每一步也算进上限，免得悄悄用掉很多额度。
  const relay = await openRelay(stop, more && { ...more, use: (...call) => { count(); return more.use(...call); } }, (id, name) => {
    if (!helpers.has(id)) onStep({ kind: "helper", detail: name });
    helpers.add(id);
    count();
  });
  let box: ReturnType<typeof boxCodex> | undefined;
  let started = false;
  let finished = false;
  let last = "";
  let failure = "";
  try {
    box = boxCodex({
      file, copy, home, temp, bin, wide, port: relay.port,
      args: [
        "exec", "--json", "--strict-config", "--skip-git-repo-check", "--ignore-rules",
        // 意思是不用它自带的沙盒：外面已经有渐识渐行更严的一层，两层套不起来。
        "--dangerously-bypass-approvals-and-sandbox",
        ...(thread ? [] : pictures), "-m", model, "--effort", effort, "-C", copy, ...(thread ? ["resume", ...pictures, thread, "-"] : ["-"]),
      ],
    });
    // 开服务用的那几个环境变量只给它运行的命令。Codex 自己要连转接，不能换成管道。
    writeFileSync(join(home, "config.toml"), settings(system + (wide ? ONLINE_HABITS : HABITS) + (more ? habitsWith(more) : ""), relay, { HOME: temp, ...box.commandEnv }));
    const stderr = await runCli({
      file: box.file, args: box.args, env: box.env, cwd: copy, signal: stop, input,
      // 跑测试之类的命令可能很久没有输出。
      idleMs: 10 * 60_000,
      failCode: "codex_failed",
      onEvent: ({ type, item, thread_id, error }) => {
        if (type === "thread.started") {
          started = true;
          writeFileSync(threadFile(jobDir), JSON.stringify({ id: String(thread_id), system: mark(system) }));
        } else if (type === "turn.completed") finished = true;
        else if (type === "turn.failed") failure = String(error?.message ?? "失败了");
        else if (type === "item.started") {
          const step = toStep(item, copy);
          if (!step) return;
          onStep(step);
          count();
        } else if (type === "item.completed" && item?.type === "agent_message") {
          last = String(item.text ?? "");
          onText?.(last);
        }
      },
    });
    if (signal.aborted) return "";
    if (tooLong.signal.aborted) throw new ProviderError("job_too_long");
    if (failure || !finished) throw new ProviderError(errorCode(failure || stderr, started), failure || stderr);
    return last.trim();
  } finally {
    relay.close();
    box?.close();
    for (const dir of [temp, bin]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}
