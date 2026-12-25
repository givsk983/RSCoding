// 每组检查都用它：在一个临时文件夹里启动真的后台，AI 全换成假的，不花额度，也碰不到用户的数据。
import { spawn } from "node:child_process";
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

/** 等太久没有新变化就当作卡住。 */
const WAIT_MS = Number(process.env.T_WAIT ?? 9000);

/** 假的个人文件夹，里面有假的 claude、agy、open 和 osascript。 */
function makeHome(home) {
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  for (const name of ["claude.mjs", "agy.mjs", "open", "osascript"]) cpSync(join(fakes, name), join(bin, name));
  for (const name of ["claude", "agy"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/${name}.mjs" "$@"\n`);
  }
  for (const name of ["claude", "agy", "open", "osascript"]) chmodSync(join(bin, name), 0o755);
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

export const ALL = ["claude-sonnet-5-6", "claude-opus-5-6", "gpt-6.2-sol", "gemini-4-hydrogen"];
