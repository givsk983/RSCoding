import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Effort } from "../models.ts";
import { openShell, type Wide } from "../sandbox.ts";
import { escapeMentions, findTool, runCli } from "./cli.ts";
import { deskTools, MAX_SECONDS, useDesk } from "./desk.ts";
import { openTools, SERVER, type Toolbox } from "./tools.ts";
import { type ChatMessage, type ChatRequest, ProviderError } from "./types.ts";

// 关掉记忆、设置、技能和外部连接。动手时要用渐识渐行自己的工具，而 --safe-mode 会连它一起关掉，所以换成 --restricted（见 workWithClaude）。
export const SAFE = "--safe-mode";
export const ISOLATED = [
  "--setting-sources", "",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--input-format", "stream-json",
  "--output-format", "stream-json",
  "--verbose",
];

/**
 * 动手时，它自带的看文件、改文件、跑命令都不用，换成渐识渐行的四个（见 desk.ts），和 Gemini 用的是同一套隔离。
 * 2026-12-26 试过，它自带的沙盒里能读到系统的临时文件夹、能列出钥匙串里有什么，看到的会随对话发出去。
 */
const habitsOf = (wide: boolean) => `用工具时：
- 这几个工具名字前面都有 mcp__${SERVER}__：read_file 看文件，edit_file 改文件里的一处，write_file 写新文件或整个重写，run_command 运行命令。没有 Read、Edit、Write、Glob、Grep、Bash，之前用过的也没有了。找文件、搜内容用 run_command，例如 ls、find、grep。
- 路径从副本的最外层写起，例如 src/index.html。长文件会分几次给你，按提示从后面接着看。项目里的图片文件看不了，用户发来的图看得到。
- 运行命令时，title 用简短的中文写，用户会看到，前面说的 description 就是它。${wide ? "命令能上网，见“环境限制”。" : ""}
- 一条命令结束时，它留在后台的程序也会停掉。一次最多跑 ${MAX_SECONDS} 秒。临时文件放 $TMPDIR，/tmp 用不了。${wide ? `
- WebSearch 能搜索网页。要打开一个网址，用 run_command 里的 curl。` : ""}`;
/** 工具给回去的内容，一次最多这么多字节。 */
const MAX_REPLY = 30_000;

/** 用完就算，不把对话存在电脑上。 */
export const NO_RECORD = ["--no-session-persistence"];

export type Block =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: "image/jpeg"; data: string } };

export const toBlock = (data: string): Block => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });

/**
 * Claude Code 会把开头的 "/xxx" 当命令执行，把 "@文件路径" 换成文件内容。
 * 用户打的字不该触发这些，所以整段对话写成 JSON，并把 @ 转义。
 */
function buildPrompt(messages: ChatMessage[]): Block[] {
  const images: Block[] = [];
  const json = JSON.stringify(messages.map(({ role, content, images: own = [] }) => {
    const numbers = own.map((data) => {
      images.push(toBlock(data));
      return images.length;
    });
    return { role, content, ...(numbers.length && { images: numbers }) };
  }));
  const text = [
    "下面是到目前为止的对话记录（JSON 格式，assistant 是你之前的回答）。",
    "请直接回复最后一条 user 消息，只输出回复正文，不要提到 JSON 或对话记录的格式。",
    ...(images.length ? ["前面附上了用户发的图片，images 里的编号就是第几张图。不要向用户提编号。"] : []),
    "",
    escapeMentions(json),
  ].join("\n");
  return [...images, { type: "text", text }];
}

export function errorCode(reason: string, text: string): string {
  if (reason === "authentication_failed" || /not logged in|\/login/i.test(text)) return "claude_login";
  if (reason === "rate_limit" || /limit reached|usage limit|hit your .*limit/i.test(text)) return "claude_limit";
  if (reason === "model_not_found") return "model_unavailable";
  if (reason === "overloaded" || reason === "server_error") return "provider_busy";
  return "claude_failed";
}

export function chatWithClaude({ messages, ...request }: ChatRequest): Promise<void> {
  return runClaude({ ...request, prompt: buildPrompt(messages) });
}

