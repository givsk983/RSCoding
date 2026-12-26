// AI 停下来问用户、用户插话、接着上次的对话做、发通知；副本不要了，Claude Code 存的对话也跟着删。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, openProject, start } from "./lib.mjs";

const { ok, end } = checker("提问和插话");
const env = { NODE_OPTIONS: `--import=${JSON.stringify(join(import.meta.dirname, "fakes", "shell.mjs"))}` };
let app = await start("asking", 4489, { env });
const folder = join(app.home, "项目");
mkdirSync(folder);
writeFileSync(join(folder, "a.txt"), "一\n二\n三\n");
const { work, id: board } = await openProject(app, folder);
const claude = join(app.home, ".claude");
const lines = (file) => (existsSync(join(app.home, file)) ? readFileSync(join(app.home, file), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const notices = () => lines("shell.jsonl").filter(({ type }) => type === "notify");
const calls = () => app.calls().filter(({ args }) => args.includes("--permission-mode"));
/** 最后一次叫 Claude Code：说了什么，用的哪段对话。 */
const lastCall = () => {
  const { args, text } = calls().at(-1);
  const after = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  return { args, input: JSON.parse(text), fresh: after("--session-id"), resumed: after("--resume") };
};
const mark = (value) => `【要问你】${typeof value === "string" ? value : JSON.stringify(value)}`;
const say = (text) => `say2(${JSON.stringify(text)});`;
const sidebar = async () => (await app.get("/api/state")).boards[0];
const turns = (n) => (job) => job.turns.length === n && job.status !== "running";

// ---------- 停下来问，回答后接着做 ----------
const one = await work(`w("half.txt","1");${say(`两种都行，日历更直观。\n\n${mark({ question: "记账要用哪一种样子？", options: ["日历", "列表", "日历", ""] })}`)}`);
const { asking, status, error, changes } = one.job();
ok(status === "stopped" && !error && asking?.text === "记账要用哪一种样子？", "停下来问用户", one.job());
ok(asking.options.join() === "日历,列表" && asking.note === "两种都行，日历更直观。", "选法不重复，也带上说明", asking);
ok(changes.map(({ path }) => path).join() === "half.txt" && !existsSync(join(folder, "half.txt")), "做到一半的留在副本里");
ok((await one.act("apply"))?.error === "job_changed", "没回答之前不能采用");
const item = await sidebar();
ok(item.asking === 1 && item.stopped === 0 && item.ready === 0, "侧栏单独数出来", item);
ok(notices().at(-1)?.title === "有件事要问你：事1" && notices().at(-1).body === "记账要用哪一种样子？" && notices().at(-1).board === board, "发通知，写着问题", notices());
const began = lastCall();
ok(began.fresh && !began.args.includes("--no-session-persistence") && began.input.task === "事1", "第一次是新的对话", began.args);

await one.act("continue", { text: "日历" });
await one.until(turns(2));
const answered = lastCall();
ok(answered.resumed === began.fresh && JSON.stringify(answered.input) === '{"request":"日历","answering":"记账要用哪一种样子？","look":true}', "接着那段对话，只带回答", answered.input);
ok(one.job().status === "ready" && !one.job().asking && one.job().changes.some(({ path }) => path === "half.txt"), "接着做完，之前的还在", one.job());
ok(notices().at(-1).title === "做完了：事1", "做完发通知", notices().at(-1));
/** 放管道的临时文件夹每次都换名字，不算。 */
const settingsOf = (args) => args[args.indexOf("--settings") + 1].replace(/jianshi-[0-9a-f]{12}-\w+/g, "管道");
const strict = (args) => args.filter((arg) => /^--(tools|permission|settings|safe-mode|setting-sources|strict|disallowed)/.test(arg)).join();
ok([began, answered].every(({ args }) => args[args.indexOf("--system-prompt-snapshot") + 1] === "off"), "说明变了，接着做时也用新的");
ok(strict(answered.args) === strict(began.args) && settingsOf(answered.args) === settingsOf(began.args) && began.args[began.args.indexOf("--permission-mode") + 1] === "auto", "接着做时，限制一样不少");

// 没按格式写
const two = await work(say(mark("要不要登录？")));
ok(two.job().asking?.text === "要不要登录？" && !two.job().asking.options.length, "没按格式写的也看得懂", two.job().asking);
await app.drive(board, "round", { text: "聊聊", seats: ["claude-sonnet-5-6"] });
const { work: seen } = JSON.parse(app.calls().filter(({ text }) => text.includes('"discussion"')).at(-1).text);
ok(seen.some(({ task, state }) => task === "事2" && state === "停下来问用户：要不要登录？"), "在座的 AI 也知道它在问什么", seen);
await two.act("continue", { text: `脚本:${say(mark({ question: "长".repeat(300), options: ["1", "2", "3", "4", "5"] }))}` });
await two.until(turns(2));
ok([...two.job().asking.text].length === 200 && two.job().asking.options.length === 4, "太长的截短，能接着再问", two.job().asking);

// ---------- 插话 ----------
await one.act("continue", { text: '脚本:w(H+"/进行中","");await until("不会有")' });
await one.until(({ status }) => status === "running");
while (!existsSync(join(app.home, "进行中"))) await new Promise((resolve) => setTimeout(resolve, 20));
const before = notices().length;
ok((await one.act("say", { text: "" }))?.error === "job_changed", "空的不算插话");
ok(await one.act("say", { text: "先别管手机版" }) === null, "能插话");
await one.until(turns(4));
const cut = lastCall();
ok(cut.resumed === began.fresh && cut.input.request === "先别管手机版" && cut.input.interrupted === true, "停下手里的，带着这句话接着做", cut.input);
ok(one.job().status === "ready" && one.job().turns[2].summary === "" && notices().length === before + 1, "只在最后做完时发一次通知", notices().slice(before));
ok((await one.act("say", { text: "晚了" }))?.error === "job_changed", "做完了就不能插话");

// 用户自己停下的不发通知；停下后接着做，还是那段对话
await one.act("continue", { text: "慢" });
await one.until(({ status, steps }) => status === "running" && steps.length > 1);
const quiet = notices().length;
await one.act("stop");
await one.until(turns(5));
ok(one.job().status === "stopped" && !one.job().asking && notices().length === quiet, "自己停下的不发通知");

// ---------- 关掉重开、对话找不到了 ----------
await one.act("continue", { text: "慢" });
await one.until(({ status, steps }) => status === "running" && steps.length > 1);
await app.stop();
const stray = "22222222-2222-4222-8222-222222222222";
mkdirSync(join(app.dir, "jobs", "没人要的"), { recursive: true });
writeFileSync(join(app.dir, "jobs", "没人要的", "session.txt"), `${stray}\n../../外面\n`);
for (const place of ["file-history", "session-env"]) mkdirSync(join(claude, place, stray), { recursive: true });
mkdirSync(join(app.home, "外面"));
mkdirSync(join(claude, "projects", "别处"), { recursive: true });
writeFileSync(join(claude, "projects", "别处", "自己的.jsonl"), "用户自己的");
writeFileSync(join(claude, "projects", "别处", `${stray}.jsonl`), "x");
app = await start("asking", 4489, { env, data: app.dir });
const post = (id, action, body) => app.post(`/api/boards/${board}/jobs/${id}/${action}`, body);
const watching = await app.watch(board);
const find = (id) => watching.data.jobs.find((job) => job.id === id);
const done = (id, n) => watching.until(() => turns(n)(find(id)));
ok(find(one.id).error === "interrupted" && find(two.id).asking, "重开后，问题还在等着", find(two.id));
await post(one.id, "continue", { text: "接着" });
await done(one.id, 7);
ok(lastCall().resumed === began.fresh && lastCall().input.interrupted, "关掉重开，也能接着做", lastCall().input);
for (let i = 0; i < 60 && existsSync(join(app.dir, "jobs", "没人要的")); i++) await new Promise((resolve) => setTimeout(resolve, 50));
ok(!existsSync(join(claude, "file-history", stray)) && !existsSync(join(claude, "projects", "别处", `${stray}.jsonl`)), "没人要的副本，对话也清掉");
ok(existsSync(join(claude, "projects", "别处", "自己的.jsonl")) && existsSync(join(app.home, "外面")), "用户自己的对话不碰");

for (const name of readdirSync(join(claude, "projects"))) if (name !== "别处") rmSync(join(claude, "projects", name), { recursive: true });
await post(two.id, "continue", { text: "不要登录" });
await done(two.id, 3);
const anew = lastCall();
ok(anew.fresh && !anew.resumed && anew.input.task === "事2" && anew.input.request === "不要登录" && anew.input.earlier[0].asked === "要不要登录？", "对话找不到了，就从头交代一遍", anew.input);
ok(find(two.id).status === "ready" && !find(two.id).error, "用户看不出差别", find(two.id));

// ---------- 撞车后换了副本，对话还接得上 ----------
await post(two.id, "continue", { text: '脚本:w("a.txt","一\\n二\\n乙\\n")' });
await done(two.id, 4);
writeFileSync(join(folder, "a.txt"), "一\n二\n我改的\n");
ok((await (await post(two.id, "apply")).json()).error === "job_conflict", "撞车了");
writeFileSync(join(app.home, "merge-mode"), "ask");
await post(two.id, "merge");
await done(two.id, 5);
ok(lastCall().resumed === anew.fresh && lastCall().input.merge?.length === 1, "合的时候，记得自己做过什么", lastCall().input);
ok(find(two.id).asking?.text === "留哪一边？" && !find(two.id).error, "合的时候也能问", find(two.id));
rmSync(join(app.home, "merge-mode"));
await post(two.id, "continue", { text: "都留着" });
await done(two.id, 6);
ok(lastCall().input.answering === "留哪一边？" && lastCall().input.merge?.length === 1 && find(two.id).status === "ready", "回答后接着合", lastCall().input);

// ---------- 不要了，对话跟着删 ----------
const left = (id) => ["file-history", "session-env"].some((place) => existsSync(join(claude, place, id)))
  || readdirSync(join(claude, "projects")).some((name) => existsSync(join(claude, "projects", name, `${id}.jsonl`)));
const used = readFileSync(join(app.dir, "jobs", two.id, "session.txt"), "utf8").trim().split("\n");
ok(used.length === 2 && used.at(-1) === anew.fresh && left(anew.fresh), "用过的编号都记着", used);
await post(two.id, "discard");
ok(!used.some(left), "不要了，存的对话也删掉");
ok(existsSync(join(claude, "session-env", began.fresh)), "别的事的对话还在");
await app.post(`/api/boards/${board}/delete`);
for (let i = 0; i < 60 && left(began.fresh); i++) await new Promise((resolve) => setTimeout(resolve, 50));
ok(!left(began.fresh) && readdirSync(join(claude, "projects")).join() === "别处", "删掉项目，也一起删", readdirSync(join(claude, "projects")));
ok(!/Error/.test(app.log()), "后台无报错", app.log());
watching.close();
await app.stop();
end();
