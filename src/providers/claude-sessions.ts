// 让 Claude Code 接着上次的对话做。它把对话存在自己的文件夹里，渐识渐行记下每份副本用过的编号，
// 副本不要了就把这几份一起删掉；用户自己在 Claude Code 里的对话不碰。
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { rm, rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const isId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
/** 每行一个编号，最后一行是现在用的；最后一行不是编号，就是没有能接着用的。 */
export const sessionFile = (jobDir: string) => join(jobDir, "session.txt");

function idsOf(jobDir: string): string[] {
  try {
    return readFileSync(sessionFile(jobDir), "utf8").split("\n").filter(isId);
  } catch {
    return []; // 还没有开始过
  }
}

/** 上次的对话；还没有过，或者中间换别的 AI 做过，就是 undefined。 */
export function lastSession(jobDir: string): string | undefined {
  if (!existsSync(sessionFile(jobDir))) return undefined;
  const last = readFileSync(sessionFile(jobDir), "utf8").trimEnd().split("\n").at(-1);
  return isId(last) ? last : undefined;
}

/** 中间换别的 AI 做过，上次的对话对不上现在的样子了。编号还留着，以后好删。 */
export function forgetSession(jobDir: string): void {
  if (lastSession(jobDir)) appendFileSync(sessionFile(jobDir), "换人了\n");
}

/** 开一段新的对话。先记下编号再开始，中途断电也不会漏删。 */
export function newSession(jobDir: string): string {
  const id = randomUUID();
  appendFileSync(sessionFile(jobDir), `${id}\n`);
  return id;
}

/** 删掉这份副本留下的对话：说过的话、改过的文件的旧样子、环境记录。 */
export async function removeSessions(jobDir: string): Promise<void> {
  const ids = idsOf(jobDir);
  if (!ids.length) return;
  const root = join(homedir(), ".claude");
  for (const name of ["file-history", "session-env"]) {
    for (const id of ids) await rm(join(root, name, id), { recursive: true, force: true });
  }
  const projects = join(root, "projects");
  if (!existsSync(projects)) return;
  for (const name of readdirSync(projects)) {
    const mine = ids.filter((id) => existsSync(join(projects, name, `${id}.jsonl`)));
    for (const id of mine) for (const one of [`${id}.jsonl`, id]) await rm(join(projects, name, one), { recursive: true, force: true });
    if (mine.length) await rmdir(join(projects, name)).catch(() => {}); // 里面还有别的就留着
  }
}
