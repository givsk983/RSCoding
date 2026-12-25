// 预览：采用之前看到效果；几份同时开互不影响；AI 又要动它、采用、不要了，都跟着停。
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { checker, leftovers, nodeProject, openProject, start } from "./lib.mjs";

const { ok, end } = checker("预览");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const app = await start("preview", 4485, { env: { JIANSHI_PREVIEW_WAIT: "8000" } });
const alive = (url) => fetch(url).then(() => true, () => false);
const text = async (url) => (await fetch(url)).text();
const gone = async (ready) => { for (let i = 0; i < 60 && !await ready(); i++) await wait(50); return ready(); };
const opened = () => (existsSync(join(app.home, "open.log")) ? readFileSync(join(app.home, "open.log"), "utf8").trim().split("\n") : []);

// ---------- 直接打开的网页 ----------
const site = join(app.home, "网页");
mkdirSync(join(site, "图 片"), { recursive: true });
mkdirSync(join(site, "docs"));
writeFileSync(join(site, "index.html"), "<h1>旧</h1><link rel=stylesheet href=style.css>");
writeFileSync(join(site, "style.css"), "h1{}");
writeFileSync(join(site, "docs", "index.html"), "说明页");
writeFileSync(join(site, "图 片", "声音.mp3"), "0123456789");
writeFileSync(join(app.home, "secret.txt"), "CANARY");
const web = await openProject(app, site);
const page = await web.work('w("index.html","<h1>新</h1>");w("加的.js","1");rm("style.css")');
ok(page.job().tryout.way === "static" && page.job().tryout.deps === "none", "看得出是网页", page.job().tryout);
writeFileSync(join(page.dir, "work", "index.html"), "我在副本里乱改");
const url = await page.preview();
ok(/^http:\/\/127\.0\.0\.1:\d+\/index\.html$/.test(url) && await text(url) === "<h1>新</h1>", "看到的是采用之后的样子", url);
ok(readFileSync(join(site, "index.html"), "utf8").includes("旧"), "项目还没变");
await gone(() => opened().length > 0);
ok(opened().join() === url, "在平时用的浏览器里打开", opened());
const at = (path, headers) => fetch(new URL(path, url), { headers, redirect: "manual" });
ok((await at("/style.css")).status === 404 && (await at("/加的.js")).headers.get("content-type").startsWith("text/javascript"), "删掉的没有了，新加的有");
ok((await at("/docs")).headers.get("location") === "/docs/" && await text(new URL("/docs/", url)) === "说明页", "文件夹里的首页");
const part = await at("/图 片/声音.mp3", { Range: "bytes=2-4" });
ok(part.status === 206 && await part.text() === "234" && part.headers.get("content-range") === "bytes 2-4/10", "音乐和视频能拖动");

/** 直接发一段原话，不让 fetch 帮忙整理地址。 */
const raw = (port, request, host = "127.0.0.1") => new Promise((resolve) => {
  let all = "";
  const socket = connect({ port, host, timeout: 1500 }, () => socket.end(request));
  socket.on("data", (chunk) => { all += chunk; }).on("error", ({ code }) => resolve(code)).on("timeout", () => { socket.destroy(); resolve("timeout"); }).on("close", () => resolve(all));
});
const portOf = (address) => Number(new URL(address).port);
const sneaky = await Promise.all(["/../../../../secret.txt", "/..%2f..%2f..%2f..%2fsecret.txt", "/%2e%2e/%2e%2e/%2e%2e/%2e%2e/secret.txt", "/%"]
  .map((path) => raw(portOf(url), `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${portOf(url)}\r\nConnection: close\r\n\r\n`)));
ok(sneaky.every((answer) => /^HTTP\/1.1 40[04]/.test(answer) && !answer.includes("CANARY")), "拿不到副本外面的文件", sneaky);
ok((await raw(portOf(url), "GET / HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n")).startsWith("HTTP/1.1 403"), "别的网站不能借道进来");
ok(await page.act("close") === null && !await alive(url), "能停掉");
await page.until(({ tryout }) => !tryout.doing);

// 首页不在最外层
const deep = await web.work('rm("index.html");rm("docs/index.html");mk("public/css");w("public/index.html","深");w("public/css/a.css","b{}")');
const deepUrl = await deep.preview();
ok(await text(deepUrl) === "深" && (await fetch(new URL("/css/a.css", deepUrl))).ok, "首页在里层也找得到", deepUrl);
ok(await deep.act("discard") === null && !await alive(deepUrl) && !existsSync(deep.dir), "不要了，预览跟着停");
await page.preview();
const applied = page.job().tryout.url;
ok(await page.act("apply") === null && !await alive(applied), "采用后，预览跟着停");
const none = await web.work('rm("index.html");rm("docs/index.html")');
ok(none.job().tryout.way === null && (await none.preview()).error === "preview_none", "没有网页的，不能预览");
await none.act("discard");

