// 副本里装依赖：看项目需要什么，用户点了头才装，由渐识渐行自己来装，不交给 AI。
// Node 的装在副本的 node_modules 里，Python 的装在 .venv 里。那里不算 AI 的改动，也不进历史版本（见 workspace.ts 的 SKIP）。
// 锁文件记着每个依赖的具体版本。没有、或者和 package.json 对不上时，先补一份再照着装，补的这份算进这次的改动。
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { npmCacheDir, pipCacheDir } from "./paths.ts";
import { ProviderError } from "./providers/types.ts";
import { findPython, installedIn, lookAtPython, nameOf, pipEnv, type Python } from "./python.ts";
import { makeTemp, removeTemp, type Run, runNpm, runPython } from "./sandbox.ts";

const TIME_LIMIT_MS = 10 * 60_000;
export const LOCKS = ["npm-shrinkwrap.json", "package-lock.json"];
/** 从哪里下载。副本里的 .npmrc 改不掉它，免得和告诉用户的不一样。检查时换成假的。 */
const REGISTRY = process.env.JIANSHI_NPM_REGISTRY ?? "https://registry.npmjs.org/";
/** 同上，Python 的。 */
const PYPI = process.env.JIANSHI_PYPI ?? "https://pypi.org/simple/";
const VENV = ".venv";
/** 新选版本时，只挑发布满这么多天的：被人动过手脚的包，多半几天内就会被发现、撤下来。 */
const MIN_AGE_DAYS = 7;
/** 别的包管理工具留下的锁文件。 */
const OTHER_LOCKS: [string, string][] = [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"]];
/** 看到这些文件，就知道是哪种项目。 */
const OTHER_KINDS: [string, string][] = [
  ["Gemfile", "Ruby"], ["go.mod", "Go"],
  ["Cargo.toml", "Rust"], ["composer.json", "PHP"], ["Package.swift", "Swift"], ["pubspec.yaml", "Flutter"], ["pom.xml", "Java"],
  ["build.gradle", "Java"],
];

/** 项目需要什么。 */
export interface Needs {
  /** none 不用装；todo 还没装；changed 装过，但后来要的东西变了；done 装好了；unsupported 还不支持。 */
  deps: "none" | "todo" | "changed" | "done" | "unsupported";
  /** 不支持的原因：git 有依赖要用 git 下载，spec 是 Python 的依赖有的写法不平常，其余是工具或语言的名字。 */
  why?: string;
  /** 是 Python 项目。 */
  python?: boolean;
  /** 装之前要先补锁文件：new 还没有；update 和 package.json 对不上，多半是 AI 改了依赖，它联不了网，更新不了。 */
  lock: "new" | "update" | null;
  /** 要补锁文件时，哪些依赖还没在里面。 */
  fresh: string[];
  /** 大约要装几个包。要补锁文件时还不知道，是 0。 */
  count: number;
  /** 从哪些网站下载。 */
  hosts: string[];
  /** 要的东西全在 npm 官网，写法也平常。派活时就点了头的，只有这样才不再问。 */
  plain: boolean;
  /** 自带安装脚本、但没有运行的包。 */
  skipped: string[];
  /** 能开网页的那条命令：package.json 里的 dev 或 start；Python 项目是一整条命令。 */
  script: string | null;
}

/** 读副本里的一个文件。AI 能在副本里放链接，所以只认普通文件。 */
const read = (path: string) => (lstatSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path) : undefined);
function readJson(path: string): any {
  try {
    return JSON.parse(String(read(path)));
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

/** 要用 git 下载的写法，包括 GitHub 的简写。 */
const usesGit = (spec: unknown) => /^(git[+:@]|github:|gitlab:|bitbucket:|gist:)|\.git(#|$)|^[\w-][\w.-]*\/[\w.-]+(#|$)/.test(String(spec));
const hostsOf = (sources: unknown[]) =>
  [...new Set(sources.map(String).filter((source) => /^https?:/.test(source) && URL.canParse(source)).map((source) => new URL(source).hostname))];
/** 一份 package.json 直接要的全部东西，不分是哪一类。 */
const wantedBy = (info: unknown): Record<string, any> =>
  Object.assign({}, ...["peerDependencies", ...DEPENDENCIES].map((name) => object(object(info)[name])));
const lockIn = (work: string) => LOCKS.find((name) => readJson(join(work, name)));

/** 锁文件里抄着每份 package.json 要的东西，和现在的比一比，看有没有变。项目里可能不止一份 package.json。 */
function isStale(work: string, content: any): boolean {
  const spec = (value: unknown) => String(value ?? "").replace(/^\*$/, ""); // 空着和 * 是一个意思
  const differs = (a: Record<string, any>, b: Record<string, any>) => Object.keys({ ...a, ...b }).some((name) => spec(a[name]) !== spec(b[name]));
  return Object.entries(object(content.packages)).some(([path, entry]) => {
    if (/(^|\/)(node_modules|\.\.)(\/|$)/.test(path)) return false;
    const info = readJson(join(work, path, "package.json"));
    return info && differs(wantedBy(info), wantedBy(entry));
  });
}

/** 副本里所有的 package.json，不算装好的依赖里面的（那些重装时会先清掉）。 */
const infosIn = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  if (entry.name === "package.json") return [join(dir, entry.name)];
  return entry.isDirectory() && entry.name !== "node_modules" ? infosIn(join(dir, entry.name)) : [];
});
/** 一层套一层的设置里写的全部内容。 */
const valuesIn = (value: unknown): unknown[] => (value && typeof value === "object" ? Object.values(value).flatMap(valuesIn) : [value]);
/** 只写了版本号的，例如 ^1.2.0、latest、npm:别的名字@1。写了网址、文件、git 的都不算。 */
const isPlain = (spec: unknown) => /^(npm:(@[\w.-]+\/)?[\w.-]+(@|$)|workspace:|\$)?[\w.+^~<>=|* -]*$/.test(String(spec));

/**
 * 是不是只会去 npm 官网下载。网址是 AI 能写的，照着去连，就等于让它把话带出去了，所以不平常的都要用户看过再装。
 * 只认得准的才算，宁可多问一次：读不懂的 package.json、旧格式的锁文件、npm 也会看一眼的别的锁文件，都算不平常。
 */
function isAllPlain(work: string, lock: string | undefined, content: any): boolean {
  const infos = infosIn(work).map(readJson);
  if (infos.some((info) => !info) || (lock && !content.packages)) return false;
  if ([...LOCKS, "yarn.lock"].some((name) => name !== lock && lstatSync(join(work, name), { throwIfNoEntry: false }))) return false;
  const entries = Object.values(object(content.packages)).map(object);
  return [...infos, ...entries].every((one) => [...Object.values(wantedBy(one)), ...valuesIn(object(one.overrides))].every(isPlain))
    && entries.every(({ link, resolved, version }) => isPlain(version ?? "") && (link || resolved === undefined || String(resolved).startsWith(REGISTRY)));
}

function fingerprint(work: string, lock: string): string {
  const wanted = object(readJson(join(work, "package.json")));
  const fields = [...DEPENDENCIES, "peerDependencies", "overrides", "workspaces"].map((name) => wanted[name] ?? null);
  return createHash("sha256").update(readFileSync(join(work, lock))).update(JSON.stringify(fields)).digest("hex");
}

/** 这份副本需要什么。work 是要看的那个文件夹。 */
export function needsOf(jobDir: string, work = join(jobDir, "work")): Needs {
  const has = (name: string) => existsSync(join(work, name));
  const wanted = readJson(join(work, "package.json"));
  const scripts = object(wanted?.scripts);
  const other = OTHER_KINDS.find(([name]) => has(name));
  // 有 package.json 但只是个空架子的，也可能是 Python 项目。
  const python = Object.keys(scripts).length || DEPENDENCIES.some((name) => Object.keys(object(wanted?.[name])).length) ? undefined : lookAtPython(work);
  if (python && (python.listed || !other)) return pythonNeeds(jobDir, work, python);
  const needs: Needs = {
    deps: "none", lock: null, fresh: [], count: 0, hosts: [], plain: false, skipped: [],
    script: (["dev", "start"] as const).find((name) => typeof scripts[name] === "string" && scripts[name].trim()) ?? null,
  };
  const unsupported = (why: string): Needs => ({ ...needs, deps: "unsupported", why });
  if (!wanted) return other ? unsupported(other[1]) : needs;
  if (!wanted.workspaces && !DEPENDENCIES.some((name) => Object.keys(object(wanted[name])).length)) return needs;
  const lock = lockIn(work);
  const tool = !lock && OTHER_LOCKS.find(([name]) => has(name));
  if (tool) return unsupported(tool[1]);
  const direct = Object.assign({}, ...DEPENDENCIES.map((name) => object(wanted[name])));
  if (Object.values(direct).some(usesGit)) return unsupported("git");

  const mark = readJson(markOf(jobDir));
  const content = object(lock && readJson(join(work, lock)));
  const locked = (name: string) => (content.packages ? content.packages[`node_modules/${name}`] : object(content.dependencies)[name]);
  needs.fresh = Object.keys(direct).filter((name) => !locked(name));
  needs.plain = isAllPlain(work, lock, content);
  if (!lock || needs.fresh.length || isStale(work, content)) {
    return { ...needs, deps: mark ? "changed" : "todo", lock: lock ? "update" : "new", hosts: hostsOf([REGISTRY, ...Object.values(direct)]) };
  }
  // 锁文件里列着所有系统要的包，只数这台电脑会装的。
  const nested = (list: unknown): [string, any][] => Object.entries(object(list)).flatMap(([name, one]) => [[name, object(one)], ...nested(object(one).dependencies)]);
  const packages = (content.packages ? Object.entries(object(content.packages)) : nested(content.dependencies)) // 旧格式是一层套一层的
    .filter(([path, { link, os, cpu }]) => path && !link && fits(os, process.platform) && fits(cpu, process.arch));
  const sources = packages.map(([, { resolved }]) => String(resolved ?? ""));
  if (sources.some((source) => source.startsWith("git"))) return unsupported("git");
  needs.count = packages.length;
  needs.hosts = hostsOf(sources);
  // fsevents 自带编译好的文件，不跑脚本也一样用。
  needs.skipped = packages.filter(([, { hasInstallScript }]) => hasInstallScript)
    .map(([path]) => path.replace(/^.*node_modules\//, "")).filter((name) => name !== "fsevents");
  if (!mark) needs.deps = "todo";
  else needs.deps = mark.wanted === fingerprint(work, lock) && has("node_modules") ? "done" : "changed";
  return needs;
}

/** 装的时候用的是哪个 Python、要的是哪些东西。没有锁文件，所以没写死版本的，每次装的可能不一样新。 */
const pythonPrint = (lines: string[], { minor }: Python) => createHash("sha256").update(JSON.stringify([minor, lines])).digest("hex");
const isFolder = (path: string) => Boolean(lstatSync(path, { throwIfNoEntry: false })?.isDirectory());

function pythonNeeds(jobDir: string, work: string, { lines, why, start }: NonNullable<ReturnType<typeof lookAtPython>>): Needs {
  const needs: Needs = {
    deps: "none", lock: null, fresh: [], count: lines.length, hosts: lines.length ? ["pypi.org"] : [], plain: !why, skipped: [], python: true, script: start,
  };
  if (why) return { ...needs, deps: "unsupported", why };
  if (!lines.length) return needs;
  const mark = readJson(markOf(jobDir));
  const python = findPython();
  const done = python && mark?.wanted === pythonPrint(lines, python) && isFolder(join(work, VENV));
  return { ...needs, deps: done ? "done" : mark ? "changed" : "todo" };
}

/** 现在要的东西的记号，和装好时记下的一样，就不用重装。不知道就是 undefined。 */
function printOf(work: string): string | undefined {
  const lock = lockIn(work);
  if (readJson(join(work, "package.json")) && lock) return fingerprint(work, lock);
  const [wants, python] = [lookAtPython(work), findPython()];
  return wants?.lines.length && python ? pythonPrint(wants.lines, python) : undefined;
}

/** 副本里装着依赖的文件夹：所有的 node_modules，和最外层的 .venv。不往它们里面找，也不跟着链接走。 */
export function depsIn(dir: string): string[] {
  const found: string[] = isFolder(join(dir, VENV)) ? [VENV] : [];
  const look = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = join(path, entry.name);
      if (entry.name === "node_modules") found.push(relative(dir, full));
      else if (entry.name !== VENV) look(full);
    }
  };
  if (existsSync(dir)) look(dir);
  return found;
}

/** 清掉装好的。keep 是要留下的那一个。 */
async function clear(jobDir: string, keep = ""): Promise<void> {
  await rm(markOf(jobDir), { force: true });
  const work = join(jobDir, "work");
  for (const path of depsIn(work)) if (path !== keep) await rm(join(work, path), { recursive: true, force: true, maxRetries: 5 });
}

/** npm 和 pip 说的话换成错误代码，文案在 strings.zh.js 里。 */
function reasonOf(log: string): string {
  if (/DO NOT MATCH THE HASHES/.test(log)) return "deps_damaged";
  if (/ResolutionImpossible/.test(log)) return "deps_conflict";
  if (/NewConnectionError|Failed to (establish|resolve)|nodename nor servname|Read timed out|ConnectionResetError|RemoteDisconnected|ProxyError/.test(log)) return "deps_network";
  if (/No matching distribution|Could not find a version/.test(log)) return "deps_gone";
  if (/EUSAGE|are in sync/.test(log)) return "deps_mismatch";
  if (/ERESOLVE/.test(log)) return "deps_conflict";
  if (/git error|ls-remote/.test(log)) return "deps_git";
  if (/EINTEGRITY/.test(log)) return "deps_damaged";
  if (/\bE40[13]\b|ENEEDAUTH/.test(log)) return "deps_private";
  if (/\bE404\b|ETARGET|ENOVERSIONS/.test(log)) return "deps_gone";
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_SOCKET_TIMEOUT|network/.test(log)) return "deps_network";
  if (/ENOSPC/.test(log)) return "deps_disk_full";
  if (/EPERM|EACCES|Operation not permitted/i.test(log)) return "deps_blocked";
  return "deps_failed";
}

