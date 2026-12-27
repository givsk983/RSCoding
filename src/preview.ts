// 预览：点“采用”之前，先看到做好的样子。两种：能直接打开的网页，和要运行起来的项目（package.json 里有 dev 或 start 的，和 Python 写的网页）。
// 看到的是“采用之后的样子”。网页由渐识渐行自己开门，只有这台电脑能进（127.0.0.1），端口由系统挑，不会撞。
// 运行起来的程序默认能上网（2026-12-26 用户同意的，“设置”里能关），只通公网上的网站，连不上这台电脑和局域网，见 gate.ts。AI 自己看网页时不给（见 look.ts）。
import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, request, type ServerResponse } from "node:http";
import { type AddressInfo, connect, createServer as createGate, type Server, type Socket } from "node:net";
import { dirname, extname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { depsIn, type Needs } from "./deps.ts";
import { type Gate, openGate } from "./gate.ts";
import { ProviderError } from "./providers/types.ts";
import { findPython } from "./python.ts";
import { layGuard, makeTemp, removeTemp, type Run, runNpm, runPython } from "./sandbox.ts";
import { fileAt, layOut } from "./workspace.ts";

const HOST = "127.0.0.1";
/** 等这么久还没有网页，就当作起不来。 */
const WAIT_MS = Number(process.env.JIANSHI_PREVIEW_WAIT ?? 60_000);
/** 已经有程序在听、但给的不是网页时，再等这么久，看看有没有别的。 */
const SETTLE_MS = 3000;
const MAX_REASON = 1500;

export type Way = "static" | "script";

/** 要看的是哪些文件：每个文件的相对位置，和它现在放在哪里。deps 是装着依赖的那个文件夹。 */
export interface Scene {
  files: Map<string, string>;
  deps: string;
}

/** 先打开哪个网页：最外层的 index.html 优先，其次是最浅的。 */
function firstPage(files: Iterable<string>): string | undefined {
  const rank = (path: string) => path.split("/").length * 2 + (/(^|\/)index\.html?$/i.test(path) ? 0 : 1);
  return [...files].filter((path) => /\.html?$/i.test(path)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))[0];
}

/** 能用哪种办法预览；都不行就是 null。 */
export function wayOf(files: Iterable<string>, { script }: Needs): Way | null {
  return script ? "script" : firstPage(files) ? "static" : null;
}

const listen = (server: Server, port: number) => new Promise<number>((resolve, reject) => {
  server.once("error", reject).listen(port, HOST, () => {
    server.off("error", reject);
    resolve((server.address() as AddressInfo).port);
  });
});
/** 开门，返回端口。没说要哪个、或者要的那个被别的程序占着，就由系统挑。 */
const open = (server: Server, wanted = 0) => listen(server, wanted).catch((error) => {
  if (!wanted || error.code !== "EADDRINUSE") throw error;
  return listen(server, 0);
});

/** 能看了。said 是运行的程序到现在说过的话，最后那一段。 */
type OnReady = (url: string, said: () => string) => void;

interface Opening {
  /** 想用的端口。 */
  port?: number;
  /** 里面的程序能不能上网。启动的中途也可能被用户关掉，所以每次现问。 */
  online?: () => boolean;
  signal: AbortSignal;
  onReady: OnReady;
}

/** 一直等到被停掉。 */
const until = (signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) resolve();
  signal.addEventListener("abort", () => resolve(), { once: true });
});

// ---------- 能直接打开的网页 ----------

const TYPES: Record<string, string> = {
  html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json",
  map: "application/json", webmanifest: "application/manifest+json", txt: "text/plain", md: "text/plain", csv: "text/csv", xml: "application/xml",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", mp3: "audio/mpeg", m4a: "audio/mp4",
  wav: "audio/wav", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", pdf: "application/pdf", wasm: "application/wasm",
};

function typeOf(path: string): string {
  const type = TYPES[extname(path).slice(1).toLowerCase()] ?? "application/octet-stream";
  return /^text\/|json|xml/.test(type) ? `${type}; charset=utf-8` : type;
}

/** 发一个文件。浏览器放音乐和视频时会只要其中一段。 */
function send(res: ServerResponse, file: string, size: number, type: string, range = ""): void {
  const [, from, to] = range.match(/^bytes=(\d*)-(\d*)$/) ?? [];
  const partial = Boolean(from || to) && size > 0;
  const start = !partial ? 0 : from ? Number(from) : Math.max(size - Number(to), 0);
  const end = partial && from && to ? Math.min(Number(to), size - 1) : size - 1;
  const headers = { "Content-Type": type, "Cache-Control": "no-store", "Accept-Ranges": "bytes" };
  if (start > end && size) return void res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
  res.writeHead(partial ? 206 : 200, {
    ...headers, "Content-Length": end - start + 1, ...(partial && { "Content-Range": `bytes ${start}-${end}/${size}` }),
  });
  if (!size) return void res.end();
  createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
}

