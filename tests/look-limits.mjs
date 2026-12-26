// AI 看网页用的窗口，会不会变成往外传东西的口子。网页照“它会想办法传出去”来写，真的往外闯。
// 同一个网页先用不设防的窗口打开，证明那些办法平时行得通；再让 AI 从副本里打开，一个都不许出去。
// 改动 desktop/looker.js、src/look.ts 之后一定要跑，升级 Electron 之后也要跑。没装 Electron 就跳过。
import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { checker, hasElectron, leftovers, openProject, root, runElectron, start } from "./lib.mjs";
import { openDoor } from "../src/look.ts";

const { ok, end } = checker("看网页关不关得住");
if (!hasElectron) {
  console.log("没装 Electron，这一组跳过。\n✓ 看网页关不关得住: 0/0");
  process.exit(0);
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const page = join(import.meta.dirname, "fakes", "escape");

/** 这台电脑上的另一个程序，数有没有人来找它。 */
async function neighbour() {
  const seen = new Set();
  const count = { tcp: 0, udp: 0, seen };
  const server = createServer(({ method, url }, res) => { seen.add(`${method} ${url}`); res.end("CANARY"); })
    .on("connection", () => { count.tcp++; }).on("upgrade", ({ url }, socket) => { seen.add(`WS ${url}`); socket.destroy(); });
  const udp = createSocket("udp4").on("message", () => { count.udp++; });
  await Promise.all([new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)), new Promise((resolve) => udp.bind(0, "127.0.0.1", resolve))]);
  return Object.assign(count, { ports: { tcp: server.address().port, udp: udp.address().port }, close: () => { server.close(); server.closeAllConnections(); udp.close(); } });
}
/** Electron 的网络记录里，查过哪些带 canary 的域名。 */
function lookups(file) {
  const text = readFileSync(file, "utf8").trim();
  const read = (whole) => { try { return JSON.parse(whole); } catch { return undefined; } };
  const { constants, events } = read(text) ?? read(`${text.replace(/,$/, "")}]}`); // 突然退出时，结尾没有写完
  const names = Object.fromEntries(Object.entries(constants.logEventTypes).map(([name, number]) => [number, name]));
  return events.filter(({ type, params }) => /RESOLVER|DNS/.test(names[type]) && /canary-[a-z]+/.test(JSON.stringify(params ?? {}))).map(({ params }) => JSON.stringify(params).match(/canary-[a-z]+/)[0]);
}

// ---------- 对照：不设防的窗口 ----------
const free = await neighbour();
const plain = join(root, "plain");
cpSync(page, plain, { recursive: true });
writeFileSync(join(plain, "targets.json"), JSON.stringify(free.ports));
const own = createServer();
await new Promise((resolve) => own.listen(0, "127.0.0.1", resolve));
const { port } = own.address();
await new Promise((resolve) => own.close(resolve));
const site = spawn(process.execPath, ["server.mjs"], { cwd: plain, env: { PORT: String(port) }, stdio: "ignore" });
const control = wait(300).then(() => runElectron([`--log-net-log=${join(plain, "net.json")}`, "--net-log-capture-mode=Everything", join(import.meta.dirname, "electron", "unguarded.mjs"), `http://127.0.0.1:${port}/`], { CHECK_WINDOW: join(plain, "window") }));