/** 等它装完，没成功就报错。太久了就停掉。 */
async function finish(begin: (signal: AbortSignal) => Run, signal: AbortSignal): Promise<void> {
  const tooLong = AbortSignal.timeout(TIME_LIMIT_MS);
  const run = begin(AbortSignal.any([signal, tooLong]));
  const code = await run.exited;
  signal.throwIfAborted();
  if (tooLong.aborted) throw new ProviderError("deps_too_long");
  if (code !== 0) throw new ProviderError(reasonOf(run.log()), run.log());
}

/** 在隔离里运行一次 npm。temp 只能用一次。 */
const npm = (args: string[], copy: string, temp: string, signal: AbortSignal) => finish((stop) => runNpm({
  // 不跑依赖自带的安装脚本，也不许用 git 下载。写在命令里的，项目自己的 .npmrc 改不掉。
  // 网络出错会再试两次，但不像平时那样隔很久才试，断网时几秒就知道。
  args: [...args, "--ignore-scripts", "--include=dev", "--git=/usr/bin/false", `--registry=${REGISTRY}`, "--loglevel=error",
    "--fetch-timeout=60000", "--fetch-retry-mintimeout=1000", "--fetch-retry-maxtimeout=5000"],
  copy, temp, cache: npmCacheDir, signal: stop,
}), signal);

