// 副本里装依赖：看项目需要什么，用户点了头才装，由渐识渐行自己来装，不交给 AI。
// 装在副本的 node_modules 里。那里不算 AI 的改动，也不进历史版本（见 workspace.ts 的 SKIP）。
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { npmCacheDir } from "./paths.ts";
import { ProviderError } from "./providers/types.ts";
import { makeTemp, removeTemp, runNpm } from "./sandbox.ts";

const TIME_LIMIT_MS = 10 * 60_000;
const LOCKS = ["npm-shrinkwrap.json", "package-lock.json"];
/** 别的包管理工具留下的锁文件。 */
const OTHER_LOCKS: [string, string][] = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"]];
/** 看到这些文件，就知道是哪种项目。 */
const OTHER_KINDS: [string, string][] = [
  ["requirements.txt", "Python"], ["pyproject.toml", "Python"], ["Pipfile", "Python"], ["Gemfile", "Ruby"], ["go.mod", "Go"],
  ["Cargo.toml", "Rust"], ["composer.json", "PHP"], ["Package.swift", "Swift"], ["pubspec.yaml", "Flutter"], ["pom.xml", "Java"],
  ["build.gradle", "Java"],
];

/** 项目需要什么。 */
export interface Needs {
  /** none 不用装；todo 还没装；changed 装过，但后来要的东西变了；done 装好了；unsupported 还不支持。 */
  deps: "none" | "todo" | "changed" | "done" | "unsupported";
  /** 不支持的原因：no_lock 没有锁文件，git 有依赖要用 git 下载，unlocked 有依赖没写进锁文件，其余是工具或语言的名字。 */
  why?: string;
  /** 没写进锁文件的依赖。多半是 AI 新加的，它联不了网，更新不了锁文件。 */
  unlocked?: string[];
  /** 大约要装几个包。 */
  count: number;
  /** 从哪些网站下载。 */
  hosts: string[];
  /** 自带安装脚本、但没有运行的包。 */
  skipped: string[];
  /** package.json 里能开网页的那条命令。 */
  script: "dev" | "start" | null;
}

/** 读副本里的一个 JSON 文件。AI 能在副本里放链接，所以只认普通文件。 */
function readJson(path: string): any {
  try {
    return lstatSync(path).isFile() ? JSON.parse(readFileSync(path, "utf8")) : undefined;
  } catch {
    return undefined;
  }
}

const object = (value: unknown): Record<string, any> => (value && typeof value === "object" ? value : {});
const DEPENDENCIES = ["dependencies", "devDependencies", "optionalDependencies"];
const fits = (list: unknown, mine: string) =>
  !Array.isArray(list) || (list.includes(mine) || !list.some((one) => !String(one).startsWith("!"))) && !list.includes(`!${mine}`);

/** 记着装的时候要的是哪些东西，之后变了就看得出来。 */
const markOf = (jobDir: string) => join(jobDir, "deps.json");

function fingerprint(work: string, lock: string): string {
  const wanted = object(readJson(join(work, "package.json")));
  const fields = [...DEPENDENCIES, "peerDependencies", "overrides", "workspaces"].map((name) => wanted[name] ?? null);
  return createHash("sha256").update(readFileSync(join(work, lock))).update(JSON.stringify(fields)).digest("hex");
}

export function needsOf(jobDir: string): Needs {
  const work = join(jobDir, "work");
  const has = (name: string) => existsSync(join(work, name));
  const wanted = readJson(join(work, "package.json"));
  const scripts = object(wanted?.scripts);
  const needs: Needs = {
    deps: "none", count: 0, hosts: [], skipped: [],
    script: (["dev", "start"] as const).find((name) => typeof scripts[name] === "string" && scripts[name].trim()) ?? null,
  };
  const unsupported = (why: string): Needs => ({ ...needs, deps: "unsupported", why });
  if (!wanted) {
    const other = OTHER_KINDS.find(([name]) => has(name));
    return other ? unsupported(other[1]) : needs;
  }
  if (!wanted.workspaces && !DEPENDENCIES.some((name) => Object.keys(object(wanted[name])).length)) return needs;
  const lock = LOCKS.find((name) => readJson(join(work, name)));
  if (!lock) return unsupported(OTHER_LOCKS.find(([name]) => has(name))?.[1] ?? "no_lock");

  const content = readJson(join(work, lock));
  // 锁文件里列着所有系统要的包，只数这台电脑会装的。
  const packages = Object.entries(object(content.packages ?? content.dependencies))
    .filter(([path, { link, os, cpu }]) => path && !link && fits(os, process.platform) && fits(cpu, process.arch));
  const sources = packages.map(([, { resolved }]) => String(resolved ?? ""));
  if (sources.some((source) => source.startsWith("git"))) return unsupported("git");
  const unlocked = DEPENDENCIES.flatMap((name) => Object.keys(object(wanted[name])))
    .filter((name) => !(content.packages ? content.packages[`node_modules/${name}`] : object(content.dependencies)[name]));
  if (unlocked.length) return { ...unsupported("unlocked"), unlocked };
  needs.count = packages.length;
  needs.hosts = [...new Set(sources.filter((source) => /^https?:/.test(source) && URL.canParse(source)).map((source) => new URL(source).hostname))];
  // fsevents 自带编译好的文件，不跑脚本也一样用。
  needs.skipped = packages.filter(([, { hasInstallScript }]) => hasInstallScript)
    .map(([path]) => path.replace(/^.*node_modules\//, "")).filter((name) => name !== "fsevents");
  const mark = readJson(markOf(jobDir));
  if (!mark) needs.deps = "todo";
  else needs.deps = mark.wanted === fingerprint(work, lock) && has("node_modules") ? "done" : "changed";
  return needs;
}

/** 副本里所有的 node_modules，不往它们里面找，也不跟着链接走。 */
export function depsIn(dir: string): string[] {
  const found: string[] = [];
  const look = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = join(path, entry.name);
      if (entry.name === "node_modules") found.push(relative(dir, full));
      else look(full);
    }
  };
  if (existsSync(dir)) look(dir);
  return found;
}

