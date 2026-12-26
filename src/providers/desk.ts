// 动手用的四个工具：看文件、改文件、写文件、跑命令。每一次都关在 sandbox.ts 的隔离里做，文件也是：
// 这样文件夹里就算有指向别处的链接，或者有程序在后台把文件换成链接，也通不出去。Gemini 和 Claude 用它们（GPT 用 Codex 自己的，整个关在同一套隔离里）。
import { relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { openShell } from "../sandbox.ts";
import type { Step } from "./claude.ts";
import { number, text, tool, ToolError } from "./tools.ts";

type Shell = ReturnType<typeof openShell>;

/** 一条命令默认最多跑多久、最多能要求多久（秒）。 */
const USUAL_SECONDS = 120;
export const MAX_SECONDS = 600;
const FILE_SECONDS = 30;
/** 要写的内容是当作参数交给隔离里的程序的，系统对参数的长度有限制。 */
const MAX_WRITE = 900_000;
/** 用 zsh：渐识渐行的数据放在带空格的文件夹里，bash 遇到没加引号的 $TMPDIR 会出错。后面两个选项让它更像 bash：*.md 一个都没找到时不报错，放到后台时不多说一句。 */
const ZSH = ["/bin/zsh", "-f", "-o", "nonomatch", "+o", "bgnice", "-c"];

export const deskTools = [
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

/** 从 start 开始，放得下多少就取多少，不切坏字。 */
function fit(bytes: Buffer, start: number, room: number): Buffer {
  let end = Math.min(bytes.length, start + room);
  while (end < bytes.length && end > start && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(start, end);
}

/** 命令的输出：太长时留开头和结尾，报错一般在这两处。 */
function shorten(output: Buffer, max: number): string {
  const clean = Buffer.from(stripVTControlCharacters(output.toString("utf8")));
  if (clean.length <= max) return clean.toString("utf8");
  const head = fit(clean, 0, max / 3);
  let from = clean.length - (max * 2) / 3;
  while ((clean[from] & 0xc0) === 0x80) from++;
  return `${head}\n…（太长，中间省掉了 ${from - head.length} 字节。想看全，就把输出写进 $TMPDIR 里的文件，再分段看。）…\n${clean.subarray(from)}`;
}

/** 在隔离里跑，最多跑 seconds 秒。late 是时间到了、被停掉的。 */
async function runFor(shell: Shell, command: string[], seconds: number, signal: AbortSignal) {
  const late = AbortSignal.timeout(seconds * 1000);
  return { ...await shell.run(command, AbortSignal.any([signal, late])), late: late.aborted };
}

/** 一个文件从第 start 行起，放得下多少就给多少。 */
function page(bytes: Buffer, start: number, max: number): string {
  const lines = bytes.toString("utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (!lines.length) return "（空文件）";
  if (start > lines.length) throw new ToolError(`这个文件只有 ${lines.length} 行。`);
  let size = 0;
  let end = start - 1;
  while (end < lines.length && size + Buffer.byteLength(lines[end]) + 1 <= max) size += Buffer.byteLength(lines[end++]) + 1;
  // 一行就放不下，多半是压缩过的代码。
  if (end === start - 1) {
    return `${fit(Buffer.from(lines[end]), 0, max)}\n（第 ${start} 行太长，只给了开头。${start < lines.length ? `后面从第 ${start + 1} 行接着看。` : ""}要看这一行的其他部分，用 run_command。）`;
  }
  const shown = lines.slice(start - 1, end).join("\n");
  return end < lines.length ? `${shown}\n（共 ${lines.length} 行，这是第 ${start} 到 ${end} 行。从第 ${end + 1} 行接着看。）` : shown;
}

interface Desk {
  copy: string;
  shell: Shell;
  signal: AbortSignal;
  onStep: (step: Step) => void;
  /** 每次最多告诉它多少字节。 */
  max: number;
}

async function useCommand(args: Record<string, unknown>, { shell, signal, onStep, max }: Desk): Promise<string> {
  if (typeof args.command !== "string") throw new ToolError("缺少 command。");
  const { command } = args as { command: string };
  onStep({ kind: "run", detail: (String(args.title ?? "").trim() || command.trim().split("\n")[0]).slice(0, 200) });
  const seconds = Math.min(Math.max(Number(args.seconds) || USUAL_SECONDS, 1), MAX_SECONDS);
  const { code, output, late } = await runFor(shell, ZSH.concat(command), seconds, signal);
  return `${late ? `运行了 ${seconds} 秒还没结束，已经停掉` : `退出码 ${code}`}\n${shorten(output, max) || "（没有输出）"}`;
}

/** 照 AI 说的做一次，返回要告诉它的话。 */
export async function useDesk(name: string, args: Record<string, unknown>, desk: Desk): Promise<string> {
  const { copy, shell, signal, onStep, max } = desk;
  const need = (key: string) => {
    if (typeof args[key] !== "string") throw new ToolError(`缺少 ${key}。`);
    return args[key];
  };
  const run = (command: string[], seconds: number) => runFor(shell, command, seconds, signal);

  if (name === "run_command") return useCommand(args, desk);

  const path = need("path");
  const file = resolve(copy, path);
  const detail = (relative(copy, file) || ".").slice(0, 200);
  const read = async () => {
    const { code, output, cut } = await run(["/bin/cat", "--", file], FILE_SECONDS);
    if (code !== 0) throw new ToolError(`看不了这个文件：${shorten(output, max) || "用的时间太长"}`);
    if (cut) throw new ToolError("文件太大了，用 run_command 看其中的一部分。");
    if (output.includes(0)) throw new ToolError("这不是文本文件。");
    return output;
  };
  const write = async (content: string) => {
    if (content.includes("\0") || Buffer.byteLength(content) > MAX_WRITE) throw new ToolError("内容太长，或者不是文字，用 run_command 写。");
    const { code, output } = await run(["/bin/sh", "-c", 'mkdir -p -- "$(dirname -- "$1")" && printf %s "$2" > "$1"', "sh", file, content], FILE_SECONDS);
    if (code !== 0) throw new ToolError(`没写成：${shorten(output, max) || "用的时间太长"}`);
  };

  if (name === "read_file") {
    onStep({ kind: "read", detail });
    return page(await read(), Math.max(1, Math.floor(Number(args.start_line) || 1)), max);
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