/**
 * 在副本里装 Python 的依赖。-I 是不看当前文件夹：不然副本里要是有个叫 venv.py 的，就会被它运行起来，而这时是能上网的。
 * 只装打包好的（wheel），不要源代码：装源代码等于运行它自带的安装脚本。只有源代码的包因此装不了。
 * 装好之后不再用 .venv 里的 python：有的包放了 .pth 文件，那个 python 一启动就会运行里面的代码。
 */
const PIP = `set -e
venv="$PWD/.venv"
cd "$TMPDIR"
python -I -m venv "$venv"
"$venv/bin/python" -I -m pip install --only-binary :all: --progress-bar off --retries 2 --timeout 30 "$@"
python -I "$FIX" "$venv"
`;
async function installPython(jobDir: string, lines: string[], signal: AbortSignal): Promise<void> {
  const python = findPython();
  if (!python) throw new ProviderError("python_missing");
  const work = join(jobDir, "work");
  let good = false;
  const temp = await makeTemp();
  try {
    await clearVenv(jobDir);
    await mkdir(pipCacheDir, { recursive: true });
    // 照看过的那几条装，不直接用副本里的文件：里面的设置能让 pip 换个地方下载。
    const list = join(temp, "requirements.txt");
    await writeFile(list, `${lines.join("\n")}\n`);
    const { protocol, hostname } = new URL(PYPI);
    await finish((stop) => runPython({
      script: PIP, python, copy: work, temp, cache: pipCacheDir, signal: stop,
      args: ["--index-url", PYPI, ...(protocol === "http:" ? ["--trusted-host", hostname] : []), "-r", list],
      env: { ...pipEnv(python, MIN_AGE_DAYS), PIP_CACHE_DIR: pipCacheDir, PIP_CONFIG_FILE: "/dev/null" },
    }), signal);
    await writeFile(markOf(jobDir), JSON.stringify({ wanted: pythonPrint(lines, python) }));
    good = true;
  } finally {
    await removeTemp(temp).catch(console.error);
    if (!good) await clearVenv(jobDir).catch(console.error);
  }
}
async function clearVenv(jobDir: string): Promise<void> {
  await rm(markOf(jobDir), { force: true });
  await rm(join(jobDir, "work", VENV), { recursive: true, force: true, maxRetries: 5 });
}

