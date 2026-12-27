// 让 AI 动手时的文件处理。AI 只在副本里改，用户点了“采用”才写回真正的项目。
// 一次任务的文件夹里有：
//   base   开始时项目的样子，用来对比、发现冲突和撤销
//   work   AI 干活的地方
//   result AI 每次做完时改动过的文件，用户看到的和采用的都是这一份
//   done   采用时真正改到项目里的文件：before 是改之前，after 是改之后，撤销时用
//   next   撞车后重新准备的副本，准备好了就换掉上面几个
//   show   预览时运行的那一份，关掉预览就删（见 preview.ts）
//   look   AI 自己看网页时，从 work 抄出来的那一份，看完就删（见 look.ts）
//   session.txt 和 Claude Code 说过的几段对话的编号（见 providers/claude-sessions.ts）
//   codex/      GPT 动手时，Codex 的设置和说过的话（见 providers/codex.ts）
//   gemini/     Gemini 动手时，那段对话的编号和临时文件（见 providers/gemini-work.ts）
//   claude/     Claude 动手时的临时文件，做完就删（见 providers/claude.ts）
//   out    AI 打包好的安卓安装包，只留最新的一个
//   deps.json 装依赖时记下的（见 deps.ts），依赖本身在 work/node_modules
//   git    只用来列文件的空 git 仓库，不会动用户自己的 git
//   package.json  空的。Node 会往上层文件夹找它，找到这里就停，不会因为更上层不许读而报错
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { copyFile, lstat, mkdir, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { LOCKS, moveDeps } from "./deps.ts";
import { dataDir } from "./paths.ts";
import { sessionFile } from "./providers/claude-sessions.ts";
import { geminiDir } from "./providers/agy-copies.ts";
import { codexDir } from "./providers/codex.ts";
import { ProviderError } from "./providers/types.ts";
import { askFolder, inApp } from "./shell.ts";

const run = promisify(execFile);
const MAX_FILES = 20_000;
const MAX_BYTES = 500_000_000;
const MAX_DIFF = 200_000;
const MAX_PEEK = 1_000_000;

// 不复制、也不会改到的文件：依赖、系统杂项、各种 AI 工具自己的设置，以及常见的密钥文件。
const SKIP = [
  ".git", "node_modules", ".venv", "venv", "__pycache__", ".DS_Store", ".claude", ".codex", ".gemini", ".agents",
  ".env", ".env.*", "!.env.example", "*.pem", "*.key", "*.p12", "id_rsa*", "id_ed25519*", ".npmrc", ".netrc",
];

export interface Change {
  path: string;
  kind: "added" | "modified" | "deleted";
}

/** AI 改过的一个文件，和项目后来的改动合不到一起。how 的意思写在 jobs.ts 给 AI 的说明里。 */
export interface Clash {
  path: string;
  how: "text" | "binary" | "deleted_by_you" | "deleted_in_project" | "blocked";
}

/** 有文件后来又被改过，合不上，不能直接覆盖。 */
export class ConflictError extends Error {
  files: string[];
  constructor(files: string[]) {
    super("job_conflict");
    this.files = files;
  }
}

const within = (parent: string, child: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

// ---------- 选文件夹 ----------

/** 弹出系统的选文件夹窗口。用户取消时返回 undefined。 */
export async function pickFolder(prompt: string): Promise<string | undefined> {
  if (inApp) return askFolder(prompt);
  try {
    const { stdout } = await run("osascript", [
      "-e", "on run argv", "-e", "activate", "-e", "POSIX path of (choose folder with prompt (item 1 of argv))", "-e", "end run", prompt,
    ]);
    return stdout.trim().replace(/(?<=.)\/$/, "") || undefined;
  } catch (error: any) {
    if (/-128/.test(String(error.stderr))) return undefined;
    throw error;
  }
}

/** 只接受具体的项目文件夹，不接受整个桌面、个人文件夹或系统文件夹。返回真实路径。 */
export function checkFolder(folder: string): string {
  const bad = new ProviderError("bad_folder");
  let real: string;
  try {
    real = realpathSync(folder);
    if (!statSync(real).isDirectory()) throw bad;
  } catch {
    throw bad;
  }
  const home = realpathSync(homedir());
  const system = ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/opt", "/dev", "/private/etc", "/private/var"];
  if (within(real, home) || within(realpathSync(dataDir), real) || system.some((path) => within(path, real))) throw bad;
  if (within(home, real)) {
    const parts = relative(home, real).split(sep);
    const shared = ["Desktop", "Documents", "Downloads", "Movies", "Music", "Pictures", "Public", "Applications"];
    if (parts[0].startsWith(".") || parts[0] === "Library" || (parts.length === 1 && shared.includes(parts[0]))) throw bad;
  }
  return real;
}

// ---------- 列文件、复制 ----------

export function git(args: string[], cwd: string, input = "", env: NodeJS.ProcessEnv = {}) {
  const running = run("git", args, {
    cwd,
    maxBuffer: 50_000_000,
    // 不读用户的 git 配置，免得受里面的设置影响。
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...env },
  });
  running.child.stdin!.on("error", () => {}); // git 提前退出时，由它的退出码报告原因
  running.child.stdin!.end(input);
  return running;
}

/** 取一个普通文件的信息；不存在、是链接、或者经过链接跑到了外面，都返回 undefined。 */
export async function fileAt(root: string, path: string) {
  const full = join(root, path);
  try {
    const info = await lstat(full);
    const real = relative(await realpath(root), await realpath(full));
    return info.isFile() && real.normalize("NFC") === path.normalize("NFC") ? info : undefined;
  } catch {
    return undefined;
  }
}

/** 列出项目里的文件，按 .gitignore 和 SKIP 跳过。dir 里会建一个只属于渐识渐行的 git 仓库。 */
async function listFiles(root: string, dir: string): Promise<string[]> {
  const gitDir = join(dir, "git");
  if (!existsSync(gitDir)) await git(["init", "--quiet", "--bare", gitDir], dir);
  const { stdout } = await git([
    `--git-dir=${gitDir}`, `--work-tree=${root}`, "ls-files", "--others", "-z", "--exclude-standard",
    ...SKIP.flatMap((pattern) => ["-x", pattern]),
  ], root);
  const skipData = relative(root, realpathSync(dataDir));
  return stdout.split("\0").filter((path) => path && !path.endsWith("/") && !within(skipData, path));
}

async function copy(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await copyFile(from, to, constants.COPYFILE_FICLONE);
}

/** 项目里要复制、要存版本的文件：只要普通文件，不要链接。太大时报错。 */
export async function projectFiles(folder: string, dir: string): Promise<string[]> {
  const listed = await listFiles(folder, dir);
  if (listed.length > MAX_FILES) throw new ProviderError("project_too_big");
  const files: string[] = [];
  let bytes = 0;
  for (const path of listed) {
    const info = await fileAt(folder, path);
    if (!info) continue;
    bytes += info.size;
    if (bytes > MAX_BYTES) throw new ProviderError("project_too_big");
    files.push(path);
  }
  return files;
}

/** 把项目复制成 base 和 work 两份。 */
export async function copyProject(folder: string, jobDir: string): Promise<void> {
  await mkdir(join(jobDir, "base"), { recursive: true });
  await mkdir(join(jobDir, "work"), { recursive: true });
  await writeFile(join(jobDir, "package.json"), "{}\n");
  for (const path of await projectFiles(folder, jobDir)) {
    await copy(join(folder, path), join(jobDir, "base", path));
    await copy(join(jobDir, "base", path), join(jobDir, "work", path));
  }
}

/**
 * 副本还是不是原来那个文件夹。AI 要是把它挪走、换成指向别处的链接，再去读就读到外面去了。
 * 换过的话，去掉链接和上次的成果，下次会重新复制一份。
 */
export async function isIntact(jobDir: string): Promise<boolean> {
  const work = join(jobDir, "work");
  if ((await lstat(work).catch(() => undefined))?.isDirectory()) return true;
  for (const path of [work, join(jobDir, "result")]) await rm(path, { recursive: true, force: true });
  return false;
}

// ---------- 对比 ----------

/** 一个文件夹里的全部普通文件，包括下级文件夹里的。 */
const filesIn = (dir: string) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => relative(dir, join(entry.parentPath, entry.name)));

