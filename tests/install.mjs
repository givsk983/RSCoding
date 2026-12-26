// 副本里装依赖：用户点了头才装，只装在副本里，装好后 AI 能用；装不上时说得清原因。用本地的小包，不联网。
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, leftovers, nodeProject, openProject, pack, start } from "./lib.mjs";

const { ok, end } = checker("装依赖");
const app = await start("install", 4484);
const folder = join(app.home, "项目");
const web = 'require("node:http").createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end(require("greet")) }).listen(3000)';
const project = () => {
  nodeProject(folder, { dev: "node server.js" }, [pack(folder, "greet", { "index.js": 'module.exports = "你好"' })]);
  writeFileSync(join(folder, "server.js"), web);
  writeFileSync(join(folder, "a.txt"), "一\n二\n三\n");
};
project();
const snap = () => JSON.stringify(readdirSync(folder, { recursive: true }).filter((path) => statSync(join(folder, path)).isFile()).sort()
  .map((path) => [path, readFileSync(join(folder, path), "hex")]));
const before = snap();
const { work } = await openProject(app, folder);
const settled = ({ tryout }) => tryout && !tryout.doing && (tryout.error || tryout.deps === "done");

// 看得出要什么，没点头就不装
const one = await work('w("a.txt","甲\\n二\\n三\\n")');
let state = one.job().tryout;
ok(state.deps === "todo" && state.count === 1 && state.script === "dev" && state.way === "script", "看得出要装什么", state);
ok((await one.act("preview"))?.error === "deps_needed" && !existsSync(join(one.dir, "work", "node_modules")), "没点头就不装");

// 两份同时装，各装各的
const two = await work('w("a.txt","一\\n二\\n乙\\n")');
ok(await one.act("install") === null && await two.act("install") === null, "两份同时装");
ok((await one.act("install"))?.error === "tryout_busy", "正在装的不能再装一次");
ok((await one.act("continue", { text: "" }))?.error === "deps_busy", "正在装时，AI 先不动");
await one.until(settled);
await two.until(settled);
const installed = (job) => existsSync(join(job.dir, "work", "node_modules", "greet", "index.js"));
ok(installed(one) && installed(two) && one.job().tryout.deps === "done" && two.job().tryout.deps === "done", "都装好了", [one.job().tryout, two.job().tryout]);
ok(snap() === before, "你的项目一个字都没变");

// 装好后 AI 能用，也不算进它的改动
const wasInstalled = () => JSON.parse(app.calls().at(-1).text).installed;
ok(wasInstalled() === undefined, "没装时，AI 知道没装");
await one.act("continue", { text: '脚本:const {createRequire}=await import("node:module");w("用到了.txt",createRequire(cwd+"/x.js")("greet"))' });
await one.until(({ status, turns }) => turns.length === 2 && status === "ready");
ok(wasInstalled() === true && readFileSync(join(one.dir, "work", "用到了.txt"), "utf8") === "你好", "接着做时，AI 知道装好了，也用得上");
ok(one.job().changes.map(({ path }) => path).sort().join() === "a.txt,用到了.txt", "不算进 AI 的改动", one.job().changes);
ok(one.job().tryout.deps === "done", "不用再装一次");

// 采用、历史版本里都没有
ok(await one.act("apply") === null && !existsSync(join(folder, "node_modules")), "采用时不会带进项目");
await one.until(({ status }) => status === "applied");
const stored = readdirSync(join(app.dir, "projects"), { recursive: true }).filter((path) => path.endsWith("/index"));
ok(stored.length === 1 && !readFileSync(join(app.dir, "projects", stored[0])).includes("node_modules"), "也不进历史版本", stored);

// 和项目合到一起时，副本会换新的，装好的跟着搬过去
await one.act("undo");
await one.until(({ status }) => status === "ready");
writeFileSync(join(folder, "a.txt"), "一\n二\n我改的\n");
ok((await two.act("apply"))?.error === "job_conflict", "撞车了");
await two.act("merge");
await two.until(({ status }) => status === "running");
await two.until(({ status }) => status === "ready");
ok(wasInstalled() === true && installed(two) && two.job().tryout.deps === "done", "换了副本，不用重装", two.job().tryout);
writeFileSync(join(folder, "a.txt"), "一\n二\n三\n");

// AI 改了要用的东西：看得出来，照实说
await two.act("continue", { text: '脚本:const p=JSON.parse(r("package.json","utf8"));p.dependencies.more="^1.0.0";w("package.json",JSON.stringify(p))' });
await two.until(({ status, turns }) => turns.length > 2 && status === "ready");
ok(two.job().tryout.deps === "changed" && two.job().tryout.lock === "update" && two.job().tryout.fresh.join() === "more", "AI 新加的依赖没进锁文件，装之前就看得出", two.job().tryout);
await two.act("continue", { text: '脚本:const p=JSON.parse(r("package.json","utf8"));delete p.dependencies.more;p.devDependencies={};p.overrides={x:"1"};w("package.json",JSON.stringify(p))' });
await two.until(({ status, turns }) => turns.length > 3 && status === "ready");
ok(two.job().tryout.deps === "changed" && (await two.act("preview")).error === "deps_needed", "要的东西变了，知道要重装", two.job().tryout);
await two.act("discard");