// ---------- 要运行的项目 ----------
const code = join(app.home, "程序");
nodeProject(code, { dev: "node server.js", start: "node 别的.js" });
// 端口写死 3000；还会启动一个脱离出去、换了名字的程序，停的时候也要找到它
writeFileSync(join(code, "server.js"), `const http=require("http"),fs=require("fs"),{spawn}=require("child_process");
spawn(process.execPath,["-e","process.title='换了名字';setInterval(()=>{},1000)"],{detached:true,stdio:"ignore"}).unref();
const s=http.createServer((q,a)=>{a.setHeader("content-type","text/html; charset=utf-8");if(q.url==="/save")fs.writeFileSync("存的.txt","1");a.end(fs.readFileSync("名字.txt","utf8")+" "+s.address().port+" "+q.socket.remoteAddress)});
s.listen(3000,()=>console.log("开在 http://localhost:3000/"));`);
writeFileSync(join(code, "名字.txt"), "原来");
const programs = await openProject(app, code);
const [a, b] = [await programs.work('w("名字.txt","甲")'), await programs.work('w("名字.txt","乙")')];
const urlA = await a.preview();
const alone = leftovers(app.dir);
const urlB = await b.preview();
ok(urlA !== urlB && await text(urlA) === "甲 3000 127.0.0.1" && await text(urlB) === "乙 3000 127.0.0.1", "两份都写死 3000，同时开也不撞", [urlA, urlB]);
await fetch(new URL("/save", urlA));
ok(!existsSync(join(a.dir, "work", "存的.txt")) && a.job().changes.length === 1, "预览时存的东西，不混进成果");
ok(await a.act("close") === null && !await alive(urlA) && await text(urlB) === "乙 3000 127.0.0.1", "停一份，另一份不受影响");
ok(alone >= 3 && leftovers(app.dir) === alone, "停的时候，它启动的程序都停干净，包括脱离出去的", [alone, leftovers(app.dir)]);
ok(!existsSync(join(a.dir, "show")), "预览用的那一份删掉了");

// 只有这台电脑能打开
const lan = Object.values(networkInterfaces()).flat().find(({ family, internal }) => family === "IPv4" && !internal)?.address;
const staticUrl = await (await web.work('w("index.html","又来")')).preview();
const outside = lan ? await Promise.all([urlB, staticUrl].map((address) => raw(portOf(address), "GET / HTTP/1.1\r\n\r\n", lan))) : ["ECONNREFUSED"];
ok(outside.every((answer) => answer === "ECONNREFUSED"), "局域网里的别人打不开", outside);

// AI 又要动它：先停
await b.act("continue", { text: '脚本:w("名字.txt","乙二")' });
await b.until(({ status, turns }) => turns.length === 2 && status === "ready");
ok(!await alive(urlB) && b.job().tryout.doing === null, "再改改时，预览跟着停");
ok(await text(await b.preview()) === "乙二 3000 127.0.0.1", "改完再看，是新的");

// ---------- 常见的几种开法 ----------
const show = async (server, scripts) => {
  const job = await programs.work(`${scripts ? `const o=JSON.parse(r("package.json","utf8"));o.scripts=${JSON.stringify(scripts)};w("package.json",JSON.stringify(o));` : ""}w("server.js",${JSON.stringify(server)});w("二.mjs",${JSON.stringify(second)})`);
  const answer = await job.preview();
  const result = typeof answer === "string" ? { url: answer, text: await text(answer) } : { ...answer, state: job.job().tryout };
  await job.act("discard");
  return result;
};
// 后端先开、网页后开，网页再把请求转给后端
const second = `import http from "node:http";import { watch } from "node:fs";import { userInfo } from "node:os";
watch(".",{recursive:true},()=>{});userInfo();
await new Promise(r=>setTimeout(r,400));
http.createServer(async(q,a)=>{const x=await fetch("http://localhost:3001/api").then(r=>r.text());a.setHeader("content-type","text/html");a.end("page+"+x)}).listen(5173,"localhost",()=>console.log("Local: http://localhost:5173/app/"));`;
const pair = await show('require("child_process").spawn(process.execPath,["二.mjs"],{stdio:"inherit"});require("http").createServer((q,a)=>a.end("api")).listen(3001)');
ok(pair.text === "page+api" && /^http:\/\/localhost:\d+\/app\/$/.test(pair.url), "前后端一起开，打开的是网页那个", pair);
// 端口被占就换一个的写法；不同的写法都要能开
const busy = await show('const n=require("net"),t=n.createServer().listen(3000,()=>{const s=require("http").createServer((q,a)=>{a.setHeader("content-type","text/html");a.end("换到"+s.address().port)});s.on("error",e=>e.code==="EADDRINUSE"&&s.listen({port:3010,host:"::"})).listen(3000)})');
ok(busy.text === "换到3010", "它自己换端口也行", busy);
const env = await show('require("http").createServer((q,a)=>{a.setHeader("content-type","text/html");a.end(q.headers.host+" "+process.env.PORT)}).listen(process.env.PORT)', { start: "node server.js" });
ok(env.text === `localhost:${portOf(env.url)} ${portOf(env.url)}`, "只有 start 的，照环境变量开端口的", env);
const watched = await show('require("http").createServer((q,a)=>{a.setHeader("content-type","text/html");a.end("看着变化")}).listen(3000)', { dev: "node --watch server.js" });
ok(watched.text === "看着变化", "node --watch 也开得起来", watched);
const api = await show('require("http").createServer((q,a)=>a.end("{}")).listen(3000)');
ok(api.text === "{}", "只给数据、没有网页的，也打开给你看", api);

ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
ok(leftovers(app.dir) === 0, "没有留在后台的程序");
end();