/** 两个位置的同一个文件是否一样；都不存在也算一样。 */
async function same(rootA: string, rootB: string, path: string): Promise<boolean> {
  const [a, b] = await Promise.all([fileAt(rootA, path), fileAt(rootB, path)]);
  if (!a || !b) return !a && !b;
  if (a.size !== b.size) return false;
  const [left, right] = await Promise.all([readFile(join(rootA, path)), readFile(join(rootB, path))]);
  return left.equals(right);
}

/** 找出 AI 改了哪些文件，并把改后的样子存进 result。 */
export async function collectChanges(jobDir: string): Promise<Change[]> {
  const [base, work, result] = ["base", "work", "result"].map((name) => join(jobDir, name));
  await rm(result, { recursive: true, force: true });
  await mkdir(result, { recursive: true });
  // AI 可能改了 .gitignore，所以原来就有的文件不能只看现在列出来的。
  const paths = [...new Set([...filesIn(base), ...await listFiles(work, jobDir)])].sort();

  const changes: Change[] = [];
  for (const path of paths) {
    if (await same(base, work, path)) continue;
    const [old, now] = await Promise.all([fileAt(base, path), fileAt(work, path)]);
    if (now) await copy(join(work, path), join(result, path));
    changes.push({ path, kind: !old ? "added" : now ? "modified" : "deleted" });
  }
  return changes;
}

