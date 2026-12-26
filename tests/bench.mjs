// 工作台要靠后台做到的：每次说过的话、做过的步骤、发过的图都留得住，关掉再打开还在；插话马上看得见，没来得及看的下次一起告诉它；图送到 AI 手里，别的 AI 看不到。
// 页面本身在 bench-page.mjs 里点；GPT 收图在 codex.mjs，Gemini 不收图在 gemini-work.mjs，真的程序收不收得到图在 claude-limits.mjs 和 codex-limits.mjs。
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, openProject, start } from "./lib.mjs";

const { ok, end } = checker("工作台");
const env = { NODE_OPTIONS: `--import=${JSON.stringify(join(import.meta.dirname, "fakes", "shell.mjs"))}` };
let app = await start("bench", 4521, { env });
const folder = join(app.home, "网页");
mkdirSync(folder);
writeFileSync(join(folder, "index.html"), "<h1>旧</h1>");
const { work, id: board, B } = await openProject(app, folder);
const DOT = readFileSync(join(import.meta.dirname, "fakes", "dot.jpg"));
const jpeg = DOT.toString("base64");
/** 每张图都不一样，才看得出有没有送错。 */
const shot = (n) => Buffer.concat([DOT, Buffer.from(`第${n}张`)]).toString("base64");
const log = async (id) => (await app.json(`${B}/jobs/${id}/log`)).turns;
const words = (list) => list.map(({ kind, detail }) => `${kind}:${detail}`);
const calls = () => app.calls().filter(({ args }) => args.includes("--permission-mode"));
const lastCall = () => { const { text, pictures } = calls().at(-1); return { input: JSON.parse(text), pictures }; };
const turns = (n) => (job) => job.turns.length === n && job.status !== "running";
const until = async (file) => { while (!existsSync(join(app.home, file))) await new Promise((resolve) => setTimeout(resolve, 20)); };

// ---------- 派活 ----------
const { ideas } = await app.json(`${B}/ideas`, { text: "看编号" });
const sent = await app.json(`${B}/jobs`, { idea: ideas.at(-1).id, model: "claude-sonnet-5-6", text: "x" });
const first = await app.watch(board);
await first.until(({ jobs }) => jobs.find(({ id }) => id === sent.id)?.status === "ready");
ok(/^[\w-]{36}$/.test(sent.id) && first.data.jobs[0].id === sent.id, "派出去就知道是哪一件，好直接打开它的工作台", sent);
first.close();