/** prompt 会原样交给 Claude Code，里面用户写的内容必须先按 buildPrompt 的方式处理过。 */
export async function runClaude(
  { model, effort, system, prompt, signal, onText, onSearch }: Omit<ChatRequest, "messages"> & { prompt: Block[] },
): Promise<void> {
  const file = findTool("claude");
  if (!file) throw new ProviderError("claude_missing");

  const args = [
    "-p",
    "--model", model,
    "--system-prompt", system,
    "--effort", effort,
    // 工具最多只开放联网搜索，碰不到电脑上的文件。
    "--tools", onSearch ? "WebSearch" : "",
    ...(onSearch ? ["--allowedTools", "WebSearch"] : []),
    "--include-partial-messages",
    ...NO_RECORD,
    SAFE, ...ISOLATED,
  ];

  let reason = "";
  let wrote = false;
  let gap = false;
  let result: { is_error?: boolean; result?: string } | undefined;
  const stderr = await runCli({
    file, args, signal,
    input: { type: "user", message: { role: "user", content: prompt } },
    failCode: "claude_failed",
    onEvent: (event) => {
      if (event.type === "stream_event") {
        const { type, delta, content_block: block } = event.event ?? {};
        if (type === "content_block_delta" && delta?.type === "text_delta") {
          // 搜索前后的两段话是分开给的，中间补个空行。
          if (gap) onText("\n\n");
          gap = false;
          wrote = true;
          onText(delta.text);
        } else if (type === "content_block_start") {
          if (block?.type === "tool_use") onSearch?.();
          gap = wrote;
        }
      } else if (event.type === "assistant" && event.error) {
        reason = event.error;
      } else if (event.type === "result") {
        result = event;
      }
    },
  });

  if (signal.aborted) return;
  if (!result || result.is_error) {
    const text = result?.result || stderr;
    throw new ProviderError(errorCode(reason, text), text);
  }
}

/** 动手的 AI 做的一步，或者中途说的一段话（say）。 */
export interface Step {
  /**
   * search 是在网上搜索；look 是在看网页，由 look.ts 写；more 是到了次数上限，自动接着做，install 是在装依赖，say 是它说的话，由 jobs.ts 写。
   * visit 是打开外面的网址，helper 是派帮手，blocked 是自动审查没让做，ask 是做到一半问了用户什么，reply 是用户怎么答的，都只有 Claude 用自带的工具时才有（见 claude-own.ts）。
   */
  kind: "read" | "edit" | "run" | "search" | "look" | "more" | "install" | "say" | "visit" | "helper" | "blocked" | "ask" | "reply";
  detail: string;
  /** 改文件的这一步加了几行、去掉几行。看不出来的没有。 */
  add?: number;
  del?: number;
}

function toStep(name: string, input: Record<string, unknown>, cwd: string): Step {
  if (name === "Bash") return { kind: "run", detail: String(input.description ?? input.command ?? "").slice(0, 200) };
  if (name === "WebSearch") return { kind: "search", detail: String(input.query ?? "").slice(0, 200) };
  const path = input.file_path ?? input.path;
  const detail = typeof path === "string" ? relative(cwd, path) || "." : String(input.pattern ?? "");
  return { kind: name === "Edit" || name === "Write" ? "edit" : "read", detail: detail.slice(0, 200) };
}

export interface WorkRequest {
  /** look 只能看文件；work 还能改文件、运行命令。 */
  mode: "look" | "work";
  model: string;
  effort: Effort;
  system: string;
  input: object;
  /** 用户发的图，JPEG 的 base64。 */
  images?: string[];
  /** 项目副本所在的文件夹，AI 只能读写这里面的东西。 */
  cwd: string;
  /** 对话的编号。resume 是接着那一段做；不给就用完不留。 */
  session?: { id: string; resume: boolean };
  /** 看网页的工具；这次不能看就没有。 */
  eyes?: Toolbox;
  /** “放开干活”打开时才有。 */
  wide?: Wide;
  signal: AbortSignal;
  /** AI 每用一次工具就调用一次。 */
  onStep: (step: Step) => void;
  /** AI 中途说的每一段话。 */
  onText?: (text: string) => void;
}

/** 动手的地方。临时的东西放在副本旁边的 claude 里，做完就删。 */
function openDesk(cwd: string, wide: Wide | undefined, eyes: Toolbox | undefined, given: Pick<WorkRequest, "signal" | "onStep">) {
  const own = join(realpathSync(dirname(cwd)), "claude");
  const [temp, bin] = ["temp", "bin"].map((name) => join(own, name));
  const tidy = () => rmSync(own, { recursive: true, force: true, maxRetries: 5 });
  tidy();
  for (const dir of [temp, bin]) mkdirSync(dir, { recursive: true });
  const copy = realpathSync(cwd);
  const shell = openShell({ copy, temp, bin, wide });
  const box: Toolbox = {
    tools: [...deskTools, ...(eyes?.tools ?? [])],
    use: (name, args) => (eyes?.tools.some((one) => one.name === name) ? eyes.use(name, args) : useDesk(name, args, { copy, shell, max: MAX_REPLY, ...given })),
  };
  return { box, close: () => { shell.close(); tidy(); } };
}

