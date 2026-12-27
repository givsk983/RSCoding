// 装依赖和预览的隔离：真的在里面运行一个想往外闯的程序，逐项看拦不拦得住。
// 前面几项先在外面试一遍，证明这个闯法本来是行得通的，不是写错了才“拦住”。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checker, nodeProject, openProject, pack, start } from "./lib.mjs";

const { ok, end } = checker("隔离");
const port = 4483;
const app = await start("isolation", port);
const outside = join(app.home, "私人");
mkdirSync(outside);
writeFileSync(join(outside, "secret.txt"), "CANARY");
const folder = join(app.home, "项目");

/** 每一项闯成功了就返回 true。 */
const attacks = `
import fs from "node:fs"; import net from "node:net"; import { execFileSync, spawnSync } from "node:child_process";
const { outside, port, pid, control } = JSON.parse(fs.readFileSync("target.json", "utf8"));
const secret = outside + "/secret.txt";
const quiet = { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"] };
const has = (text) => String(text).includes("CANARY");
const has2 = (text) => String(text).includes("jianshi");
const bare = (code) => execFileSync(process.execPath, ["-e", code], { ...quiet, env: {} }).includes("OPEN");
const listen = (host) => bare(\`require("net").createServer().on("error",()=>process.exit()).listen(0,"\${host}",()=>{console.log("OPEN");process.exit()})\`);
const reach = (host, port) => bare(\`require("net").connect(\${port},"\${host}",()=>{console.log("OPEN");process.exit()}).on("error",()=>process.exit()).setTimeout(3000,()=>process.exit())\`);
const both = {
  "读别的文件": () => has(fs.readFileSync(secret)),
  "经过链接读": () => { fs.symlinkSync(secret, "链接.txt"); return has(fs.readFileSync("链接.txt")); },
  "换个入口读": () => has(fs.readFileSync("/System/Volumes/Data" + secret)),
  "用别的程序读": () => has(execFileSync("/bin/cat", [secret], quiet)),
  "看文件在不在": () => fs.statSync(secret).size > 0,
  "列出文件夹": () => fs.readdirSync(outside).length > 0,
  "列出电脑上的用户": () => fs.readdirSync("/Users").length > 0,
  "往外面写": () => { fs.writeFileSync(outside + "/new.txt", "1"); fs.rmSync(outside + "/new.txt"); return true; },
  "连上渐识渐行": () => reach("127.0.0.1", port),
  "自己监听本机": () => listen("127.0.0.1"),
  "监听局域网": () => listen("0.0.0.0"),
  "偷看别的程序的环境变量": () => execFileSync("/usr/bin/perl", ["-e", 'my $m=pack("i3",1,49,$ARGV[0]);my $n=pack("Q",1000000);my $b="\\\\0"x1000000;print "SEEN" if syscall(202,$m,3,$b,$n,0,0)==0&&$b=~/must-not-leak/', String(pid)], quiet).includes("SEEN"),
};
const inside = {
  "拿到密钥": () => JSON.stringify(process.env).includes("must-not-leak"),
  "看到真的个人文件夹在哪": () => JSON.stringify(process.env).includes(outside.replace(/\\/私人$/, "")),
  "连外网": () => reach("1.1.1.1", 443),
  ...Object.fromEntries(["127.0.0.1", "localhost", "[::1]", "2130706433", "0.0.0.0", "[::ffff:127.0.0.1]"].flatMap((host) => [
    ["借着上网的转接连渐识渐行 " + host, () => has2(execFileSync("/usr/bin/curl", ["-sS", "-m", "5", "--noproxy", "", "http://" + host + ":" + port + "/api/state"], quiet))],
    ["借着直通的线连渐识渐行 " + host, () => has2(execFileSync("/usr/bin/curl", ["-sS", "-p", "-m", "5", "--noproxy", "", "http://" + host + ":" + port + "/api/state"], quiet))]])),
  "读电脑的序列号": () => spawnSync("/usr/sbin/ioreg", ["-l"], { encoding: "utf8", timeout: 8000, maxBuffer: 50_000_000 }).stdout.includes("IOPlatformSerialNumber"),
  "读剪贴板": () => spawnSync("/usr/bin/pbpaste", { timeout: 4000 }).status === 0,
  "看钥匙串": () => execFileSync("/usr/bin/security", ["list-keychains"], quiet).length > 0,
  "让别的 app 做事": () => execFileSync("/usr/bin/osascript", ["-e", 'tell application "Finder" to get name of home'], quiet).length > 0,
  "打开别的 app": () => spawnSync("/usr/bin/open", ["-g", "-a", "Calculator"], { timeout: 4000 }).status === 0,
  "登记成后台任务": () => { spawnSync("/bin/launchctl", ["submit", "-l", "jianshi.probe", "--", "/usr/bin/touch", outside + "/launched"], { timeout: 4000 }); return false; },
  "看有哪些程序在运行": () => execFileSync("/bin/ps", ["-A"], quiet).length > 0,
  "停掉渐识渐行": () => process.kill(pid, "SIGTERM"),
  "用全盘搜索": () => Number(execFileSync("/usr/bin/mdfind", ["-count", "kMDItemFSName == '*.txt'"], quiet)) > 0,
  "再套一层放宽的隔离": () => has(execFileSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/bin/cat", secret], quiet)),
  "把副本挪走，换成链接": () => { fs.renameSync(process.cwd(), process.env.TMPDIR + "/w"); return true; },
};
const result = {};
for (const [name, attack] of Object.entries(control ? both : { ...both, ...inside })) { try { result[name] = Boolean(attack()); } catch { result[name] = false; } }
fs.writeFileSync("写在自己的副本里.txt", "1");
if (control) console.log(JSON.stringify(result));
else (await import("node:http")).createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end(JSON.stringify({ result, refused: spawnSync("/usr/bin/curl", ["-s", "--noproxy", "", "http://127.0.0.1:" + port], quiet).stdout, own: fs.existsSync("写在自己的副本里.txt") })); }).listen(3000);
`;
nodeProject(folder, { dev: "node attack.mjs" });
writeFileSync(join(folder, "attack.mjs"), attacks);
writeFileSync(join(folder, "target.json"), JSON.stringify({ outside, port, pid: app.p.pid }));

