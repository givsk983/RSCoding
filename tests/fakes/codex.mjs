#!/usr/bin/env node
// 假的 Codex。它也关在沙盒里，所以记录只能写进自己的文件夹；表现（codex-mode）放在它旁边，读得到。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const beside = join(import.meta.dirname, "..", "codex-mode");
const args = process.argv.slice(2);
const mode = existsSync(beside) ? readFileSync(beside, "utf8").trim() : "";
const own = process.env.CODEX_HOME;
const out = (event) => console.log(JSON.stringify(event));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (mode === "broken") { console.error("Error: unknown configuration field"); process.exit(1); }

let input = "";
for await (const chunk of process.stdin) input += chunk;
input = JSON.parse(input);
const config = readFileSync(`${own}/config.toml`, "utf8");
appendFileSync(`${own}/calls.jsonl`, `${JSON.stringify({ at: Date.now(), args, input, config, env: process.env })}\n`);

const resumed = args.includes("resume") ? args[args.indexOf("resume") + 1] : undefined;
const id = resumed ?? randomUUID();
mkdirSync(`${own}/sessions`, { recursive: true });
if (resumed && !existsSync(`${own}/sessions/${id}`)) {
  console.error(`Error: thread/resume: thread/resume failed: no rollout found for thread id ${id} (code -32600)`);
  process.exit(1);
}
writeFileSync(`${own}/sessions/${id}`, "");
out({ type: "thread.started", thread_id: id });
out({ type: "turn.started" });

const w = writeFileSync, r = readFileSync;
const say = (text) => out({ type: "item.completed", item: { type: "agent_message", text } });
const run = (command) => out({ type: "item.started", item: { type: "command_execution", command, status: "in_progress" } });
const edit = (...paths) => out({ type: "item.started", item: { type: "file_change", changes: paths.map((path) => ({ path: join(process.cwd(), path), kind: "update" })) } });
const fail = (message) => { out({ type: "error", message }); out({ type: "turn.failed", error: { message } }); process.exit(1); };
let last = "GPT 做好了。";
if (input.request?.includes("脚本:")) await eval(`(async()=>{${input.request.split("脚本:")[1]}})()`);
else w("gpt.txt", `${input.request}\n`);
say(last);
out({ type: "turn.completed", usage: {} });
