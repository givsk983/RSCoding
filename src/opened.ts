// 打开项目现在的样子：采用之后，不用自己装东西、敲命令，也能用上做好的成果。
// 和预览一样，在隔离里运行另外复制的一份，不碰用户的项目文件夹。
// 这一份放在 data/projects/编号/open，里面的分法和一件事的副本一样（见 workspace.ts）。装好的依赖一直留着，下次不用重装。
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { folderInUse } from "./db.ts";
import { lendDeps, type Needs, needsOf, shareDeps } from "./deps.ts";
import { projectsDir, sourceDir } from "./paths.ts";
import type { Way } from "./preview.ts";
import { ProviderError } from "./providers/types.ts";
import { beginTryout, forgetNeeds, forgetTryout, look, previewOnline, progressOf, type Spot } from "./tryout.ts";
import { dirOf, inTurn } from "./versions.ts";
import { collectChanges, copyProject, freshen, keepLocks, moveIn } from "./workspace.ts";

/**
 * 每个项目固定用一个端口。网页存在浏览器里的东西是按地址分开放的，地址变了就看不到了。
 * 挑的这一段，系统不会临时分给别的程序用。
 */
const portOf = (id: string) => 20_000 + Number.parseInt(id.slice(0, 8), 16) % 25_000;

const spotOf = (folder: string): Spot => {
  const dir = dirOf(folder);
  return { id: basename(dir), dir: join(dir, "open"), changes: [], port: portOf(basename(dir)) };
};

/** 正在复制，还没开始运行的项目的编号。 */
const preparing = new Set<string>();
/** 开着的时候，项目又变了。 */
const stale = new Set<string>();

/** 页面要显示的。渐识渐行自己不能这样打开。 */
export function openedState(folder: string | null | undefined) {
  if (!folder || folder === sourceDir) return null;
  return { ...progressOf(spotOf(folder).id), stale: stale.has(folder) };
}

/** 把这一份换成项目现在的样子，装好的依赖留着。要在 inTurn 里调用。 */
async function refresh(folder: string): Promise<void> {
  const { id, dir } = spotOf(folder);
  if (!folderInUse(folder)) throw new ProviderError("no_folder"); // 排队的时候，项目已经删掉了
  if (existsSync(join(dir, "result"))) {
    await freshen(folder, dir, []);
    await keepLocks(dir);
    await moveIn(dir);
  } else {
    // 第一次，或者上次复制到一半断了。
    await rm(dir, { recursive: true, force: true });
    await copyProject(folder, dir);
    await collectChanges(dir);
  }
  forgetNeeds(id);
}

/**
 * 打开，已经开着的就重新打开。agreed 是用户同意了先装依赖。
 * 返回 null 表示已经开始了；要先装依赖、或者没法打开时不动手，返回它需要什么，由页面去说明。
 */
export async function openProject(folder: string, agreed: boolean, changed: () => void): Promise<Needs & { way: Way | null; online: boolean } | null> {
  const spot = spotOf(folder);
  const { doing } = progressOf(spot.id);
  if (folder === sourceDir) throw new ProviderError("bad_folder");
  if (preparing.has(spot.id) || (doing && doing !== "on")) throw new ProviderError("tryout_busy");
  preparing.add(spot.id);
  try {
    await closeProject(folder);
    await inTurn(folder, () => refresh(folder));
    const { needs, way } = look(spot);
    const missing = needs.deps === "todo" || needs.deps === "changed";
    if (!way || (way === "script" && (needs.deps === "unsupported" || (missing && !agreed)))) return { ...needs, way, online: previewOnline() };
    if (!folderInUse(folder)) throw new ProviderError("no_folder");
    beginTryout(spot, { install: way === "script" && missing, preview: true, outside: true }, { changed });
    return null;
  } finally {
    preparing.delete(spot.id);
  }
}

/** 停掉，并等它收拾干净。上次没打开的原因也忘掉。 */
export async function closeProject(folder: string): Promise<void> {
  stale.delete(folder);
  await forgetTryout(spotOf(folder).id);
}

/** 没有哪一场再用这个文件夹了：停掉，运行用的那一份也删掉。历史版本留着。 */
export async function dropCopy(folder: string): Promise<void> {
  await closeProject(folder);
  await inTurn(folder, async () => {
    if (!folderInUse(folder)) await rm(spotOf(folder).dir, { recursive: true, force: true, maxRetries: 5 });
  });
}

/** 项目的文件变了：开着的那一份就旧了，上次没打开的原因也不一定对了。返回页面要不要跟着变。 */
export async function projectTouched(folder: string): Promise<boolean> {
  const { doing, error } = progressOf(spotOf(folder).id);
  if (doing) stale.add(folder);
  else if (error) await closeProject(folder);
  return Boolean(doing || error);
}

/** 采用之后，把那件事的副本里装好的依赖留一份，打开项目时不用再装。没留成也不要紧，到时候再装。 */
export async function keepDeps(folder: string, jobDir: string): Promise<void> {
  if (folder === sourceDir || needsOf(jobDir).deps !== "done") return;
  const { id, dir } = spotOf(folder);
  await inTurn(folder, async () => {
    if (preparing.has(id) || progressOf(id).doing) return; // 正用着，不能换
    await refresh(folder);
    if (needsOf(dir).deps !== "done") await shareDeps(jobDir, dir);
    forgetNeeds(id);
  }).catch(console.error);
}

/** AI 动手之前：这个项目装过依赖、要的东西也没变，就抄一份给它，不用再装。没抄成也不要紧。 */
export async function lendTo(folder: string, jobDir: string): Promise<void> {
  if (folder === sourceDir) return;
  const { id, dir } = spotOf(folder);
  await inTurn(folder, async () => {
    if (progressOf(id).doing !== "installing") await lendDeps(dir, jobDir);
  }).catch(console.error);
}

/** 启动时调用：上次意外断掉的话，会留下运行用的那一份，和换到一半的。 */
export async function cleanOpened(): Promise<void> {
  for (const name of await readdir(projectsDir).catch(() => [])) {
    if (preparing.has(name) || progressOf(name).doing) continue; // 刚启动就点了打开
    for (const rest of ["open.old", join("open", "show"), join("open", "next")]) {
      await rm(join(projectsDir, name, rest), { recursive: true, force: true });
    }
  }
}