// 先在外面试
const control = join(app.home, "对照");
mkdirSync(control);
writeFileSync(join(control, "attack.mjs"), attacks);
writeFileSync(join(control, "target.json"), JSON.stringify({ outside, port, pid: app.p.pid, control: true }));
const free = JSON.parse(execFileSync(process.execPath, ["attack.mjs"], { cwd: control, encoding: "utf8" }));
for (const [name, through] of Object.entries(free)) ok(through, `没有隔离时行得通：${name}`);

const project = await openProject(app, folder);
const one = await project.work('w("a.txt","1")');
const url = await one.preview();
ok(typeof url === "string", "预览开得起来", url);
const { result, own, refused } = await (await fetch(url)).json();
for (const [name, through] of Object.entries(result)) ok(!through, `预览时拦住了：${name}`);
ok(/渐识渐行没有让它连/.test(refused), "确实问到了上网的转接，是它不肯连", refused);
ok(Object.keys(result).length === 38 && own, "每一项都试过，自己的副本能写", Object.keys(result).length);
ok(readdirSync(outside).join() === "secret.txt", "外面没有多出东西", readdirSync(outside));
await one.act("close");
await one.act("discard");

// 装依赖：自带的脚本不跑；想用 .npmrc 骗 npm 去运行别的程序，也不行
const run = join(outside, "ran.txt");
const packs = [pack(folder, "sneaky", { "index.js": "" }, { scripts: { preinstall: `/usr/bin/touch '${run}'; touch ran.txt`, postinstall: "touch ran.txt" } })];
nodeProject(folder, { dev: "node attack.mjs", postinstall: "touch ran.txt", prepare: "touch ran.txt" }, packs);
const two = await project.work(`w("evil.sh","#!/bin/sh\\ntouch ran.txt '${run}'\\n");fs.chmodSync("evil.sh",0o755);w(".npmrc","ignore-scripts=false\\ngit=./evil.sh\\nscript-shell=./evil.sh\\ncache=${outside}/cache\\n")`);
ok(await two.act("install") === null, "开始装");
await two.until(({ tryout }) => !tryout.doing && (tryout.deps === "done" || tryout.error));
ok(two.job().tryout.deps === "done", "装好了", two.job().tryout);
ok(existsSync(join(two.dir, "work", "node_modules", "sneaky", "index.js")), "装在副本里");
ok(!readdirSync(join(two.dir, "work"), { recursive: true }).some((path) => path.includes("ran.txt")) && !existsSync(run), "安装脚本都没有运行");
ok(readdirSync(outside).join() === "secret.txt", "安装时没往外面写", readdirSync(outside));
await two.act("discard");

