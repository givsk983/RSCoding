// 让 Claude Code 用它自带的工具、自带的说明和自带的保护动手（2026-12-26 用户定的）。以前那种接法在 claude.ts，设置里能换回去。
// 保护有三层，都是 Claude Code 自己的，这里只是打开、配好：
// 1. 看文件、改文件的工具只准碰副本（blockReadsOutside…、blockWritesOutside…）。不打开的话，自动审查连看都不看，它就能读电脑上的任何文件（试过）。
// 2. 命令关在它自带的沙盒里：个人文件夹、系统的临时文件夹、本机别的程序都碰不到，要上网得在命令里写明连哪里。
// 3. 自动审查（--permission-mode auto）：上网、装东西这些，由另一个模型先看一眼。要离开沙盒、要碰副本外面的，转过来问用户。
// 改动这里之后要跑 node tests/run.mjs claude-own：真的 Claude Code 连假的 Anthropic，不花额度。
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { javaPlaces, javaProxy, layJava } from "../java.ts";
import { findKit } from "../kit.ts";
import { findTools, linkNpm, openPorts } from "../sandbox.ts";
import { findPython, pipEnv } from "../python.ts";
import { errorCode, type Step, toBlock, type WorkRequest } from "./claude.ts";
import { cleanEnv, escapeMentions, findTool, type Line, runCli } from "./cli.ts";
import { openTools, SERVER } from "./tools.ts";
import { ProviderError } from "./types.ts";

/** 它停下来问用户的一件事：选一个答案，或者点头同意一步。 */
export type Ask =
  | { kind: "questions"; questions: { text: string; options: { label: string; note: string }[]; many: boolean }[] }
  | {
    kind: "permit";
    /** 为什么要问：sandbox 要离开沙盒；outside 要碰副本外面的；blocked 审查连着拦了几次；unchecked 审查没有结果；other 别的。 */
    why: "sandbox" | "outside" | "blocked" | "unchecked" | "other";
    /** 它自己说的，这一步是做什么。 */
    title: string;
    /** 原样的命令、文件或网址。 */
    detail: string;
  };
/** answers 按问题的顺序，一题一个；words 是用户没有点选项，自己写的话。 */
export type Answer = { allow: true; answers?: string[] } | { allow: false; words?: string };

export interface OwnRequest extends Omit<WorkRequest, "mode" | "cwd" | "wide" | "session"> {
  jobDir: string;
  /** 给这个项目准备的文件夹，当作个人文件夹用，工具下载的缓存、安卓的签名都在里面，同一个项目的下一件事接着用。不给就只给这件事用一份。 */
  keep?: string;
  session: { id: string; resume: boolean };
  /** 停下来问用户，等到回答为止。gone 中断了，就是它不问了。 */
  onAsk: (ask: Ask, gone: AbortSignal) => Promise<Answer>;
  /** 它要连哪个网站。refused 是没让它连。 */
  onSite: (host: string, refused: boolean) => void;
}

/** 在这里用不上的：定时、发通知、另开工作区、先出计划；Workflow 会一下派出很多帮手，很费额度。 */
const UNUSED = [
  "CronCreate", "CronDelete", "CronList", "ScheduleWakeup", "RemoteTrigger", "PushNotification", "EnterWorktree", "ExitWorktree",
  "EnterPlanMode", "ExitPlanMode", "SendMessage", "ListAgents", "ReportFindings", "Workflow",
];
/** 这台电脑自己，和云主机上放密钥的那个地址。渐识渐行的后台也在本机，连得上就能读聊天记录。 */
const LOCAL = ["localhost", "*.localhost", "127.0.0.1", "0.0.0.0", "::1", "*.local", "169.254.169.254"];
/** 一条命令可能很久没有输出，例如跑测试、装依赖。它自己最多让一条命令跑 10 分钟。 */
const IDLE_MS = 720_000;
const MAX_DETAIL = 2000;

const text = (value: unknown, max: number) => String(value ?? "").trim().slice(0, max);
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const hostOf = (url: unknown) => (URL.canParse(String(url)) ? new URL(String(url)).hostname : "");

/** 它在副本旁边自己的地方：临时文件夹，和放 node、npm 的文件夹；没有给项目准备的文件夹时，个人文件夹也在这里。随副本一起删。 */
export const ownDir = (jobDir: string) => join(jobDir, "own");