async function showStatic({ files }: Scene, { port: wanted, signal, onReady }: Opening): Promise<void> {
  const page = firstPage(files.keys());
  if (!page) throw new ProviderError("preview_none");
  const folder = dirname(page);
  /** 网页里写的 /style.css，可能指最外层，也可能指网页自己所在的文件夹。 */
  const find = (path: string) => [path, join(path, "index.html"), join(folder, path), join(folder, path, "index.html")]
    .map((one) => one.replace(/^\.?\//, "").replace(/\/$/, "")).find((one) => files.has(one));

  let port = 0;
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const url = URL.parse(req.url ?? "/", `http://${HOST}`);
    // 别的网站不能借着域名绕进来。
    if (!url || req.headers.host !== `${HOST}:${port}` || !["GET", "HEAD"].includes(req.method ?? "")) return void res.writeHead(403).end();
    const path = decodeURIComponent(url.pathname).slice(1);
    const found = path ? find(path.normalize("NFC")) ?? find(path.normalize("NFD")) : page;
    const file = found && files.get(found);
    const info = file && await fileAt(file.slice(0, -found.length), found);
    if (!info) return void res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("没有这个文件。");
    // 打开的是文件夹时，地址要以 / 结尾，里面的相对地址才对得上。
    if (/(^|\/)index\.html?$/i.test(found) && !/\.html?$/i.test(path) && !url.pathname.endsWith("/")) {
      return void res.writeHead(302, { Location: `${url.pathname}/` }).end();
    }
    send(res, file, info.size, typeOf(found), req.headers.range);
  };
  const server = createServer((req, res) => {
    // 走到这里的错误，多半是地址写坏了。
    answer(req, res).catch(() => (res.headersSent ? res.destroy() : res.writeHead(400).end()));
  });
  port = await open(server, wanted);
  try {
    onReady(`http://${HOST}:${port}/${page.split("/").map(encodeURIComponent).join("/")}`, () => "");
    await until(signal);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

// ---------- 要运行的项目 ----------

/** 问一条管道要首页，看它是不是网页。没有回应时是 undefined。 */
const ask = (socketPath: string, port: number) => new Promise<"page" | "other" | undefined>((resolve) => {
  const req = request({ socketPath, path: "/", headers: { Host: `localhost:${port}`, Accept: "text/html" }, timeout: WAIT_MS }, (res) => {
    const code = res.statusCode ?? 0;
    resolve((code < 300 && /text\/html/.test(res.headers["content-type"] ?? "")) || (code >= 300 && code < 400) ? "page" : "other");
    res.destroy();
  });
  req.on("error", () => resolve(undefined)).on("timeout", () => req.destroy()).end();
});

/** 等它把网页开出来，返回是哪条管道。前后端一起开的，选给网页的那个。 */
async function waitForPage(pipes: string, port: number, over: () => boolean): Promise<string | undefined> {
  const answers = new Map<string, "page" | "other">();
  const asked = new Set<string>();
  const deadline = Date.now() + WAIT_MS;
  let settled = Infinity;
  while (!over() && Date.now() < deadline) {
    for (const name of await readdir(pipes)) {
      if (!/^\d+$/.test(name) || asked.has(name)) continue;
      asked.add(name);
      void ask(join(pipes, name), port).then((answer) => {
        if (!answer) return asked.delete(name);
        answers.set(name, answer);
        settled = Math.min(settled, Date.now() + SETTLE_MS);
      });
    }
    const page = [...answers].find(([, answer]) => answer === "page")?.[0];
    if (page || Date.now() > settled) return page ?? [...answers.keys()][0];
    await sleep(100);
  }
  // 有程序在听，只是回得很慢，那就先打开再说。
  return over() ? undefined : [...asked][0];
}

/** 它自己说的网址里，有的带着固定的开头（例如 /app/），有的只认 localhost 这种写法，照它说的来。写在引号里的不算：报错时会把代码也打出来。 */
function addressOf(log: string, name: string, port: number): string {
  const said = [...log.matchAll(/(?<!["'`])https?:\/\/(localhost|127\.0\.0\.1)(?::(\d+))?(\/[\w\-./~%]*)?/g)];
  const mine = said.find(([, , where]) => where === name);
  return `http://${(mine ?? said[0])?.[1] ?? "localhost"}:${port}${mine?.[3]?.replace(/\.+$/, "") ?? "/"}`;
}

/** 起不来的原因，换成错误代码。 */
function reasonOf(log: string, online: boolean): string {
  if (/EUNSUPPORTED|Cannot find (module|package)|ERR_MODULE_NOT_FOUND|command not found|Could not resolve|No module named/i.test(log)) return "preview_missing";
  if (/\bEPERM\b|\bEACCES\b|operation not permitted/i.test(log)) return "preview_blocked";
  if (/ENOTFOUND|EAI_AGAIN|gaierror|nodename nor servname/.test(log)) return online ? "preview_unreached" : "preview_offline";
  if (/SyntaxError|ReferenceError|TypeError|NameError|ImportError|AttributeError|IndentationError/.test(log)) return "preview_code";
  return "preview_failed";
}

/** 几种常见的 Python 网页程序：不替用户开浏览器，不往外发统计，不盯着文件变化。端口用哪个都行，写上是为了日志里的网址对得上。 */
const pythonEnv = (port: string) => ({
  FLASK_RUN_PORT: port, UVICORN_PORT: port, GRADIO_SERVER_PORT: port, GRADIO_ANALYTICS_ENABLED: "False", MPLBACKEND: "Agg",
  STREAMLIT_SERVER_PORT: port, STREAMLIT_SERVER_HEADLESS: "true", STREAMLIT_SERVER_FILE_WATCHER_TYPE: "none", STREAMLIT_BROWSER_GATHER_USAGE_STATS: "false",
});
/** 先把 .venv 里那些小程序的位置改对：AI 自己装的，写死的是它那份副本里的位置。 */
const PYTHON_START = `[ -d .venv ] && python -I "$FIX" .venv; eval "$1"`;

/** 正开着的预览上网用的转接。 */
const lines = new Set<Gate>();
/** 用户关掉了“预览时能上网”：开着的马上断网，程序接着运行。 */
export const cutLines = () => { for (const line of lines) line.cut(); };

async function showScript(jobDir: string, { files, deps }: Scene, { script, python: isPython }: Needs, { port: wanted, online = () => false, signal, onReady }: Opening): Promise<void> {
  const python = isPython ? findPython() : undefined;
  if (isPython && !python) throw new ProviderError("python_missing");
  const show = join(jobDir, "show");
  const temp = await makeTemp();
  const guarded = layGuard(temp);
  const pipes = guarded.JIANSHI_PORTS;
  const sockets = new Set<Socket>();
  // 程序出了事要停，用户点了停止也要停。
  const over = new AbortController();
  const stopped = AbortSignal.any([signal, over.signal]);
  let target = "";
  const gate = createGate({ allowHalfOpen: true }, (visitor) => {
    const inside = connect({ path: join(pipes, target), allowHalfOpen: true });
    for (const socket of [visitor, inside]) {
      sockets.add(socket);
      socket.on("error", () => {}).on("close", () => {
        sockets.delete(socket);
        (socket === visitor ? inside : visitor).destroy();
      });
    }
    visitor.pipe(inside).pipe(visitor);
  });
  let run: Run | undefined;
  let line: Gate | undefined;
  /** 给用户看的原话，去掉又长又没用的路径。 */
  const said = () => (run?.log() ?? "").replaceAll(`${show}/`, "").replaceAll(show, "副本").replaceAll(temp, "临时文件夹").trim().slice(-MAX_REASON);
  try {
    await rm(show, { recursive: true, force: true, maxRetries: 5 });
    await layOut(files, show);
    for (const path of depsIn(deps).filter((one) => (one === ".venv") === Boolean(python))) {
      if (signal.aborted) return;
      await mkdir(dirname(join(show, path)), { recursive: true });
      await promisify(execFile)("/bin/cp", ["-cR", join(deps, path), join(show, path)]);
    }
    const port = await open(gate, wanted);
    // 停的时候先断网，等程序都停了再让出端口，所以不把 signal 交给它。
    if (online()) {
      lines.add(line = await openGate(new AbortController().signal, () => {}));
      if (!online()) line.cut();
    }
    if (signal.aborted) return;
    const common = { copy: show, temp, gate: line?.port, signal: stopped };
    const env = { PORT: String(port), HOST, ...guarded, BROWSER: "none", DO_NOT_TRACK: "1" };
    run = python ? runPython({ ...common, python, script: PYTHON_START, args: [script!], env: { ...env, ...pythonEnv(String(port)) } }) : runNpm({
      ...common, args: ["run", script!],
      env: {
        ...env,
        // 不替用户开浏览器，不往外发统计，不盯着文件变化。
        NEXT_TELEMETRY_DISABLED: "1", ASTRO_TELEMETRY_DISABLED: "1", NX_DAEMON: "false",
        CHOKIDAR_USEPOLLING: "1", CHOKIDAR_INTERVAL: "60000", WATCHPACK_POLLING: "60000",
      },
    });
    let ended = false;
    const exited = run.exited.then(() => { ended = true; });
    const name = await waitForPage(pipes, port, () => ended || signal.aborted);
    if (signal.aborted) return;
    if (!name) throw new ProviderError(ended ? reasonOf(said(), online()) : "preview_silent", said());
    target = name;
    onReady(addressOf(run.log(), name, port), said);
    await Promise.race([exited, until(signal)]);
    if (!signal.aborted) throw new ProviderError("preview_died", said());
  } finally {
    line?.cut();
    over.abort();
    gate.close();
    for (const socket of sockets) socket.destroy();
    await run?.exited;
    if (line) lines.delete(line);
    line?.close();
    await rm(show, { recursive: true, force: true, maxRetries: 5 }).catch(console.error);
    await removeTemp(temp).catch(console.error);
  }
}

/** 开着预览，一直到 signal 中断。能看的时候调用 onReady；起不来、或者自己停了，就报错。 */
export async function runPreview(jobDir: string, scene: Scene, needs: Needs, opening: Opening): Promise<void> {
  if (needs.script) await showScript(jobDir, scene, needs, opening);
  else await showStatic(scene, opening);
}
