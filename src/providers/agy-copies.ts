// Antigravity 会把每次对话另存一份，没有开关能关掉。渐识渐行用完就删掉自己产生的那几份，用户自己在 Antigravity 里的对话不碰。
// 动手时的对话要留着，下次好接着做，等那份副本删掉了再删。
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDir, emptyDir, jobsDir } from "../paths.ts";
import { cleanEnv, findTool } from "./cli.ts";

/** 还没删掉的编号。写在文件里，中途退出或断电，下次启动接着删。 */
const listFile = join(dataDir, "gemini-copies.json");
/** 官方的删除命令会漏掉这里的完整对话记录，要另外删。 */
const recordsDir = join(homedir(), ".gemini", "antigravity-cli", "brain");

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const isId = (value: unknown): value is string => typeof value === "string" && new RegExp(`^${ID}$`).test(value);
/** 删除命令会逐行列出删了哪些，包括子代理的：“  └─ 编号  512.0 KB  …”。 */
const deletedLine = new RegExp(`^[\\s└├─]*(${ID})\\s+[\\d.]+ [KMG]?B\\b`, "gm");

function readList(): string[] {
  try {
    const list = JSON.parse(readFileSync(listFile, "utf8"));
    return Array.isArray(list) ? list.filter(isId) : [];
  } catch {
    return []; // 还没有这个文件
  }
}

const pending = new Set(readList());

function saveList(): void {
  if (pending.size) writeFileSync(listFile, JSON.stringify([...pending]));
  else rmSync(listFile, { force: true });
}

const clean = (file: string, id: string) => new Promise<{ ok: boolean; output: string }>((resolve) => {
  execFile(file, ["conversations", "clean", "--yes", id], { cwd: emptyDir, env: cleanEnv(), timeout: 30_000 },
    (error, stdout, stderr) => resolve({ ok: !error, output: `${stdout}\n${stderr}` }));
});

async function cleanOne(id: string): Promise<void> {
  const file = findTool("agy");
  if (!file) return;
  const { ok, output } = await clean(file, id);
  // 没删成（例如还被占用），留在单子里，下次再删。
  if (!ok && !output.includes(`"${id}" not found`)) return;
  const ids = new Set([id, ...(ok ? [...output.matchAll(deletedLine)].map(([, found]) => found) : [])]);
  for (const one of ids) await rm(join(recordsDir, one), { recursive: true, force: true });
  pending.delete(id);
  saveList();
}

/** 动手时的对话，编号记在那份副本的 gemini/thread.json 里（见 gemini-work.ts）。 */
export const geminiDir = (jobDir: string) => join(jobDir, "gemini");
export const threadFile = (jobDir: string) => join(geminiDir(jobDir), "thread.json");

export function readThread(jobDir: string): any {
  try {
    return JSON.parse(readFileSync(threadFile(jobDir), "utf8"));
  } catch {
    return undefined; // 还没有开始过
  }
}

/** 副本还在的那些对话，要留着。 */
const keptIds = () => new Set(existsSync(jobsDir) ? readdirSync(jobsDir).map((name) => readThread(join(jobsDir, name))?.id) : []);

let queue = Promise.resolve();
/** 还在进行的对话，不能删。 */
const inUse = new Set<string>();

/** 对话一开始就记下编号。 */
export function noteCopy(id: unknown): void {
  if (!isId(id) || inUse.has(id)) return;
  inUse.add(id);
  pending.add(id);
  saveList();
}

/** 对话结束了（传编号），或者 app 刚启动：把单子上没在用的都删掉。一个一个来，不让用户等。 */
export function cleanCopies(finished?: unknown): Promise<void> {
  if (isId(finished)) inUse.delete(finished);
  queue = queue.then(async () => {
    const kept = keptIds();
    for (const id of [...pending]) if (!inUse.has(id) && !kept.has(id)) await cleanOne(id);
  }).catch(console.error);
  return queue;
}
