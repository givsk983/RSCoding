// 预览和打开项目时，里面的程序默认能上网：只通公开的网站，“设置”里能关，关掉马上断。AI 自己看网页时照旧不能。外面的网站是假的。
// 转接本身拦不拦得住在 gate.mjs；从里面往外闯在 isolation.mjs。
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { openSite } from "./fakes/outside.mjs";
import { checker, hasElectron, leftovers, nodeProject, openProject, start } from "./lib.mjs";

const { ok, end } = checker("预览时能上网");
const site = await openSite();
let app = await start("preview-online", 4573, { electron: hasElectron, env: { ...site.env, JIANSHI_PREVIEW_WAIT: "8000" } });
const uv = join(homedir(), ".local", "share", "uv", "python");
if (existsSync(uv)) { mkdirSync(join(app.home, ".local", "share", "uv"), { recursive: true }); symlinkSync(uv, join(app.home, ".local", "share", "uv", "python")); }
const isOn = async () => (await app.get("/api/state")).previewOnline;
const turn = (on, origin) => app.post("/api/preview/online", { on }, origin);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const read = async (url, path = "") => JSON.parse((await (await fetch(new URL(path, url))).text()).replace(/<[^>]*>/g, ""));

/** 停掉预览，等页面也知道了。 */
const shut = async (job) => { await job.act("close"); await job.until(({ tryout }) => !tryout.doing); };

/** 一个后台程序：网页打开一次，就照各种写法去连一遍。 */
const SERVER = `
const http = require("http"), https = require("https");
const plain = (url, more) => new Promise((yes, no) => (url.startsWith("https") ? https : http).get(url, more ?? {}, (r) => { let t = ""; r.on("data", (c) => t += c).on("end", () => yes(t)); }).on("error", no));
const ask = async (url) => { const r = await fetch(url, { signal: AbortSignal.timeout(3000) }); return r.status + " " + await r.text(); };
const tell = async (go) => { try { return await go(); } catch (e) { return "不通 " + (e.cause?.code ?? e.code ?? e.message); } };
const loose = { rejectUnauthorized: false };
http.createServer((q, r) => r.end("自己的后台")).listen(4001);
http.createServer(async (q, r) => {
  const all = {
    网站: () => ask("http://site.test/"), 老写法: () => plain("http://site.test/"), 加密的: () => plain("https://site.test/", loose),
    ...Object.fromEntries(["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].map((host) => ["自己 " + host, () => ask("http://" + host + ":4001/")])), 自己老写法: () => plain("http://localhost:4001/"),
    渐识渐行: () => ask("http://127.0.0.1:" + process.argv[2] + "/api/state"), 指向本机的名字: () => ask("http://local.test/"), 局域网: () => ask("http://192.168.1.1/"), 指向局域网的名字: () => ask("http://lan.test/"),
  };
  const out = {};
  for (const [name, go] of Object.entries(all)) out[name] = await tell(go);
  r.setHeader("content-type", "text/html; charset=utf-8");
  r.end("<p>" + JSON.stringify(out) + "</p>");
}).listen(3000);`;
const files = `w("server.js",${JSON.stringify(SERVER)})`;
const folder = join(app.home, "天气");
nodeProject(folder, { dev: "node server.js 4573" });
const project = await openProject(app, folder);

// ---------- 默认 ----------
ok(await isOn() === true, "默认开着");
ok((await Promise.all([turn(false, "http://evil.example"), turn(false, "null")])).every(({ status }) => status === 403) && await isOn() === true, "别的网页动不了它");
const one = await project.work(files);
const last = () => app.calls().filter(({ args }) => args.includes("--permission-mode")).at(-1);
ok(last().sys.includes("只通公网上的网站（80 和 443 端口）。后台程序是经过") && last().sys.includes("不要因此换成编出来的数据") && !last().sys.includes("用户在“设置”里关掉了“预览时能上网”"), "告诉 AI：用户打开时能上网，它自己看时不能");
const url = await one.preview();
ok(typeof url === "string" && one.job().tryout.online === true, "预览开得起来", url);
const got = await read(url);
ok(got.网站 === "200 外面的网站" && got.老写法 === "外面的网站" && got.加密的 === "外面的网站", "后台程序能上网，几种写法都行", got);
ok(Object.entries(got).filter(([name]) => name.startsWith("自己")).every(([, text]) => /自己的后台$/.test(text)), "自己的几个程序照旧互相连得上", got);
ok(got.渐识渐行 === "不通 ECONNREFUSED" && ["指向本机的名字", "局域网", "指向局域网的名字"].every((name) => /^403 渐识渐行没有让它连/.test(got[name])), "这台电脑和局域网连不上，说得出原因", got);