/** AI 到现在一共改成了什么样。前后两次一样，就是中间没有往前推进。 */
export async function markChanges(jobDir: string): Promise<string> {
  const hash = createHash("sha256");
  for (const { path, kind } of await collectChanges(jobDir)) {
    hash.update(`${JSON.stringify([path, kind])}\n`);
    if (kind !== "deleted") hash.update(await readFile(join(jobDir, "result", path)));
  }
  return hash.digest("hex");
}

/** 渐识渐行自己在副本里换了一个文件（补好的锁文件），也算进这次的改动。返回新的改动列表。 */
export async function addChange(jobDir: string, changes: Change[], path: string): Promise<Change[]> {
  const [base, work, result] = ["base", "work", "result"].map((name) => join(jobDir, name));
  const rest = changes.filter((change) => change.path !== path);
  await rm(join(result, path), { force: true });
  if (await same(base, work, path)) return rest;
  await copy(join(work, path), join(result, path));
  const kind = await fileAt(base, path) ? "modified" : "added";
  return [...rest, { path, kind } satisfies Change].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** 看一眼 root 里的一个文件，只为了数行数。不是普通文件、太大、其实在 root 外面的，返回 null；没有这个文件是空文字。 */
function peek(root: string, path: string): string | null {
  const file = join(root, path);
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MAX_PEEK || !within(realpathSync(root), realpathSync(file))) return null;
    return readFileSync(file, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "" : null;
  }
}

/** 从 from 到 to，加了几行、去掉了几行。挪了位置的行不算，所以和逐行对比可能差一点。 */
export function countLines(from: string, to: string): { add: number; del: number } {
  const [old, now] = [from, to].map((text) => (text ? text.replace(/\n$/, "").split("\n") : []));
  const left = new Map<string, number>();
  for (const line of old) left.set(line, (left.get(line) ?? 0) + 1);
  let kept = 0;
  for (const line of now) {
    const n = left.get(line) ?? 0;
    if (!n) continue;
    left.set(line, n - 1);
    kept++;
  }
  return { add: now.length - kept, del: old.length - kept };
}

/**
 * 数 AI 每一步改文件时加了几行、去掉几行。三家说“在改哪个文件”的时候，多半还没真的改，所以先记下，之后有动静时再对比。
 * 从这一次开始时的样子数起：之前改过的在 result，没改过的在 base。
 */