/** 备好动手的地方。返回给 Claude Code 的设置和环境变量；用完调用 close，停掉它留在后台的程序。 */
function openPlace(jobDir: string, tools: string[], keep?: string) {
  const [work, own] = [realpathSync(join(jobDir, "work")), join(realpathSync(jobDir), "own")];
  const [spare, temp, bin] = ["home", "temp", "bin"].map((name) => join(own, name));
  const home = keep ?? spare;
  for (const dir of [temp, bin]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  for (const dir of [home, temp, bin]) mkdirSync(dir, { recursive: true });

  const kit = findKit(home);
  const node = findTools();
  for (const file of kit.links) symlinkSync(realpathSync(file), join(bin, basename(file)));
  if (node) {
    symlinkSync(node.node, join(bin, "node"));
    linkNpm(node, bin);
  }
  const java = layJava(bin, kit.env.JAVA_HOME);
  const python = findPython();
  // 沙盒不许在本机开端口（开了就分不清是连自己的服务，还是连本机别的程序），Node、Python 和 Java 的服务换成走管道，见 preview-guard 开头的两个文件和 java-guard.c。
  const ports = openPorts(work, temp, true);
  const { JIANSHI_RUN, ...guard } = ports.env;

  /** 每条命令之前先设好这些。写在这里而不是交给 Claude Code，是因为它自己还要用真的个人文件夹去登录。 */
  const vars: Record<string, string> = {
    ...kit.env, ...(python && pipEnv(python, 7)), ...(java && { JAVA_HOME: java }), ...guard, HOME: home, JAVA_TOOL_OPTIONS: javaPlaces(home, temp).join(" "), TMPDIR: temp, TMPPREFIX: join(temp, "zsh"),
    PATH: [bin, ...(python ? [python.bin] : []), ...kit.bins, "/Library/Developer/CommandLineTools/usr/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
    GIT_CEILING_DIRECTORIES: dirname(work), NODE_USE_ENV_PROXY: "1",
    npm_config_update_notifier: "false", npm_config_min_release_age: "7", // 新选版本时，只挑发布满 7 天的，和渐识渐行自己装依赖时一样（见 deps.ts）
  };
  const setup = join(own, "env.sh");
  writeFileSync(setup, [
    ...Object.entries(vars).map(([name, value]) => `export ${name}=${quote(value)}`),
    // 能上网的命令，沙盒会给一个代理，写成 http://名字:口令@127.0.0.1:端口。告诉 preview-guard.cjs 那个端口是真的，不用换成管道；也告诉 Java，它自己不会看。
    'if [ -n "$HTTPS_PROXY" ]; then',
    '  JIANSHI_GATE="${HTTPS_PROXY##*:}"; export JIANSHI_GATE="${JIANSHI_GATE%%/*}"',
    '  case "$HTTPS_PROXY" in *://*:*@*) proxy_who="${HTTPS_PROXY#*://}"; proxy_who="${proxy_who%@*}"',
    `    JAVA_TOOL_OPTIONS="$JAVA_TOOL_OPTIONS ${javaProxy("127.0.0.1", "$JIANSHI_GATE", { name: "${proxy_who%%:*}", word: "${proxy_who#*:}" }).join(" ")}"; unset proxy_who;;`,
    "  esac", "fi", "",
  ].join("\n"));

  const settings = {
    autoMemoryEnabled: false,
    permissions: {
      blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true,
      allow: tools.map((name) => `mcp__${SERVER}__${name}`),
      deny: LOCAL.map((host) => `WebFetch(domain:${host})`),
    },
    sandbox: {
      enabled: true,
      // 沙盒开不起来就不运行。默认是不管沙盒、照样运行命令。
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      filesystem: {
        denyRead: ["/Users", "/Volumes", "/private/tmp", "/private/var/folders", ...["/opt/homebrew", "/usr/local"].flatMap((dir) => [join(dir, "etc"), join(dir, "var")])],
        allowRead: [
          work, own, home, ports.dir, ...kit.read, ...(python ? [python.home] : []), ...(node ? [node.node, node.npm] : []),
          join(dirname(work), "package.json"), // 往上找 package.json 找到这里就停，原因见 workspace.ts 开头
          join(homedir(), ".claude", "shell-snapshots"), // 它自己记下的“终端”设置，每条命令开头都要读
        ],
        allowWrite: [home, temp, ports.dir],
        denyWrite: [join(work, ".git"), setup],
      },
      network: { allowUnixSockets: [guard.JIANSHI_PORTS], deniedDomains: LOCAL },
    },
  };
  return {
    work, temp, settings,
    env: { ...cleanEnv(), JIANSHI_RUN, CLAUDE_CODE_TMPDIR: temp, CLAUDE_ENV_FILE: setup, CLAUDE_CODE_SDK_READS_SESSION_STATE: "1" },
    close: () => {
      ports.close();
      for (const dir of [temp, bin]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

/** 它用了一次工具，写成给用户看的一步。用不着给用户看的返回 undefined。 */
function toStep(name: string, input: Record<string, unknown>, cwd: string): Step | undefined {
  const file = () => {
    const path = input.file_path ?? input.notebook_path ?? input.path;
    return typeof path === "string" ? relative(cwd, path) || "." : text(input.pattern, 200);
  };
  switch (name) {
    case "Bash": case "Monitor": return { kind: "run", detail: text(input.description || input.command, 200) };
    case "Read": case "Glob": case "Grep": return { kind: "read", detail: text(file(), 200) };
    case "Edit": case "Write": case "NotebookEdit": return { kind: "edit", detail: text(file(), 200) };
    case "WebSearch": return { kind: "search", detail: text(input.query, 200) };
    case "WebFetch": return { kind: "visit", detail: hostOf(input.url) };
    case "Agent": case "Task": return { kind: "helper", detail: text(input.description, 200) };
    default: return undefined;
  }
}

/** 它要连哪些网站：打开的网址，和命令里写明的。 */
const sitesIn = (name: string, input: Record<string, unknown>): string[] =>
  (name === "WebFetch" ? [hostOf(input.url)] : Array.isArray(input.allowed_domains) ? input.allowed_domains.map((one) => text(one, 200)) : []).filter(Boolean);

function toAsk(request: any): Ask {
  const { tool_name: name, input = {}, decision_reason_type: type, decision_reason_code: code, blocked_path: path } = request;
  if (name === "AskUserQuestion") {
    const questions = (Array.isArray(input.questions) ? input.questions : []).map((one: any) => ({
      text: text(one?.question, 1000), many: one?.multiSelect === true,
      options: (Array.isArray(one?.options) ? one.options : []).map((option: any) => ({ label: text(option?.label, 200), note: text(option?.description, 500) })).filter(({ label }: { label: string }) => label),
    }));
    return { kind: "questions", questions };
  }
  const why = request.auto_mode_unchecked ? "unchecked" : type === "sandboxOverride" ? "sandbox"
    : code === "outside_reads_blocked" || code === "outside_writes_blocked" ? "outside" : type === "classifier" ? "blocked" : "other";
  return {
    kind: "permit", why, title: text(input.description || request.description || request.display_name, 200),
    detail: text(input.command ?? input.url ?? path ?? input.file_path ?? JSON.stringify(input), MAX_DETAIL),
  };
}

/** 把用户的回答变成 Claude Code 认的样子。 */
function toReply({ tool_name: name, input = {} }: any, answer: Answer): object {
  const said = "words" in answer && answer.words ? answer.words : "";
  if (name !== "AskUserQuestion") {
    if (answer.allow) return { behavior: "allow", updatedInput: input };
    return { behavior: "deny", message: `用户没有同意这一步。${said ? `用户说：${said}` : "换一种不用它的做法；没有别的办法，就在总结里说清楚。"}` };
  }
  if (!answer.allow) return { behavior: "deny", message: said ? `用户没有点选项，用自己的话回答了：${said}\n照这个接着做，不用再问一遍。` : "用户没有回答，你自己选最合理的做，在总结里说明选了什么。" };
  const answers = Object.fromEntries((input.questions ?? []).map((one: any, i: number) => [one.question, answer.answers?.[i] ?? ""]));
  return { behavior: "allow", updatedInput: { ...input, answers } };
}

/**
 * 让 Claude Code 在副本里动手，返回它最后说的话。
 * 要接着做、但那段对话已经不在了，报错 session_missing。它的自动审查用不了，报错 claude_no_auto，一步都不做。
 */
export async function workWithOwnClaude(
  { model, effort, system, input, images = [], jobDir, session, eyes, signal, onStep, onText, onAsk, onSite, keep }: OwnRequest,
): Promise<string> {
  const file = findTool("claude");
  if (!file) throw new ProviderError("claude_missing");
  const place = openPlace(jobDir, eyes?.tools.map(({ name }) => name) ?? [], keep);
  const served = eyes && await openTools(eyes).catch((error) => {
    place.close();
    throw error;
  });

  let reason = "";
  let refused = false;
  let result: { subtype?: string; is_error?: boolean; result?: string; permission_denials?: { auto_mode_unchecked?: string }[] } | undefined;
  /** 正在问用户的。 */
  const asking = new Map<string, AbortController>();
  /** 每次用工具要连的网站，等知道让不让连再记。 */
  const calls = new Map<string, { sites: string[]; what: string }>();
  const settle = (id: string, no: boolean) => {
    const call = calls.get(id);
    if (!calls.delete(id)) return;
    for (const host of call!.sites) onSite(host, no);
  };

  const ask = async ({ request_id: id, request }: any, line: Line) => {
    if (request?.subtype !== "can_use_tool") {
      return line.send({ type: "control_response", response: { subtype: "error", request_id: id, error: "not supported" } });
    }
    const gone = new AbortController();
    asking.set(id, gone);
    const heard = line.wait();
    try {
      const answer = await onAsk(toAsk(request), gone.signal);
      if (!answer.allow) settle(request.tool_use_id, true);
      if (!gone.signal.aborted) line.send({ type: "control_response", response: { subtype: "success", request_id: id, response: toReply(request, answer) } });
    } finally {
      heard();
      asking.delete(id);
    }
  };

  const stderr = await runCli({
    file, cwd: place.work, signal, env: place.env, open: true,
    args: [
      "-p",
      "--model", model,
      "--effort", effort,
      "--append-system-prompt", system,
      "--permission-mode", "auto",
      "--permission-prompt-tool", "stdio",
      "--disallowedTools", UNUSED.join(","),
      "--settings", JSON.stringify(place.settings),
      // 用户自己的、项目里的设置和钩子都不读：钩子是直接在电脑上运行的，不进沙盒。项目里的说明文件，我们的说明里让它自己去看。
      "--setting-sources", "",
      "--strict-mcp-config",
      ...(served ? ["--mcp-config", JSON.stringify({ mcpServers: { [SERVER]: { type: "http", url: served.url, timeout: 600_000 } } })] : []),
      "--max-turns", "80",
      // 渐识渐行更新后，给 AI 的说明可能变了；不关掉的话，接着做时用的还是旧的那份。
      session.resume ? "--resume" : "--session-id", session.id, "--system-prompt-snapshot", "off",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
    ],
    input: { type: "control_request", request_id: "start", request: { subtype: "initialize", hooks: null, askWhenAutoModeCannotCheck: true } },
    idleMs: IDLE_MS,
    failCode: "claude_failed",
    onEvent: (event, line) => {
      if (event.type === "control_response" && event.response?.request_id === "start") {
        const content = [...images.map(toBlock), { type: "text", text: escapeMentions(JSON.stringify(input)) }];
        line.send({ type: "user", message: { role: "user", content } });
      } else if (event.type === "control_request") {
        ask(event, line).catch(console.error);
      } else if (event.type === "control_cancel_request") {
        asking.get(event.request_id)?.abort();
      } else if (event.type === "system") {
        if (event.subtype === "init" && event.permissionMode !== "auto") {
          refused = true;
          line.finish();
        } else if (event.subtype === "permission_denied") {
          const what = calls.get(event.tool_use_id)?.what;
          settle(event.tool_use_id, true);
          onStep({ kind: "blocked", detail: what || event.tool_name });
        } else if (event.subtype === "session_state_changed" && event.state === "idle" && result) line.finish();
      } else if (event.type === "assistant") {
        if (event.error) reason = event.error;
        for (const block of event.message?.content ?? []) {
          if (block.type === "text") {
            if (!event.parent_tool_use_id) onText?.(block.text); // 帮手说的话是说给它听的
          } else if (block.type === "tool_use") {
            const step = toStep(block.name, block.input ?? {}, place.work);
            if (step) onStep(step);
            calls.set(block.id, { sites: sitesIn(block.name, block.input ?? {}), what: step?.detail ?? "" });
          }
        }
      } else if (event.type === "user") {
        for (const block of Array.isArray(event.message?.content) ? event.message.content : []) if (block.type === "tool_result") settle(block.tool_use_id, false);
      } else if (event.type === "result") {
        result = event;
      }
    },
  }).finally(() => {
    for (const gone of asking.values()) gone.abort();
    served?.close();
    place.close();
  });
  if (signal.aborted) return "";
  if (refused) throw new ProviderError("claude_no_auto");
  if (session.resume && /No conversation found/i.test(stderr)) throw new ProviderError("session_missing");
  if (result?.subtype === "error_max_turns") throw new ProviderError("job_too_long");
  const said = result?.result?.trim() ?? "";
  if (result?.subtype === "success") {
    if (!result.is_error) return said;
    // 有一步审查没给出结果，它也算作出错；别的都做完了，话也说了。
    if (said && !reason && errorCode("", said) === "claude_failed" && result.permission_denials?.some((one) => one.auto_mode_unchecked)) return said;
  }
  throw new ProviderError(errorCode(reason, said || stderr), said || stderr);
}
