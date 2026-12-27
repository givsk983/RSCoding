// 预览起不来时说得清原因；删项目、退出、被强制退出时，都不留在后台跑的程序。
import { createHash } from "node:crypto";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, leftovers, nodeProject, openProject, start } from "./lib.mjs";

const { ok, end } = checker("预览：起不来和退出");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let app = await start("preview-errors", 4486, { env: { JIANSHI_PREVIEW_WAIT: "6000" } });
const alive = (url) => fetch(url).then(() => true, () => false);
const text = async (url) => (await fetch(url)).text();
const gone = async (ready) => { for (let i = 0; i < 60 && !await ready(); i++) await wait(50); return ready(); };
writeFileSync(join(app.home, "secret.txt"), "CANARY");
const code = join(app.home, "程序");
nodeProject(code, { dev: "node server.js" });
writeFileSync(join(code, "server.js"), 'require("http").createServer((q,a)=>{a.setHeader("content-type","text/html");a.end("原来的")}).listen(3000)');
const programs = await openProject(app, code);
const show = async (server) => {
  const job = await programs.work(`w("server.js",${JSON.stringify(server)})`);
  const answer = await job.preview();
  await job.act("discard");
  return answer;
};

// ---------- 起不来 ----------
/** 假的 AI 一次最多三个，所以分三队，一队里一个一个来。 */
const turns = [0, 1, 2].map(() => { let last = Promise.resolve(); return (next) => (last = last.then(next)); });
const reasons = Object.fromEntries(await Promise.all(Object.entries({
  preview_missing: 'require("没有这个包")', preview_code: "let a = ;", preview_failed: 'console.log("不想干了");process.exit(1)', preview_silent: "setInterval(()=>{},1000)",
  preview_blocked: `require("fs").readFileSync(${JSON.stringify(join(app.home, "secret.txt"))})`, preview_unreached: 'require("dns").lookup("example.com",(e)=>{throw e})',
}).map(async ([name, server], i) => [name, await turns[i % 3](() => show(server))])));
for (const [name, { code: got, detail }] of Object.entries(reasons)) ok(got === name, `说得清原因：${name}`, { got, detail });
ok(reasons.preview_failed.detail.includes("不想干了") && !JSON.stringify(reasons).includes(app.dir), "附上它的原话，不带长长的路径", reasons.preview_failed);
const dies = await programs.work('w("server.js",`require("http").createServer((q,a)=>{a.setHeader("content-type","text/html");a.end("好");if(q.url==="/bye")process.exit(1)}).listen(3000)`)');
await fetch(new URL("/bye", await dies.preview())).catch(() => {});
await dies.until(({ tryout }) => tryout.error);
ok(dies.job().tryout.error.code === "preview_died" && !dies.job().tryout.doing, "后来自己停了，也会说", dies.job().tryout);
await dies.act("discard");

// ---------- 退出、删项目 ----------
const c = await programs.work('w("名字.txt","丙")');
const urlC = await c.preview();
ok(leftovers(app.dir) > 0 && await alive(urlC), "（又开着了）");
await app.post(`${programs.B}/delete`);
ok(await gone(async () => !await alive(urlC) && leftovers(app.dir) === 0 && !existsSync(c.dir)), "删项目：预览停掉，副本删掉");

const mark = `jianshi-${createHash("sha256").update(app.dir).digest("hex").slice(0, 12)}-`; // 只认自己这一组开的，别的检查可能正在同时跑
const temps = () => readdirSync("/private/tmp").filter((name) => name.startsWith(mark)).length;
const slow = `require("http").createServer((q,a)=>{a.setHeader("content-type","text/html");a.end("开着")}).listen(3000)`;
const another = await openProject(app, code);
const d = await another.work(`w("server.js",${JSON.stringify(slow)})`);
let urlD = await d.preview();
ok(temps() === 1 && await text(urlD) === "开着", "（又开着了）", temps());
const began = Date.now();
await app.stop();
ok(!await alive(urlD) && leftovers(app.dir) === 0 && temps() === 0 && !existsSync(join(d.dir, "show")), "退出渐识渐行：都停掉，临时的东西也删掉", { left: leftovers(app.dir), temps: temps() });
ok(Date.now() - began < 3000, "退出不用等很久", Date.now() - began);

// 意外断掉（例如被强制退出），也不留在后台
app = await start("preview-errors", 4486, { data: app.dir });
const revived = await app.watch(another.id);
await app.post(`${another.B}/jobs/${d.id}/preview`);
await revived.until(({ jobs }) => jobs[0].tryout?.doing === "on");
urlD = revived.data.jobs[0].tryout.url;
ok(await text(urlD) === "开着" && leftovers(app.dir) > 0, "（重开后又开着了）");
app.p.kill("SIGKILL");
await app.exited;
ok(await gone(() => leftovers(app.dir) === 0), "被强制退出，预览也跟着停", leftovers(app.dir));
app = await start("preview-errors", 4486, { data: app.dir });
ok(await gone(() => !existsSync(join(d.dir, "show")) && temps() === 0), "下次打开时清掉上次留下的");
ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
end();
