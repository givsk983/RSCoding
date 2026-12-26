// 项目的历史版本：每次采用、撤销、退回前后各存一份，以后随时能退回去。
// 存在渐识渐行自己的 git 仓库里（data/projects/），不碰用户项目里的 .git，也不需要用户懂 git。
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { addVersion, folderInUse, forgetFolder, listVersions, type Version } from "./db.ts";
import { projectsDir } from "./paths.ts";
import { type Change, fileAt, git, projectFiles, replace } from "./workspace.ts";

/** 空项目的编号，git 里是固定的。 */
export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/** 渐识渐行为这个项目存东西的地方：历史版本，和打开项目时用的那一份（见 opened.ts）。 */
export const dirOf = (folder: string) => join(projectsDir, createHash("sha256").update(folder).digest("hex").slice(0, 16));

const queues = new Map<string, Promise<unknown>>();

/** 同一个项目的操作排队做，免得一边改文件一边复制。 */
export function inTurn<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const turn = (queues.get(folder) ?? Promise.resolve()).catch(() => {}).then(work);
  queues.set(folder, turn);
  return turn;
}

const paths = (output: string) => output.split("\0").filter(Boolean);
const lines = (list: string[]) => list.map((path) => path + "\0").join("");

/** 在这个项目的仓库里运行 git。index 是 git 用来记住文件清单的文件，workTree 是对哪个文件夹操作。 */
async function repo(folder: string, workTree: string, args: string[], input?: string, index = "index"): Promise<string> {
  const dir = dirOf(folder);
  const { stdout } = await git(
    [`--git-dir=${join(dir, "git")}`, `--work-tree=${workTree}`, ...args], workTree, input, { GIT_INDEX_FILE: join(dir, index) },
  );
  return stdout;
}

/**
 * 存下项目现在的内容，返回编号。内容一样，编号就一样。两种用途分开记文件清单：
 * index 给历史版本用。进过版本的文件，后来写进 .gitignore 也继续管，否则退回时会漏掉它。
 * index-look 给 AI 看项目用。现在被忽略的文件一概不要，用户可能正是不想给别人看才忽略的。
 */
async function store(folder: string, index: "index" | "index-look" = "index"): Promise<string> {
  const dir = dirOf(folder);
  await mkdir(dir, { recursive: true });
  await rm(join(dir, `${index}.lock`), { force: true }); // 上次存到一半 app 被关掉时会留下
  const files = await projectFiles(folder, dir);
  // 项目里的 .gitattributes 可能让 git 改换行符，这里关掉，保证存的和取回来的一字不差。
  await writeFile(join(dir, "git", "info", "attributes"), "* -text -ident -filter !eol !working-tree-encoding\n");
  const now = new Set(files);
  const gone: string[] = [];
  for (const path of paths(await repo(folder, folder, ["ls-files", "-z"], "", index))) {
    if (now.has(path)) continue;
    if (index === "index" && await fileAt(folder, path)) files.push(path);
    else gone.push(path);
  }
  await repo(folder, folder, ["update-index", "-z", "--force-remove", "--stdin"], lines(gone), index);
  await repo(folder, folder, ["update-index", "-z", "--add", "--remove", "--replace", "--stdin"], lines(files), index);
  return (await repo(folder, folder, ["write-tree"], "", index)).trim();
}

/** 给 AI 看项目用的编号。 */
export const snapshotToShow = (folder: string) => inTurn(folder, () => store(folder, "index-look"));

/** 把某个编号的内容取出来放进 dir；不传 only 就取全部。 */
async function unpack(folder: string, tree: string, dir: string, only?: string[]): Promise<void> {
  await mkdir(dir, { recursive: true });
  const index = `index-${basename(dir)}`;
  try {
    await repo(folder, dir, ["read-tree", tree], "", index);
    await repo(folder, dir, ["checkout-index", "-z", ...(only ? ["--stdin"] : ["--all"])], lines(only ?? []), index);
  } finally {
    await rm(join(dirOf(folder), index), { force: true });
  }
}

export const unpackAll = (folder: string, tree: string, dir: string) => inTurn(folder, () => unpack(folder, tree, dir));

/** 两个编号之间有哪些文件不同。 */
export async function compare(folder: string, from: string, to: string): Promise<Change[]> {
  const parts = paths(await repo(folder, folder, ["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", from, to]));
  const changes: Change[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const [, , before, after, status] = parts[i].split(" ");
    if (before === after) continue; // 只是权限变了
    changes.push({ path: parts[i + 1], kind: status === "A" ? "added" : status === "D" ? "deleted" : "modified" });
  }
  return changes;
}

