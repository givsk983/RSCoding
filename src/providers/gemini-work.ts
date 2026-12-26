// 让 Gemini 在副本里动手：还是原样启动 Google 官方的 agy，用它自己的登录和套餐额度（见 gemini.ts）。
// agy 自己不碰副本：它自带的工具全部不给，只给渐识渐行的四个（看文件、写文件、改文件、跑命令），每一次都关在 sandbox.ts 的隔离里做。
// 不用 agy 自带的沙盒：2026-12-25 试过，它里面的命令能读到别的程序的环境变量，还能写 /tmp。
// 用到的官方写法：只给指定工具的 agent 见 https://antigravity.google/docs/subagents/ ，自己提供工具见 https://antigravity.google/docs/mcp/ 。
// 改动这里之后要跑 node tests/run.mjs gemini-work gemini-limits。
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Effort } from "../models.ts";
import { openShell } from "../sandbox.ts";
import { cleanCopies, geminiDir, readThread, threadFile } from "./agy-copies.ts";
import type { Step } from "./claude.ts";
import { escapeMentions } from "./cli.ts";
import { baseSettings, denied, errorCode, runAgy } from "./gemini.ts";
import { ProviderError } from "./types.ts";

/** 一次最多用这么多次工具，和另外两家的上限差不多，免得一直做下去用光额度。 */
const MAX_STEPS = 150;
/** 工具给回去的内容，超过 10 KB 会被 agy 另存成文件，而 Gemini 打不开那个文件。所以在这里先截短，并告诉它怎么看剩下的。 */
const MAX_REPLY = 9000;
/** 一条命令默认最多跑多久、最多能要求多久（秒）。 */
const [USUAL_SECONDS, MAX_SECONDS] = [120, 600];
const FILE_SECONDS = 30;
/** 用 zsh：渐识渐行的数据放在带空格的文件夹里，bash 遇到没加引号的 $TMPDIR 会出错。后面两个选项让它更像 bash：*.md 一个都没找到时不报错，放到后台时不多说一句。 */
const ZSH = ["/bin/zsh", "-f", "-o", "nonomatch", "+o", "bgnice", "-c"];
/** 要写的内容是当作参数交给隔离里的程序的，系统对参数的长度有限制。 */
const MAX_WRITE = 900_000;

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
- 你有四个工具：read_file 看文件，edit_file 改文件里的一处，write_file 写新文件或整个重写，run_command 运行命令。找文件、搜内容用 run_command，例如 ls、find、grep。别的工具都用不了。
- 它们都在这份副本里运行，路径从副本的最外层写起，例如 src/index.html。你只能读写这里，没有网络。别处写着不限制，也以这一条为准。
- 运行命令时，title 用简短的中文说明这一步在做什么，用户会看到，例如“运行测试”。前面说的 description 就是它。toolSummary 用户看不到，随便写几个字。
- 每次给你的内容最多大约 9 千字节，中文大约 3 千字。长文件会分几次给你，按提示从后面接着看。
- 一条命令结束时，它留在后台的程序也会停掉。
- 临时文件放 $TMPDIR，/tmp 用不了。
- 中途说的话用户看不到，最后一条回复要写完整。`;

const text = (description: string) => ({ type: "string", description });
const number = (description: string) => ({ type: "integer", description });
const tool = (name: string, description: string, properties: object, required: string[]) =>
  ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } });

const tools = [
  tool("read_file", "看一个文本文件。太长时只给一部分，并说明从第几行接着看。", { path: text("文件路径，从副本的最外层写起"), start_line: number("从第几行开始看，默认第 1 行") }, ["path"]),
  tool("edit_file", "把文件里的一段文字换成另一段。", {
    path: text("文件路径，从副本的最外层写起"), old_text: text("要换掉的原文，要和文件里一字不差，并且多带几个字，让它在文件里只出现一次"),
    new_text: text("换成什么，空着就是删掉"), all: { type: "boolean", description: "原文出现好几次，每一处都要换时，填 true" },
  }, ["path", "old_text", "new_text"]),
  tool("write_file", "写一个文件。已经有的会整个换掉，文件夹不存在会自动建好。", { path: text("文件路径，从副本的最外层写起"), content: text("文件的全部内容") }, ["path", "content"]),
  tool("run_command", "在副本的最外层用 zsh 运行一条命令，返回它的输出。", {
    title: text("用简短的中文说明这一步在做什么，用户会看到"), command: text("要运行的命令"),
    seconds: number(`最多运行多少秒，默认 ${USUAL_SECONDS}，最多 ${MAX_SECONDS}`),
  }, ["title", "command"]),
];

/** 用错了工具，把原因告诉它，让它换个做法。 */
class ToolError extends Error {}

/** 从 start 开始，放得下多少就取多少，不切坏字。 */
function fit(bytes: Buffer, start: number, room: number): Buffer {
  let end = Math.min(bytes.length, start + room);
  while (end < bytes.length && end > start && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(start, end);
}

/** 命令的输出：太长时留开头和结尾，报错一般在这两处。 */
function shorten(output: Buffer): string {
  const clean = Buffer.from(stripVTControlCharacters(output.toString("utf8")));
  if (clean.length <= MAX_REPLY) return clean.toString("utf8");
  const head = fit(clean, 0, MAX_REPLY / 3);
  let from = clean.length - (MAX_REPLY * 2) / 3;
  while ((clean[from] & 0xc0) === 0x80) from++;
  return `${head}\n…（太长，中间省掉了 ${from - head.length} 字节。想看全，就把输出写进 $TMPDIR 里的文件，再分段看。）…\n${clean.subarray(from)}`;
}

/** 一个文件从第 start 行起，放得下多少就给多少。 */
function page(bytes: Buffer, start: number): string {
  const lines = bytes.toString("utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (!lines.length) return "（空文件）";
  if (start > lines.length) throw new ToolError(`这个文件只有 ${lines.length} 行。`);
  let size = 0;
  let end = start - 1;
  while (end < lines.length && size + Buffer.byteLength(lines[end]) + 1 <= MAX_REPLY) size += Buffer.byteLength(lines[end++]) + 1;
  // 一行就放不下，多半是压缩过的代码。
  if (end === start - 1) {
    return `${fit(Buffer.from(lines[end]), 0, MAX_REPLY)}\n（第 ${start} 行太长，只给了开头。${start < lines.length ? `后面从第 ${start + 1} 行接着看。` : ""}要看这一行的其他部分，用 run_command。）`;
  }
  const shown = lines.slice(start - 1, end).join("\n");
  return end < lines.length ? `${shown}\n（共 ${lines.length} 行，这是第 ${start} 到 ${end} 行。从第 ${end + 1} 行接着看。）` : shown;
}

interface Tools {
  copy: string;
  shell: ReturnType<typeof openShell>;
  signal: AbortSignal;
  onStep: (step: Step) => void;
}

/** 照 Gemini 说的做一次，返回要告诉它的话。文件也在隔离里读写，这样文件夹里就算有指向别处的链接，也通不出去。 */
async function useTool(name: string, args: Record<string, unknown>, { copy, shell, signal, onStep }: Tools): Promise<string> {
  const need = (key: string) => {
    if (typeof args[key] !== "string") throw new ToolError(`缺少 ${key}。`);
    return args[key];
  };
  const run = async (command: string[], seconds: number) => {
    const late = AbortSignal.timeout(seconds * 1000);
    return { ...await shell.run(command, AbortSignal.any([signal, late])), late: late.aborted };
  };

  if (name === "run_command") {
    const command = need("command");
    onStep({ kind: "run", detail: (String(args.title ?? "").trim() || command.trim().split("\n")[0]).slice(0, 200) });
    const seconds = Math.min(Math.max(Number(args.seconds) || USUAL_SECONDS, 1), MAX_SECONDS);
    const { code, output, late } = await run(ZSH.concat(command), seconds);
    return `${late ? `运行了 ${seconds} 秒还没结束，已经停掉` : `退出码 ${code}`}\n${shorten(output) || "（没有输出）"}`;
  }

  const path = need("path");
  const file = resolve(copy, path);
  const detail = (relative(copy, file) || ".").slice(0, 200);
  const read = async () => {
    const { code, output, cut } = await run(["/bin/cat", "--", file], FILE_SECONDS);
    if (code !== 0) throw new ToolError(`看不了这个文件：${shorten(output) || "用的时间太长"}`);
    if (cut) throw new ToolError("文件太大了，用 run_command 看其中的一部分。");
    if (output.includes(0)) throw new ToolError("这不是文本文件。");
    return output;
  };
  const write = async (content: string) => {
    if (content.includes("\0") || Buffer.byteLength(content) > MAX_WRITE) throw new ToolError("内容太长，或者不是文字，用 run_command 写。");
    const { code, output } = await run(["/bin/sh", "-c", 'mkdir -p -- "$(dirname -- "$1")" && printf %s "$2" > "$1"', "sh", file, content], FILE_SECONDS);
    if (code !== 0) throw new ToolError(`没写成：${shorten(output) || "用的时间太长"}`);
  };

  if (name === "read_file") {
    onStep({ kind: "read", detail });
    return page(await read(), Math.max(1, Math.floor(Number(args.start_line) || 1)));
  }
  if (name === "write_file") {
    const content = need("content");
    onStep({ kind: "edit", detail });
    await write(content);
    return "写好了。";
  }
  if (name === "edit_file") {
    const [from, to] = [need("old_text"), need("new_text")];
    onStep({ kind: "edit", detail });
    const parts = (await read()).toString("utf8").split(from);
    if (!from || parts.length === 1) throw new ToolError("文件里没有这段原文。先用 read_file 看看现在的样子，再照着写。");
    if (parts.length > 2 && args.all !== true) throw new ToolError(`这段原文出现了 ${parts.length - 1} 次。多带几个字，或者把 all 填成 true。`);
    await write(parts.join(to));
    return "改好了。";
  }
  throw new ToolError("没有这个工具。");
}

/**
 * 把工具开给 agy 用（MCP，走这台电脑里的网址）。网址里带一段随机的字，别的程序猜不到，用不了。
 * 一次只做一件，同时改一个文件会互相盖掉。1.6.4 的 agy 自己会排队，但官方没有保证。
 */
async function openTools({ port, path }: Pick<Thread, "port" | "path">, use: (name: string, args: Record<string, unknown>) => Promise<string>) {
  let listed = false;
  let queue: Promise<unknown> = Promise.resolve();
  const reply = async (method: string, params: any): Promise<object | undefined> => {
    if (method === "initialize") return { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "jianshi", version: "1" } };
    if (method === "ping") return {};
    if (method === "tools/list") {
      listed = true;
      return { tools };
    }
    if (method !== "tools/call") return undefined;
    const done = queue.then(() => use(String(params?.name), params?.arguments ?? {}));
    queue = done.catch(() => {});
    return done.then(
      (said) => ({ content: [{ type: "text", text: said }] }),
      (error) => {
        if (!(error instanceof ToolError)) console.error(error);
        return { content: [{ type: "text", text: error instanceof ToolError ? error.message : "出错了，没做成。" }], isError: true };
      },
    );
  };
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url !== path) return void res.writeHead(404).end();
    if (req.method !== "POST") return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (id === undefined) return void res.writeHead(202).end(); // 只是通知一声
    const result = await reply(method, params);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, ...(result ? { result } : { error: { code: -32601, message: "Method not found" } }) }));
  };
  const server = createServer((req, res) => { answer(req, res).catch(() => res.destroy()); });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    port: (server.address() as AddressInfo).port,
    /** agy 有没有来取过工具。没取过，就是没接上。 */
    connected: () => listed,
    close: () => { server.close(); server.closeAllConnections(); },
  };
}

/** 这个 agent 只有渐识渐行的工具。开头那段是 JSON 的写法，YAML 也认。 */
const agentFile = (system: string, port: number, path: string) => `---
${JSON.stringify({
    name: "jianshi", description: "jianshi", mainAgent: true, subagent: false,
    tools: [], excludeDefaultComponents: true, // 自带的工具和说明都不要
    mcpServers: [{
      name: "jianshi", serverUrl: `http://127.0.0.1:${port}${path}`,
      timeoutSeconds: MAX_SECONDS * 6, // 同时要好几样时要排队
      tools: Object.fromEntries(tools.map(({ name }) => [name, { eager: true }])), // 直接摆在它面前，不用先去查
    }],
  })}