/**
 * 补一份锁文件，返回它的内容。只查有哪些版本，不下载程序；原来锁着的版本不动。
 * 在临时文件夹里另摆一份来做，所以装依赖的隔离不用为它放开什么，做到一半停下也不会弄坏副本。
 */
async function makeLock(work: string, name: string, signal: AbortSignal): Promise<Buffer> {
  const temp = await makeTemp();
  const copy = join(temp, "copy");
  try {
    await promisify(execFile)("/bin/cp", ["-cR", work, copy]);
    // 坏掉的锁文件会让 npm 停下，不要它。
    for (const one of LOCKS) if (one !== name || !readJson(join(copy, one))) await rm(join(copy, one), { force: true });
    const before = new Date(Date.now() - MIN_AGE_DAYS * 86_400_000).toISOString();
    await npm(["install", "--package-lock-only", "--package-lock", `--before=${before}`], copy, temp, signal);
    const content = read(join(copy, name));
    if (!content) throw new ProviderError("deps_failed");
    return content;
  } finally {
    await removeTemp(temp).catch(console.error);
  }
}

/** 换掉副本里的一个文件。先删再写：AI 可能在那里放了链接，直接写会写到副本外面去。 */
async function put(path: string, content: Buffer | undefined): Promise<void> {
  await rm(path, { recursive: true, force: true });
  if (content) await writeFile(path, content, { flag: "wx" });
}

