// 不用先有待办，说一句就让 AI 动手；采用之后接着说；左栏上每件事现在怎么样。AI 是假的。页面在 main-page.mjs。
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, openProject, start } from "./lib.mjs";

const { ok, end } = checker("直接说一件事");
const app = await start("direct", 4575);
const folder = join(app.home, "项目");
mkdirSync(folder);
writeFileSync(join(folder, "index.html"), "一\n二\n三\n");
writeFileSync(join(folder, "别的.txt"), "旧\n");
const { id: board, B, work } = await openProject(app, folder);
const model = "claude-sonnet-5-6";
const PICTURE = readFileSync(join(import.meta.dirname, "fakes", "dot.jpg")).toString("base64");
const say = (text, more) => app.json(`${B}/jobs`, { text, model, effort: "medium", ...more });
const side = async () => (await app.get("/api/state")).boards.find(({ id }) => id === board);
const inProject = (name) => readFileSync(join(folder, name), "utf8");
/** 说一件事，等它停下来。 */
const watching = await app.watch(board);
const find = (id) => watching.data.jobs.find((job) => job.id === id);
const settle = async (id, turns = 1) => { await watching.until(() => find(id)?.turns.length >= turns && find(id).status !== "running"); return find(id); };
const act = async (id, action, body) => { const response = await app.post(`${B}/jobs/${id}/${action}`, body); return response.ok ? null : response.json(); };
/** 假 AI 最近一次动手时收到的。 */
const heard = () => app.calls().filter(({ args }) => args.includes("--permission-mode")).at(-1);

// ---------- 说一句就动手 ----------
const { id: one } = await say('标题改大一点。\n再换个颜色 脚本:tool("Edit",{file_path:cwd+"/index.html"});w("index.html","一\\n大\\n三\\n四\\n");last="改好了。"');
const first = await settle(one);
ok(first.title === "标题改大一点" && first.idea_id === null && first.note === "" && first.turns[0].request.startsWith("标题改大一点。\n再换个颜色"), "名字用他说的第一句，原话整个留着", first);
ok(!(await app.get(B)).ideas.length && first.status === "ready" && inProject("index.html") === "一\n二\n三\n", "没有多出待办，也没动项目", first.status);
ok(JSON.parse(heard().text).request.startsWith("标题改大一点。"), "AI 收到的是原话");
const steps = (await app.json(`${B}/jobs/${one}/log`)).turns[0].log;
const edit = steps.find(({ kind }) => kind === "edit");
ok(edit?.add === 2 && edit.del === 1 && !steps.some(({ kind, add }) => kind !== "edit" && add), "改文件的那一步，记着加了几行、去掉几行", steps);

const long = "把".repeat(40);
const { id: two } = await say(long);
const { id: three } = await say("", { images: [PICTURE] });
await settle(two);
ok(find(two).title === `${"把".repeat(30)}…` && find(two).turns[0].request === long, "说得长，名字只取开头", find(two).title);
ok((await settle(three)).title === "照图片做" && app.calls().some(({ pictures }) => pictures?.includes(PICTURE)), "只发一张图也行", find(three).title);
const refused = await Promise.all([say(""), say("  "), say("做", { model: "没有这个" }), say("看图", { model: "gemini-4-hydrogen", images: [PICTURE] })]);
ok(refused.map(({ error }) => error).join() === "bad_request,bad_request,bad_request,job_image", "什么都没说、选错了 AI、给看不了图的发图，都不开工", refused);
const { id: empty } = await app.json("/api/boards", { topic: "还没选文件夹" });
ok((await app.json(`/api/boards/${empty}/jobs`, { text: "做", model, effort: "medium" })).error === "no_folder", "没选文件夹的，先不做");

// ---------- 左栏 ----------
const waiting = await work('await ask(["放哪边？",["左","右"]])', undefined, {}, false);
await waiting.until(({ pending }) => pending);
let now = await side();
ok(now.folder === true && now.wide === false && now.asking === 1 && now.ready === 3 && now.running === 0, "数得出几件在问、几件等着看", now);
ok(now.jobs.map(({ id }) => id).join() === [waiting.id, three, two, one].join() && now.jobs.map(({ state }) => state).join() === "asking,ready,ready,ready" && now.jobs.every(({ at, title }) => at && title), "每件事的名字、现在怎么样，新的在前", now.jobs);
ok(!JSON.stringify(now).includes("脚本") && !JSON.stringify(now).includes(folder), "只带要显示的，不带原话和文件夹在哪", now);
await waiting.act("stop");
await waiting.until(({ status }) => status === "stopped");
ok((await side()).stopped === 1, "停下的也数得出");

