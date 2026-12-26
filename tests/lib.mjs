// 每组检查都用它：在一个临时文件夹里启动真的后台，AI 全换成假的，不花额度，也碰不到用户的数据。
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const fakes = join(import.meta.dirname, "fakes");
/** 渐识渐行的源代码在哪里。 */
export const APP = join(import.meta.dirname, "..");
const server = join(APP, "src", "server.ts");

/** 临时文件夹。不能用系统默认的那个，它在 /private/var 里，渐识渐行不许把那里当项目。 */
const base = process.env.JIANSHI_TEST_DIR ?? "/tmp/jianshi-check";
mkdirSync(base, { recursive: true });
export const root = realpathSync(base);

/** 等太久没有新变化就当作卡住。几十组一起跑时电脑很忙，等得太短会误报。 */
const WAIT_MS = Number(process.env.T_WAIT ?? 20_000);

/** 假的个人文件夹，里面有假的 claude、codex、agy、open 和 osascript。 */
function makeHome(home) {
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["claude.mjs", "codex.mjs", "agy.mjs", "open", "osascript"]) cpSync(join(fakes, name), join(bin, name));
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

/** 启动后台。传了 data 就接着用那份数据，不传就从空的开始。mode 是假 agy 的表现。 */
export async function start(name, port, { mode, env = {}, data } = {}) {
  const home = join(root, name, "home");
  const dir = data ?? prepare(name).dir;
  if (mode) writeFileSync(join(home, "agy-mode"), mode);
  const p = spawn(process.execPath, ["--import", join(fakes, "network.mjs"), server], {
    env: {
      PATH: `${home}/.local/bin:/usr/bin:/bin`, HOME: home, PORT: String(port), JIANSHI_DATA_DIR: dir, JIANSHI_NO_OPEN: "1",
      GEMINI_API_KEY: "must-not-leak", ANTHROPIC_API_KEY: "must-not-leak", ...env,
    },
  });
  running.add(p);
  const exited = new Promise((resolve) => p.on("close", resolve)).finally(() => running.delete(p));
  let log = "";
  p.stdout.on("data", (chunk) => { log += chunk; });
  p.stderr.on("data", (chunk) => { log += chunk; });

  const O = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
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

/** 开一个项目，选好文件夹。work 用来派活。 */
export async function openProject(app, folder) {
  writeFileSync(join(app.home, "pick"), folder);
  const { id } = await app.json("/api/boards", { topic: "T" });
  const B = `/api/boards/${id}`;
  await app.json(`${B}/folder`);
  const go = async (path, body) => { const response = await app.post(B + path, body); return response.ok ? null : response.json(); };
  let count = 0;
  /** 派一件事，等它做完。code 是假 AI 要运行的代码。 */
  const work = async (code) => {
    const { ideas } = await app.json(`${B}/ideas`, { text: `事${++count}` });
    const idea = ideas.at(-1).id;
    const failed = await go("/jobs", { idea, model: "claude-sonnet-5-6", text: `脚本:${code}` });
    if (failed) throw new Error(JSON.stringify(failed));
    const mine = ({ jobs }) => jobs.find((job) => job.idea_id === idea);
    const watching = await app.watch(id); // 每件事自己看着，同时等几件也不会抢
    await watching.until((data) => ["ready", "stopped"].includes(mine(data)?.status));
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
  return { id, B, work };
}

/** 渐识渐行为装依赖和预览启动的程序，现在还有哪些。folder 是这一组检查的数据文件夹。 */
export function leftovers(folder) {
  const read = (file, args) => spawnSync(file, args, { encoding: "utf8", maxBuffer: 50_000_000 }).stdout;
  const tag = createHash("sha256").update(folder).digest("hex").slice(0, 12);
  const marked = read("/bin/ps", ["-Aww", "-E", "-o", "pid=,command="]).split("\n").filter((line) => line.includes(`JIANSHI_RUN=${tag}`));
  const here = read("/usr/sbin/lsof", ["-w", "-a", "-u", String(process.getuid()), "-d", "cwd", "-Fpn"]).split(/^p/m).filter((part) => part.includes(`\nn${folder}/jobs/`));
  return new Set([...marked, ...here].map((line) => Number.parseInt(line, 10))).size;
}

export const ALL = ["claude-sonnet-5-6", "claude-opus-5-6", "gpt-6.2-sol", "gemini-4-hydrogen"];
