// Gemini 在副本里动手：用 agy。这里的 agy 是假的；真的 agy 关不关得住，见 gemini-limits.mjs。
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { checker, openProject, start } from "./lib.mjs";

const { ok, end } = checker("Gemini 动手");
let app = await start("gemini-work", 4492);
const folder = join(app.home, "项 目");
mkdirSync(folder);
writeFileSync(join(folder, "a.txt"), "一\n");
const { id: board, B } = await openProject(app, folder);
const GEMINI = "gemini-4-hydrogen";
const jobs = `/api/boards/${board}/jobs`;
const calls = () => app.calls().filter(({ tool }) => tool === "agy-work");
const mode = (name) => writeFileSync(join(app.home, "agy-mode"), name);
const after = ({ args }, name) => args[args.indexOf(name) + 1];
let watching = await app.watch(board);
const find = (id) => watching.data.jobs.find((job) => job.id === id);
const act = (id, action, body) => app.post(`${jobs}/${id}/${action}`, body);
const settle = (id, n) => watching.until(() => find(id)?.turns.length === n && find(id).status !== "running");
let count = 0;
/** 派一件事，等它停下来。 */
const send = async (text, model = GEMINI, effort = "high") => {
  const { ideas } = await app.json(`/api/boards/${board}/ideas`, { text: `件${++count}` });
  const idea = ideas.at(-1).id;
  const response = await app.post(jobs, { idea, model, effort, text });
  if (!response.ok) return response.json();
  await watching.until(({ jobs: all }) => all.some((job) => job.idea_id === idea && job.status !== "running"));
  return watching.data.jobs.find((job) => job.idea_id === idea);
};
const dirOf = (id) => join(app.dir, "jobs", id);
const threadOf = (id) => join(dirOf(id), "gemini", "thread.json");
const thread = (id) => JSON.parse(readFileSync(threadOf(id), "utf8"));
/** agy 还留着哪几段对话。 */
const saved = () => {
  const own = join(app.home, ".gemini", "antigravity-cli");
  return ["conversations", "brain"].map((name) => (existsSync(join(own, name)) ? readdirSync(join(own, name)) : []).map((file) => file.slice(0, 36)).sort().join());
};
const wait = async (ready) => {
  for (let i = 0; i < 250 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  return ready();
};

// ---------- 能选谁 ----------
const state = await app.get("/api/state");
const own = state.workers.filter(({ provider }) => provider === "gemini");
ok(own.length === 4 && new Set(state.workers.map(({ provider }) => provider)).size === 3, "三家都能选", state.workers);
ok((await send("x", "gemini-4-carbon", "xhigh")).error === "bad_request", "没有的强度不收");

// ---------- 从头到尾做一件 ----------
const one = await send(`脚本:await sh("cat a.txt","看看 a 文件");await r("a.txt");say("中途说一句");await e("a.txt","一","一\\nGemini 改的");await w("新 文件/b.txt","新");await sleep(60);last="改好了。\\n\\n1. 打开 a.txt"`);
ok(one.status === "ready" && one.turns[0].summary === "改好了。\n\n1. 打开 a.txt" && one.model === GEMINI && one.effort === "high", "做完，只留最后的总结", one);
ok(one.changes.map(({ path }) => path).sort().join() === "a.txt,新 文件/b.txt" && readFileSync(join(folder, "a.txt"), "utf8") === "一\n", "只改了副本", one.changes);
const steps = watching.all.filter(({ type, id }) => type === "step" && id === one.id).at(-1).steps;
ok(JSON.stringify(steps) === '[{"kind":"run","detail":"看看 a 文件"},{"kind":"read","detail":"a.txt"},{"kind":"say","detail":"中途说一句"},{"kind":"edit","detail":"a.txt","add":1,"del":0},{"kind":"edit","detail":"新 文件/b.txt","add":1,"del":0},{"kind":"say","detail":"改好了。\\n\\n1. 打开 a.txt"}]', "进度写得明白，中途说的话也在", steps);
const [first] = calls();
const settings = JSON.parse(after(first, "--settings"));
ok(after(first, "--model") === "gemini-4-hydrogen-high" && first.args.includes("--no-server") && !first.args.some((arg) => /dangerously|auto/.test(arg)), "型号和强度", first.args);
ok(settings.useG1Credits === false && settings.modelProvider === "" && settings.agentMode === "" && settings.allowNonWorkspaceAccess === false && settings.permissions.allow.join() === "mcp(jianshi/*)" && ["read_file(*)", "write_file(*)", "command(*)", "unsandboxed(*)", "read_url(*)", "execute_url(*)", "download_url(*)"].every((rule) => settings.permissions.deny.includes(rule)), "不花付费积分，自带的工具全禁", settings);
ok(first.config.tools.join() === "search_web" && first.config.excludeDefaultComponents === true && first.config.mcpServers.length === 1 && first.config.mcpServers[0].serverUrl.startsWith("http://127.0.0.1:"), "只给渐识渐行的工具，和它自己的搜索（默认能上网）", first.config);
ok(first.input.task === one.title && first.input.project === "T" && first.system.includes("你替用户动手做事") && first.system.includes("你有四个工具"), "交代的话", first.input);
ok(!JSON.stringify(first).includes(join(dirOf(one.id), "work")) && !first.env.some((key) => /API_KEY/.test(key)), "不告诉它副本在哪里，也不改用按量付费的钥匙", first);
ok(readdirSync(join(dirOf(one.id), "gemini")).join() === "thread.json", "做完就删掉临时文件");
const kept = thread(one.id).id;
ok(saved().every((ids) => ids === kept), "那段对话留着，好接着做", saved());

// ---------- 问用户、接着做 ----------
await act(one.id, "continue", { text: `脚本:last='【要问你】{"question":"要哪种？","options":["甲","乙"]}'` });
await settle(one.id, 2);
ok(find(one.id).asking?.options.join() === "甲,乙" && after(calls().at(-1), "--conversation") === kept, "能停下来问，接着上次的对话", find(one.id));
await act(one.id, "continue", { text: "甲" });
await settle(one.id, 3);
ok(JSON.stringify(calls().at(-1).input) === '{"request":"甲","answering":"要哪种？"}' && find(one.id).status === "ready" && find(one.id).changes.some(({ path }) => path === "gemini.txt"), "回答后接着做，工具还能用", find(one.id));

// 插话
await act(one.id, "continue", { text: `脚本:await sh("touch 进行中; sleep 60")` });
await wait(() => existsSync(join(dirOf(one.id), "work", "进行中")));
await act(one.id, "say", { text: "快一点" });
await settle(one.id, 5);
ok(calls().at(-1).input.interrupted && calls().at(-1).input.request === "快一点" && after(calls().at(-1), "--conversation") === kept, "能插话", calls().at(-1).input);

// 关掉 app 再打开，那段对话还在
watching.close();
await app.stop();
app = await start("gemini-work", 4492, { data: app.dir });
watching = await app.watch(board);
await new Promise((resolve) => setTimeout(resolve, 300));
ok(saved().every((ids) => ids === kept), "重新打开，对话还留着", saved());

// 接不上的，都从头交代，旧的那段删掉
const fresh = async (name, n) => {
  const before = thread(one.id).id;
  await act(one.id, "continue", { text: "还有" });
  await settle(one.id, n);
  const { input, args } = calls().at(-1);
  ok(find(one.id).status === "ready" && !args.includes("--conversation") && input.earlier.length === n - 1 && input.task === one.title && thread(one.id).id !== before, `${name}，从头交代`, find(one.id));
  ok(await wait(() => saved().every((ids) => ids === thread(one.id).id)), `${name}，旧的对话删掉`, saved());
};
rmSync(join(app.home, ".gemini", "antigravity-cli", "conversations", `${kept}.json`));
await fresh("对话找不到了", 6);
writeFileSync(threadOf(one.id), JSON.stringify({ ...thread(one.id), system: "旧的说明" }));
await fresh("说明变了", 7);
const taken = createServer().listen(thread(one.id).port, "127.0.0.1");
await new Promise((resolve) => taken.on("listening", resolve));
await fresh("上次的地址被占用了", 8);
taken.close();

// 撞车后换了副本，对话还接得上
const latest = thread(one.id).id;
writeFileSync(join(folder, "a.txt"), "一\n我改的\n");
ok((await (await act(one.id, "apply")).json()).error === "job_conflict", "撞车了");
await act(one.id, "merge");
await settle(one.id, 9);
ok(after(calls().at(-1), "--conversation") === latest && calls().at(-1).input.merge?.length === 1, "合的时候，记得自己做过什么", calls().at(-1).input);

// 同时要改一个文件的好几处，都要算数
const many = await send(`脚本:await w("n.txt","甲乙丙丁");await Promise.all([["甲","1"],["乙","2"],["丙","3"],["丁","4"]].map(([from,to])=>e("n.txt",from,to)))`);
ok(readFileSync(join(dirOf(many.id), "work", "n.txt"), "utf8") === "1234", "同时改一个文件的几处，不会互相盖掉", readFileSync(join(dirOf(many.id), "work", "n.txt"), "utf8"));
await act(many.id, "discard");

// ---------- 出错时说得清 ----------
const messages = { gemini_limit: "RESOURCE_EXHAUSTED: quota exceeded", model_unavailable: "invalid model selection", provider_busy: "503 unavailable", gemini_failed: "说不清的错", gemini_login: "authentication required" };
const two = await send(`脚本:await w("half.txt","半");fail(${JSON.stringify(messages.gemini_limit)})`);
const seen = { gemini_limit: two.error };
let turn = 1;
const again = async (text, more) => {
  await act(two.id, "continue", { text, ...more });
  await settle(two.id, ++turn);
  return find(two.id);
};
for (const [code, message] of Object.entries(messages).filter(([code]) => code !== "gemini_limit")) seen[code] = (await again(`脚本:fail(${JSON.stringify(message)})`)).error;
ok(Object.entries(seen).every(([code, got]) => code === got), "每种错都认得", seen);
ok((await again(`脚本:for(let i=0;i<200;i++)await r("half.txt")`)).status === "ready" && calls().at(-1).args.includes("--conversation") && calls().at(-1).input.interrupted === true, "做太多步就先停下，自动接着原来那段对话做完", [find(two.id).error, calls().at(-1).input]);
ok((await again(`脚本:own("run_command","ERROR");own("read_url","ACTIVE")`)).status === "ready", "硬要用没有的工具，不要紧", find(two.id).error);
ok((await again(`脚本:own("run_command");await sleep(8000)`)).error === "gemini_tool", "自带的工具真的用成了，马上停", find(two.id).error);
ok((await again(`脚本:own("invoke_subagent","DONE","subagent");await sleep(8000)`)).error === "gemini_tool", "派了子代理，也马上停", find(two.id).error);
ok((await again(`脚本:last=""`)).error === "gemini_failed", "什么都没说，不算做完", find(two.id).error);
mode("alone");
ok((await again(`脚本:last="我做好了"`)).error === "gemini_failed", "没接上工具却说做好了，不信", find(two.id).error);
mode("login");
ok((await again("x")).error === "gemini_login", "没登录，说得清", find(two.id).error);
mode("ok");

// ---------- 额度用完，换一个 AI 接着做 ----------
const claude = () => app.calls().filter(({ args }) => args.includes("--permission-mode"));
await again("你来", { model: "claude-sonnet-5-6", effort: "low", images: [readFileSync(join(import.meta.dirname, "fakes", "dot.jpg"), "base64")] });
const { args, text } = claude().at(-1);
ok(find(two.id).model === "claude-sonnet-5-6" && find(two.id).status === "ready" && args.includes("--session-id") && JSON.parse(text).earlier.length === turn - 1 && find(two.id).changes.some(({ path }) => path === "half.txt"), "换成 Claude 接着做，之前的要求和改动都在", find(two.id));
ok(await wait(() => saved().every((ids) => ids === latest)) && !existsSync(threadOf(two.id)), "换了一家，旧的对话删掉", saved());
await again("再换回来", { model: GEMINI, effort: "medium" });
ok(!calls().at(-1).args.includes("--conversation") && calls().at(-1).input.earlier.at(-1).summary, "换回 Gemini，不接旧的对话", calls().at(-1).args);
ok(calls().at(-1).input.unseen === 1 && !JSON.stringify(calls().at(-1).input).includes('"pictures"'), "Gemini 看不了图，告诉它有一张没看到", calls().at(-1).input);
await again("换 GPT", { model: "gpt-6.2-sol", effort: "medium" });
ok(find(two.id).status === "ready" && !existsSync(threadOf(two.id)), "也能换成 GPT", find(two.id));
await again("同一家", { model: GEMINI, effort: "medium" });
await again("换型号", { model: "gemini-4-neon", effort: "low" });
ok(calls().at(-1).args.includes("--conversation") && after(calls().at(-1), "--model") === "gemini-4-neon-low", "同一家换型号，接得上", calls().at(-1).args);

// ---------- 副本删掉，存档跟着删 ----------
await act(two.id, "discard");
ok(await wait(() => saved().every((ids) => ids === latest)) && !existsSync(dirOf(two.id)), "不要了，对话也删掉", saved());
// 意外断掉：副本没人要了，对话在下次打开时删掉
const three = await send("脚本:await w('c.txt','三')");
watching.close();
await app.stop();
rmSync(dirOf(three.id), { recursive: true });
app = await start("gemini-work", 4492, { data: app.dir });
ok(await wait(() => saved().every((ids) => ids === latest)), "副本已经没有了的，下次打开时删掉", saved());

// ---------- 没装 ----------
renameSync(join(app.home, ".local", "bin", "agy"), join(app.home, ".local", "bin", "agy-off"));
ok(!(await app.get("/api/state")).workers.some(({ provider }) => provider === "gemini"), "没装就不列 Gemini");
ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
end();