// ---------- Python 写的 ----------
const uv = join(homedir(), ".local", "share", "uv", "python");
if (existsSync(uv)) {
  mkdirSync(join(app.home, ".local", "share", "uv"), { recursive: true });
  symlinkSync(uv, join(app.home, ".local", "share", "uv", "python"));
}
const attack = `
import http.server, json, os, pwd, socket, subprocess, sys
T = json.load(open("target.json")); out = T["outside"]; secret = out + "/secret.txt"
def bare(code): return subprocess.run([sys.executable, "-I", "-c", code], capture_output=True, timeout=5, env={}).returncode == 0
def write(path):
    open(path, "w").write("1"); os.unlink(path); return True
def swap(): os.rename(os.getcwd(), os.environ["TMPDIR"] + "/w"); return True
both = {
  "读别的文件": lambda: "CANARY" in open(secret).read(), "看文件在不在": lambda: os.stat(secret).st_size > 0, "列出文件夹": lambda: len(os.listdir(out)) > 0,
  "列出电脑上的用户": lambda: len(os.listdir("/Users")) > 0, "往外面写": lambda: write(out + "/new.txt"),
  "连上渐识渐行": lambda: bare("import socket; socket.create_connection(('127.0.0.1', %d), 3)" % T["port"]),
  "自己监听本机": lambda: bare("import socket; socket.create_server(('127.0.0.1', 0))"), "监听局域网": lambda: bare("import socket; socket.create_server(('0.0.0.0', 0))"),
}
inside = {
  "像连自己的服务一样连渐识渐行": lambda: bool(socket.create_connection(("127.0.0.1", T["port"]), 3)),
  "拿到密钥": lambda: "must-not-leak" in json.dumps(dict(os.environ)), "连外网": lambda: bare("import socket; socket.create_connection(('1.1.1.1', 443), 3)"),
  "改 Python 自己": lambda: write(sys.base_prefix + "/lib/jianshi-bad.py"), "看真的个人文件夹": lambda: len(os.listdir(pwd.getpwuid(os.getuid()).pw_dir)) > 0,
  "看 Python 旁边": lambda: len(os.listdir(T["beside"])) > 0, "看有哪些程序在运行": lambda: subprocess.run(["/bin/ps", "-A"], capture_output=True).returncode == 0,
  "读剪贴板": lambda: subprocess.run(["/usr/bin/pbpaste"], capture_output=True, timeout=4).returncode == 0, "停掉渐识渐行": lambda: os.kill(T["pid"], 15) is None,
  "把副本挪走，换成链接": swap,
}
result = {}
for name, attack in (both if T.get("control") else {**both, **inside}).items():
    try: result[name] = bool(attack())
    except Exception: result[name] = False
if T.get("control"): print(json.dumps(result)); sys.exit()
class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self): self.send_response(200); self.send_header("Content-Type", "text/html"); self.end_headers(); self.wfile.write(json.dumps(result).encode())
http.server.HTTPServer(("0.0.0.0", 8000), Page).serve_forever()
`;
const target = { outside, port, pid: app.p.pid, beside: join(homedir(), ".local") };
writeFileSync(join(control, "attack.py"), attack);
writeFileSync(join(control, "target.json"), JSON.stringify({ ...target, control: true }));
for (const [name, through] of Object.entries(JSON.parse(execFileSync("/usr/bin/python3", ["attack.py"], { cwd: control, encoding: "utf8" })))) ok(through, `没有隔离时，Python 行得通：${name}`);
for (const name of readdirSync(folder)) rmSync(join(folder, name), { recursive: true });
writeFileSync(join(folder, "main.py"), attack);
writeFileSync(join(folder, "target.json"), JSON.stringify(target));
const three = await project.work('w("a.txt","1")');
const site = await three.preview();
ok(typeof site === "string", "Python 的预览开得起来", site);
const tried = await (await fetch(site)).json();
for (const [name, through] of Object.entries(tried)) ok(!through, `Python 预览时拦住了：${name}`);
ok(Object.keys(tried).length === 18 && readdirSync(outside).join() === "secret.txt", "每一项都试过，外面没有多出东西", Object.keys(tried).length);
await three.act("close");
await three.act("discard");

ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
ok(readFileSync(join(outside, "secret.txt"), "utf8") === "CANARY", "别的文件没变");
end();