---
${system}${HABITS}`;

const settings = { ...baseSettings, toolPermission: "request-review", permissions: { allow: ["mcp(jianshi/*)"], deny: denied } };

/** 它能用的：渐识渐行给的，和 agy 去不掉的三个。那三个只能看渐识渐行有没有别的资料、它自己有没有后台的事，都是空的。 */
const isOurs = (name: unknown) => /^(mcp_jianshi_\w+|call_mcp_tool|list_resources|read_resource|manage_task)$/.test(String(name));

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
  signal: AbortSignal;
  onStep: (step: Step) => void;
  onText?: (text: string) => void;
}

/** 让 Gemini 在副本里动手，返回它最后说的话。要接着做、但那段对话接不上了，报错 session_missing。 */
export async function workWithGemini({ model, effort, system, input, jobDir, thread, signal, onStep, onText }: GeminiWork): Promise<string> {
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
  const shell = openShell({ copy, temp, bin });
  let steps = 0;
  const path = thread?.path ?? `/${randomUUID()}`;
  let served: Awaited<ReturnType<typeof openTools>> | undefined;
  let conversation: unknown;
  let said = "";
  let last = "";
  let result: { status?: string; error?: string } | undefined;
  try {
    served = await openTools({ port: thread?.port ?? 0, path }, (name, args) => {
      if (all.aborted) throw new ToolError("已经停下了。");
      return useTool(name, args, {
        copy, shell, signal: all,
        onStep: (step) => {
          onStep(step);
          if (++steps >= MAX_STEPS) stop("job_too_long");
        },
      });
    }).catch((error) => {
      // 上次的地址被别的程序占用了，那段对话就接不上了。
      if (thread && error.code === "EADDRINUSE") throw new ProviderError("session_missing");
      throw error;
    });
    const { port } = served;
    writeFileSync(join(desk, ".agents", "agents", "jianshi.md"), agentFile(system, port, path));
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
          if (update.state === "DONE" && !isOurs(update.tool_name)) stop("gemini_tool");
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
    shell.clean();
    tidy();
    void cleanCopies(conversation);
  }
}
