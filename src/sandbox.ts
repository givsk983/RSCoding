// 在隔离里运行别人写的、AI 写的程序（装依赖、开预览），用 macOS 自带的 sandbox-exec。
// 规则是“默认什么都不许”，只放开下面列出来的。隔离开不起来就不运行。
// 改动这里之后要跑 node tests/run.mjs isolation：它会真的从里面往外闯，逐项看拦不拦得住。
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
 * 两种都要：有的程序会改自己的名字，把记号盖掉；有的会换个文件夹。
 */
function sweep(tag: string, inside: (folder: string) => boolean): void {
  for (let i = 0; i < 5; i++) {
    const pids = output("/bin/ps", ["-Aww", "-E", "-o", "pid=,command="])
      .split("\n").filter((line) => line.includes(`JIANSHI_RUN=${tag}`)).map((line) => Number.parseInt(line, 10));
    // 每个程序一段：p 开头是编号，n 开头是它所在的文件夹。
    for (const part of output("/usr/sbin/lsof", ["-w", "-a", "-u", String(process.getuid!()), "-d", "cwd", "-Fpn"]).split(/^p/m)) {
      const folder = part.match(/^n(.*)$/m)?.[1];
      if (folder && inside(folder)) pids.push(Number.parseInt(part, 10));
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

/** 在隔离里运行 npm。signal 中断时，它和它启动的所有程序一起停掉。 */
export function runNpm({ args, copy, temp, signal, env, cache }: Request): Run {
  const tools = findTools();
  if (!tools) throw new ProviderError("node_missing");
  if (process.platform !== "darwin" || !existsSync(SANDBOX)) throw new ProviderError("sandbox_missing");

  const [home, tmp, bin] = ["home", "tmp", "bin"].map((name) => join(temp, name));
  for (const dir of [home, tmp, bin]) mkdirSync(dir);
  if (cache) {
    symlinkSync(tools.node, join(bin, "node"));
  } else {
    symlinkSync(tools.node, join(bin, "real-node"));
    writeFileSync(join(bin, "node"), nodeWithoutWatch(join(bin, "real-node")), { mode: 0o755 });
  }
  for (const name of ["npm", "npx"]) symlinkSync(join(tools.npm, "bin", `${name}-cli.js`), join(bin, name));

  const params = {
    COPY: copy, TEMP: temp, NODE: tools.node, NPM: tools.npm,
    // 往上找 package.json 找到这里就停，原因见 workspace.ts 开头。
    STOP: join(dirname(copy), "package.json"),
    ...(cache && { CACHE: cache, COPY_RE: copy.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") }),
  };
  const id = `${TAG}-${randomUUID()}`;
  const child = spawn("/bin/sh", [
    "-c", KEEPER, "jianshi", SANDBOX, ...Object.entries(params).flatMap(([name, value]) => ["-D", `${name}=${value}`]),
    "-p", RULES + (cache ? INSTALL_RULES + proxyRules() : PREVIEW_RULES), tools.node, join(tools.npm, "bin", "npm-cli.js"), ...args,
  ], {
    cwd: copy,
    detached: true, // 自成一组，停的时候整组一起停
    stdio: ["pipe", "pipe", "pipe"],
    // 从零写起，不带上用户的环境变量，里面可能有密钥。
    env: {
      PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, TMPDIR: tmp, LANG: "zh_CN.UTF-8", NO_COLOR: "1", JIANSHI_RUN: id,
      npm_config_cache: cache ?? join(temp, "npm"), npm_config_userconfig: join(home, ".npmrc"), npm_config_globalconfig: join(home, "npmrc"),
      npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", npm_config_logs_max: "0",
      ...(cache && proxies()),
      ...env,
    },
  });

  let log = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8").on("data", (chunk: string) => { log = (log + chunk).slice(-MAX_LOG); });
  }
  child.stdin.on("error", () => {});
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (child.pid) kill(-child.pid);
    // 装依赖时待在 work 里，用户自己的“终端”也可能开在那里，所以只看临时文件夹。
    sweep(id, (folder) => folder.startsWith(temp) || (!cache && folder.startsWith(copy)));
  };
  const exited = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(-1));
    // 主程序结束了，它启动的别的程序也不留。输出收完再算结束。
    child.on("exit", stop);
    child.on("close", (code) => resolve(code));
  }).finally(() => signal.removeEventListener("abort", stop));
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  return { exited, log: () => stripVTControlCharacters(log) };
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