export function lineCounter(jobDir: string) {
  const known = new Map<string, string | null>();
  const atStart = (path: string) => peek(join(jobDir, existsSync(join(jobDir, "result", path)) ? "result" : "base"), path);
  let waiting: { step: { add?: number; del?: number }; paths: string[] }[] = [];
  return {
    /** 刚说要改这几个文件。 */
    note: (step: { add?: number; del?: number }, paths: string[]) => { waiting.push({ step, paths }); },
    /** 看看记下的那几步改好了没有。 */
    settle: () => {
      waiting = waiting.filter(({ step, paths }) => {
        let [add, del] = [0, 0];
        for (const path of paths) {
          const before = known.has(path) ? known.get(path)! : atStart(path);
          const after = peek(join(jobDir, "work"), path);
          known.set(path, after ?? before);
          if (before === null || after === null) continue;
          const lines = countLines(before, after);
          add += lines.add;
          del += lines.del;
        }
        if (add || del) Object.assign(step, { add, del });
        return !(add || del);
      });
    },
  };
}

/** 一个文件改动前后的对比，只留有变化的部分。二进制文件返回空文字。 */
export async function diffOf(jobDir: string, { path, kind }: Change): Promise<string> {
  const side = (name: string, missing: boolean) => (missing ? "/dev/null" : join(name, path));
  const args = ["diff", "--no-index", "--no-color", "--no-ext-diff", "--no-textconv", "--",
    side("base", kind === "added"), side("result", kind === "deleted")];
  // 有差别时 git 的退出码是 1，不算出错。
  const { stdout } = await git(args, jobDir).catch((error) => {
    if (error.code === 1) return error as { stdout: string };
    throw error;
  });
  const start = stdout.indexOf("\n@@");
  return start < 0 ? "" : stdout.slice(start + 1, start + 1 + MAX_DIFF);
}

// ---------- 预览 ----------

/** 采用之后会是什么样子：每个文件的相对位置，和它现在放在哪里。用户自己在副本里乱动的不算。 */
export function finished(jobDir: string, changes: Change[]): Map<string, string> {
  const files = new Map(filesIn(join(jobDir, "base")).map((path) => [path, join(jobDir, "base", path)]));
  for (const { path, kind } of changes) {
    if (kind === "deleted") files.delete(path);
    else files.set(path, join(jobDir, "result", path));
  }
  return files;
}

/** AI 还在做的时候，副本里现在有哪些文件。哪些算数，和它做完时一样（见 collectChanges）。from 是从 work 抄出来的那一份。 */
export async function unfinished(jobDir: string, from: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const path of new Set([...filesIn(join(jobDir, "base")), ...await listFiles(from, jobDir)])) {
    if (await fileAt(from, path)) files.set(path, join(from, path));
  }
  return files;
}

/** 照上面这样的一份清单摆出来，放进 dir。 */
export async function layOut(files: Map<string, string>, dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const [path, from] of files) await copy(from, join(dir, path));
}

// ---------- 采用、撤销 ----------

/** 把 folder 里的文件从 from 的样子换成 to 的样子。先全部核对，有一个对不上就什么都不改。 */
export async function replace(folder: string, from: string, to: string, paths: string[]): Promise<void> {
  const root = await realpath(folder);
  const gone: string[] = [];
  const kept: string[] = [];
  for (const path of paths) (await fileAt(to, path) ? kept : gone).push(path);
  const conflicts: string[] = [];
  for (const path of paths) {
    if (!await same(root, from, path) || !await safeTarget(root, path, gone)) conflicts.push(path);
  }
  if (conflicts.length) throw new ConflictError(conflicts);

  const put = async (source: string, path: string) => {
    const target = join(root, path);
    const info = await fileAt(source, path);
    if (!info) {
      // Mac 的文件名不分大小写，先确认那里真的是这个文件，免得删掉只差大小写的另一个。
      if (await fileAt(root, path)) await rm(target);
      // 文件夹空了就一起删掉；rmdir 遇到还有东西的文件夹会报错，不会误删。
      for (let parent = dirname(target); parent !== root; parent = dirname(parent)) {
        if (!await rmdir(parent).then(() => true, () => false)) break;
      }
      return;
    }
    await mkdir(dirname(target), { recursive: true });
    // 已有的文件保留原来的权限，新文件用副本里的权限。
    await writeFile(target, await readFile(join(source, path)), { mode: info.mode });
  };
  // 先删后写：只改了大小写的文件名，在 Mac 上指的是同一个文件，反过来做会把刚写好的删掉。
  try {
    for (const path of [...gone, ...kept]) await put(to, path);
  } catch (error) {
    // 前面核对过每个文件都是 from 的样子，所以全部放回去就是原样。
    const added: string[] = [];
    const old: string[] = [];
    for (const path of paths) (await fileAt(from, path) ? old : added).push(path);
    for (const path of [...added, ...old]) await put(from, path).catch(console.error);
    throw error;
  }
}

