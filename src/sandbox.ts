// 在隔离里运行别人写的、AI 写的程序（装依赖、开预览、让 GPT 和 Gemini 动手），用 macOS 自带的 sandbox-exec。
// 规则是“默认什么都不许”，只放开下面列出来的。隔离开不起来就不运行。
// 改动这里之后要跑 node tests/run.mjs isolation codex-limits gemini-limits：它们会真的从里面往外闯，逐项看拦不拦得住。
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { delimiter, dirname, join, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { dataDir, jobsDir } from "./paths.ts";
import { ProviderError } from "./providers/types.ts";

const SANDBOX = "/usr/bin/sandbox-exec";
const MAX_LOG = 20_000;

/**
 * 只有这些能碰：系统自带的程序、node 和 npm、这份副本（COPY）、这一次专用的临时文件夹（TEMP）。
 * 几个容易想漏的地方，都实际试过：
 * - process-info 不单独禁掉的话，能读到别的程序的环境变量，里面可能有密钥。
 * - /System/Volumes/Data 是整块硬盘的另一个入口，能绕到个人文件夹。
 * - 不放开任何系统服务（mach-lookup），所以剪贴板、钥匙串、打开别的 app、看别处的文件变化都不行。
 * - 不放开网络。沙盒分不清“只在本机监听”和“局域网也能连”，所以预览只能用 TEMP 里的管道，
 *   由渐识渐行自己在 127.0.0.1 上转接（见 preview.ts）。这样它也连不上电脑上的其他程序，包括渐识渐行自己。
 */
const RULES = `(version 1)
(deny default)
(deny process-info*)
(allow process-exec process-fork)
(allow signal process-info* (target same-sandbox))
(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "machdep.cpu.") (sysctl-name-prefix "kern.os")
  (sysctl-name "kern.version" "kern.hostname" "kern.argmax" "kern.maxfilesperproc" "kern.maxproc" "kern.boottime"
    "kern.usrstack64" "kern.ngroups" "kern.secure_kernel" "vm.loadavg" "sysctl.proc_translated"))
(allow file-read* (literal "/") (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/sbin")
  (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/opt") (subpath "/opt/homebrew/lib")
  (literal "/private/etc/hosts") (literal "/private/etc/ssl/openssl.cnf") (literal "/private/etc/localtime")
  (subpath "/private/var/db/timezone") (literal "/private/var/select/sh")
  (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom"))
(deny file-read* (subpath "/System/Volumes") (subpath "/usr/local"))
(allow file-read* (subpath "/usr/local/Cellar") (subpath "/usr/local/opt") (subpath "/usr/local/lib")
  (literal (param "NODE")) (subpath (param "NPM")) (literal (param "STOP")))
(allow file-read-metadata (literal "/etc") (literal "/tmp") (literal "/var") (literal "/private/etc")
  (path-ancestors (param "COPY")) (path-ancestors (param "TEMP")) (path-ancestors (param "NODE")) (path-ancestors (param "NPM")))
(allow file-write* (literal "/dev/null"))
(allow file-read* file-write* (subpath (param "TEMP")))
(allow network* (subpath (param "TEMP")))
(allow file-read* (subpath (param "COPY")))
`;

/**
 * 放在最后，后面的算数：里面的东西能写，这几个文件夹本身不能动。
 * 不然能把整个文件夹挪走，在原地放一个指向别处的链接，渐识渐行下次就会顺着它去读写副本外面的文件（实际试过，真的能换）。
 * 只禁挪走、删掉和重建。全禁的话，有的程序会以为这里不能写：Codex 就因此接不上之前的对话。
 */
const FIXED = `
(deny file-write-unlink file-write-create (literal (param "COPY")) (literal (param "TEMP")))
`;

/** 装依赖：副本里只许写 node_modules。只能连外面的网站，连不上这台电脑上的其他程序。 */
const INSTALL_RULES = `
(allow file-write* (regex (string-append "^" (param "COPY_RE") "/(.*/)?node_modules(/|$)")))
(allow file-read* file-write* (subpath (param "CACHE")))
(allow file-read-metadata (path-ancestors (param "CACHE")))
(allow network-outbound (literal "/private/var/run/mDNSResponder") (remote ip "*:443"))
(deny network-outbound (remote ip "localhost:*"))
`;

/** 预览：副本里随便写（看完就删的那一份），没有网络。 */
const PREVIEW_RULES = `
(allow file-write* (subpath (param "COPY")))
`;

/**
 * 动手：副本里除了最外层的 .git 都能写，没有网络。
 * 不许写 .git，是因为用户在“终端”里打开副本时，git 会照里面的设置去运行程序。
 * /dev/fd 那几条是程序自己手里已经打开的东西，写命令时常用，不通到别处。
 */
const WORK_RULES = `
(allow file-write* (subpath (param "COPY")))
(deny file-write* (subpath (param "GIT")))
(allow file-read* (subpath (param "BIN")) (subpath "/Library/Developer/CommandLineTools"))
(allow file-read-metadata (path-ancestors "/Library/Developer/CommandLineTools"))
(allow file-read* file-write* (subpath "/dev/fd") (literal "/dev/stdin") (literal "/dev/stdout") (literal "/dev/stderr"))
`;

/**
 * Codex：整个关在里面，它运行的命令也一样。除了动手要的，还能写自己的文件夹（HOME），但不能换掉渐识渐行写的设置。
 * 网络只放开一个端口，那里是渐识渐行自己的转接（见 providers/codex.ts），再由它去连 OpenAI。
 * 用 Codex 自带的沙盒不行：2026-12-25 试过，它里面的命令能读到别的程序的环境变量。系统也不许两层沙盒套着用。
 * cfprefs 那几条是 Codex 启动时非要看一眼公司有没有统一管理它，只放开它自己的那一份设置。
 */
const CODEX_RULES = `
(allow file-read* (subpath (param "CLI")))
(allow file-read-metadata (path-ancestors (param "CLI")))
(allow file-read* file-write* (subpath (param "HOME")))
(deny file-write-unlink file-write-create (literal (param "HOME")))
(deny file-write* (literal (param "CONFIG")))
(allow mach-lookup (global-name "com.apple.cfprefsd.daemon") (global-name "com.apple.cfprefsd.agent"))
(allow ipc-posix-shm-read* (ipc-posix-name-prefix "apple.cfprefs."))
(allow user-preference-read (preference-domain "com.openai.codex"))
`;

interface Tools {
  node: string;
  /** npm 所在的文件夹。 */
  npm: string;
}

/** 找 node 和 npm。装成 app 后，后台自己不是 node，要到平时装程序的地方找。 */
export function findTools(): Tools | undefined {
  const dirs = [
    ...(process.versions.electron ? [] : [dirname(process.execPath)]),
    ...(process.env.PATH ?? "").split(delimiter), "/opt/homebrew/bin", "/usr/local/bin",
  ].filter(Boolean);
  const find = (name: string) => dirs.map((dir) => join(dir, name)).find((path) => existsSync(path));
  const [node, npm] = [find("node"), find("npm")];
  if (!node || !npm) return undefined;
  const cli = realpathSync(npm);
  if (!cli.endsWith("/bin/npm-cli.js")) return undefined;
  return { node: realpathSync(node), npm: dirname(dirname(cli)) };
}

/** 这份数据的渐识渐行启动的程序，环境变量里都带着这个记号。 */
const TAG = createHash("sha256").update(dataDir).digest("hex").slice(0, 12);

const output = (file: string, args: string[]) => {
  // lsof 有一点看不到的东西就会用退出码报错，已经列出来的照样能用。
  const { stdout } = spawnSync(file, args, { encoding: "utf8", maxBuffer: 50_000_000, timeout: 5000 });
  return stdout ?? "";
};

/**
 * 停掉留在后台的程序，包括故意脱离出去的。用两种办法找：带着记号的，和正待在 inside 说的文件夹里的。
 * 两种都要：有的程序会改自己的名字，把记号盖掉，系统自带的程序也不让看记号；有的会换个文件夹。
 * inside 的 stray 是说它没有上级、也不在“终端”里，用户自己在“终端”里开的不会是这样。
 */
function sweep(tag: string, inside: (folder: string, stray: boolean) => boolean): void {
  for (let i = 0; i < 5; i++) {
    const all = output("/bin/ps", ["-Aww", "-E", "-o", "pid=,ppid=,tty=,command="]).split("\n");
    const pids = all.filter((line) => line.includes(`JIANSHI_RUN=${tag}`)).map((line) => Number.parseInt(line, 10));
    const strays = new Set(all.filter((line) => /^\s*\d+\s+1\s+\?\?\s/.test(line)).map((line) => Number.parseInt(line, 10)));
    // 每个程序一段：p 开头是编号，n 开头是它所在的文件夹。
    for (const part of output("/usr/sbin/lsof", ["-w", "-a", "-u", String(process.getuid!()), "-d", "cwd", "-Fpn"]).split(/^p/m)) {
      const folder = part.match(/^n(.*)$/m)?.[1];
      const pid = Number.parseInt(part, 10);
      if (folder && inside(folder, strays.has(pid))) pids.push(pid);
    }
    if (!pids.length) return;
    for (const pid of pids) kill(pid);
  }
}

function kill(pid: number): void {
  try {
    process.kill(pid, "SIGKILL");
  } catch { /* 已经停了 */ }
}

/** 渐识渐行意外断掉时，标准输入会跟着断开，这一整组程序就自己停下，不留在后台。 */
const KEEPER = `exec 3<&0
"$@" </dev/null 3<&- &
child=$!
{ cat <&3 >/dev/null; kill -KILL 0; } &
wait $child`;

export interface Run {
  /** 程序自己结束时的退出码；被停掉时是 null。 */
  exited: Promise<number | null>;
  /** 最近的输出。 */
  log: () => string;
}

/** 专用的临时文件夹。放在 /tmp 里是因为管道的路径不能超过 104 个字；名字里带记号，下次启动时才认得出是自己留下的。 */
const TEMP_ROOT = "/private/tmp";
const TEMP_NAME = `jianshi-${TAG}-`;
export const makeTemp = () => mkdtemp(join(TEMP_ROOT, TEMP_NAME));

/**
 * 预览里的 node：去掉“看着文件变化就重开”这几个参数，其余照旧。
 * 看变化要用的系统服务没有放开（见上面），node --watch 会因此起不来；预览的这一份又不会变，用不着看。
 */
const nodeWithoutWatch = (real: string) => `#!/bin/sh
next=option
for arg do
  shift
  case $next in
    drop) next=option; continue ;;
    value) next=option ;;
    option) case $arg in
      --watch|--watch-path=*|--watch-preserve-output) continue ;;
      --watch-path) next=drop; continue ;;
      -r|--require|--import|--env-file|--loader|--experimental-loader|-C|--conditions) next=value ;;
      -*) ;;
      *) next=script ;;
    esac ;;
  esac
  set -- "$@" "$arg"
done
exec ${real} "$@"
`;

interface Request {
  /** npm 的参数。 */
  args: string[];
  copy: string;
  temp: string;
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /** 装依赖时，npm 存下载内容的地方。不给就是预览，没有网络。 */
  cache?: string;
}

interface Launch {
  rules: string;
  params: Record<string, string>;
  command: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  onData: (chunk: Buffer) => void;
  /** 停掉故意脱离出去的程序。 */
  sweepRest: () => void;
}

function checkSandbox(): void {
  if (process.platform !== "darwin" || !existsSync(SANDBOX)) throw new ProviderError("sandbox_missing");
}

const boxArgs = (params: Record<string, string>, rules: string, command: string[]) =>
  [...Object.entries(params).flatMap(([name, value]) => ["-D", `${name}=${value}`]), "-p", rules, ...command];

/** 在隔离里运行一个程序，返回它的退出码。它结束了，或者 signal 中断了，它启动的所有程序一起停掉。 */
function launch({ rules, params, command, cwd, env, signal, onData, sweepRest }: Launch): Promise<number | null> {
  const child = spawn("/bin/sh", ["-c", KEEPER, "jianshi", SANDBOX, ...boxArgs(params, rules, command)], {
    cwd, env,
    detached: true, // 自成一组，停的时候整组一起停
    stdio: ["pipe", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr]) stream.on("data", onData);
  child.stdin.on("error", () => {});
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (child.pid) kill(-child.pid);
    sweepRest();
  };
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  return new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(-1));
    // 主程序结束了，它启动的别的程序也不留。输出收完再算结束。
    child.on("exit", stop);
    child.on("close", (code) => resolve(code));
  }).finally(() => signal.removeEventListener("abort", stop));
}

