// 让 Gemini 在副本里动手：还是原样启动 Google 官方的 agy，用它自己的登录和套餐额度（见 gemini.ts）。
// agy 自己不碰副本：它自带的工具全部不给，只给渐识渐行的四个（看文件、写文件、改文件、跑命令），每一次都关在 sandbox.ts 的隔离里做。
// 能看网页时再加两个（见 look.ts）。
// 不用 agy 自带的沙盒：2026-12-25 试过，它里面的命令能读到别的程序的环境变量，还能写 /tmp。
// 用到的官方写法：只给指定工具的 agent 见 https://antigravity.google/docs/subagents/ ，自己提供工具见 https://antigravity.google/docs/mcp/ 。
// 改动这里之后要跑 node tests/run.mjs gemini-work gemini-limits。
import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Effort } from "../models.ts";
import { openShell, type Wide } from "../sandbox.ts";
import { cleanCopies, geminiDir, readThread, threadFile } from "./agy-copies.ts";
import type { Step } from "./claude.ts";
import { escapeMentions } from "./cli.ts";
import { deskTools, MAX_SECONDS, useDesk } from "./desk.ts";
import { baseSettings, denied, errorCode, runAgy } from "./gemini.ts";
import { openTools, type Tool, type Toolbox, ToolError } from "./tools.ts";
import { ProviderError } from "./types.ts";

/** 一次最多用这么多次工具，和另外两家的上限差不多，免得一直做下去用光额度。 */
const MAX_STEPS = 150;
/** 工具给回去的内容，超过 10 KB 会被 agy 另存成文件，而 Gemini 打不开那个文件。所以在这里先截短，并告诉它怎么看剩下的。 */
const MAX_REPLY = 9000;

// ---------- 上次的对话 ----------

/** agy 接着做时，说明和工具的地址都用当时那一份，所以地址要记下来，下次还用它。 */
interface Thread {
  id: string;
  system: string;
  port: number;
  path: string;
}

const mark = (system: string) => createHash("sha256").update(system + HABITS).digest("hex");

/** 上次的对话。说明变了就不接，从头交代一遍。 */
export function lastGeminiThread(jobDir: string, system: string): Thread | undefined {
  const saved = readThread(jobDir);
  return saved?.system === mark(system) ? saved : undefined;
}

/** 中间换别的 AI 做过，上次的对话对不上现在的样子了。 */
export function forgetGeminiThread(jobDir: string): void {
  rmSync(threadFile(jobDir), { force: true });
  void cleanCopies();
}

// ---------- 给它的工具 ----------

/** Gemini 和 Claude 不一样的地方。 */
const HABITS = `

用工具时：
- 你有四个工具：read_file 看文件，edit_file 改文件里的一处，write_file 写新文件或整个重写，run_command 运行命令。找文件、搜内容用 run_command，例如 ls、find、grep。look 是 true 时还有看网页的两个。别的工具都用不了。
- 这四个都在这份副本里运行，路径从副本的最外层写起，例如 src/index.html。你只能读写这里，没有网络。别处写着不限制，也以这一条为准。
- 运行命令时，title 用简短的中文说明这一步在做什么，用户会看到，例如“运行测试”。前面说的 description 就是它。toolSummary 用户看不到，随便写几个字。
- 每次给你的内容最多大约 9 千字节，中文大约 3 千字。长文件会分几次给你，按提示从后面接着看。
- 一条命令结束时，它留在后台的程序也会停掉。
- 临时文件放 $TMPDIR，/tmp 用不了。
- 中途说的话用户也能看到，但他多半只看最后一条，所以最后一条回复要写完整。`;

/** “放开干活”时，上面说没有网络的那一句换成这样。 */
const WIDE_HABITS = HABITS.replace("你只能读写这里，没有网络。别处写着不限制，也以这一条为准。",
  "你只能读写这里和 $HOME。run_command 里的命令能上网，见“环境限制”。search_web 能搜索网页；要打开一个网址，用 run_command 里的 curl。");
const habitsOf = (wide?: Wide) => (wide ? WIDE_HABITS : HABITS);

/** 这个 agent 只有渐识渐行的工具。开头那段是 JSON 的写法，YAML 也认。 */
const agentFile = (system: string, url: string, given: Tool[], wide?: Wide) => `---
${JSON.stringify({
    name: "jianshi", description: "jianshi", mainAgent: true, subagent: false,
    // 自带的工具和说明都不要。放开时多一个搜索：它是请 Google 的服务器去搜，不从这台电脑上连网站（用假的 Gemini 看过它发出去的请求）。
    tools: wide ? ["search_web"] : [], excludeDefaultComponents: true,
    mcpServers: [{
      name: "jianshi", serverUrl: url,
      timeoutSeconds: MAX_SECONDS * 6, // 同时要好几样时要排队
      tools: Object.fromEntries(given.map(({ name }) => [name, { eager: true }])), // 直接摆在它面前，不用先去查
    }],
  })}
---
${system}${habitsOf(wide)}`;

const settings = { ...baseSettings, toolPermission: "request-review", permissions: { allow: ["mcp(jianshi/*)"], deny: denied } };