/**
 * 能不能写到这个位置：是空的或普通文件，而且上级文件夹没有通过链接跑到项目外面。
 * leaving 是这次会一起删掉的文件，它们占着的位置当作空的。
 */
async function safeTarget(root: string, path: string, leaving: string[]): Promise<boolean> {
  const target = join(root, path);
  const names = new Set(leaving.map((name) => name.normalize("NFC")));
  const isLeaving = (full: string) => names.has(relative(root, full).normalize("NFC"));
  const info = await lstat(target).catch(() => undefined);
  if (info?.isDirectory()) {
    // 文件夹要变成同名的文件：里面的东西都会删掉才行。
    const inside = readdirSync(target, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory());
    if (!inside.length || !inside.every((entry) => isLeaving(join(entry.parentPath, entry.name)))) return false;
  } else if (info) {
    if (!info.isFile()) return false;
    // 找得到、名字却对不上：那是只差大小写的另一个文件。
    if (!await fileAt(root, path) && !isLeaving(await realpath(target))) return false;
  }
  let parent = dirname(target);
  while (!existsSync(parent)) parent = dirname(parent);
  if ((await realpath(parent)).normalize("NFC") !== parent.normalize("NFC")) return false;
  return statSync(parent).isDirectory() || isLeaving(parent);
}

/** 合不上的地方，在文件里用这些名字标出来。 */
const SIDES = ["项目现在", "开工时", "你的改动"];
/** 不能放进原位的“你的版本”，先放在旁边，文件名后面加上这个。 */
export const SPARE = ".mine";

/**
 * 把 from → to 的改动，合到 root 现在的样子上。只算结果，不动 root。
 * 结果放进 out：before 是 root 现在的样子，after 是合好的样子，都只放会变的文件。
 */
async function merge(root: string, from: string, to: string, paths: string[], out: string): Promise<{ merged: string[]; clashes: Clash[] }> {
  const [before, after] = [join(out, "before"), join(out, "after")];
  await rm(out, { recursive: true, force: true });
  await mkdir(before, { recursive: true });
  await mkdir(after, { recursive: true });
  const empty = join(out, "empty");
  await writeFile(empty, "");
  const leaving: string[] = [];
  for (const path of paths) if (!await fileAt(to, path)) leaving.push(path);

  const merged: string[] = [];
  const clashes: Clash[] = [];
  for (const path of paths) {
    if (await same(root, to, path)) continue; // 已经是那个样子了
    const clash = (how: Clash["how"]) => clashes.push({ path, how });
    if (!await safeTarget(root, path, leaving)) {
      clash("blocked");
      continue;
    }
    const [now, old, mine] = await Promise.all([root, from, to].map((dir) => fileAt(dir, path)));
    const result = join(after, path);
    if (now) await copy(join(root, path), join(before, path));
    if (await same(root, from, path)) {
      if (mine) await copy(join(to, path), result);
    } else if (!mine) {
      clash("deleted_by_you");
      await copy(join(root, path), result);
    } else if (!now) {
      clash("deleted_in_project");
      await copy(join(to, path), result);
    } else {
      await copy(join(root, path), result);
      // 退出码：0 是合好了，1 到 127 是有几处合不上，255 是二进制文件。
      const code = await git(
        ["merge-file", "--diff3", ...SIDES.flatMap((name) => ["-L", name]), "--", result, old ? join(from, path) : empty, join(to, path)], out,
      ).then(() => 0, (error) => error.code);
      if (typeof code !== "number") throw new Error(`git merge-file: ${code}`);
      if (code === 0) merged.push(path);
      else if (code < 128) clash("text");
      else {
        await copy(join(root, path), result);
        clash("binary");
      }
    }
  }
  return { merged, clashes };
}

/** merge 算出来要变的文件。 */
const mergedPaths = (out: string) => [...new Set(["before", "after"].flatMap((name) => filesIn(join(out, name))))];