// ---------- 采用之后接着说 ----------
ok(await act(one, "apply") === null && inProject("index.html") === "一\n大\n三\n四\n", "采用");
await act(two, "discard");
await act(three, "discard");
writeFileSync(join(folder, "别的.txt"), "用户后来改的\n");
ok(await act(one, "continue", { text: '再加一行 脚本:last=r("index.html","utf8")+r("别的.txt","utf8");w("index.html",r("index.html","utf8")+"五\\n")' }) === null, "采用了还能接着说");
const again = await settle(one, 2);
ok(again.turns[0].applied === 1 && again.turns[1].summary.includes("大") && again.turns[1].summary.includes("用户后来改的"), "从项目最新的样子开始，上次改的和用户后来改的都在", again.turns);
ok(again.changes.map(({ path }) => path).join() === "index.html" && (await app.json(`${B}/jobs/${one}/diff`, { path: "index.html" })).diff.match(/^[+-].*/gm).join() === "+五", "改动只算这一次的", again.changes);
ok(/已经放进项目/.test(JSON.parse(heard().text).notice) && !("fresh" in again.turns[1] && again.turns[1].fresh === undefined), "告诉 AI 上次的已经采用了", JSON.parse(heard().text).notice);
ok(await act(one, "apply") === null && inProject("index.html").endsWith("四\n五\n") && inProject("别的.txt") === "用户后来改的\n", "再采用，两次的都在");
await act(one, "undo");
ok(inProject("index.html").endsWith("四\n"), "退回的只是后来这一次", inProject("index.html"));
await act(one, "discard");
ok(inProject("index.html") === "一\n大\n三\n四\n" && !existsSync(join(app.dir, "jobs", one)), "后来这次不要了，先采用的还在项目里");

// ---------- 从待办派出去的，采用后接着说 ----------
const task = await work('w("a.txt","一")');
const idea = async () => (await app.get(B)).ideas.find(({ id }) => id === task.job()?.idea_id)?.status;
const ideaId = task.job().idea_id;
await task.act("apply");
ok(await idea() === "done", "采用后，待办算做完了");
await app.json(`${B}/ideas/${ideaId}`, { status: "todo" });
const { id: other } = await app.json(`${B}/jobs`, { idea: ideaId, model, effort: "medium", text: '脚本:w("b.txt","二")' });
await settle(other);
ok((await task.act("continue", { text: "再改" }))?.error === "job_pending", "同一条待办又派过一次的，先处理完那一次");
await act(other, "discard");
await task.act("continue", { text: '再改 脚本:w("a.txt","二")' });
await task.until(({ status, turns }) => status === "ready" && turns.length === 2);
ok((await app.get(B)).ideas.find(({ id }) => id === ideaId).status === "doing", "接着说的时候，待办又算在做");
await task.act("discard");
ok((await app.get(B)).ideas.find(({ id }) => id === ideaId).status === "done" && inProject("a.txt") === "一", "后来这次不要了，待办还是做完了");

// ---------- 采用之后，从历史版本退回 ----------
const kept = await work('w("d.txt","一");last="加了 d。"');
await kept.act("apply");
const { versions } = await app.get(B);
ok(await (await app.post(`${B}/versions/${versions[1].id}/restore`)).json().then(({ error }) => !error) && !existsSync(join(folder, "d.txt")), "退回到采用之前，文件没了");
const left = (await app.get(B)).jobs.find(({ id }) => id === kept.id);
ok(left?.status === "applied" && left.turns[0].restored === true && left.changes.length === 1 && left.turns[0].summary === "加了 d。", "这件事和说过的话都还在，看得到当时改了什么", left);
ok((await side()).jobs.some(({ id, state }) => id === kept.id && state === "applied"), "左栏也还在");
await kept.act("continue", { text: '再做一次 脚本:last=String(ex("d.txt"));w("d.txt","二")' });
await kept.until(({ status, turns }) => status === "ready" && turns.length === 2);
ok(kept.job().turns[1].summary === "false" && /后来又把项目退回到了以前的版本/.test(JSON.parse(heard().text).notice), "还能接着说：从退回后的样子开始，也告诉了 AI", [kept.job().turns, JSON.parse(heard().text).notice]);
ok(await kept.act("apply") === null && inProject("d.txt") === "二" && !kept.job().turns[1].restored, "再采用就又进项目");
ok(await kept.act("undo") === null && !existsSync(join(folder, "d.txt")), "这一次能照常退回");
await kept.act("discard");

// ---------- 文件夹不见了 ----------
const last = await work('w("c.txt","一")');
await last.act("apply");
rmSync(folder, { recursive: true });
ok(Boolean((await last.act("continue", { text: "再改" }))?.error) && (await app.get(B)).jobs.find(({ id }) => id === last.id).status === "applied", "项目文件夹没了，接着说不了，原来的不动");
ok(!/Error/.test(app.log()), "后台无报错", app.log());
watching.close();
await app.stop();
end();
