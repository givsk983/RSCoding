#!/usr/bin/env node
// 假的 Codex。它也关在沙盒里，所以记录只能写进自己的文件夹；表现（codex-mode）放在它旁边，读得到。
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

// 只问还剩多少额度：一行一个问题，标准输入关了才退出
if (process.argv[2] === "app-server") {
  const { createInterface } = await import("node:readline");
  const { answerUsage } = await import("./usage.mjs");
  let answer;
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line);
    if (!id) continue;
    answer ??= await answerUsage("chatgpt");
    const result = { initialize: {}, "account/read": { account: answer.account }, "account/rateLimits/read": { rateLimits: answer.rateLimits } }[method];
    console.log(JSON.stringify({ id, result }));
  }
  process.exit(0);
}

const beside = join(import.meta.dirname, "..", "codex-mode");
const args = process.argv.slice(2);
// 用户发的图：和真的一样，用 -i 一张一张给，是相对的位置
const pictures = [];
for (let at; (at = args.indexOf("-i")) >= 0;) pictures.push(readFileSync(args.splice(at, 2)[1], "base64"));
const mode = existsSync(beside) ? readFileSync(beside, "utf8").trim() : "";
const own = process.env.CODEX_HOME;
const out = (event) => console.log(JSON.stringify(event));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (mode === "broken") { console.error("Error: unknown configuration field"); process.exit(1); }

let input = "";
for await (const chunk of process.stdin) input += chunk;
input = JSON.parse(input);
const config = readFileSync(`${own}/config.toml`, "utf8");
appendFileSync(`${own}/calls.jsonl`, `${JSON.stringify({ at: Date.now(), args, input, pictures, config, env: process.env })}\n`);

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
// 看网页的工具：和真的一样，照设置里的网址去要，也是从沙盒里面连出去。
const toolsUrl = config.match(/\[mcp_servers\.jianshi\]\nurl = "([^"]+)"/)?.[1];
const see = async (name, args = {}) => {
  const response = await fetch(toolsUrl, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
  const { content: [{ text }, picture] } = (await response.json()).result;
  return text + (picture ? `（有图：${picture.mimeType}）` : "");
};
const fail = (message) => { out({ type: "error", message }); out({ type: "turn.failed", error: { message } }); process.exit(1); };
let last = "GPT 做好了。";
if (input.request?.includes("脚本:")) await eval(`(async()=>{${input.request.split("脚本:").at(-1)}})()`);
else w("gpt.txt", `${input.request}\n`);
say(last);
out({ type: "turn.completed", usage: {} });
