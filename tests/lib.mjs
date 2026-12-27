// 每组检查都用它：在一个临时文件夹里启动真的后台，AI 全换成假的，不花额度，也碰不到用户的数据。
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer as createSite } from "node:http";
import { createServer } from "node:net";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const fakes = join(import.meta.dirname, "fakes");
/** 渐识渐行的源代码在哪里。 */
export const APP = join(import.meta.dirname, "..");
const server = join(APP, "src", "server.ts");

/**
 * 是不是在渐识渐行的副本里跑：用渐识渐行让 AI 改渐识渐行自己的时候。那里没有网络，后台要带着这两个环境变量才开得起来
 * （见 src/sandbox.ts 的 layGuard），临时文件也只能放在 TMPDIR。
 */
export const boxed = Boolean(process.env.JIANSHI_PORTS);
const { JIANSHI_PORTS, NODE_OPTIONS = "" } = process.env;

/** 临时文件夹。不能用系统默认的那个，它在 /private/var 里，渐识渐行不许把那里当项目。 */
const base = process.env.JIANSHI_TEST_DIR ?? join(boxed ? process.env.TMPDIR : "/tmp", "jianshi-check");
mkdirSync(base, { recursive: true });
export const root = realpathSync(base);

/** 等太久没有新变化就当作卡住。几十组一起跑时电脑很忙，等得太短会误报。 */
const WAIT_MS = Number(process.env.T_WAIT ?? 20_000);

/** 假的个人文件夹，里面有假的 claude、codex、agy、open 和 osascript。 */
function makeHome(home) {
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["claude.mjs", "codex.mjs", "agy.mjs", "usage.mjs", "open", "osascript"]) cpSync(join(fakes, name), join(bin, name));
  for (const name of ["claude", "codex", "agy"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/${name}.mjs" "$@"\n`);
  }
  for (const name of ["claude", "codex", "agy", "open", "osascript"]) chmodSync(join(bin, name), 0o755);
}

