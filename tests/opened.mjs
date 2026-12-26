// 打开项目现在的样子：采用之后不用自己装、自己启动；网址固定；项目又变了看得出来；停掉、换文件夹、删项目、退出都收拾干净。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { APP, checker, leftovers, nodeProject, openProject, start } from "./lib.mjs";

const { ok, end } = checker("打开项目");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let app = await start("opened", 4495, { env: { JIANSHI_PREVIEW_WAIT: "8000" } });
const alive = (url) => fetch(url).then(() => true, () => false);
const text = async (url) => (await fetch(url)).text();
const gone = async (ready) => { for (let i = 0; i < 100 && !await ready(); i++) await wait(50); return ready(); };
const snap = (folder) => JSON.stringify(readdirSync(folder, { recursive: true }).filter((path) => statSync(join(folder, path)).isFile()).sort()
  .map((path) => [path, readFileSync(join(folder, path), "hex")]));
const reveals = () => (existsSync(join(app.home, "open.log")) ? readFileSync(join(app.home, "open.log"), "utf8").trim().split("\n") : []);

// ---------- 还不能打开的 ----------
const { id: bare } = await app.json("/api/boards", { topic: "没选文件夹" });
ok((await app.json(`/api/boards/${bare}/open`)).error === "no_folder" && (await app.get(`/api/boards/${bare}`)).opened === null, "没选文件夹时没有这一块");
const site = join(app.home, "网页");
mkdirSync(site);
const web = await openProject(app, site);
const empty = await web.open();
ok(empty.needs?.way === null && empty.needs.deps === "none" && !(await web.opened()).doing, "空项目：说没有能打开的，不动手", empty);
const own = await openProject(app, APP);
ok(await own.opened() === null && (await own.open()).error === "bad_folder", "渐识渐行自己不能这样打开");
await app.post(`${own.B}/delete`);

// ---------- 直接打开的网页 ----------
const page = await web.work('w("index.html","<h1>一</h1>")');
await page.act("apply");
await page.until(({ status }) => status === "applied");
let before = snap(site);
const url = await web.open();
ok(/^http:\/\/127\.0\.0\.1:\d+\/index\.html$/.test(url) && await text(url) === "<h1>一</h1>", "采用之后就能打开", url);
ok(await gone(() => reveals().includes(url)), "在平时用的浏览器里打开", reveals());
ok(snap(site) === before, "不碰项目文件夹");
const more = await web.work('w("index.html","<h1>二</h1>")');
ok((await web.opened()).stale === false, "还没采用，开着的不算旧");
await more.act("apply");
ok((await web.opened()).stale === true && await text(url) === "<h1>一</h1>", "采用了新的：告诉用户开着的旧了", await web.opened());
ok(await web.open() === url && await text(url) === "<h1>二</h1>" && (await web.opened()).stale === false, "重新打开是最新的，网址不变");
await more.act("undo");
ok((await web.opened()).stale === true && await web.open() === url && await text(url) === "<h1>一</h1>", "撤销之后也一样");
const { versions } = await app.get(web.B);
await app.json(`${web.B}/versions/${versions.find(({ title }) => title === "事2").id}/restore`);
ok((await web.opened()).stale === true, "退回之后也一样");
writeFileSync(join(site, "index.html"), "<h1>自己改的</h1>");
ok(await web.open() === url && await text(url) === "<h1>自己改的</h1>", "用户自己改的也看得到");
await web.close();
ok(!await alive(url) && (await web.opened()).doing === null, "能停掉");

// 两场用同一个文件夹：看到的是同一份
const twin = await openProject(app, site);
await web.open();
ok((await twin.opened()).url === url, "用着同一个文件夹的，都看得到开着");
await app.post(`${web.B}/delete`);
ok(await alive(url), "还有一场用着它，就不停");

// 平时用的端口被占着
await twin.close();
const port = Number(new URL(url).port);
const thief = createServer((_, res) => res.end("别人"));
await new Promise((resolve) => thief.listen(port, "127.0.0.1", resolve));
const elsewhere = await twin.open();
ok(new URL(elsewhere).port !== String(port) && await text(elsewhere) === "<h1>自己改的</h1>" && (await twin.opened()).moved === true, "端口被占着就换一个，并且说明", await twin.opened());
await twin.close();
await new Promise((resolve) => thief.close(resolve));
ok(await twin.open() === url && !(await twin.opened()).moved, "空出来了就用回原来的");