const doneDir = (jobDir: string) => join(jobDir, "done");

/**
 * 把 AI 的改动放进项目。项目后来变过的地方，能自动合的就合上，返回这些文件；有合不上的，就什么都不改。
 */
export async function applyChanges(folder: string, jobDir: string, changes: Change[]): Promise<string[]> {
  const done = doneDir(jobDir);
  // 上次采用到一半电脑关了，先放回采用之前的样子。
  if (existsSync(done)) await undoChanges(folder, jobDir);
  try {
    const { merged, clashes } = await merge(
      await realpath(folder), join(jobDir, "base"), join(jobDir, "result"), changes.map(({ path }) => path), done,
    );
    if (clashes.length) throw new ConflictError(clashes.map(({ path }) => path));
    await replace(folder, join(done, "before"), join(done, "after"), mergedPaths(done));
    return merged;
  } catch (error) {
    await clearDone(jobDir);
    throw error;
  }
}

/** 从项目里拿掉采用时放进去的改动，之后别的改动都留着；有拿不干净的，就什么都不改。 */
export async function undoChanges(folder: string, jobDir: string): Promise<void> {
  const done = doneDir(jobDir);
  const back = join(jobDir, "back");
  try {
    const { clashes } = await merge(await realpath(folder), join(done, "after"), join(done, "before"), mergedPaths(done), back);
    if (clashes.length) throw new ConflictError(clashes.map(({ path }) => path));
    await replace(folder, join(back, "before"), join(back, "after"), mergedPaths(back));
  } finally {
    await rm(back, { recursive: true, force: true });
  }
}

export const canUndo = (jobDir: string) => existsSync(doneDir(jobDir));
/** 撤销完、状态也存好之后再调用，这样中途断了还能重来。 */
export const clearDone = (jobDir: string) => rm(doneDir(jobDir), { recursive: true, force: true });

// ---------- 撞车后重新准备副本 ----------

/**
 * 副本换成项目最新的样子，AI 之前的改动能合的先合上，合不上的标出来，返回这些地方。
 * 先放在 next 里，全部准备好了再由 moveIn 换进来，中途断了不会弄坏原来的副本。
 */
export async function freshen(folder: string, jobDir: string, changes: Change[]): Promise<Clash[]> {
  const next = join(jobDir, "next");
  const out = join(next, "merge");
  await rm(next, { recursive: true, force: true });
  await copyProject(folder, next);
  const [root, base, work, result] = [
    await realpath(folder), await realpath(join(next, "base")), await realpath(join(next, "work")), join(jobDir, "result"),
  ];
  const { clashes: all } = await merge(base, join(jobDir, "base"), result, changes.map(({ path }) => path), out);
  // 锁文件是照 package.json 算出来的，不用逐行去合：用项目现在的那份，缺的下次装依赖时再补。
  const isLock = ({ path, how }: Clash) => how === "text" && LOCKS.includes(path);
  for (const { path } of all.filter(isLock)) for (const side of ["before", "after"]) await rm(join(out, side, path), { force: true });
  const clashes = all.filter((clash) => !isLock(clash));
  await replace(work, join(out, "before"), join(out, "after"), mergedPaths(out));
  await rm(out, { recursive: true, force: true });

  // 有的东西没复制给 AI 看（被忽略的、密钥、链接），但确实占着位置。
  const kept = changes.filter(({ kind }) => kind !== "deleted").map(({ path }) => path);
  const leaving = changes.filter(({ kind }) => kind === "deleted").map(({ path }) => path);
  for (const path of kept) {
    if (clashes.some((clash) => clash.path === path)) continue;
    if (await safeTarget(root, path, leaving) && (await fileAt(base, path) || !await fileAt(root, path))) continue;
    clashes.push({ path, how: "blocked" });
    await rm(join(work, path), { force: true });
  }
  for (const { path, how } of clashes) {
    if (how !== "binary" && how !== "blocked") continue;
    if (await fileAt(result, path) && await safeTarget(work, path + SPARE, [])) await copy(join(result, path), join(work, path + SPARE));
  }
  await collectChanges(next);
  return clashes;
}