/** 在隔离里运行 npm。signal 中断时，它和它启动的所有程序一起停掉。 */
export function runNpm({ args, copy, temp, signal, env, cache }: Request): Run {
  const tools = findTools();
  if (!tools) throw new ProviderError("node_missing");
  checkSandbox();

  const [home, tmp, bin] = ["home", "tmp", "bin"].map((name) => join(temp, name));
  for (const dir of [home, tmp, bin]) mkdirSync(dir);
  if (cache) {
    symlinkSync(tools.node, join(bin, "node"));
  } else {
    symlinkSync(tools.node, join(bin, "real-node"));
    writeFileSync(join(bin, "node"), nodeWithoutWatch(join(bin, "real-node")), { mode: 0o755 });
  }
  linkNpm(tools, bin);

  const id = `${TAG}-${randomUUID()}`;
  const decoder = new TextDecoder();
  let log = "";
  const exited = launch({
    rules: RULES + (cache ? INSTALL_RULES + proxyRules() : PREVIEW_RULES) + FIXED,
    params: {
      COPY: copy, TEMP: temp, NODE: tools.node, NPM: tools.npm,
      // 往上找 package.json 找到这里就停，原因见 workspace.ts 开头。
      STOP: join(dirname(copy), "package.json"),
      ...(cache && { CACHE: cache, COPY_RE: copy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") }),
    },
    command: [tools.node, join(tools.npm, "bin", "npm-cli.js"), ...args],
    cwd: copy,
    // 从零写起，不带上用户的环境变量，里面可能有密钥。
    env: {
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, TMPDIR: tmp, LANG: "zh_CN.UTF-8", NO_COLOR: "1", JIANSHI_RUN: id,
      npm_config_cache: cache ?? join(temp, "npm"), npm_config_userconfig: join(home, ".npmrc"), npm_config_globalconfig: join(home, "npmrc"),
      npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", npm_config_logs_max: "0",
      ...(cache && proxies()),
      ...env,
    },
    signal,
    onData: (chunk) => { log = (log + decoder.decode(chunk, { stream: true })).slice(-MAX_LOG); },
    // 装依赖时待在 work 里，用户自己的“终端”也可能开在那里，所以只看临时文件夹。
    sweepRest: () => sweep(id, (folder) => folder.startsWith(temp) || (!cache && folder.startsWith(copy))),
  });
  return { exited, log: () => stripVTControlCharacters(log) };
}

// ---------- 动手 ----------

interface Desk {
  copy: string;
  /** 临时文件夹，和放 node、npm 的文件夹。 */
  temp: string;
  bin: string;
}

function linkNpm(tools: Tools, bin: string): void {
  for (const name of ["npm", "npx"]) symlinkSync(join(tools.npm, "bin", `${name}-cli.js`), join(bin, name));
}

/** 动手时都一样的规则和环境变量。 */
function prepareDesk({ copy, temp, bin }: Desk) {
  checkSandbox();
  const tools = findTools();
  if (tools) {
    symlinkSync(tools.node, join(bin, "node"));
    linkNpm(tools, bin);
  }
  const id = `${TAG}-${randomUUID()}`;
  return {
    params: {
      COPY: copy, TEMP: temp, NODE: tools?.node ?? "/usr/bin/true", NPM: tools?.npm ?? "/usr/bin/true", STOP: join(dirname(copy), "package.json"),
      BIN: bin, GIT: join(copy, ".git"),
    },
    // 从零写起，不带上用户的环境变量，里面可能有密钥。
    env: (extra: string[] = []): NodeJS.ProcessEnv => ({
      PATH: [bin, ...extra, "/Library/Developer/CommandLineTools/usr/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
      HOME: temp, TMPDIR: temp, LANG: "zh_CN.UTF-8", JIANSHI_RUN: id,
      // zsh 遇到 <<EOF 这种写法要建临时文件，它不看 TMPDIR，默认放 /tmp。真的 GPT 常这么写。
      TMPPREFIX: join(temp, "zsh"),
      GIT_CEILING_DIRECTORIES: dirname(copy), // 只在副本里找 git 仓库，再往上不许读，会报错
      npm_config_offline: "true", npm_config_update_notifier: "false", // 没有网络，不用等它一次次重连
    }),
    clean: () => sweep(id, (folder, stray) => folder.startsWith(temp) || (stray && folder.startsWith(copy))),
  };
}

interface Boxed extends Desk {
  /** Codex 的程序。 */
  file: string;
  args: string[];
  /** Codex 自己的文件夹。 */
  home: string;
  /** 只连得上这个端口。 */
  port: number;
}

/** 把 Codex 关在隔离里要用的命令和环境变量。用完调用 clean，停掉它留在后台的程序。 */
export function boxCodex({ file, args, home, port, ...desk }: Boxed) {
  const { params, env, clean } = prepareDesk(desk);
  const cli = dirname(dirname(realpathSync(file)));
  return {
    file: SANDBOX,
    args: boxArgs(
      { ...params, CLI: cli, HOME: home, CONFIG: join(home, "config.toml") },
      `${RULES}${WORK_RULES}${CODEX_RULES}(allow network-outbound (remote ip "localhost:${port}"))${FIXED}`, [file, ...args],
    ),
    env: { ...env([join(cli, "codex-path")]), HOME: home, CODEX_HOME: home },
    clean,
  };
}

interface Done {
  /** 退出码；被停掉时是 null。 */
  code: number | null;
  output: Buffer;
  /** 输出太多，前面的没留下。 */
  cut: boolean;
}

const MAX_OUTPUT = 5_000_000;
/** 命令结束了，脱离出去的程序还占着输出不放时，等这么久就去把它们找出来停掉。 */
const LINGER_MS = 300;

/** 在副本里一条一条地跑命令，每条都单独关着。全部做完后调用 clean，停掉留在后台的程序。 */
export function openShell(desk: Desk) {
  const { params, env, clean } = prepareDesk(desk);
  const run = async (command: string[], signal: AbortSignal): Promise<Done> => {
    const chunks: Buffer[] = [];
    let size = 0;
    let cut = false;
    let linger: NodeJS.Timeout | undefined;
    const code = await launch({
      rules: RULES + WORK_RULES + FIXED, params, command, cwd: desk.copy, env: { ...env(), NO_COLOR: "1" }, signal,
      onData: (chunk) => {
        chunks.push(chunk);
        size += chunk.length;
        while (size > MAX_OUTPUT && chunks.length > 1) {
          size -= chunks.shift()!.length;
          cut = true;
        }
      },
      sweepRest: () => { linger = setTimeout(clean, LINGER_MS); },
    });
    clearTimeout(linger);
    return { code, output: Buffer.concat(chunks), cut };
  };
  return { run, clean };
}

export const removeTemp = (temp: string) => rm(temp, { recursive: true, force: true, maxRetries: 5 });

/** 启动时调用：上次意外断掉的话，可能还有没停干净的程序、没删掉的临时文件夹。 */
export function killLeftovers(): void {
  if (process.platform !== "darwin") return;
  const jobs = realpathSync(dataDir) + jobsDir.slice(dataDir.length) + sep;
  sweep(TAG, (folder) => folder.startsWith(jobs) && folder.slice(jobs.length).split(sep)[1] === "show");
  for (const name of readdirSync(TEMP_ROOT)) if (name.startsWith(TEMP_NAME)) removeTemp(join(TEMP_ROOT, name)).catch(console.error);
}

// ---------- 代理 ----------

/** 用户自己设了代理的话，装依赖时照用。地址里带账号密码的不传。 */
function proxies(): NodeJS.ProcessEnv {
  const names = ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"];
  return Object.fromEntries(names.filter((name) => process.env[name] && !process.env[name].includes("@")).map((name) => [name, process.env[name]]));
}

/** 代理如果开在这台电脑上，只放开它那一个端口。 */
function proxyRules(): string {
  const ports = new Set<string>();
  for (const [name, value] of Object.entries(proxies())) {
    if (/^no_proxy$/i.test(name) || !URL.canParse(value!)) continue;
    const { hostname, port } = new URL(value!);
    if (["localhost", "127.0.0.1", "[::1]"].includes(hostname) && port) ports.add(port);
  }
  return [...ports].map((port) => `(allow network-outbound (remote ip "localhost:${port}"))\n`).join("");
}
