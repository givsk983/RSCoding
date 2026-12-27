// Claude 用自带的工具时，后台这一半：做到一半停下来问用户，回答了接着做；换回以前的接法。AI 是假的，真的程序在 claude-own*.mjs 里。
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, leftovers, openProject, start } from "./lib.mjs";

const { ok, end } = checker("Claude 停下来问用户");
const env = { NODE_OPTIONS: `--import=${JSON.stringify(join(import.meta.dirname, "fakes", "shell.mjs"))}` };
let app = await start("own", 4561, { env });
const folder = join(app.home, "项目");
mkdirSync(folder);
writeFileSync(join(folder, "a.txt"), "一\n");
const { work, id: board, B } = await openProject(app, folder);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lines = (file) => (existsSync(join(app.home, file)) ? readFileSync(join(app.home, file), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const notices = () => lines("shell.jsonl").filter(({ type }) => type === "notify");
const last = () => app.calls().filter(({ args }) => args.includes("--permission-mode")).at(-1);
const pends = (job) => job.pending;
const done = ({ status }) => status !== "running";
const ONE = 'const a=await ask(["放哪边？",["左边","右边"]]);last=a.behavior+"："+(a.message??a.updatedInput.answers["放哪边？"]);';
const PERMIT = 'const a=await permit("rm -rf ~/x");last=a.behavior+"："+(a.message??a.updatedInput.command);';
const summary = (one) => one.job().turns.at(-1).summary;
const switchTo = (own, origin) => app.post("/api/claude/hands", { own }, origin);
const claudeOwn = async () => (await app.get("/api/state")).claudeOwn;

// ---------- 问一个问题 ----------
const one = await work(`w("half.txt","1");await sleep(300);${ONE}`, undefined, {}, false);
await one.until(pends);
const { pending, status, asking } = one.job();
ok(status === "running" && !asking && pending.kind === "questions" && JSON.stringify(pending.questions) === '[{"text":"放哪边？","many":false,"options":[{"label":"左边","note":"左边的说明"},{"label":"右边","note":"右边的说明"}]}]', "停在那里等，问题、选项和说明都有", one.job());
const sidebar = (await app.get("/api/state")).boards.find(({ id }) => id === board);
ok(sidebar.asking === 1 && sidebar.running === 0, "侧栏算它在问你，不算在忙", sidebar);
ok(notices().at(-1)?.title === "有件事要问你：事1" && notices().at(-1).body === "放哪边？" && notices().at(-1).board === board, "发通知，写着问题", notices());
ok((await one.act("apply"))?.error === "job_changed" && (await one.act("answer", { answer: { id: "不是这个", allow: true, answers: ["左边"] } }))?.error === "job_changed", "没回答之前不能采用，答错了地方不算");
ok((await one.act("answer", { answer: { id: pending.id, allow: true, answers: [""] } }))?.error === "ask_unanswered" && one.job().pending, "没选的不算回答");
const { spent } = (await app.get(B)).jobs[0];
await wait(1500);
ok((await app.get(B)).jobs[0].spent - spent < 200, "等用户的时候不算它用的时间", [(await app.get(B)).jobs[0].spent, spent]);
ok(await one.act("answer", { answer: { id: pending.id, allow: true, answers: ["左边"] } }) === null, "收到回答");
await one.until(done);
ok(one.job().status === "ready" && summary(one) === "allow：左边" && one.job().turns.length === 1 && !one.job().pending && one.job().changes.length === 1, "它拿到回答，接着做完，不用重新开始", one.job());
const talk = async (job) => (await app.json(`${B}/jobs/${job.id}/log`)).turns.at(-1).log.filter(({ kind }) => ["ask", "reply"].includes(kind)).map(({ kind, detail }) => `${kind}:${detail}`);
ok((await talk(one)).join("|") === "ask:放哪边？|reply:左边", "问过什么、怎么答的，记在对话里", await talk(one));
ok((await one.act("answer", { answer: { id: pending.id, allow: true, answers: ["右边"] } }))?.error === "job_changed", "答晚了的不算");

// ---------- 几个问题一起问，和直接打字 ----------
const two = await work('const a=await ask(["放哪边？",["左","右"]],["什么颜色？",["黑","白"],true]);last=JSON.stringify(a.updatedInput?.answers??a.message);', undefined, {}, false);
await two.until(pends);
ok((await two.act("answer", { answer: { id: two.job().pending.id, allow: true, answers: ["左"] } }))?.error === "ask_unanswered", "少答一个不行");
await two.act("answer", { answer: { id: two.job().pending.id, allow: true, answers: ["左", "黑、白"] } });
await two.until(done);
ok(summary(two) === '{"放哪边？":"左","什么颜色？":"黑、白"}' && (await talk(two))[1] === "reply:放哪边？ 左\n什么颜色？ 黑、白", "几个问题各有各的回答", [summary(two), await talk(two)]);
const typed = await work(ONE, undefined, {}, false);
await typed.until(pends);
await typed.act("say", { text: "放中间" });
await typed.until(done);
ok(summary(typed) === "allow：放中间" && typed.job().turns.length === 1, "直接打字也是回答，不会打断它", typed.job().turns);

// ---------- 要用户点头 ----------
const permit = await work(PERMIT, undefined, {}, false);
await permit.until(pends);
ok(JSON.stringify({ ...permit.job().pending, id: 0 }) === '{"id":0,"kind":"permit","why":"sandbox","title":"试一步","detail":"rm -rf ~/x"}' && notices().at(-1).title.startsWith("要你点个头"), "写明为什么要问、是什么命令", permit.job().pending);
await permit.act("answer", { answer: { id: permit.job().pending.id } });
await permit.until(done);
ok(/^deny：用户没有同意这一步/.test(summary(permit)) && (await talk(permit))[1] === "reply:不允许", "没说允许，就是不允许", [summary(permit), await talk(permit)]);
const yes = await work(PERMIT, undefined, {}, false);
await yes.until(pends);
await yes.act("answer", { answer: { id: yes.job().pending.id, allow: true } });
await yes.until(done);
ok(summary(yes) === "allow：rm -rf ~/x" && (await talk(yes))[1] === "reply:允许这一次", "允许了，照原样的命令做", [summary(yes), await talk(yes)]);
const worded = await work(PERMIT, undefined, {}, false);
await worded.until(pends);
await worded.act("say", { text: "好的，但是别删" });
await worded.until(done);
ok(/^deny：.*好的，但是别删/.test(summary(worded)), "要点头的，打字不算允许，话带给它", summary(worded));

// ---------- 等着的时候 ----------
const waits = [];
for (let i = 0; i < 3; i++) waits.push(await work(ONE, undefined, {}, false));
for (const each of waits) await each.until(pends);
const extra = await work('w("c.txt","1")');
ok(extra.job().status === "ready", "在等用户的，不占“同时干活”的名额", extra.job());
await waits[0].act("stop");
await waits[0].until(done);
ok(waits[0].job().status === "stopped" && !waits[0].job().pending, "等的时候可以停下", waits[0].job());
await waits[1].act("say", { text: '看这张 脚本:last="看了"+pictures.length', images: [readFileSync(join(import.meta.dirname, "fakes", "dot.jpg")).toString("base64")] });
await waits[1].until(({ turns, status: now }) => turns.length === 2 && now === "ready");
ok(summary(waits[1]) === "看了1", "带着图说的，停下来重新看", waits[1].job().turns);
await app.stop();
ok(!leftovers(app.dir), "关掉 app，等着的也停了", leftovers(app.dir));
app = await start("own", 4561, { data: app.dir, env });
const again = (await app.get(B)).jobs.find(({ id }) => id === waits[2].id);
ok(again.status === "stopped" && !again.pending, "重新打开，不会还挂着答不了的问题", again);

// ---------- 换接法 ----------
ok(await claudeOwn() === true, "默认用自带的工具");
ok((await switchTo(false, "http://evil.example")).status === 403 && await claudeOwn() === true, "别的网页换不了");
const project = await openProject(app, folder);
const old = await project.work('w("d.txt","1");last="一"');
ok(last().args.includes("auto") && old.job().turns[0].own === true && /AskUserQuestion/.test(last().sys), "用自带工具的那份说明", last().args);
const keeps = () => readdirSync(join(app.dir, "projects")).filter((name) => existsSync(join(app.dir, "projects", name, "keep"))).length;
ok(keeps() === 1, "工具的缓存，每个项目一份", keeps());
for (const provider of ["chatgpt", "gemini"]) await app.post("/api/online", { provider, on: false });
ok((await switchTo(false)).ok && await claudeOwn() === false, "能换回以前的接法");
for (let i = 0; i < 100 && keeps(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
ok(!keeps(), "三家都用不着了，缓存就删掉", keeps());
await old.act("continue", { text: '脚本:last=JSON.stringify([input.earlier?.length,input.notice])' });
await old.until(({ turns, status: now }) => turns.length === 2 && done({ status: now }));
ok(last().args[last().args.indexOf("--tools") + 1] === "" && !last().args.includes("--resume") && old.job().turns.at(-1).summary === "[1,null]" && !old.job().turns[1].own, "接着做的，换成以前的工具，从头交代一遍", [last().args, old.job().turns]);
await switchTo(true);
await old.act("continue", { text: "脚本:last=JSON.stringify([input.earlier?.length,input.notice])" });
await old.until(({ turns, status: now }) => turns.length === 3 && done({ status: now }));
ok(last().args.includes("auto") && old.job().turns.at(-1).summary === "[2,null]", "又换回来，也是一样", old.job().turns.at(-1));
await app.post(`${project.B}/wide`, { on: true });
const free = await project.work('last="好"');
ok(last().args.includes("auto") && !free.job().turns[0].wide && !/放开干活/.test(last().sys), "“放开干活”不影响它", free.job().turns);
writeFileSync(join(app.home, "no-auto"), "");
const none = await project.work('last="不该做"');
ok(none.job().status === "stopped" && none.job().error === "claude_no_auto", "用不了自动审查，就停下说明白，不会没人看着就做", none.job());
ok(!/Error/.test(app.log().replaceAll("ProviderError", "")), "后台无报错", app.log());
await app.stop();
end();