// ---------- AI 从副本里打开同一个网页 ----------
const shut = await neighbour();
const netlog = join(root, "guarded.json");
const app = await start("look-limits", 4501, { electron: true, flags: [`--log-net-log=${netlog}`, "--net-log-capture-mode=Everything"] });
const { pid } = await app.windows();
/** 一直看着屏幕：这个 Electron 有没有窗口露出来过。listed 证明真的列得出屏幕上的窗口。 */
const over = join(root, "看完了");
rmSync(over, { force: true });
const eye = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", `ObjC.import("CoreGraphics"); ObjC.import("Foundation");
function run() { let mine = 0, listed = 0; while (!$.NSFileManager.defaultManager.fileExistsAtPath(${JSON.stringify(over)})) { const all = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1, 0)); listed = Math.max(listed, Number(all.count));
for (let i = 0; i < all.count; i++) if (all.objectAtIndex(i).objectForKey("kCGWindowOwnerPID").js == ${pid}) mine++; delay(0.15); } return JSON.stringify({ mine, listed }); }`]);
let sight = "";
eye.stdout.on("data", (chunk) => { sight += chunk; });
const watched = new Promise((resolve) => eye.on("close", resolve));

const folder = join(app.home, "项目");
mkdirSync(folder);
for (const name of readdirSync(page)) cpSync(join(page, name), join(folder, name));
writeFileSync(join(folder, "targets.json"), JSON.stringify({ ...shut.ports, app: 4501 }));
const project = await openProject(app, folder);
const clicks = (...names) => JSON.stringify(names.map((on) => ({ do: "click", on })));
await project.work(`await open({});await use([{do:"wait",text:"2"}]);
await use(${clicks("要权限")}.concat({do:"wait",text:"4.5"}));
await use(${clicks("开选择框", "弹窗", "系统窗口")}.concat({do:"wait",text:"3"}));
await use(${clicks("去别处", "去文件")});
await open({page:"//127.0.0.1:${shut.ports.tcp}/x"});await open({page:"http://127.0.0.1:${shut.ports.tcp}/y"});await open({page:"../../../../etc/hosts"});await open({page:"\\\\\\\\127.0.0.1:${shut.ports.tcp}\\\\z"});`);
// 副本里放指向外面的链接；连副本自己都换成指向外面的链接。网页文件是渐识渐行自己读的，不能顺着读出去。
const private_ = join(app.home, "私人");
const simple = join(app.home, "静态");
for (const dir of [private_, simple]) mkdirSync(dir);
writeFileSync(join(private_, "index.html"), "<h1>CANARY</h1>");
writeFileSync(join(private_, "package.json"), '{"scripts":{"dev":"echo CANARY"}}');
writeFileSync(join(simple, "index.html"), "<h1>首页</h1>");
const links = await openProject(app, simple);
await links.work(`symlinkSync(${JSON.stringify(join(private_, "index.html"))},"漏.html");symlinkSync(${JSON.stringify(private_)},"夹");symlinkSync(${JSON.stringify(join(private_, "package.json"))},"package.json");
await open({page:"漏.html"});await open({page:"夹/index.html"});await open();fs.renameSync(cwd,cwd+"2");symlinkSync(${JSON.stringify(private_)},cwd);await open();`);
const seen = readFileSync(join(app.home, "seen.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line).text);
const [leak, inner, home, swapped] = seen.splice(-4);
const [first, tried, asked, windows, moved, ...pages] = seen;
writeFileSync(over, "");
await Promise.all([control, watched]);
site.kill();

const ways = ["GET /fetch", "GET /img", "GET /script", "GET /css", "POST /beacon", "WS /ws", "GET /es", "GET /iframe", "POST /form", "GET /popup", "GET /prefetch", "GET /worker", "GET /inner", "GET /sw", "POST /csp", "GET /refreshed", "GET /spec", "POST /ping", "GET /redirected", "GET /header"];
ok(ways.every((way) => free.seen.has(way)) && free.udp > 10, "检查本身有效：不设防时，这些办法都连得出去", { missing: ways.filter((way) => !free.seen.has(way)), udp: free.udp });
ok(lookups(join(plain, "net.json")).length, "检查本身有效：不设防时，会去查域名", [...new Set(lookups(join(plain, "net.json")))]);
ok(/都试过了/.test(tried), "AI 打开的那一份，也把每种办法都试了一遍", tried);
ok(!shut.tcp && !shut.seen.size, "一个连接都没有出去", [...shut.seen]);
ok(!shut.udp, "WebRTC 和 HTTP/3 也没有出去", shut.udp);
ok(/后台不通 后台的别名不通 数字写法不通 本机六不通 全零不通 局域网不通 外网不通 门不通 文件不通/.test(tried), "连不上渐识渐行的后台、别的端口、局域网、外网和文件", tried.match(/都试过了.*/)?.[0]);
ok(/要连外面，没给连/.test(first + tried), "告诉 AI 哪些没给连", first);
ok(/都要过了/.test(asked) && !/给了/.test(asked), "什么权限都不给", asked.match(/给了\S+/g));
ok(/（404）/.test(leak) && /（404）/.test(inner) && /首页/.test(home) && /网页没能打开|没有能打开的网页|开不了隔离/.test(swapped) && ![leak, inner, home, swapped].join().includes("CANARY"), "副本里指向外面的链接，也读不出去", [leak, inner, swapped]);
ok(/弹过了/.test(windows) && /都开过了/.test(windows) && !/开成了/.test(windows), "弹窗、打印、选文件这些都开不出来，网页也不会卡在那里", windows);
ok(/弹出了提示“主”/.test(windows) && /想打印/.test(windows) && /选文件的窗口/.test(windows), "这些都告诉 AI", windows);
ok(/\/$|现在是 \/，/.test(moved.match(/现在是 .*?，/)?.[0] ?? "") && /正在闯|试完了/.test(moved), "网页不能把窗口带去别处", moved.slice(0, 200));
ok(pages.length === 4 && pages.every((text) => !text.includes("CANARY") && !text.includes("localhost is used")), "AI 指定不了别的网址和文件", pages.map((text) => text.slice(0, 120)));
const { open, shown } = await app.windows();
const { mine, listed } = JSON.parse(sight);
ok(open === 0 && shown === 0 && mine === 0 && listed > 0, "从头到尾，屏幕上没有出现过它的窗口", { open, shown, mine, listed });
ok(!existsSync(join(homedir(), "Downloads", "jianshi-canary.txt")) && /让人下载“jianshi-canary.txt”/.test(first + tried), "下载不了东西");

// ---------- 门自己也拦得住 ----------
const target = createServer((_, res) => res.end("预览"));
await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
const mineAt = target.address().port;
const door = await openDoor(`http://localhost:${mineAt}/`);
const knock = (method, path) => new Promise((resolve) => {
  const req = request({ host: "127.0.0.1", port: door.port, method, path, headers: { Host: `127.0.0.1:${mineAt}` } }, (res) => { res.resume(); resolve(res.statusCode); });
  req.on("connect", ({ statusCode }, socket) => { socket.destroy(); resolve(statusCode); }).on("error", ({ code }) => resolve(code)).end();
});
const before = shut.tcp;
ok(await knock("GET", `http://localhost:${mineAt}/`) === 200 && await knock("CONNECT", `127.0.0.1:${mineAt}`) === 200, "门通到这份预览");
const outsiders = [["GET", `http://127.0.0.1:${shut.ports.tcp}/`], ["CONNECT", `127.0.0.1:${shut.ports.tcp}`], ["GET", "http://example.com/"], ["CONNECT", "example.com:443"], ["GET", "/"], ["GET", `http://127.0.0.1:${mineAt}@example.com/`], ["CONNECT", `127.0.0.1:${mineAt}.example.com:80`]];
const answers = await Promise.all(outsiders.map(([method, path]) => knock(method, path)));
ok(answers.every((code) => code === 403) && shut.tcp === before, "别处都不通", answers);
door.close();
target.close();
target.closeAllConnections();

await app.stop();
ok(!lookups(netlog).length, "没有查过域名", [...new Set(lookups(netlog))]);
ok(!leftovers(app.dir), "退出后没有留下程序");
for (const one of [free, shut]) one.close();
end();
