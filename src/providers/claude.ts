import { dirname, join, relative } from "node:path";
import type { Effort } from "../models.ts";
import { escapeMentions, findTool, runCli } from "./cli.ts";
import { type ChatMessage, type ChatRequest, ProviderError } from "./types.ts";

// 关掉记忆、设置、技能和外部连接。
const ISOLATED = [
  "--safe-mode",
  "--setting-sources", "",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--input-format", "stream-json",
  "--output-format", "stream-json",
  "--verbose",
];

/** 用完就算，不把对话存在电脑上。 */
const NO_RECORD = ["--no-session-persistence"];

type Block =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: "image/jpeg"; data: string } };

/**
 * Claude Code 会把开头的 "/xxx" 当命令执行，把 "@文件路径" 换成文件内容。
 * 用户打的字不该触发这些，所以整段对话写成 JSON，并把 @ 转义。
 */
function buildPrompt(messages: ChatMessage[]): Block[] {
  const images: Block[] = [];
  const json = JSON.stringify(messages.map(({ role, content, images: own = [] }) => {
    const numbers = own.map((data) => {
      images.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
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

function errorCode(reason: string, text: string): string {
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
    ...ISOLATED,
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

/** AI 正在做的一步，给用户看进度用。 */
export interface Step {
  kind: "read" | "edit" | "run";
  detail: string;
}

function toStep(name: string, input: Record<string, unknown>, cwd: string): Step {
  if (name === "Bash") return { kind: "run", detail: String(input.description ?? input.command ?? "").slice(0, 200) };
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
  /** 项目副本所在的文件夹，AI 只能读写这里面的东西。 */
  cwd: string;
  /** 对话的编号。resume 是接着那一段做；不给就用完不留。 */
  session?: { id: string; resume: boolean };
  signal: AbortSignal;
  /** AI 每用一次工具就调用一次。 */
  onStep: (step: Step) => void;
  /** AI 中途说的每一段话。 */
  onText?: (text: string) => void;
}

/**
 * 让 Claude Code 在副本里看文件或动手改文件，返回它最后说的话。
 * 下面这组限制用真实的 Claude Code（2.1.358）逐项试过：读写副本以外的文件、联网、要求关掉沙盒重试，都会被拦住。
 * 改动任何一项之前，要重新试一遍。接着上次做时，这些限制照样要给，上次的不会自动带过来。
 * 要接着做、但那段对话已经不在了，报错 session_missing。
 */
export async function workWithClaude({ mode, model, effort, system, input, cwd, session, signal, onStep, onText }: WorkRequest): Promise<string> {
  const file = findTool("claude");
  if (!file) throw new ProviderError("claude_missing");
  const settings = {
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
    },
  };

  let reason = "";
  let result: { subtype?: string; is_error?: boolean; result?: string } | undefined;
  const stderr = await runCli({
    file, cwd, signal,
    args: [
      "-p",
      "--model", model,
      "--system-prompt", system,
      "--effort", effort,
      "--tools", mode === "work" ? "Read,Edit,Write,Glob,Grep,Bash" : "Read,Glob,Grep",
      "--permission-mode", mode === "work" ? "acceptEdits" : "default",
      "--permission-prompts", "none",
      "--settings", JSON.stringify(settings),
      "--max-turns", "80",
      // 渐识渐行更新后，给 AI 的说明可能变了；不关掉的话，接着做时用的还是旧的那份。
      ...(session ? [session.resume ? "--resume" : "--session-id", session.id, "--system-prompt-snapshot", "off"] : NO_RECORD),
      ...ISOLATED,
    ],
    input: { type: "user", message: { role: "user", content: [{ type: "text", text: escapeMentions(JSON.stringify(input)) }] } },
    // 跑测试之类的命令可能很久没有输出。
    idleMs: 10 * 60_000,
    failCode: "claude_failed",
    onEvent: (event) => {
      if (event.type === "assistant") {
        if (event.error) reason = event.error;
        for (const block of event.message?.content ?? []) {
          if (block.type === "tool_use") onStep(toStep(block.name, block.input ?? {}, cwd));
          else if (block.type === "text") onText?.(block.text);
        }
      } else if (event.type === "result") {
        result = event;
      }
    },
  });
  if (signal.aborted) return "";
  if (session?.resume && /No conversation found/i.test(stderr)) throw new ProviderError("session_missing");
  if (result?.subtype === "error_max_turns") throw new ProviderError(mode === "work" ? "job_too_long" : "look_too_long");
  if (!result || result.is_error || result.subtype !== "success") {
    const text = result?.result || stderr;
    throw new ProviderError(errorCode(reason, text), text);
  }
  return result.result?.trim() ?? "";
}