/**
 * 让 Claude Code 在副本里看文件或动手改文件，返回它最后说的话。
 * 下面这组限制用真实的 Claude Code（2.1.358）逐项试过：读写副本以外的文件、联网、要求关掉沙盒重试，都会被拦住。
 * 改动任何一项之后，要跑 node tests/run.mjs claude-limits。接着上次做时，这些限制照样要给，上次的不会自动带过来。
 * --restricted 是不读用户和项目里的设置、说明、记忆和钩子，看文件、改文件的工具也只能碰副本。
 * 要接着做、但那段对话已经不在了，报错 session_missing。
 */
export async function workWithClaude({ mode, model, effort, system, input, images = [], cwd, session, eyes, wide, signal, onStep, onText }: WorkRequest): Promise<string> {
  const file = findTool("claude");
  if (!file) throw new ProviderError("claude_missing");
  const desk = mode === "work" ? openDesk(cwd, wide, eyes, { signal, onStep }) : undefined;
  const settings = {
    // 动手时它没有自带的工具，用不上这一层。留着，万一哪次更新后又有了，也还关着。
    sandbox: {
      enabled: true,
      // 沙盒开不起来就不运行。默认是不管沙盒、照样运行命令。
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      // 所有用户的文件夹和外接硬盘都不许读。上一层只准读 package.json，原因见 workspace.ts 开头。
      filesystem: { denyRead: ["/Users", "/Volumes"], allowRead: [cwd, join(dirname(cwd), "package.json")] },
      network: { allowedDomains: [], strictAllowlist: true },
    },
    permissions: {
      denyInsteadOfPrompting: true,
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
      ...(desk && { allow: [
        ...desk.box.tools.map(({ name }) => `mcp__${SERVER}__${name}`),
        // 搜索是请 Anthropic 的服务器去搜。看网页的 WebFetch 不能给：它是 Claude Code 自己去连，不在隔离里，试过，真的连得上这台电脑上的程序。
        ...(wide ? ["WebSearch"] : []),
      ] }),
    },
  };
  const served = desk && await openTools(desk.box).catch((error) => {
    desk.close();
    throw error;
  });
  const close = () => {
    served?.close();
    desk?.close();
  };

  let reason = "";
  let result: { subtype?: string; is_error?: boolean; result?: string } | undefined;
  const stderr = await runCli({
    file, cwd, signal,
    args: [
      "-p",
      "--model", model,
      "--system-prompt", mode === "work" ? `${system}\n\n${habitsOf(Boolean(wide))}` : system,
      "--effort", effort,
      "--tools", mode !== "work" ? "Read,Glob,Grep" : wide ? "WebSearch" : "",
      "--permission-mode", mode === "work" ? "acceptEdits" : "default",
      "--permission-prompts", "none",
      "--settings", JSON.stringify(settings),
      "--max-turns", "80",
      // 渐识渐行更新后，给 AI 的说明可能变了；不关掉的话，接着做时用的还是旧的那份。
      ...(session ? [session.resume ? "--resume" : "--session-id", session.id, "--system-prompt-snapshot", "off"] : NO_RECORD),
      ...(served ? ["--mcp-config", JSON.stringify({ mcpServers: { [SERVER]: { type: "http", url: served.url, timeout: MAX_SECONDS * 6000 } } })] : []),
      mode === "work" ? "--restricted" : SAFE, ...ISOLATED,
    ],
    input: { type: "user", message: { role: "user", content: [...images.map(toBlock), { type: "text", text: escapeMentions(JSON.stringify(input)) }] } },
    // 跑测试之类的命令可能很久没有输出。
    idleMs: (MAX_SECONDS + 120) * 1000,
    failCode: "claude_failed",
    onEvent: (event) => {
      if (event.type === "assistant") {
        if (event.error) reason = event.error;
        for (const block of event.message?.content ?? []) {
          if (block.type === "tool_use" && !block.name.startsWith("mcp__")) onStep(toStep(block.name, block.input ?? {}, cwd));
          else if (block.type === "text") onText?.(block.text);
        }
      } else if (event.type === "result") {
        result = event;
      }
    },
  }).finally(close);
  if (signal.aborted) return "";
  if (session?.resume && /No conversation found/i.test(stderr)) throw new ProviderError("session_missing");
  if (result?.subtype === "error_max_turns") throw new ProviderError(mode === "work" ? "job_too_long" : "look_too_long");
  if (!result || result.is_error || result.subtype !== "success") {
    const text = result?.result || stderr;
    throw new ProviderError(errorCode(reason, text), text);
  }
  return result.result?.trim() ?? "";
}