// ---------- 说过的、做过的都留着 ----------
const one = await work('text("我先看看。");tool("Read",{file_path:cwd+"/index.html"});tool("Edit",{file_path:cwd+"/index.html"});await sleep(30);text("改好标题了，再检查一遍。\\n【问题】{\\"kind\\":\\"found\\",\\"title\\":\\"按钮点不动\\",\\"detail\\":\\"\\"}");tool("Bash",{command:"x",description:"检查一遍"});w("index.html","<h1>新</h1>");await sleep(30);last="做好了：标题换掉了。";text(last)');
const [kept] = await log(one.id);
ok(words(kept.log).join("|") === "read:index.html|say:我先看看。|read:index.html|edit:index.html|say:改好标题了，再检查一遍。|run:检查一遍" && !kept.images.length, "说的话和步骤按先后留着，记号去掉，最后那段不写两遍", words(kept.log));
ok(one.job().turns[0].summary === "做好了：标题换掉了。" && one.job().turns[0].model === "claude-sonnet-5-6" && !("log" in one.job().turns[0]), "总结照旧，也记着是谁做的；以前的记录要看时才取", one.job().turns);
const notice = readFileSync(join(app.home, "shell.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter(({ type }) => type === "notify").at(-1);
ok(notice.board === board && notice.job === one.id, "系统通知带着是哪一件，点了直接进它的工作台", notice);
const outside = await app.watch(board);
const other = await app.json("/api/boards", { topic: "别的项目" });
ok((await app.post(`/api/boards/${other.id}/jobs/${one.id}/log`)).status === 404, "从别的项目看不到这件事的记录");

// 正在做的时候就看得到
await one.act("continue", { text: '脚本:text("第二次开始了");w(H+"/到了","");await until("放行");last="好"' });
await until("到了");
await outside.until(({ jobs }) => jobs.find(({ id }) => id === one.id).steps.some(({ detail }) => detail === "第二次开始了"));
ok(words((await log(one.id))[1].log).includes("say:第二次开始了"), "正在说的话马上看得到，中途打开也看得到");

// ---------- 插话 ----------
await one.act("say", { text: "先别管手机版 脚本:text(\"明白\");w(H+\"/又到了\",\"\");await until(\"放行\")", images: [shot(1)] });
await one.until(({ saying, turns: { length } }) => saying || length === 3);
ok((one.job().saying?.pictures === 1 || one.job().turns.length === 3), "刚插的话，它停下来之前就看得到", one.job());
await until("又到了");
const cut = await log(one.id);
ok(words(cut[1].log).includes("say:第二次开始了") && one.job().turns[1].summary === "", "被打断的那次，说过的也留着", cut[1]);
ok(lastCall().input.request.startsWith("先别管手机版") && lastCall().input.interrupted === true && lastCall().input.pictures.join() === "1" && lastCall().pictures.join() === shot(1), "插话时发的图一起给它看", lastCall().input);

// 刚插完话就退出 app：话和图都不能丢
rmSync(join(app.home, "又到了"));
await one.act("say", { text: "字再大一点", images: [shot(2)] });
outside.close();
await app.stop();
writeFileSync(join(app.home, "放行"), "");
app = await start("bench", 4521, { env, data: app.dir });
const again = await app.watch(board);
const find = () => again.data.jobs.find(({ id }) => id === one.id);
const act = async (action, body) => { const response = await app.post(`${B}/jobs/${one.id}/${action}`, body); return response.ok ? null : response.json(); };
const settle = (n) => again.until(() => turns(n)(find()));
const reopened = await log(one.id);
ok(words(reopened[0].log).join() === words(kept.log).join() && words(reopened[1].log).includes("say:第二次开始了") && words(reopened[2].log).includes("say:明白"), "关掉再打开，说过的都还在", reopened);
ok(find().status === "stopped" && find().turns.at(-1).request === "字再大一点" && !find().turns.at(-1).heard && reopened.at(-1).images.length === 1, "刚插的话和图留着，也知道它还没看到", find().turns);
const before = find().turns.length;
await act("continue", { text: '还有，颜色浅一点 脚本:last="都改了"', images: [shot(3)] });
await settle(before + 1);
const told = lastCall();
ok(told.input.request.startsWith("字再大一点\n还有，颜色浅一点") && told.pictures.join() === [shot(2), shot(3)].join() && told.input.pictures.join() === "1,2", "它没看到的那句和图，下次一起告诉它", told.input);
ok(find().turns.at(-1).heard === true && find().turns.at(-1).summary === "都改了", "看到了就记下来", find().turns.at(-1));

// ---------- 图 ----------
await act("continue", { text: "", images: [shot(4), shot(5)] });
await settle(before + 2);
ok(lastCall().pictures.join() === [shot(4), shot(5)].join() && lastCall().input.request === "" && lastCall().input.pictures.join() === "1,2", "可以只发图，按顺序给它；以前看过的不重发", lastCall().input);
const { images } = (await log(one.id)).at(-1);
const answer = await fetch(app.O + images[0]);
ok(images.length === 2 && answer.headers.get("content-type") === "image/jpeg" && Buffer.from(await answer.arrayBuffer()).toString("base64") === shot(4), "页面上看得到发过的图", images);
const count = find().turns.length;
ok((await act("continue", { text: "x", images: ["不是图"] }))?.error === "bad_image" && (await act("continue", { text: "x", images: Array(6).fill(jpeg) }))?.error === "bad_request", "不是图的、一次太多的不收");
ok((await act("continue", { model: "gemini-4-hydrogen", effort: "high", text: "x", images: [jpeg] }))?.error === "job_image" && find().turns.length === count && find().model === "claude-sonnet-5-6", "Gemini 动手时看不了图，先说清楚，不动手", find().model);
// 原来的对话接不上了：从头交代，发过的图也要重新给
rmSync(join(app.home, ".claude", "projects"), { recursive: true });
await act("continue", { text: '接着 脚本:last="接上了"', images: [6, 7, 8, 9].map(shot) });
await settle(count + 1);
const whole = lastCall();
ok(whole.input.earlier.length === count && whole.pictures.join() === [1, 2, 3, 4, 5, 6, 7, 8, 9].map(shot).join() && whole.input.pictures.join() === "6,7,8,9"
  && whole.input.earlier[2].pictures.join() === "1" && whole.input.earlier.at(-1).pictures.join() === "4,5", "从头交代时，每张图对得上是哪次发的", whole.input);
rmSync(join(app.home, ".claude", "projects"), { recursive: true });
await act("continue", { text: '再接着 脚本:last="又接上了"', images: [10, 11, 12].map(shot) });
await settle(count + 2);
ok(lastCall().pictures.join() === [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(shot).join() && lastCall().input.pictures.join() === "8,9,10" && !lastCall().input.earlier[2].pictures, "太多了只带最近 10 张，编号跟着变", lastCall().input);

// ---------- 别的 AI 看不到 ----------
await app.drive(board, "round", { text: "大家觉得呢", seats: ["claude-sonnet-5-6"] });
const heard = app.calls().filter(({ args }) => !args.includes("--permission-mode"));
ok(heard.length && heard.every(({ text, pictures }) => !/第二次开始了|我先看看|先别管手机版|字再大一点/.test(text) && !pictures.length), "讨论里的 AI 看不到工作台里的对话和图");
const about = heard.map(({ text }) => JSON.parse(text).work).find(Boolean);
ok(about.find(({ task }) => task === "事1") && about.every((item) => Object.keys(item).join() === "task,state"), "它们照旧只知道是哪件事、做到哪了", about);

// ---------- 记录不会没完没了 ----------
await act("continue", { text: '脚本:for(let i=0;i<30;i++)text("第"+i+"段"+"长".repeat(5000));for(let i=0;i<300;i++)tool("Read",{file_path:cwd+"/"+i+".html"});text("最后一句");await sleep(100);last="长长的"' });
await settle(count + 3);
const long = (await log(one.id)).at(-1).log;
ok(long.reduce((sum, { detail }) => sum + detail.length, 0) <= 60_000 && long.length <= 200 && long.at(-1).detail === "最后一句" && long.filter(({ kind }) => kind === "say").every(({ detail }) => detail.length <= 4001), "太长的只留后面的", [long.length, long.at(-1)]);

// ---------- 成品 ----------
await act("continue", { text: '脚本:w("index.html","<h1>又新</h1>")' });
await settle(count + 4);
const preview = async () => {
  await act("preview");
  await again.until(() => find().tryout?.doing === "on" || find().tryout?.error);
  return find().tryout;
};
const shown = await preview();
ok(shown.url && shown.alone === false && !existsSync(join(app.home, "open.log")), "预览放在工作台里，不弹出浏览器", shown);
await act("continue", { text: '脚本:w("index.html","<h1>更新</h1>")' });
await settle(count + 5);
ok(find().tryout.doing === null && !await fetch(shown.url).then(() => true, () => false), "它又动手时，开着的先停下", find().tryout);
const renewed = await preview();
ok(renewed.url === shown.url && await (await fetch(renewed.url)).text() === "<h1>更新</h1>", "再开还是原来的网址，网页存在浏览器里的内容还在", renewed);
const page = await fetch(app.O);
const policy = page.headers.get("content-security-policy");
ok(/frame-src http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*(;|$)/.test(policy) && policy.includes("frame-ancestors 'none'") && policy.includes("default-src 'self'"), "页面里只能放这台电脑上的网页，别人也放不进渐识渐行", policy);

// ---------- 不要了 ----------
const pictures = (await log(one.id)).flatMap(({ images: list }) => list);
ok(await act("discard") === null && (await Promise.all(pictures.map((path) => fetch(app.O + path)))).every(({ status }) => status === 404) && pictures.length === 12, "不要了，对话和图一起删", pictures.length);
ok(!/Error/.test(app.log()), "后台无报错", app.log());
again.close();
await app.stop();
const { DatabaseSync } = await import("node:sqlite");
const db = new DatabaseSync(join(app.dir, "jianshi.db"), { readOnly: true });
ok(["job_logs", "job_images"].every((table) => db.prepare(`SELECT count(*) n FROM ${table} WHERE job_id = ?`).get(one.id).n === 0), "数据库里也不留");
db.close();
end();