// ---------- 关掉 ----------
const visits = site.visits.length;
ok((await turn(false)).ok && await isOn() === false, "能关");
await one.until(({ tryout }) => tryout.online === false);
ok(one.job().tryout.doing === "on", "关掉以后，预览还开着，页面知道它上不了网", one.job().tryout);
const cut = await read(url).catch(() => one.job().tryout);
ok(/^不通/.test(cut.网站) && /^不通/.test(cut.老写法) && /^不通/.test(cut.渐识渐行) && /自己的后台$/.test(cut["自己 localhost"]) && site.visits.length === visits, "开着的马上断网，程序接着运行", cut);
await shut(one);
const again = await read(await one.preview());
ok(/^不通/.test(again.网站) && /^不通/.test(again.加密的) && /自己的后台$/.test(again["自己 [::1]"]), "关着的时候打开，不能上网", again);
await shut(one);
await project.work('w("a.txt","1")');
ok(last().sys.includes("用户在“设置”里关掉了“预览时能上网”"), "也告诉 AI 了");
const NEEDS = 'w("server.js","fetch(\\"http://site.test/\\").then(()=>require(\\"http\\").createServer((q,r)=>{r.setHeader(\\"content-type\\",\\"text/html\\");r.end(\\"开了\\")}).listen(3000))")';
const early = await project.work(NEEDS);
ok((await early.preview())?.code === "preview_offline", "一启动就要上网的，说是因为关掉了", early.job().tryout.error);
await turn(true);
const later = await project.work(NEEDS);
ok(/^http/.test(await later.preview()), "打开以后就起得来", later.job().tryout);
await shut(later);
const lost = await project.work('w("server.js","require(\\"dns\\").lookup(\\"nowhere.test\\",(e)=>{if(e)throw e})")');
ok((await lost.preview())?.code === "preview_unreached", "能上网但没连上的，换一种说法", lost.job().tryout.error);

// ---------- 打开项目 ----------
await one.act("apply");
await one.until(({ status }) => status === "applied");
const opened = await project.open();
ok(/^http/.test(opened) && (await project.opened()).online === true, "打开项目也一样", opened);
const inside = await read(opened);
ok(inside.网站 === "200 外面的网站" && /^不通/.test(inside.渐识渐行), "里面的程序能上网，连不上渐识渐行", inside);
await turn(false);
ok((await project.opened()).online === false && /^不通/.test((await read(opened)).网站), "关掉也马上断");
await project.close();
await turn(true);

// ---------- Python 写的 ----------
const PY = `
import http.server, json, urllib.request
def ask(url):
    try: return urllib.request.urlopen(url, timeout=3).read().decode()
    except Exception as error: return "不通 " + str(getattr(error, "code", getattr(error, "reason", error)))
class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.send_header("Content-Type", "text/html"); self.end_headers()
        if self.path == "/me": return self.wfile.write("自己".encode())
        self.wfile.write(json.dumps({"网站": ask("http://site.test/"), "自己": ask("http://127.0.0.1:8000/me"), "渐识渐行": ask("http://127.0.0.1:4573/api/state")}).encode())
http.server.ThreadingHTTPServer(("0.0.0.0", 8000), Page).serve_forever()
`;
const snake = join(app.home, "蟒蛇");
mkdirSync(snake);
const python = await openProject(app, snake);
const two = await python.work(`w("main.py",${JSON.stringify(PY)})`);
const place = await two.preview();
const said = typeof place === "string" ? await read(place).catch((error) => [String(error), place]) : place;
ok(said.网站 === "外面的网站" && said.自己 === "自己" && /^不通 .*refused/.test(said.渐识渐行), "Python 写的也一样", said);
await shut(two);

// ---------- AI 自己看网页 ----------
if (hasElectron) {
  const before = site.visits.length;
  const three = await project.work('w("b.txt","1");last=await open({})');
  const saw = three.job().turns.at(-1).summary;
  ok(/自己的后台/.test(saw) && /"网站":"不通/.test(saw) && !/外面的网站/.test(saw) && site.visits.length === before, "它看的时候，后台程序照旧不能上网", saw);
}

// ---------- 退出、重新打开 ----------
await turn(false);
await app.stop();
app = await start("preview-online", 4573, { data: app.dir, env: site.env });
ok(await isOn() === false, "重新打开 app，开关还是原来的");
await sleep(200);
ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
ok(!leftovers(app.dir), "没有留下程序", leftovers(app.dir));
site.close();
end();
