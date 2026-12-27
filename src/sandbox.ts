// 在隔离里运行别人写的、AI 写的程序（装依赖、开预览、让三家 AI 动手），用 macOS 自带的 sandbox-exec。
// 规则是“默认什么都不许”，只放开下面列出来的。隔离开不起来就不运行。
// 改动这里之后要跑 node tests/run.mjs isolation codex-limits gemini-limits claude-limits：它们会真的从里面往外闯，逐项看拦不拦得住。
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { basename, delimiter, dirname, join, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { javaPlaces, javaProxy, layJava } from "./java.ts";
import { findKit, noKit } from "./kit.ts";
import { dataDir, jobsDir, projectsDir } from "./paths.ts";
import { ProviderError } from "./providers/types.ts";
import { findPython, pipEnv, type Python } from "./python.ts";

const SANDBOX = "/usr/bin/sandbox-exec";
const MAX_LOG = 20_000;

/**
 * 只有这些能碰：系统自带的程序、node 和 npm、Python 自己的文件夹（只许看）、这份副本（COPY）、这一次专用的临时文件夹（TEMP）。
 * 几个容易想漏的地方，都实际试过：
 * - process-info 不单独禁掉的话，能读到别的程序的环境变量，里面可能有密钥。
 * - iokit-get-properties 也要单独禁掉，“默认不许”管不到它：能读到电脑的序列号、插着什么设备。
 * - /System/Volumes/Data 是整块硬盘的另一个入口，能绕到个人文件夹。
 * - 不放开任何系统服务（mach-lookup），所以剪贴板、钥匙串、打开别的 app、看别处的文件变化都不行。
 * - 不放开网络。沙盒分不清“只在本机监听”和“局域网也能连”，所以预览只能用 TEMP 里的管道，
 *   由渐识渐行自己在 127.0.0.1 上转接（见 preview.ts）。这样它也连不上电脑上的其他程序，包括渐识渐行自己。
 *   要上网的，只多放开渐识渐行的转接那一个端口（见 gateRules），由它去连公网上的网站。
 */
const RULES = `(version 1)
(deny default)
(deny process-info*)
(deny iokit-get-properties)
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
  (literal (param "NODE")) (subpath (param "NPM")) (subpath (param "PYTHON")) (literal (param "STOP")))
(allow file-read-metadata (literal "/etc") (literal "/tmp") (literal "/var") (literal "/private/etc")
  (path-ancestors (param "COPY")) (path-ancestors (param "TEMP")) (path-ancestors (param "NODE")) (path-ancestors (param "NPM")) (path-ancestors (param "PYTHON")))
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

/** 装依赖：副本里只许写放依赖的地方（INTO），node_modules 或者 .venv。只能连外面的网站，连不上这台电脑上的其他程序。 */
const INSTALL_RULES = `
(allow file-write* (regex (string-append "^" (param "COPY_RE") (param "INTO"))))
(allow file-read* file-write* (subpath (param "CACHE")))
(allow file-read-metadata (path-ancestors (param "CACHE")))
(allow network-outbound (literal "/private/var/run/mDNSResponder") (remote ip "*:443"))
(deny network-outbound (remote ip "localhost:*"))
`;

/** 预览：副本里随便写（看完就删的那一份）。能上网时加上 gateRules，不然没有网络。 */
const PREVIEW_RULES = `
(allow file-write* (subpath (param "COPY")))
`;

/** 能上网：只连得上渐识渐行的转接（见 gate.ts）。不放开解析域名，由转接去解析，这样也不能借着查域名把话带出去。后一条是核对网站证书要看的。 */
const gateRules = (port: number) => `
(allow network-outbound (remote tcp "localhost:${port}"))
(allow file-read* (subpath "/private/etc/ssl"))
`;

/**
 * 动手：副本里除了最外层的 .git 都能写，没有网络。
 * 不许写 .git，是因为用户在“终端”里打开副本时，git 会照里面的设置去运行程序。
 * PORTS 是放管道的地方，让里面的 Node 程序能开后台、跑检查（见 openPorts）。那里只有它们自己的管道，连不到别处。
 * /dev/fd 那几条是程序自己手里已经打开的东西，写命令时常用，不通到别处。
 */
const WORK_RULES = `
(allow file-write* (subpath (param "COPY")))
(deny file-write* (subpath (param "GIT")))
(allow file-read* (subpath (param "BIN")) (subpath "/Library/Developer/CommandLineTools"))
(allow file-read-metadata (path-ancestors "/Library/Developer/CommandLineTools"))
(allow file-read* file-write* (subpath "/dev/fd") (literal "/dev/stdin") (literal "/dev/stdout") (literal "/dev/stderr"))
(allow file-read* file-write* (subpath (param "PORTS")))
(allow file-read-metadata (path-ancestors (param "PORTS")))
(allow network* (subpath (param "PORTS")))
(deny file-write-unlink file-write-create (literal (param "PORTS")))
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

/**
 * 能上网时（GPT 和 Gemini 默认就能，见 wide.ts），在动手的规则上多加这些（见 gate.ts 和 kit.ts）：
 * - 连得上渐识渐行的转接（gateRules）。
 * - KEEP 是渐识渐行为这个项目准备的文件夹，当作个人文件夹（HOME）用，下载的缓存都在里面。
 * - 电脑上的工具，只许看。打开了“放开干活”才有。
 * 系统服务（mach-lookup）一个都没有加。
 */
function wideRules(port: number, read: string[]): string {
  const text = JSON.stringify; // 位置里的引号和反斜杠，写法和 JSON 一样
  return `${gateRules(port)}
(allow file-read* file-write* (subpath (param "KEEP")))
(allow file-read-metadata (path-ancestors (param "KEEP")))
(deny file-write-unlink file-write-create (literal (param "KEEP")))
${read.map((path) => `(allow file-read* (subpath ${text(path)}))\n(allow file-read-metadata (path-ancestors ${text(path)}))`).join("\n")}
`;
}

/** 能上网时才有的：转接的端口，和这个项目专用的文件夹。 */
export interface Wide {
  port: number;
  keep: string;
  /** 用户为这个项目打开了“放开干活”，电脑上装好的开发工具也能用。没有就只是能上网。 */
  kit?: boolean;
}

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
 * 第三种办法，“放开干活”时才用：故意抹掉记号、又换到别的文件夹的，看它身上的隔离。隔离脱不掉，
 * 能看这份副本、却不能看副本外面一层和渐识渐行的数据的，只会是关在这份副本里的程序。
 * 这样问系统要用 C 写的程序，这里借 Apple 命令行工具里的 python3。没装的话就只有前两种办法。
 */
const PYTHON = "/Library/Developer/CommandLineTools/usr/bin/python3";
const WHO = `
import ctypes, sys
check = ctypes.CDLL(None).sandbox_check
check.restype = ctypes.c_int
check.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
can = lambda pid, path: check(pid, b"file-read-data", 0x40000001, ctypes.c_char_p(path.encode())) == 0
copy, *others = sys.argv[1:]
print(*[pid for pid in map(int, sys.stdin.read().split()) if can(pid, copy) and not any(can(pid, one) for one in others)])
`;
function boxedIn(copy: string): number[] {
  if (!existsSync(PYTHON)) return [];
  const { stdout } = spawnSync(PYTHON, ["-I", "-c", WHO, copy, dirname(copy), realpathSync(dataDir), "/private/etc/passwd"], {
    input: output("/bin/ps", ["-U", String(process.getuid!()), "-o", "pid="]), encoding: "utf8", timeout: 5000, env: { PATH: "/usr/bin:/bin" },
  });
  return (stdout ?? "").split(/\s+/).filter(Boolean).map(Number);
}

/**
 * 停掉留在后台的程序，包括故意脱离出去的。用两种办法找：带着记号的，和正待在 inside 说的文件夹里的。
 * 两种都要：有的程序会改自己的名字，把记号盖掉，系统自带的程序也不让看记号；有的会换个文件夹。
 * inside 的 stray 是说它没有上级、也不在“终端”里，用户自己在“终端”里开的不会是这样。
 */
function sweep(tag: string, inside: (folder: string, stray: boolean) => boolean, copy = ""): void {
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
    if (copy) pids.push(...boxedIn(copy));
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
const TEMP_ROOT = process.env.JIANSHI_PORTS ? dirname(process.env.JIANSHI_PORTS) : "/private/tmp"; // 渐识渐行自己也在副本里跑时（AI 改完它，跑它的检查），只有那里能写
const TEMP_NAME = `jianshi-${TAG}-`;
export const makeTemp = () => mkdtemp(join(TEMP_ROOT, TEMP_NAME));

/**
 * 隔离里没有网络。在 dir 里放好 preview-guard.cjs 和 preview-guard.py，里面的 Node 和 Python 程序照这几个环境变量启动，
 * “监听 3000 端口”就换成 dir/ports 里一条叫 3000 的管道，互相也连得上。返回这几个环境变量。
 */
export function layGuard(dir: string) {
  const ports = join(dir, "ports");
  mkdirSync(ports);
  const file = join(dir, "guard.cjs");
  layFile("preview-guard.cjs", file);
  const python = join(dir, "python");
  mkdirSync(python);
  layFile("preview-guard.py", join(python, "sitecustomize.py")); // Python 只认这个名字
  return { JIANSHI_PORTS: ports, NODE_OPTIONS: `--require=${file}`, PYTHONPATH: python };
}

/** 把源代码里的一个文件另外放一份：装成 app 后，源代码打包在一个文件里，别的程序读不到。 */
export const layFile = (name: string, to: string): void => writeFileSync(to, readFileSync(join(import.meta.dirname, name)));

/** 正在用的，退出时一起收拾。 */
const inUse = new Set<() => void>();

/** 动手时放管道的文件夹。clean 停掉留在后台的程序，全部做完后调用 close，连文件夹一起收拾。copy 是副本，temp 是另外的临时文件夹。 */
export function openPorts(copy: string, temp?: string, wide = false) {
  const dir = mkdtempSync(join(TEMP_ROOT, TEMP_NAME));
  const id = `${TAG}-${randomUUID()}`;
  const real = realpathSync(copy);
  const clean = () => sweep(id, (folder, stray) => Boolean(temp && folder.startsWith(temp)) || (stray && folder.startsWith(real)), wide ? real : "");
  const close = () => {
    inUse.delete(close);
    clean();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  };
  inUse.add(close);
  return { dir, env: { ...layGuard(dir), JIANSHI_RUN: id }, clean, close };
}

/** 退出 app 时，停掉动手的 AI 之后调用：等不到它们自己收拾了。 */
export const closePorts = () => { for (const close of [...inUse]) close(); };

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
  copy: string;
  temp: string;
  signal: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /** 装依赖时，存下载内容的地方。不给就是预览。 */
  cache?: string;
  /** 预览能上网时，转接的端口（见 gate.ts）。不给就没有网络。 */
  gate?: number;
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

const NOTHING = "/usr/bin/true";
/** 名字里的特殊符号，在规则里都当普通的字。 */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Inside extends Request {
  command: string[];
  tools?: Tools;
  python?: Python;
  /** 装依赖时，副本里哪些地方能写。 */
  into: string;
  /** PATH 里排在系统自带的前面的。 */
  paths: string[];
  home: string;
  tmp: string;
}

/** 装依赖和预览共用：在隔离里运行一条命令。 */
function runInside({ command, copy, temp, signal, env, cache, gate, tools, python, into, paths, home, tmp }: Inside): Run {
  const id = `${TAG}-${randomUUID()}`;
  const decoder = new TextDecoder();
  let log = "";
  const exited = launch({
    rules: RULES + (cache ? INSTALL_RULES + proxyRules() : PREVIEW_RULES + (gate ? gateRules(gate) : "")) + FIXED,
    params: {
      COPY: copy, TEMP: temp, NODE: tools?.node ?? NOTHING, NPM: tools?.npm ?? NOTHING, PYTHON: python?.home ?? NOTHING,
      // 往上找 package.json 找到这里就停，原因见 workspace.ts 开头。
      STOP: join(dirname(copy), "package.json"),
      ...(cache && { CACHE: cache, COPY_RE: literal(copy), INTO: into }),
    },
    command, cwd: copy,
    // 从零写起，不带上用户的环境变量，里面可能有密钥。
    env: {
      PATH: [...paths, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"), HOME: home, TMPDIR: tmp, LANG: "zh_CN.UTF-8", NO_COLOR: "1", JIANSHI_RUN: id,
      ...(cache && proxies()),
      ...(gate && { ...gateEnv(gate), ...(python && pipEnv(python, 7)) }),
      ...env,
    },
    signal,
    onData: (chunk) => { log = (log + decoder.decode(chunk, { stream: true })).slice(-MAX_LOG); },
    // 装依赖时待在 work 里，用户自己的“终端”也可能开在那里，所以只看临时文件夹。
    sweepRest: () => sweep(id, (folder) => folder.startsWith(temp) || (!cache && folder.startsWith(copy))),
  });
  return { exited, log: () => stripVTControlCharacters(log) };
}

function makePlaces(temp: string) {
  const [home, tmp, bin] = ["home", "tmp", "bin"].map((name) => join(temp, name));
  for (const dir of [home, tmp, bin]) mkdirSync(dir);
  return { home, tmp, bin };
}

/** 在隔离里运行 npm，args 是它的参数。signal 中断时，它和它启动的所有程序一起停掉。 */
export function runNpm({ args, ...request }: Request & { args: string[] }): Run {
  const tools = findTools();
  if (!tools) throw new ProviderError("node_missing");
  checkSandbox();
  const { temp, cache } = request;
  const { home, tmp, bin } = makePlaces(temp);
  if (cache) {
    symlinkSync(tools.node, join(bin, "node"));
  } else {
    symlinkSync(tools.node, join(bin, "real-node"));
    writeFileSync(join(bin, "node"), nodeWithoutWatch(join(bin, "real-node")), { mode: 0o755 });
  }
  linkNpm(tools, bin);
  return runInside({
    ...request, tools, home, tmp, paths: [bin], into: "/(.*/)?node_modules(/|$)",
    command: [tools.node, join(tools.npm, "bin", "npm-cli.js"), ...args],
    env: {
      npm_config_cache: cache ?? join(temp, "npm"), npm_config_userconfig: join(home, ".npmrc"), npm_config_globalconfig: join(home, "npmrc"),
      npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", npm_config_logs_max: "0",
      ...request.env,
    },
  });
}

/** 在隔离里用 /bin/sh 运行 script，里面能用 python3。装依赖和开 Python 写的网页都用它。$FIX 是修好 .venv 里那些小程序的程序（见 venv-fix.py），$1 起是 args。 */
export function runPython({ script, args = [], python, ...request }: Request & { script: string; args?: string[]; python: Python }): Run {
  checkSandbox();
  const { home, tmp, bin } = makePlaces(request.temp);
  // 有的 Python 只有 python3，没有 python。
  writeFileSync(join(bin, "python"), `#!/bin/sh\nexec '${python.file.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 });
  const fix = join(bin, "venv-fix.py");
  layFile("venv-fix.py", fix);
  return runInside({
    ...request, python, home, tmp, into: "/\\.venv(/|$)",
    paths: [...(request.cache ? [] : [join(request.copy, ".venv", "bin")]), bin, python.bin],
    command: ["/bin/sh", "-c", script, "jianshi", ...args],
    // PYTHONUNBUFFERED：不然它说的话攒着不出来，看不到网址和报错。
    env: { FIX: fix, PYTHONUNBUFFERED: "1", PYTHONUTF8: "1", USER: "preview", LOGNAME: "preview", ...request.env },
  });
}

// ---------- 动手 ----------

interface Desk {
  copy: string;
  /** 临时文件夹，和放 node、npm 的文件夹。 */
  temp: string;
  bin: string;
  /** 能上网；不给就是不能。 */
  wide?: Wide;
}

/** 上网都走转接。连自己开的服务不用走。 */
function gateEnv(port: number): Record<string, string> {
  const [url, own] = [`http://127.0.0.1:${port}`, "localhost,127.0.0.1,0.0.0.0,::1,[::1]"];
  return {
    HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url, NO_PROXY: own, no_proxy: own,
    NODE_USE_ENV_PROXY: "1", // Node 自己的 fetch 默认不看上面这几个
    JIANSHI_GATE: String(port), // 告诉 preview-guard.cjs，连这个端口不用换成管道
    npm_config_min_release_age: "7", // 新选版本时，只挑发布满 7 天的，和渐识渐行自己装依赖时一样（见 deps.ts）
  };
}

/** 动手时能上网，另外要的环境变量：缓存都放进 keep。 */
const wideEnv = ({ port, keep }: Wide, temp: string, env: Record<string, string>): Record<string, string> => ({
  ...env, HOME: keep, ...gateEnv(port),
  JAVA_TOOL_OPTIONS: [...javaPlaces(keep, temp), ...javaProxy("127.0.0.1", String(port))].join(" "),
});

export function linkNpm(tools: Tools, bin: string): void {
  for (const name of ["npm", "npx"]) symlinkSync(join(tools.npm, "bin", `${name}-cli.js`), join(bin, name));
}

/** 动手时都一样的规则和环境变量。 */
function prepareDesk({ copy, temp, bin, wide }: Desk) {
  checkSandbox();
  const kit = wide && (wide.kit ? findKit(wide.keep) : noKit);
  for (const file of kit?.links ?? []) symlinkSync(realpathSync(file), join(bin, basename(file)));
  const tools = findTools();
  if (tools) {
    symlinkSync(tools.node, join(bin, "node"));
    linkNpm(tools, bin);
  }
  const java = layJava(bin, kit?.env.JAVA_HOME);
  const python = findPython();
  const ports = openPorts(copy, temp, Boolean(wide));
  return {
    params: {
      COPY: copy, TEMP: temp, NODE: tools?.node ?? NOTHING, NPM: tools?.npm ?? NOTHING, PYTHON: python?.home ?? NOTHING, STOP: join(dirname(copy), "package.json"),
      BIN: bin, GIT: join(copy, ".git"), PORTS: ports.dir, ...(wide && { KEEP: wide.keep }),
    },
    rules: WORK_RULES + (wide ? wideRules(wide.port, kit!.read) : ""),
    ports,
    /** 只给它运行的命令用的环境变量。 */
    commandEnv: { ...ports.env, ...(wide && python && pipEnv(python, 7)), ...(wide && wideEnv(wide, temp, { ...kit!.env, ...(java && { JAVA_HOME: java }) })) } as Record<string, string>,
    // 从零写起，不带上用户的环境变量，里面可能有密钥。
    env: (extra: string[] = []): NodeJS.ProcessEnv => ({
      PATH: [bin, ...extra, ...(python ? [python.bin] : []), ...(kit?.bins ?? []), "/Library/Developer/CommandLineTools/usr/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
      HOME: temp, TMPDIR: temp, LANG: "zh_CN.UTF-8", JIANSHI_RUN: ports.env.JIANSHI_RUN,
      // zsh 遇到 <<EOF 这种写法要建临时文件，它不看 TMPDIR，默认放 /tmp。真的 GPT 常这么写。
      TMPPREFIX: join(temp, "zsh"),
      GIT_CEILING_DIRECTORIES: dirname(copy), // 只在副本里找 git 仓库，再往上不许读，会报错
      npm_config_update_notifier: "false", ...(!wide && { npm_config_offline: "true" }), // 没有网络，不用等它一次次重连
    }),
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

/** 把 Codex 关在隔离里要用的命令和环境变量。commandEnv 只给它运行的命令。用完调用 close，停掉它留在后台的程序。 */
export function boxCodex({ file, args, home, port, ...desk }: Boxed) {
  const { params, rules, env, ports, commandEnv } = prepareDesk(desk);
  const cli = dirname(dirname(realpathSync(file)));
  return {
    file: SANDBOX,
    args: boxArgs(
      { ...params, CLI: cli, HOME: home, CONFIG: join(home, "config.toml") },
      `${RULES}${rules}${CODEX_RULES}(allow network-outbound (remote ip "localhost:${port}"))${FIXED}`, [file, ...args],
    ),
    env: { ...env([join(cli, "codex-path")]), HOME: home, CODEX_HOME: home },
    commandEnv,
    close: ports.close,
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

/** 在副本里一条一条地跑命令，每条都单独关着。全部做完后调用 close，停掉留在后台的程序。 */
export function openShell(desk: Desk) {
  const { params, rules, env, ports, commandEnv } = prepareDesk(desk);
  const run = async (command: string[], signal: AbortSignal): Promise<Done> => {
    const chunks: Buffer[] = [];
    let size = 0;
    let cut = false;
    let linger: NodeJS.Timeout | undefined;
    const code = await launch({
      rules: RULES + rules + FIXED, params, command, cwd: desk.copy, env: { ...env(), ...commandEnv, NO_COLOR: "1" }, signal,
      onData: (chunk) => {
        chunks.push(chunk);
        size += chunk.length;
        while (size > MAX_OUTPUT && chunks.length > 1) {
          size -= chunks.shift()!.length;
          cut = true;
        }
      },
      sweepRest: () => { linger = setTimeout(ports.clean, LINGER_MS); },
    });
    clearTimeout(linger);
    return { code, output: Buffer.concat(chunks), cut };
  };
  return { run, close: ports.close };
}

/**
 * 抄一份副本现在的样子，放进 to（要先建好）。AI 可能还留着程序在后台改它，抄到一半把文件夹换成指向别处的链接，
 * 在外面抄就会顺着读到副本外面去，所以抄的时候也关着。链接照原样抄，不跟着走。
 */
export async function copyOut(copy: string, to: string, signal: AbortSignal): Promise<void> {
  checkSandbox();
  const code = await launch({
    rules: RULES + FIXED, params: { COPY: copy, TEMP: to, NODE: NOTHING, NPM: NOTHING, PYTHON: NOTHING, STOP: NOTHING },
    command: ["/bin/cp", "-cR", `${copy}/.`, to], cwd: to, env: { JIANSHI_RUN: `${TAG}-${randomUUID()}` },
    signal, onData: () => {}, sweepRest: () => {},
  });
  // 有的东西抄不了（例如 AI 建的管道），不要紧；一样都没抄到才是出了错。
  if (code !== 0 && !signal.aborted && !readdirSync(to).length && readdirSync(copy).length) throw new ProviderError("sandbox_missing");
}

export const removeTemp = (temp: string) => rm(temp, { recursive: true, force: true, maxRetries: 5 });

/** 启动时调用：上次意外断掉的话，可能还有没停干净的程序、没删掉的临时文件夹。 */
export function killLeftovers(): void {
  if (process.platform !== "darwin") return;
  const real = (dir: string) => realpathSync(dataDir) + dir.slice(dataDir.length) + sep;
  const [jobs, projects] = [real(jobsDir), real(projectsDir)];
  // 预览用的那一份：jobs/编号/show，和 projects/编号/open/show。
  sweep(TAG, (folder) => (folder.startsWith(jobs) && folder.slice(jobs.length).split(sep)[1] === "show")
    || (folder.startsWith(projects) && folder.slice(projects.length).split(sep).slice(1, 3).join() === "open,show"));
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