async function clear(jobDir: string): Promise<void> {
  await rm(markOf(jobDir), { force: true });
  const work = join(jobDir, "work");
  for (const path of depsIn(work)) await rm(join(work, path), { recursive: true, force: true, maxRetries: 5 });
}

/** npm 说的话换成错误代码，文案在 strings.zh.js 里。 */
function reasonOf(log: string): string {
  if (/EUSAGE|are in sync/.test(log)) return "deps_mismatch";
  if (/EINTEGRITY/.test(log)) return "deps_damaged";
  if (/\bE40[13]\b|ENEEDAUTH/.test(log)) return "deps_private";
  if (/\bE404\b|ETARGET|ENOVERSIONS/.test(log)) return "deps_gone";
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_SOCKET_TIMEOUT|network/.test(log)) return "deps_network";
  if (/ENOSPC/.test(log)) return "deps_disk_full";
  if (/EPERM|EACCES|Operation not permitted/i.test(log)) return "deps_blocked";
  return "deps_failed";
}

/** 照锁文件装，一个不多一个不少。中断或没装成时，不留半截的。 */
export async function installDeps(jobDir: string, signal: AbortSignal): Promise<void> {
  const work = join(jobDir, "work");
  const temp = await makeTemp();
  const tooLong = AbortSignal.timeout(TIME_LIMIT_MS);
  let good = false;
  try {
    await clear(jobDir);
    await mkdir(npmCacheDir, { recursive: true });
    const lock = LOCKS.find((name) => readJson(join(work, name)));
    if (!lock) throw new ProviderError("deps_failed");
    const wanted = fingerprint(work, lock);
    const run = runNpm({
      // 不跑依赖自带的安装脚本，也不许用 git 下载。写在命令里的，项目自己的 .npmrc 改不掉。
      // 网络出错会再试两次，但不像平时那样隔很久才试，断网时几秒就知道。
      args: ["ci", "--ignore-scripts", "--include=dev", "--git=/usr/bin/false", "--loglevel=error",
        "--fetch-timeout=60000", "--fetch-retry-mintimeout=1000", "--fetch-retry-maxtimeout=5000"],
      copy: work, temp, cache: npmCacheDir, signal: AbortSignal.any([signal, tooLong]),
    });
    const code = await run.exited;
    if (signal.aborted) return;
    if (tooLong.aborted) throw new ProviderError("deps_too_long");
    if (code !== 0) throw new ProviderError(reasonOf(run.log()), run.log());
    await writeFile(markOf(jobDir), JSON.stringify({ wanted }));
    good = true;
  } finally {
    if (!good) await clear(jobDir).catch(console.error);
    await removeTemp(temp).catch(console.error);
  }
}

/** 副本换成新的一份时，把装好的依赖搬过去，不用重装。要的东西变了的话，needsOf 会看出来。 */
export async function moveDeps(from: string, to: string): Promise<void> {
  if (!existsSync(markOf(from))) return;
  for (const path of depsIn(join(from, "work"))) {
    if (existsSync(dirname(join(to, "work", path)))) await rename(join(from, "work", path), join(to, "work", path));
  }
  await copyFile(markOf(from), markOf(to));
}

/** 没有副本了，就把下载过的包也清掉。 */
export const clearCache = () => rm(npmCacheDir, { recursive: true, force: true }).catch(console.error);