/** 照这个样子做一份，看它要什么；install 为 true 时装一下，返回没装成的原因。 */
const attempt = async (code, install = true) => {
  const job = await work(code);
  const refused = install && await job.act("install");
  if (install && !refused) await job.until(settled);
  const result = refused || job.job().tryout;
  await job.act("discard");
  return result;
};
const edit = (file, change) => `const o=JSON.parse(r("${file}","utf8"));${change};w("${file}",JSON.stringify(o));`;

ok((await attempt(edit("package-lock.json", 'o.packages["node_modules/greet"].integrity="sha512-"+"A".repeat(86)+"=="'))).error?.code === "deps_damaged", "和锁文件对不上的包不装");
// 地址是 .invalid，一定连不上
const from = (address) => edit("package.json", 'o.dependencies.far="1.0.0"')
  + `{${edit("package-lock.json", `o.packages[""].dependencies.far="1.0.0";o.packages["node_modules/far"]={version:"1.0.0",resolved:"${address}"}`)}}`;
const [nowhere, here] = await Promise.all(["https://nowhere.invalid/greet.tgz", "http://127.0.0.1:4484/api/state"].map((address) => attempt(from(address))));
ok(nowhere.error?.code === "deps_network" && nowhere.error.detail && nowhere.deps === "todo", "连不上网，说得清原因", nowhere);
ok(here.error?.code === "deps_blocked", "不能借安装去连电脑上的其他程序", here);

// 还不支持的，如实说
const why = async (code) => { const { deps, why } = await attempt(code, false); return `${deps} ${why}`; };
const results = await Promise.all([
  why('const p=JSON.parse(r("package.json","utf8"));p.dependencies.x="a/b";w("package.json",JSON.stringify(p))'), why('rm("package-lock.json");w("pnpm-lock.yaml","x")'),
  why(edit("package-lock.json", 'o.packages["node_modules/greet"].resolved="git+ssh://git@github.com/a/b.git#1"')),
]);
ok(results.join() === "unsupported git,unsupported pnpm,unsupported git", "用别的工具、要用 git 的", results);
ok(await why('rm("package.json");w("requirements.txt","x")') === "unsupported Python", "别的语言");
ok((await attempt('rm("package-lock.json");w("yarn.lock","x")')).error === "deps_unsupported", "不支持的不会硬装");
ok(await why(edit("package.json", "delete o.dependencies")) === "none undefined", "不用依赖的就不用装");

// 网站和安装脚本都数得出来
const told = await attempt(edit("package-lock.json",
  'o.packages["node_modules/x"]={resolved:"https://registry.npmjs.org/x/-/x.tgz",hasInstallScript:true};o.packages["node_modules/y"]={resolved:"https://a.b/y.tgz",os:["win32"]}'), false);
ok(told.count === 2 && told.hosts.join() === "registry.npmjs.org" && told.skipped.join() === "x", "说得出从哪下载、哪些脚本不跑", told);

// 采用过的，装好的留了一份，再派的活抄来就能用
const ready = await work('w("b.txt","1")');
ok(ready.job().tryout.deps === "done" && installed(ready) && ready.job().changes.length === 1, "装过一次，再派的活不用再装", ready.job().tryout);
await ready.act("discard");
// 装到一半停掉。留的那一份先拿走，不然不用装
for (const name of readdirSync(join(app.dir, "projects"))) rmSync(join(app.dir, "projects", name, "open", "deps.json"), { force: true });
const three = await work('w("b.txt","1")');
await three.act("install");
await three.until(({ tryout }) => tryout.doing === "installing");
ok(await three.act("close") === null && leftovers(app.dir) === 0, "能停掉");
await three.until(({ tryout }) => !tryout.doing);
ok(!three.job().tryout.error && !existsSync(join(three.dir, "deps.json")) && !existsSync(join(three.dir, "work", "node_modules")), "停掉后不留半截，也不报错", three.job().tryout);

// 副本都没了，下载过的也清掉；重开后还记得哪些装好了
await three.act("install");
await three.until(settled);
await app.stop();
ok(existsSync(join(app.dir, "npm-cache")), "下载过的留着，下一份不用再下");
let again = await start("install", 4484, { data: app.dir });
const board = (await again.get("/api/state")).boards[0].id;
const jobs = async () => (await again.get(`/api/boards/${board}`)).jobs;
ok((await jobs()).find(({ id }) => id === three.id)?.tryout.deps === "done", "重开后还记得装好了");
for (const { id } of await jobs()) await again.post(`/api/boards/${board}/jobs/${id}/discard`);
await again.stop();
again = await start("install", 4484, { data: app.dir });
for (let i = 0; i < 40 && existsSync(join(app.dir, "npm-cache")); i++) await new Promise((resolve) => setTimeout(resolve, 50));
ok(!existsSync(join(app.dir, "npm-cache")), "没有副本了，就清掉下载过的");
ok(!/Error/.test(app.log() + again.log()), "后台无报错", app.log() + again.log());
await again.stop();
ok(leftovers(app.dir) === 0, "没有留在后台的程序");
end();