// 换文件夹、删项目
const other = join(app.home, "另一个");
mkdirSync(other);
writeFileSync(join(app.home, "pick"), other);
await app.json(`${twin.B}/folder`);
const copies = () => readdirSync(join(app.dir, "projects")).filter((name) => existsSync(join(app.dir, "projects", name, "open"))).length;
ok(!await alive(url) && copies() === 0, "换了文件夹，原来那个停掉，运行用的那一份也删掉", copies());
await app.post(`${twin.B}/delete`);

// ---------- 要运行的项目 ----------
const code = join(app.home, "程序");
nodeProject(code, { dev: "node server.js" });
const server = (say) => `const fs=require("fs");require("http").createServer((q,a)=>{if(q.url==="/save")fs.writeFileSync("存的.txt","1");a.setHeader("content-type","text/html; charset=utf-8");a.end(${JSON.stringify(say)}+fs.existsSync("存的.txt"))}).listen(3000)`;
writeFileSync(join(code, "server.js"), server("甲"));
writeFileSync(join(code, ".env"), "KEY=1");
const program = await openProject(app, code);
before = snap(code);
const codeUrl = await program.open();
ok(/^http:\/\/localhost:\d+\/$/.test(codeUrl) && await text(codeUrl) === "甲false", "要运行的项目也能打开", codeUrl);
await text(new URL("/save", codeUrl));
ok(await text(codeUrl) === "甲true" && snap(code) === before, "它存的文件不进项目");
ok((await program.opened()).way === "script" && leftovers(app.dir) > 0, "（正在运行）");

// 起不来时说得清，项目变了就不再提
await program.close();
ok(leftovers(app.dir) === 0, "停掉后不留在后台", leftovers(app.dir));
writeFileSync(join(code, "server.js"), "let a = ;");
const broken = await program.open();
ok(broken.code === "preview_code" && broken.detail.includes("SyntaxError"), "起不来时说得清原因", broken);
const fix = await program.work(`w("server.js",${JSON.stringify(server("修好了"))})`);
ok((await program.opened()).error?.code === "preview_code", "还没采用，原因还在");
await fix.act("apply");
ok(!(await program.opened()).error, "项目变了，不再提上次的原因", await program.opened());

// 连点两下
const both = await Promise.all([app.json(`${program.B}/open`), app.json(`${program.B}/open`)]);
ok(both.filter(({ error }) => error === "tryout_busy").length === 1 && both.some(({ needs }) => needs === null), "连点两下，只开一个", both);
await gone(async () => (await program.opened()).doing === "on");
ok(await text(codeUrl) === "修好了false", "网址还是原来的");

// ---------- 退出、意外断掉、删项目 ----------
const mark = `jianshi-${createHash("sha256").update(app.dir).digest("hex").slice(0, 12)}-`;
const temps = () => readdirSync("/private/tmp").filter((name) => name.startsWith(mark)).length;
const run = readdirSync(join(app.dir, "projects")).map((name) => join(app.dir, "projects", name, "open")).find((dir) => existsSync(join(dir, "show")));
ok(Boolean(run), "（运行的是另外一份）");
await app.stop();
ok(!await alive(codeUrl) && leftovers(app.dir) === 0 && temps() === 0 && !existsSync(join(run, "show")), "退出渐识渐行：跟着停，临时的东西也删掉", [leftovers(app.dir), temps()]);
app = await start("opened", 4495, { data: app.dir });
ok((await program.opened()).doing === null && !await alive(codeUrl), "再打开渐识渐行，不会自己开起来");
const again = async () => {
  await app.json(`${program.B}/open`);
  await gone(async () => (await app.get(program.B)).opened.doing === "on");
  return (await app.get(program.B)).opened.url;
};
ok(await again() === codeUrl && await text(codeUrl) === "修好了false", "重启之后，网址也不变");
app.p.kill("SIGKILL");
await app.exited;
ok(await gone(() => leftovers(app.dir) === 0), "渐识渐行被强制退出，它也停下", leftovers(app.dir));
app = await start("opened", 4495, { data: app.dir });
ok(await gone(() => !existsSync(join(run, "show")) && temps() === 0) && await again() === codeUrl, "留下的收拾掉，还能再开", temps());
await app.post(`${program.B}/delete`);
ok(await gone(async () => !await alive(codeUrl) && !existsSync(join(run, "..")) && leftovers(app.dir) === 0), "删项目：停掉，那一份也删掉", readdirSync(join(app.dir, "projects")));
ok(existsSync(join(code, ".env")) && existsSync(join(code, "server.js")), "用户的项目还在");

ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
end();