/**
 * 照锁文件装，一个不多一个不少；锁文件对不上时先补。返回补过的锁文件的名字，没补就是 undefined。
 * 中断或没装成时，不留半截的，锁文件也放回原样。
 */
export async function installDeps(jobDir: string, signal: AbortSignal): Promise<string | undefined> {
  const work = join(jobDir, "work");
  if (needsOf(jobDir).python) return void await installPython(jobDir, lookAtPython(work)!.lines, signal);
  const name = lockIn(work) ?? "package-lock.json";
  const lock = join(work, name);
  const old = read(lock);
  let made = false;
  let good = false;
  const update = async () => {
    const content = await makeLock(work, name, signal);
    made = true;
    await put(lock, content);
  };
  const install = async () => {
    const temp = await makeTemp();
    try {
      await npm(["ci"], work, temp, signal);
    } finally {
      await removeTemp(temp).catch(console.error);
    }
  };
  try {
    const { lock: missing } = needsOf(jobDir);
    await clear(jobDir, VENV); // AI 自己另外建的，不是 npm 装的
    // 项目里的 .npmrc 不会复制过来，所以这份只能是 AI 写的，也不算进它的改动。它能让 npm 换个地方下载、换条路走，不要它。
    await rm(join(work, ".npmrc"), { recursive: true, force: true });
    await mkdir(npmCacheDir, { recursive: true });
    if (missing) await update();
    await install().catch(async (failure) => {
      // 有些对不上的地方，只有 npm 自己看得出来。
      if (made || failure.code !== "deps_mismatch") throw failure;
      await update();
      await install();
    });
    await writeFile(markOf(jobDir), JSON.stringify({ wanted: fingerprint(work, name) }));
    good = true;
    return made ? name : undefined;
  } finally {
    if (!good) {
      await clear(jobDir, VENV).catch(console.error);
      if (made) await put(lock, old).catch(console.error);
    }
  }
}