/** 装依赖时补的锁文件只在副本里。项目里的锁文件没变过的话，换成新的副本时带上它，不然每次都要重新补、重新装。 */
export async function keepLocks(jobDir: string): Promise<void> {
  const next = join(jobDir, "next");
  for (const name of LOCKS) {
    if (!await fileAt(join(jobDir, "work"), name) || await same(join(jobDir, "base"), join(jobDir, "work"), name)) continue;
    if (await same(join(jobDir, "base"), join(next, "base"), name)) await copy(join(jobDir, "work", name), join(next, "work", name));
  }
}

/** 把准备好的 next 换进来。没有就什么都不做。 */
export async function moveIn(jobDir: string): Promise<void> {
  if (!existsSync(join(jobDir, "next"))) return;
  const old = `${jobDir}.old`;
  await rm(old, { recursive: true, force: true });
  await rename(jobDir, old);
  await rename(join(old, "next"), jobDir);
  await moveDeps(old, jobDir);
  if (existsSync(sessionFile(old))) await copyFile(sessionFile(old), sessionFile(jobDir));
  for (const own of [codexDir, geminiDir]) if (existsSync(own(old))) await rename(own(old), own(jobDir));
  await rm(old, { recursive: true, force: true });
}

/** AI 处理完撞车的地方后，清掉放在旁边的文件，再看看有没有漏掉的标记。 */
export async function settled(jobDir: string, clashes: Clash[]): Promise<boolean> {
  let clean = true;
  for (const { path, how } of clashes) {
    if (how === "binary" || how === "blocked") await rm(join(jobDir, "work", path + SPARE), { force: true });
    if (how !== "text" || !await fileAt(join(jobDir, "work"), path)) continue;
    const text = await readFile(join(jobDir, "work", path));
    if (text.includes(`<<<<<<< ${SIDES[0]}`) || text.includes(`>>>>>>> ${SIDES[2]}`)) clean = false;
  }
  return clean;
}

/** 在访达里打开文件夹，或者用平时的浏览器打开网页。 */
export const reveal = (path: string) => run("open", [path]);
/** 在访达里打开它所在的文件夹，选中它。 */
export const showFile = (path: string) => run("open", ["-R", path]);

// ---------- 安卓安装包 ----------

/** 打包好的一个安装包。stale 是打包之后，代码又改过。 */
export interface Apk { size: number; stale: boolean }

/** 打包时用不上的文件，它们变了不算代码改过。 */
const NOT_CODE = /(^|\/)\.gitignore$|\.(md|txt)$/i;

/** AI 打包的安装包在 build 文件夹里，不算它的改动，副本换新的时候也会没了，所以挑最新的一个另外留一份，取名 name.apk。没有就返回 undefined。 */
export async function keepApk(jobDir: string, name: string, changes: Change[]): Promise<Apk | undefined> {
  const [work, out] = [join(jobDir, "work"), join(jobDir, "out")];
  await rm(out, { recursive: true, force: true });
  const built: { path: string; at: number }[] = [];
  const look = (dir: string) => {
    for (const entry of readdirSync(join(work, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (!["node_modules", ".git", ".gradle", "intermediates", "androidTest"].includes(entry.name)) look(path); }
      else if (entry.isFile() && entry.name.endsWith(".apk")) built.push({ path, at: lstatSync(join(work, path)).mtimeMs });
    }
  };
  look("");
  const newest = built.sort((a, b) => b.at - a.at).find(({ path }) => /(^|\/)build\//.test(path));
  const info = newest && await fileAt(work, newest.path);
  if (!info) return undefined;
  await copy(join(work, newest.path), join(out, `${name}.apk`));
  const times = await Promise.all(changes.filter(({ path }) => !NOT_CODE.test(path)).map(({ path }) => fileAt(work, path)));
  return { size: info.size, stale: times.some((one) => one && one.mtimeMs > newest.at) };
}
/** 留着的那个安装包在哪里。 */
export function apkIn(jobDir: string): string | undefined {
  const out = join(jobDir, "out");
  const [name] = existsSync(out) ? readdirSync(out).filter((one) => one.endsWith(".apk")) : [];
  return name && join(out, name);
}