/** 它能用的：渐识渐行给的，和 agy 去不掉的三个。那三个只能看渐识渐行有没有别的资料、它自己有没有后台的事，都是空的。 */
const isOurs = (name: unknown, wide?: Wide) => /^(mcp_jianshi_\w+|call_mcp_tool|list_resources|read_resource|manage_task)$/.test(String(name)) || Boolean(wide && name === "search_web");

// ---------- 动手 ----------

export interface GeminiWork {
  model: string;
  effort: Effort;
  system: string;
  input: object;
  /** 这份副本的文件夹，里面的 work 是 AI 能改的那一份。 */
  jobDir: string;
  /** 接着做哪一段对话（见 lastGeminiThread）；不给就是新的一段。 */
  thread?: Thread;
  /** 看网页的工具；这次不能看就没有。 */
  eyes?: Toolbox;
  /** “放开干活”打开时才有。 */
  wide?: Wide;
  signal: AbortSignal;
  onStep: (step: Step) => void;
  onText?: (text: string) => void;
}

/** 让 Gemini 在副本里动手，返回它最后说的话。要接着做、但那段对话接不上了，报错 session_missing。 */
export async function workWithGemini({ model, effort, system, input, jobDir, thread, eyes, wide, signal, onStep, onText }: GeminiWork): Promise<string> {
  // desk 是启动 agy 的地方，AI 碰不到，也看不到副本在哪里。
  const own = geminiDir(realpathSync(jobDir));
  const copy = realpathSync(join(jobDir, "work"));
  const [desk, temp, bin] = ["desk", "temp", "bin"].map((name) => join(own, name));
  const tidy = () => { for (const dir of [desk, temp, bin]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); };
  tidy();
  for (const dir of [join(desk, ".agents", "agents"), temp, bin]) mkdirSync(dir, { recursive: true });

  const halt = new AbortController(); // 出了不该出的事，马上停
  let reason = "";
  const stop = (code: string) => {
    reason ||= code;
    halt.abort();
  };
  const all = AbortSignal.any([signal, halt.signal]);
  const shell = openShell({ copy, temp, bin, wide });
  let steps = 0;
  const count = (step?: Step) => {
    if (step) onStep(step);
    if (++steps >= MAX_STEPS) stop("job_too_long");
  };
  const box: Toolbox = {
    tools: [...deskTools, ...(eyes?.tools ?? [])],
    use: async (name, args) => {
      if (all.aborted) throw new ToolError("已经停下了。");
      if (!eyes?.tools.some((one) => one.name === name)) return useDesk(name, args, { copy, shell, signal: all, onStep: count, max: MAX_REPLY });
      count(); // 进展由 look.ts 自己写
      return eyes.use(name, args);
    },
  };
  let served: Awaited<ReturnType<typeof openTools>> | undefined;
  let conversation: unknown;
  let said = "";
  let last = "";
  let result: { status?: string; error?: string } | undefined;
  try {
    served = await openTools(box, thread).catch((error) => {
      // 上次的地址被别的程序占用了，那段对话就接不上了。
      if (thread && error.code === "EADDRINUSE") throw new ProviderError("session_missing");
      throw error;
    });
    const { port, path, url } = served;
    writeFileSync(join(desk, ".agents", "agents", "jianshi.md"), agentFile(system, url, box.tools, wide));
    const stderr = await runAgy({
      model, effort, settings, prompt: escapeMentions(JSON.stringify(input)), signal, halt: halt.signal, cwd: desk,
      args: ["--no-server", "--agent", "jianshi", ...(thread ? ["--conversation", thread.id] : [])],
      // 跑测试之类的命令可能很久没有输出。
      idleMs: (MAX_SECONDS + 120) * 1000,
      onStart: (id) => {
        conversation = id;
        writeFileSync(threadFile(jobDir), JSON.stringify({ id: String(id), system: mark(system), port, path } satisfies Thread));
      },
      onEvent: ({ event, step_update: update, result: end }) => {
        if (event === "result") result = end;
        else if (update?.tool_name || update?.step_type === "tool" || update?.step_type === "subagent") {
          // 它硬要用不给它的工具，会被告知没有，不要紧。真的用成了，说明关不住它，马上停。
          if (update.state === "DONE" && !isOurs(update.tool_name, wide)) stop("gemini_tool");
          else if (update.state === "ACTIVE" && update.tool_name === "search_web") count({ kind: "search", detail: "" });
        } else if (update?.step_type === "agent_response") {
          said += update.text_delta ?? "";
          if (update.state !== "DONE") return;
          if (said.trim()) {
            last = said.trim();
            onText?.(last);
          }
          said = "";
        }
      },
    });
    if (signal.aborted) return "";
    if (reason) throw new ProviderError(reason);
    const failure = result?.error || stderr;
    if (thread && /conversation .*not found/i.test(failure)) throw new ProviderError("session_missing");
    if (result?.status !== "SUCCESS") throw new ProviderError(errorCode(failure), failure);
    if (!served.connected() || !last) throw new ProviderError("gemini_failed", failure);
    return last;
  } finally {
    served?.close();
    shell.close();
    tidy();
    void cleanCopies(conversation);
  }
}