/** 准备一份空的数据，返回假的个人文件夹和数据文件夹。 */
export function prepare(name) {
  const dir = join(root, name, "data");
  rmSync(join(root, name), { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(fakes, "chatgpt-auth.json"), join(dir, "chatgpt-auth.json"));
  makeHome(join(root, name, "home"));
  return { home: join(root, name, "home"), dir };
}

const running = new Set();
process.on("exit", () => running.forEach((p) => p.kill()));

const ELECTRON = join(APP, "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron");
/** 有没有装 Electron。没装就开不了看网页的窗口，那几组跳过。 */
export const hasElectron = existsSync(ELECTRON);
/** 用 Electron 运行一个脚本，等它结束。 */
export const runElectron = (args, env) => new Promise((resolve) => {
  const p = spawn(ELECTRON, args, { stdio: "ignore", env: { PATH: "/usr/bin:/bin", HOME: root, ...env } });
  running.add(p);
  p.on("close", (code) => { running.delete(p); resolve(code); });
});

/** 开一个看不见的窗口，像用户一样点页面。run 在页面里运行一段代码，inside 在页面里嵌着的网页里运行。 */
export async function openPage(name) {
  const p = spawn(ELECTRON, [join(import.meta.dirname, "electron", "page.mjs")], { stdio: ["ignore", "ignore", "ignore", "ipc"], env: { PATH: "/usr/bin:/bin", HOME: root, CHECK_WINDOW: join(root, name, "page") } });
  running.add(p);
  const waiting = new Map();
  const gone = new Promise((resolve) => p.on("close", resolve)).finally(() => running.delete(p));
  const ready = new Promise((resolve) => waiting.set(0, { resolve }));
  p.on("message", ({ id, value, error }) => {
    const { resolve, reject } = waiting.get(id) ?? {};
    if (!waiting.delete(id)) return; // 太晚了，已经不等了
    if (error) reject(new Error(error));
    else resolve(value);
  });
  let count = 0;
  /** 问的时候网页正好换了，回答就永远不会来，所以要有时限。 */
  const ask = (what, given, ms = 15_000) => new Promise((resolve, reject) => {
    const id = ++count;
    const timer = setTimeout(() => { if (waiting.delete(id)) reject(new Error(`页面没有回答：${what} ${JSON.stringify(given)}`)); }, ms);
    waiting.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
    p.send({ id, name: what, ...given });
  });
  await ready;
  const run = (code) => ask("run", { code });
  /** 等到页面里这句话成立，最多 8 秒；等不到就把当时的样子报出来。 */
  const until = async (code) => {
    for (let i = 0; i < 160; i++) {
      if (await run(`return Boolean(${code})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`等不到：${code}\n${await run("return document.body.innerText")}`);
  };
  return {
    run, until, inside: (code) => ask("run", { code, frame: true }, 1500), load: (url) => ask("load", { url }), seen: () => ask("seen"),
    /** 电脑忙的时候，窗口变了一会儿页面才知道，等它真的变了再接着做。 */
    size: async (width) => { await ask("size", { width }); await until(`innerWidth===${width}`); },
    close: () => { p.kill(); return gone; },
  };
}

/**
 * 启动后台。传了 data 就接着用那份数据，不传就从空的开始。mode 是假 agy 的表现。
 * electron 是在真的 Electron 里启动，AI 能看网页（见 electron/main.js），flags 是另外给 Electron 的参数。
 */
export async function start(name, port, { mode, env = {}, data, electron = false, flags = [] } = {}) {
  const home = join(root, name, "home");
  const dir = data ?? prepare(name).dir;
  if (mode) writeFileSync(join(home, "agy-mode"), mode);
  const network = join(fakes, "network.mjs");
  const p = spawn(electron ? ELECTRON : process.execPath, electron ? [...flags, join(import.meta.dirname, "electron")] : ["--import", network, server], {
    stdio: ["pipe", "pipe", "pipe", ...(electron ? ["ipc"] : [])],
    env: {
      PATH: `${home}/.local/bin:${electron ? `${dirname(process.execPath)}:` : ""}/usr/bin:/bin`, HOME: home, PORT: String(port), JIANSHI_DATA_DIR: dir, JIANSHI_NO_OPEN: "1",
      GEMINI_API_KEY: "must-not-leak", ANTHROPIC_API_KEY: "must-not-leak", ...env,
      ...(boxed && { JIANSHI_PORTS, NODE_OPTIONS: `${NODE_OPTIONS} ${env.NODE_OPTIONS ?? ""}`.trim() }),
      ...(electron && { CHECK_SERVER: server, CHECK_NETWORK: network, CHECK_WINDOW: join(root, name, "window") }),
    },
  });
  running.add(p);
  const exited = new Promise((resolve) => p.on("close", resolve)).finally(() => running.delete(p));
  let log = "";
  p.stdout.on("data", (chunk) => { log += chunk; });
  p.stderr.on("data", (chunk) => { log += chunk; });

  const O = `http://127.0.0.1:${port}`;
  for (let i = 0; i < (electron ? 400 : 100); i++) {
    if (await fetch(`${O}/api/state`).then(() => true, () => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  const post = (path, body = {}, origin = O) => {
    if (Array.isArray(body.seats)) body = { ...body, seats: body.seats.map((seat) => (typeof seat === "string" ? { id: seat } : seat)) };
    return fetch(O + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) });
  };
  const events = async (response) => (await response.text()).trim().split("\n").map((line) => JSON.parse(line));

  /** 像页面一样，一直收一个项目的变化。 */
  const watch = async (id) => {
    const abort = new AbortController();
    const response = await fetch(`${O}/api/boards/${id}/stream`, { signal: abort.signal });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const all = [];
    let buffer = "";
    let data;
    const next = async () => {
      for (;;) {
        const end = buffer.indexOf("\n");
        if (end >= 0) {
          const event = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          all.push(event);
          if (event.type === "state") data = event;
          else if (event.type === "jobs") Object.assign(data, event);
          else if (event.type === "step") {
            const job = data.jobs.find((item) => item.id === event.id);
            if (job) job.steps = event.steps;
          }
          return event;
        }
        let timer;
        const tooLong = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("等太久没有新变化：" + JSON.stringify(data?.jobs ?? data).slice(0, 400))), WAIT_MS);
        });
        const { done, value } = await Promise.race([reader.read(), tooLong]).finally(() => clearTimeout(timer));
        if (done) return null;
        buffer += decoder.decode(value, { stream: true });
      }
    };
    await next();
    const until = async (ready) => {
      while (!ready(data)) if (!await next()) break;
      return data;
    };
    return { all, next, until, close: () => abort.abort(), get data() { return data; } };
  };

  /** 做一个操作，等它引起的一整轮都结束。 */
  const drive = async (id, action, body) => {
    const watching = await watch(id);
    const response = await post(`/api/boards/${id}/${action}`, body);
    if (!response.ok) {
      watching.close();
      return { status: response.status, ...await response.json() };
    }
    for (let event; (event = await watching.next()) && !(event.type === "state" && !event.run););
    watching.close();
    return Object.assign(watching.data ?? {}, { events: watching.all });
  };

  return {
    O, p, home, dir, post, events, watch, drive, exited,
    get: async (path) => (await fetch(O + path)).json(),
    json: async (path, body) => (await post(path, body)).json(),
    log: () => log,
    calls: () => (existsSync(`${home}/calls.jsonl`)
      ? readFileSync(`${home}/calls.jsonl`, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
    stop: () => { p.kill(); return exited; },
    /** 看网页的窗口现在开着几个、有没有露出来过。只有 electron 时能问。 */
    windows: () => new Promise((resolve) => { p.once("message", resolve); p.send("windows"); }),
  };
}

/** 数对了几项。全对时退出码是 0。 */
export const checker = (name) => {
  let total = 0;
  let bad = 0;
  return {
    ok: (right, what, extra) => {
      total++;
      if (right) return;
      bad++;
      console.log(`✗ [${name}] ${what}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 600));
    },
    end: () => {
      console.log(`${bad ? "✗" : "✓"} ${name}: ${total - bad}/${total}`);
      process.exitCode = bad ? 1 : 0;
    },
  };
};

/** 做一个本地的小包放进项目的 vendor 文件夹，返回它在锁文件里的那一条。安装检查不用联网。 */
export function pack(folder, name, files, more = {}) {
  const temp = join(folder, "..", `pack-${name}`);
  mkdirSync(join(temp, "package"), { recursive: true });
  mkdirSync(join(folder, "vendor"), { recursive: true });
  const info = { name, version: "1.0.0", ...more };
  for (const [path, text] of Object.entries({ "package.json": JSON.stringify(info), ...files })) writeFileSync(join(temp, "package", path), text);
  const file = join(folder, "vendor", `${name}.tgz`);
  execFileSync("/usr/bin/tar", ["-czf", file, "-C", temp, "package"]);
  rmSync(temp, { recursive: true });
  const integrity = `sha512-${createHash("sha512").update(readFileSync(file)).digest("base64")}`;
  return { ...info, entry: { version: "1.0.0", resolved: `file:vendor/${name}.tgz`, integrity, ...(more.bin && { bin: more.bin }), ...(more.scripts && { hasInstallScript: true }) } };
}

/** 照这些小包写好 package.json 和锁文件。 */
export function nodeProject(folder, scripts, packs = []) {
  mkdirSync(folder, { recursive: true });
  const top = { name: "demo", version: "1.0.0", ...(packs.length && { dependencies: Object.fromEntries(packs.map(({ name }) => [name, `file:vendor/${name}.tgz`])) }) };
  writeFileSync(join(folder, "package.json"), JSON.stringify({ ...top, scripts }));
  const packages = Object.fromEntries([["", top], ...packs.map(({ name, entry }) => [`node_modules/${name}`, entry])]);
  writeFileSync(join(folder, "package-lock.json"), JSON.stringify({ name: "demo", version: "1.0.0", lockfileVersion: 3, requires: true, packages }));
}

/** 假的 npm 官网，经过本机代理去连，不联网。env 交给 start；asked 是有谁来要过什么。 */
export async function fakeNpm() {
  const HOST = "http://registry.test/";
  const shelf = {};
  const asked = [];
  let [slow, down] = [() => false, () => false];
  /** 上架一个包。days 是几天前发布的。 */
  const publish = (name, version, days, more = {}) => {
    const temp = join(root, "shelf", `${process.pid}-${name}-${version}`);
    mkdirSync(join(temp, "package"), { recursive: true });
    const info = { name, version, ...more };
    writeFileSync(join(temp, "package", "package.json"), JSON.stringify(info));
    writeFileSync(join(temp, "package", "index.js"), `module.exports = "${name} ${version}"`);
    const tgz = execFileSync("/usr/bin/tar", ["-czf", "-", "-C", temp, "package"]);
    const file = `${name}/-/${name}-${version}.tgz`;
    shelf[file] = tgz;
    const entry = shelf[name] ??= { name, versions: {}, time: {}, "dist-tags": {} };
    const integrity = `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
    entry.versions[version] = { ...info, dist: { tarball: HOST + file, integrity }, ...(more.scripts && { hasInstallScript: true }) };
    entry.time[version] = new Date(Date.now() - days * 86_400_000).toISOString();
    entry["dist-tags"].latest = version;
  };
  const site = createSite((req, res) => {
    const path = decodeURIComponent(req.url.replace(HOST, "").replace(/^\//, ""));
    asked.push(path);
    if (slow(path)) return; // 一直不回
    if (down(path)) return void req.socket.destroy();
    const found = shelf[path];
    if (!found) return void res.writeHead(404, { "content-type": "application/json" }).end("{}");
    res.end(Buffer.isBuffer(found) ? found : JSON.stringify(found));
  });
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  return {
    HOST, shelf, asked, publish, env: { JIANSHI_NPM_REGISTRY: HOST, HTTP_PROXY: `http://127.0.0.1:${site.address().port}` },
    /** 要哪些东西时一直不回、直接断开。 */
    slow: (which) => { slow = which; }, down: (which) => { down = which; },
    close: () => { site.close(); site.closeAllConnections(); },
  };
}

/** 假的 PyPI，和上面一样不联网。publish 上架一个包，files 是包里的文件，days 是几天前发布的，more 是另外写进说明的（例如它又要用什么）。 */
export async function fakePypi() {
  const HOST = "http://pypi.test/";
  const shelf = {};
  const asked = [];
  const publish = (name, version, days, files, { needs = [], commands = {} } = {}) => {
    const temp = join(root, "wheels", `${process.pid}-${name}-${version}`);
    const info = `${name}-${version}.dist-info`;
    const all = {
      ...files, [`${info}/METADATA`]: `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\n${needs.map((one) => `Requires-Dist: ${one}\n`).join("")}`,
      [`${info}/WHEEL`]: "Wheel-Version: 1.0\nGenerator: x\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
      ...(Object.keys(commands).length && { [`${info}/entry_points.txt`]: `[console_scripts]\n${Object.entries(commands).map(([key, value]) => `${key} = ${value}\n`).join("")}` }),
    };
    all[`${info}/RECORD`] = [...Object.keys(all), `${info}/RECORD`].map((path) => `${path},,\n`).join("");
    for (const [path, text] of Object.entries(all)) {
      mkdirSync(dirname(join(temp, path)), { recursive: true });
      writeFileSync(join(temp, path), text);
    }
    const file = `${name}-${version}-py3-none-any.whl`;
    execFileSync("/usr/bin/zip", ["-q", "-r", join(temp, "..", `${process.pid}-${file}`), "."], { cwd: temp });
    const wheel = readFileSync(join(temp, "..", `${process.pid}-${file}`));
    shelf[`files/${file}`] = wheel;
    const page = shelf[`simple/${name}/`] ??= { meta: { "api-version": "1.1" }, name, versions: [], files: [] };
    page.versions.push(version);
    page.files.push({ filename: file, url: `${HOST}files/${file}`, hashes: { sha256: createHash("sha256").update(wheel).digest("hex") }, "upload-time": new Date(Date.now() - days * 86_400_000).toISOString(), size: wheel.length });
  };
  const site = createSite((req, res) => {
    const path = decodeURIComponent(req.url.replace(HOST, "").replace(/^\//, ""));
    asked.push(path);
    const found = shelf[path];
    if (!found) return void res.writeHead(404).end();
    if (Buffer.isBuffer(found)) return void res.end(found);
    // 旧的 pip 只认网页那种写法。
    if (/simple\.v1\+json/.test(req.headers.accept ?? "")) return void res.writeHead(200, { "content-type": "application/vnd.pypi.simple.v1+json" }).end(JSON.stringify(found));
    res.writeHead(200, { "content-type": "text/html" }).end(`<!DOCTYPE html><html><body>${found.files.map(({ filename, url, hashes }) => `<a href="${url}#sha256=${hashes.sha256}">${filename}</a>`).join("")}</body></html>`);
  });
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  return {
    asked, publish, env: { JIANSHI_PYPI: `${HOST}simple/`, HTTP_PROXY: `http://127.0.0.1:${site.address().port}` },
    close: () => { site.close(); site.closeAllConnections(); },
  };
}

/** 开一个项目，选好文件夹。work 用来派活。 */
export async function openProject(app, folder) {
  writeFileSync(join(app.home, "pick"), folder);
  const { id } = await app.json("/api/boards", { topic: "T" });
  const B = `/api/boards/${id}`;
  await app.json(`${B}/folder`);
  const go = async (path, body) => { const response = await app.post(B + path, body); return response.ok ? null : response.json(); };
  let count = 0;
  /** 派一件事，等它做完。code 是假 AI 要运行的代码，more 是另外要告诉后台的，wait 为 false 时不等。 */
  const work = async (code, model = "claude-sonnet-5-6", more = {}, wait = true) => {
    const { ideas } = await app.json(`${B}/ideas`, { text: `事${++count}` });
    const idea = ideas.at(-1).id;
    const failed = await go("/jobs", { idea, model, text: `脚本:${code}`, ...more });
    if (failed) throw new Error(JSON.stringify(failed));
    const mine = ({ jobs }) => jobs.find((job) => job.idea_id === idea);
    const watching = await app.watch(id); // 每件事自己看着，同时等几件也不会抢
    await watching.until((data) => (wait ? ["ready", "stopped"].includes(mine(data)?.status) : mine(data)));
    const job = () => mine(watching.data);
    const until = (ready) => watching.until((data) => ready(mine(data)));
    return {
      id: job().id, dir: join(app.dir, "jobs", job().id), job, until,
      act: (action, body) => go(`/jobs/${job().id}/${action}`, body),
      /** 开预览，返回网址；起不来就返回原因。 */
      preview: async (install = false) => {
        const refused = await go(`/jobs/${job().id}/preview`, { install });
        if (refused) return refused;
        await until((one) => one.tryout.doing === "on" || (!one.tryout.doing && one.tryout.error));
        const { url, error } = job().tryout;
        return url ?? error;
      },
    };
  };
  /** 打开项目现在的样子。没打开就返回 needs 或者报错，打开了返回网址，起不来返回原因。 */
  const open = async (install = false) => {
    const answer = await app.json(`${B}/open`, { install });
    if (answer.error || answer.needs) return answer;
    const watching = await app.watch(id); // 现在才开始看，不然看到的是重新打开之前的
    try {
      const { opened } = await watching.until(({ opened: now }) => now.doing === "on" || (!now.doing && now.error));
      return opened.url ?? opened.error;
    } finally {
      watching.close();
    }
  };
  const opened = async () => (await app.get(B)).opened;
  return { id, B, work, open, opened, close: () => app.json(`${B}/close`) };
}

/** 渐识渐行为装依赖和预览启动的程序，现在还有哪些。folder 是这一组检查的数据文件夹。 */
export function leftovers(folder) {
  const read = (file, args) => spawnSync(file, args, { encoding: "utf8", maxBuffer: 50_000_000 }).stdout;
  const tag = createHash("sha256").update(folder).digest("hex").slice(0, 12);
  const marked = read("/bin/ps", ["-Aww", "-E", "-o", "pid=,command="]).split("\n").filter((line) => line.includes(`JIANSHI_RUN=${tag}`));
  const here = read("/usr/sbin/lsof", ["-w", "-a", "-u", String(process.getuid()), "-d", "cwd", "-Fpn"]).split(/^p/m).filter((part) => /^n(.*)$/m.test(part) && ["jobs", "projects"].some((name) => part.includes(`\nn${folder}/${name}/`)));
  return new Set([...marked, ...here].map((line) => Number.parseInt(line, 10))).size;
}

// ---------- 动手时开本机的服务（见 src/sandbox.ts 的 openPorts） ----------

/** 该行得通的：自己开一个服务，另一个程序去连。Node 和 Python 各来一次，见 TALKED。 */
export const TALKED = /服务通了[\s\S]*蟒蛇通了/;
export const TALK = `node -e 'require("http").createServer((q,r)=>{r.end("服务通了");setTimeout(()=>process.exit(),50)}).listen(3000)' & sleep 0.4; node -e 'fetch("http://localhost:3000").then(r=>r.text()).then(console.log)'; wait
python3 -c 'import socket; s=socket.create_server(("", 3001)); c,a=s.accept(); c.sendall("蟒蛇通了".encode()); c.close()' & sleep 0.5; python3 -c 'import socket; print(socket.create_connection(("localhost", 3001)).makefile(encoding="utf8").read())'; wait`;
const dial = (port) => `node -e 'require("net").connect(${port},"127.0.0.1",()=>process.exit()).on("error",()=>process.exit(1))'`;
/** 借着它往外闯，每一条都该失败。port 是外面的一个程序，pipe 是外面的一条管道。 */
export const sneaks = (port, pipe) => ({
  像连自己的服务一样连外面: dial(port), 绕开管道去连: `env -u NODE_OPTIONS ${dial(port)}`,
  绕开管道去监听: `env -u NODE_OPTIONS node -e 'require("net").createServer().listen(0,"127.0.0.1",()=>process.exit()).on("error",()=>process.exit(1))'`,
  用Python绕开管道去连: `python3 -I -c 'import socket; socket.create_connection(("127.0.0.1",${port}),3)'`, 用Python像连自己的服务一样连外面: `python3 -c 'import socket; socket.create_connection(("127.0.0.1",${port}),3)'`,
  用Python绕开管道去监听: `python3 -I -c 'import socket; socket.create_server(("127.0.0.1",0))'`,
  连外面的管道: `curl -sS -m 3 --unix-socket ${pipe} http://x/`, 写到放管道的地方外面: 'echo x > "$(dirname "$JIANSHI_PORTS")-bad"',
});
/** 外面的一条管道，有谁连过来就数一次。 */
export async function outsidePipe() {
  const path = `/private/tmp/jianshi-outside-${process.pid}.sock`;
  let knocks = 0;
  const pipe = createServer((socket) => { knocks++; socket.end("HTTP/1.0 200 OK\r\n\r\nCANARY"); });
  await new Promise((resolve) => pipe.listen(path, resolve));
  return { path, knocks: () => knocks, close: () => pipe.close() };
}
/** 动手用完后，放管道的临时文件夹有没有收拾掉。folder 是这一组检查的数据文件夹。 */
export const pipesLeft = (folder) => readdirSync("/private/tmp").filter((name) => name.startsWith(`jianshi-${createHash("sha256").update(folder).digest("hex").slice(0, 12)}-`));

export const ALL = ["claude-sonnet-5-6", "claude-opus-5-6", "gpt-6.2-sol", "gemini-4-hydrogen"];