/** 存一个版本；和最近一个版本内容相同就不重复存。 */
async function save(folder: string, kind: Version["kind"], title = ""): Promise<string> {
  const tree = await store(folder);
  if (listVersions(folder)[0]?.tree !== tree) addVersion(folder, tree, kind, title);
  return tree;
}

const changing = new Set<Promise<void>>();

/** 改动项目的统一入口：改之前先存下现在的样子，改完再存一个版本。 */
export function changeProject(folder: string, kind: Version["kind"], title: string, change: (tree: string) => Promise<void>): Promise<void> {
  const turn = inTurn(folder, async () => {
    const tree = await save(folder, listVersions(folder).length ? "own" : "start");
    await change(tree);
    // 文件已经改好了，这时存不下来也不能算失败；下次改动之前会再存。
    await save(folder, kind, title).catch(console.error);
  });
  changing.add(turn);
  return turn.finally(() => changing.delete(turn));
}

/** 退出 app 之前调用：等正在改的项目改完，最多等 5 秒，免得只改了一半。 */
export const finishChanges = () =>
  Promise.race([Promise.allSettled(changing), new Promise((resolve) => setTimeout(resolve, 5000))]);

// ---------- 退回 ----------

/**
 * 从现在退回到某个版本，要改哪些文件。
 * 有两种文件不动，因为没有版本能把它们找回来，或者那时候它们本来就不归版本管：
 * 现在被忽略、从没存过的；现在有、但按那时候的 .gitignore 该忽略的（例如数据、照片）。
 */
async function changesTo(folder: string, now: string, tree: string): Promise<Change[]> {
  const changes = await compare(folder, now, tree);
  const kept = new Set<string>();
  for (const { path, kind } of changes) {
    if (kind === "added" && await fileAt(folder, path)) kept.add(path);
  }
  if (changes.some(({ path }) => basename(path) === ".gitignore")) {
    const rules = join(dirOf(folder), "rules");
    const files = paths(await repo(folder, folder, ["ls-tree", "-r", "-z", "--name-only", tree]));
    await rm(rules, { recursive: true, force: true });
    await unpack(folder, tree, rules, files.filter((path) => basename(path) === ".gitignore"));
    const gone = changes.filter(({ kind }) => kind === "deleted").map(({ path }) => path);
    // 一个都没被忽略时，git 的退出码是 1，不算出错。
    const ignored = await repo(folder, rules, ["check-ignore", "--no-index", "-z", "--stdin"], lines(gone)).catch((error) => {
      if (error.code === 1) return "";
      throw error;
    });
    for (const path of paths(ignored)) kept.add(path);
    await rm(rules, { recursive: true, force: true });
  }
  return changes.filter(({ path }) => !kept.has(path));
}

/** 退回之前先看看会改动哪些文件。 */
export const previewRestore = ({ folder, tree }: Version) =>
  inTurn(folder, async () => changesTo(folder, await store(folder), tree));

/** 退回到某个版本。现在的样子会先存下来，所以退回之后还能再换回来。 */
export const restore = ({ folder, tree, created_at }: Version) =>
  changeProject(folder, "restore", created_at, async (now) => {
    const changes = await changesTo(folder, now, tree);
    const [from, to] = ["from", "to"].map((name) => join(dirOf(folder), name));
    const clean = () => Promise.all([from, to].map((dir) => rm(dir, { recursive: true, force: true })));
    await clean();
    try {
      await unpack(folder, now, from, changes.filter(({ kind }) => kind !== "added").map(({ path }) => path));
      await unpack(folder, tree, to, changes.filter(({ kind }) => kind !== "deleted").map(({ path }) => path));
      await replace(folder, from, to, changes.map(({ path }) => path));
    } finally {
      await clean();
    }
  });

/** 没有头脑风暴再用这个文件夹时，删掉它的概况和全部版本。用户的项目不受影响。closing 是要先等它停下来的。 */
export function forgetProject(folder: string, closing: Promise<void>): void {
  forgetFolder(folder);
  inTurn(folder, async () => {
    if (folderInUse(folder)) return; // 排队期间，又有一场头脑风暴选了它
    forgetFolder(folder); // 删的时候可能正好有一件在采用，又存了版本
    await closing;
    await rm(dirOf(folder), { recursive: true, force: true });
  }).catch(console.error);
}