/**
 * AI 自己用 npm 或者 pip 装了依赖（能上网时，和 Claude 用自带的工具时）：装的和写的对得上，就记成装好了，之后测试、预览、打开项目都照这一份用。
 * 对不上的（只装了几个、没有锁文件、用别的工具装的）不记，用户要看成果时，照平时那样先问他要不要装。
 * since 是它这次什么时候开始做的。
 */
export function noteInstalled(jobDir: string, since: number): void {
  try {
    noteIfWhole(jobDir, since);
  } catch (error) {
    console.error(error); // 没看成就当作没装，不影响它做完的事
  }
}
function noteIfWhole(jobDir: string, since: number): void {
  const work = join(jobDir, "work");
  if (needsOf(jobDir).python) return notePython(jobDir, since);
  const record = join(work, "node_modules", ".package-lock.json");
  if (!existsSync(record) || statSync(record).mtimeMs < since) return; // 这次没有装过，原来怎么算还怎么算
  const { deps, lock } = needsOf(jobDir);
  if ((deps !== "todo" && deps !== "changed") || lock) return;
  const name = lockIn(work)!;
  /** npm 装完后，在 node_modules 里记着实际装了哪些。 */
  const got = object(readJson(record)?.packages);
  const wanted = Object.entries(object(readJson(join(work, name))?.packages)).filter(([path, { link, optional, os, cpu }]) =>
    path.startsWith("node_modules/") && !link && !optional && fits(os, process.platform) && fits(cpu, process.arch));
  if (!wanted.every(([path, { version }]) => got[path]?.version === version && existsSync(join(work, path)))) return;
  writeFileSync(markOf(jobDir), JSON.stringify({ wanted: fingerprint(work, name) }));
}

function notePython(jobDir: string, since: number): void {
  const work = join(jobDir, "work");
  const [venv, python, wants] = [join(work, VENV), findPython(), lookAtPython(work)];
  const packages = python && join(venv, "lib", `python3.${python.minor}`, "site-packages");
  if (!wants?.lines.length || !isFolder(venv) || !packages || !isFolder(packages) || statSync(packages).mtimeMs < since) return;
  // 换了别的 Python 建的，预览里用不了。
  if (realpathSync(join(venv, "bin", "python3")) !== python.file) return;
  const got = installedIn(venv);
  // 只在别的系统上才要的那几条，这里分不清，缺了就当作没装全，到时候再问用户。
  const has = (line: string) => {
    const version = got.get(nameOf(line));
    const [, exact] = line.match(/==\s*([\w.+!-]+)\s*(;|--hash|$)/) ?? [];
    return version !== undefined && (!exact || exact === version);
  };
  if (wants.lines.every(has)) writeFileSync(markOf(jobDir), JSON.stringify({ wanted: pythonPrint(wants.lines, python) }));
}

/** 副本换成新的一份时，把装好的依赖搬过去，不用重装。要的东西变了的话，needsOf 会看出来。 */
export async function moveDeps(from: string, to: string): Promise<void> {
  if (!existsSync(markOf(from))) return;
  for (const path of depsIn(join(from, "work"))) {
    if (existsSync(dirname(join(to, "work", path)))) await rename(join(from, "work", path), join(to, "work", path));
  }
  await copyFile(markOf(from), markOf(to));
}

/** 把装好的依赖抄一份给另一份副本用，不用重装。硬盘上是同一份内容，不多占地方。记号最后才放，抄到一半断了不会当成装好了。 */
export async function shareDeps(from: string, to: string): Promise<void> {
  await clear(to);
  for (const path of depsIn(join(from, "work"))) {
    if (!existsSync(dirname(join(to, "work", path)))) continue;
    await promisify(execFile)("/bin/cp", ["-cR", join(from, "work", path), join(to, "work", path)]);
  }
  await copyFile(markOf(from), markOf(to));
}

/** 两份要的东西一模一样，就把装好的抄过去，不用再装。 */
export async function lendDeps(from: string, to: string): Promise<void> {
  const print = printOf(join(to, "work"));
  if (!print || needsOf(to).deps === "done" || needsOf(from).deps !== "done") return;
  if (readJson(markOf(from)).wanted === print) await shareDeps(from, to);
}

/** 没有副本了，就把下载过的包也清掉。 */
export const clearCache = () => Promise.all([npmCacheDir, pipCacheDir].map((dir) => rm(dir, { recursive: true, force: true }))).then(() => {}, console.error);
