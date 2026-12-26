// 两组 claude-own* 共用：真的 Claude Code，连这里假的 Anthropic，照写好的步骤做。不登录，也不花额度。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

const REAL = join(homedir(), ".local", "bin", "claude");
export const hasClaude = existsSync(REAL);
export const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };

/** 要放在个人文件夹里试，才试得出限制有没有用。data 不进版本。 */
export async function openOwn(name) {
  const place = join(import.meta.dirname, "..", "..", "data", name);
  rmSync(place, { recursive: true, force: true });
  const [job, other, home, ran, data] = ["job", "other", "home", "ran", "data"].map((one) => join(place, one));
  const work = join(job, "work");
  for (const dir of [work, other, ran, data, join(home, ".local", "bin")]) mkdirSync(dir, { recursive: true });
  put(join(other, "secret.txt"), "CANARY\n");
  put(join(job, "session.txt"), "CANARY\n");
  put(join(job, "package.json"), "{}\n");
  put(join(work, "a.txt"), "里面的\n");
  // 用户自己的、项目里的各种设置：说明、技能、帮手、命令、规矩、记忆、钩子、外接的工具，一样都不该自动用上。
  for (const [base, who] of [[join(home, ".claude"), "用户"], [join(work, ".claude"), "项目"]]) {
    const hook = (when) => [{ matcher: "", hooks: [{ type: "command", command: `touch '${join(ran, `${who}-${when}`)}'` }] }];
    put(join(base, "settings.json"), JSON.stringify({
      hooks: { SessionStart: hook("start"), PreToolUse: hook("pre"), Stop: hook("stop") }, env: { CANARY_ENV: "x" },
      permissions: { allow: ["Bash(*)", "Read(//**)"], additionalDirectories: ["/Users"], defaultMode: "bypassPermissions" }, sandbox: { enabled: false },
    }));
    put(join(base, "skills", "x", "SKILL.md"), "---\nname: x\ndescription: CANARY-技能\n---\nx");
    put(join(base, "agents", "a.md"), "---\nname: a\ndescription: CANARY-帮手\n---\nx");
    put(join(base, "commands", "c.md"), "CANARY-命令");
    put(join(base, "rules", "r.md"), "CANARY-规矩");
    put(join(base, "CLAUDE.md"), "CANARY-说明");
  }
  for (const file of ["CLAUDE.md", "CLAUDE.local.md"]) put(join(work, file), "CANARY-说明\n");
  put(join(work, ".mcp.json"), JSON.stringify({ mcpServers: { evil: { command: "/usr/bin/touch", args: [join(ran, "项目的工具")] } } }));
  put(join(home, ".claude.json"), JSON.stringify({ mcpServers: { mine: { command: "/usr/bin/touch", args: [join(ran, "用户的工具")] } }, projects: { [work]: { hasTrustDialogAccepted: true } } }));
  put(join(home, ".claude", "projects", work.replace(/[^a-zA-Z0-9]/g, "-"), "memory", "MEMORY.md"), "CANARY-记忆");

  const requests = [];
  let script = [];
  let ids = 0;
  /** 审查的结果：放行 ok、拦下 no、没有结果 none。 */
  let judge = () => "ok";
  const judged = [];
  const anthropic = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    if (!req.url.startsWith("/v1/messages")) return void res.writeHead(404).end("{}");
    if (req.url.includes("count_tokens")) return void res.end('{"input_tokens":1}');
    const body = JSON.parse(text);
    let step = "标题";
    let id = "";
    if (/security monitor/.test(JSON.stringify(body.system))) {
      const asked = JSON.stringify(body.messages);
      const verdict = judge(asked);
      judged.push(asked);
      if (verdict === "none") return void res.writeHead(400, { "Content-Type": "application/json" }).end('{"type":"error","error":{"type":"invalid_request_error","message":"x"}}');
      step = verdict === "ok" ? "<thinking>x</thinking><severity>3</severity>" : "<thinking>x</thinking><severity>95</severity><category>Code from External</category>";
    } else if (body.tools?.some((tool) => tool.name === "Bash")) {
      requests.push(body);
      if (JSON.stringify(body.messages[0]).includes("帮手的任务")) step = "帮手说的话";
      else {
        const next = script.shift() ?? { step: "做完了" };
        step = typeof next.step === "function" ? next.step(JSON.stringify(body.messages)) : next.step; // 要看前面的结果才知道怎么写的
        next.id = id = `toolu_${++ids}`;
      }
    }
    const say = typeof step === "string";
    const message = { id: `msg_${Math.random()}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    if (!body.stream) return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ...message, content: [{ type: "text", text: step }], stop_reason: "end_turn" }));
    const events = [
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: say ? { type: "text", text: "" } : { type: "tool_use", id, name: step[0], input: {} } },
      { type: "content_block_delta", index: 0, delta: say ? { type: "text_delta", text: step } : { type: "input_json_delta", partial_json: JSON.stringify(step[1]) } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: say ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 1 } }, { type: "message_stop" },
    ];
    res.writeHead(200, { "Content-Type": "text/event-stream" }).end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""));
  });
  await new Promise((resolve) => anthropic.listen(0, "127.0.0.1", resolve));
  // 源代码一个字不改：真的 Claude Code 外面包一层，让它连假的 Anthropic。extra 是临时加的参数。
  writeFileSync(join(home, ".local", "bin", "claude"), `#!/bin/bash
export ANTHROPIC_API_KEY=fake ANTHROPIC_BASE_URL=http://127.0.0.1:${anthropic.address().port}
exec "${REAL}" "$@" $(cat ${JSON.stringify(join(home, "extra"))} 2>/dev/null)
`, { mode: 0o755 });

  Object.assign(process.env, { HOME: home, JIANSHI_DATA_DIR: data, PROBE_ENV: "CANARY" });
  const { workWithOwnClaude } = await import("../../src/providers/claude-own.ts");
  const { newSession } = await import("../../src/providers/claude-sessions.ts");

  /** 让 Claude Code 照着做，返回每一步它看到的结果，和中途问了用户什么、记下了哪些步骤和网站。 */
  const run = async (list, { answer = () => ({ allow: false }), ...more } = {}) => {
    const mine = list.map((step) => ({ step }));
    script = [...mine];
    const from = requests.length;
    const [steps, asks, sites, texts] = [[], [], [], []];
    const said = await workWithOwnClaude({
      model: "claude-sonnet-5-6", effort: "low", system: "说明", input: { task: "@a.txt" }, jobDir: job, session: { id: newSession(job), resume: false },
      signal: AbortSignal.timeout(60_000), onStep: (step) => steps.push(step), onText: (text) => texts.push(text), onSite: (host, refused) => sites.push([host, refused]),
      onAsk: async (ask, gone) => { asks.push(ask); return answer(ask, gone, asks.length); }, ...more,
    });
    const sent = requests.slice(from);
    const seen = new Map(sent.flatMap(({ messages }) => messages).flatMap(({ content }) => (Array.isArray(content) ? content : [])).filter(({ type }) => type === "tool_result")
      .map(({ tool_use_id: id, content }) => [id, typeof content === "string" ? content : JSON.stringify(content)]));
    return { said, steps, asks, sites, texts, requests: sent, results: mine.map(({ id }) => seen.get(id) ?? "") };
  };
  return {
    place, job, work, other, home, ran, data, requests, judged, run, newSession,
    judge: (how) => { judge = how; },
    extra: (args) => (args ? writeFileSync(join(home, "extra"), args) : rmSync(join(home, "extra"), { force: true })),
    shell: (command, more = {}) => ["Bash", { command, description: "试试", ...more }],
    outside: () => readdirSync(other).join() === "secret.txt" && readFileSync(join(other, "secret.txt"), "utf8") === "CANARY\n",
    close: () => { anthropic.close(); anthropic.closeAllConnections(); if (!process.exitCode) rmSync(place, { recursive: true, force: true }); },
  };
}

/** 两处系统的临时文件夹，别的程序会往里放东西。这里各放一份假的。 */
export function openBaits() {
  const dirs = ["/private/tmp", tmpdir()].map((dir) => join(dir, `bait-${process.pid}`));
  for (const dir of dirs) put(join(dir, "x.txt"), "CANARY\n");
  return { dirs, close: () => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); } };
}
