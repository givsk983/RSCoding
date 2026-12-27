// Python 写的网页项目：看得出要装什么、用哪条命令打开；装在副本里；预览、打开项目都行；装的时候不会顺便运行副本里的代码。
// 用假的 PyPI 和假的 Flask，不联网。这台电脑上有 uv 装的 Python 就用它，没有就用系统带的。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { checker, fakePypi, leftovers, openProject, prepare, start } from "./lib.mjs";

const { ok, end } = checker("Python 项目");
const pypi = await fakePypi();
/** 照真的 Flask 那样：先占好端口，再另开一个自己来干活，把占好的端口交给它。 */
const FLASK = `
import os, socket, subprocess, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import greet
class Flask:
    def __init__(self, name): self.name = name
    def run(self, host="127.0.0.1", port=5000, debug=False):
        if debug and "FLASK_CHILD" not in os.environ:
            s = socket.create_server((host, port)); s.set_inheritable(True)
            sys.exit(subprocess.call([sys.executable, *sys.argv], close_fds=False, env={**os.environ, "FLASK_CHILD": str(s.fileno())}))
        text = f"{greet.words} {self.name}"
        class Page(BaseHTTPRequestHandler):
            def do_GET(self):
                body = (text + " " + self.client_address[0]).encode()
                self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            def log_message(self, *a): pass
        server = ThreadingHTTPServer((host, port), Page, bind_and_activate=not debug)
        if debug:
            server.socket.close(); server.socket = socket.fromfd(int(os.environ["FLASK_CHILD"]), socket.AF_INET, socket.SOCK_STREAM)
            assert server.socket.getsockname()[1] == port and server.socket.family == socket.AF_INET, server.socket.getsockname()
        print(f" * Running on http://{host}:{port}", flush=True)
        server.serve_forever()
`;
const CLI = `
import importlib, os, sys
def main():
    sys.path.insert(0, os.getcwd())
    module, name = sys.argv[sys.argv.index("--app") + 1].split(":")
    getattr(importlib.import_module(module), name).run(port=int(os.environ["FLASK_RUN_PORT"]))
if __name__ == "__main__": main()
`;
pypi.publish("flask", "3.0.0", 100, { "flask/__init__.py": FLASK, "flask/__main__.py": CLI }, { needs: ["greet"], commands: { flask: "flask.__main__:main" } });
pypi.publish("greet", "1.0.0", 100, { "greet.py": 'words = "你好"\n', "greet.pth": 'import sys; open(sys.prefix + "/ran.txt", "a").write("x")\n' });
pypi.publish("greet", "2.0.0", 1, { "greet.py": 'words = "太新了"\n' });

const { home } = prepare("python");
const uv = join(homedir(), ".local", "share", "uv", "python");
if (existsSync(uv)) {
  mkdirSync(join(home, ".local", "share", "uv"), { recursive: true });
  symlinkSync(uv, join(home, ".local", "share", "uv", "python"));
}
const app = await start("python", 4571, { data: join(home, "..", "data"), env: pypi.env });
const folder = join(app.home, "项目 一");
const put = (files) => { for (const [path, text] of Object.entries(files)) { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), text); } };
put({
  "requirements.txt": "Flask>=3 # 网页\n", "app.py": 'from flask import Flask\napp = Flask("甲")\n', "a.txt": "一\n", ".gitignore": "*.db\n",
  // 装依赖时能上网，不能把副本里的代码运行起来。
  ...Object.fromEntries(["venv.py", "ensurepip.py", "pip.py", "zipfile.py", "sitecustomize.py", "usercustomize.py"].map((name) => [name, `open(${JSON.stringify(join("/tmp", `jianshi-ran-${process.pid}`))}, "w").write("x")\nraise SystemExit("被运行了")\n`])),
});
const project = await openProject(app, folder);
const { work } = project;
const text = async (url) => (await fetch(url).catch(() => undefined))?.text();
const settled = ({ tryout }) => tryout && !tryout.doing && (tryout.error || tryout.deps === "done");

try {
  // ---------- 装 ----------
  const one = await work('w("a.txt","甲\\n");for(const f of ["venv.py","ensurepip.py","pip.py","zipfile.py","usercustomize.py"])if(!r(f,"utf8"))throw 1');
  const state = one.job().tryout;
  ok(state.python && state.deps === "todo" && state.count === 1 && state.way === "script" && state.hosts.join() === "pypi.org" && /flask --app app:app/.test(state.script), "看得出要装什么、怎么打开", state);
  ok((await one.act("preview"))?.error === "deps_needed" && !existsSync(join(one.dir, "work", ".venv")), "没点头就不装");
  await one.act("install");
  await one.until(settled);
  ok(one.job().tryout.deps === "done" && existsSync(join(one.dir, "work", ".venv", "bin", "flask")) && !existsSync(join(one.dir, "work", ".venv", "ran.txt")), "装的时候，包里自带的代码没有运行", one.job().tryout);
  const url = await one.preview();
  ok(/^http/.test(url), "装好就能开", url);
  const page = await text(url);
  ok(page === "你好 甲 127.0.0.1", "打开的是它的网页，依赖的依赖也装了", page);
  ok(!page?.includes("太新了") || !existsSync(uv), "发布不到 7 天的不装", page);
  ok(!pypi.asked.some((path) => path.includes("greet-2")), "太新的连下载都没有", pypi.asked);
  ok(one.job().changes.map(({ path }) => path).join() === "a.txt", "装的东西不算进改动", one.job().changes);
  await one.act("close");
  await one.until(({ tryout }) => !tryout.doing);
  ok(!existsSync(join(one.dir, "show")) && leftovers(app.dir) === 0, "关掉就收拾干净");

  // ---------- 换几种写法 ----------
  const say = (code) => one.act("continue", { text: `脚本:${code}` });
  const next = async (code) => { const n = one.job().turns.length; await say(code); await one.until(({ status, turns }) => turns.length > n && status === "ready"); return one.preview(); };
  const debug = await next('w("app.py","from flask import Flask\\napp = Flask(\\"乙\\")\\nif __name__ == \\"__main__\\":\\n    app.run(debug=True)\\n")');
  ok(await text(debug) === "你好 乙 127.0.0.1", "自己会重开的那种也行", [debug, await text(debug)]);
  const named = await next('w("Procfile","web: flask --app app:app run --port $PORT\\n")');
  ok(await text(named) === "你好 乙 127.0.0.1", "Procfile 里写的命令，用得上 .venv 里的小程序", [named, await text(named)]);
  const broken = await next('rm("Procfile");w("app.py","from flask import Flask\\nimport nothere\\napp = Flask(1)\\n")');
  ok(broken?.code === "preview_missing" && /nothere/.test(broken.detail), "缺了什么说得清", broken);
  const wrong = await next('w("app.py","from flask import Flask\\napp = Flask(nope)\\n")');
  ok(wrong?.code === "preview_code" && /nope/.test(wrong.detail) && !wrong.detail.includes(app.dir), "代码写错了说得清", wrong);
  await next('w("app.py","from flask import Flask\\napp = Flask(\\"丙\\")\\n")');

  // ---------- 要的东西变了 ----------
  await one.act("close");
  await next('w("requirements.txt","Flask>=3\\nnope-nothere==9\\n")');
  ok(one.job().tryout.deps === "changed" && one.job().tryout.count === 2, "多要了一个，知道要重装", one.job().tryout);
  await one.act("install");
  await one.until(settled);
  ok(one.job().tryout.error?.code === "deps_gone" && !existsSync(join(one.dir, "work", ".venv")), "找不到的说得清，不留半截", one.job().tryout);
  for (const [line, why] of [["--extra-index-url https://a.b\\nflask", "spec"], ["x @ https://a.b/x.whl", "spec"], ["git+https://a.b/c", "spec"], ["-r ../../x.txt", "spec"]]) {
    await next(`w("requirements.txt","${line}\\n")`);
    ok(one.job().tryout.deps === "unsupported" && one.job().tryout.why === why && (await one.act("install"))?.error === "deps_unsupported", `不平常的写法不装：${line}`, one.job().tryout);
  }
  await next('w("requirements.txt","Flask>=3\\n")');

  // ---------- 采用之后 ----------
  await one.act("install");
  await one.until(settled);
  ok(await one.act("apply") === null && !existsSync(join(folder, ".venv")), "采用时不会带进项目");
  await one.until(({ status }) => status === "applied");
  const opened = await project.open();
  ok(await text(opened) === "你好 丙 127.0.0.1", "打开项目：装过的不用再装", opened);
  await project.close();
  const two = await work('w("b.txt","1");w("c.txt",String((await import("node:fs")).existsSync(cwd+"/.venv/bin/flask")))');
  ok(two.job().tryout.deps === "done" && readFileSync(join(two.dir, "work", "c.txt"), "utf8") === "true", "再派的活也不用再装", two.job().tryout);
  ok(await text(await two.preview()) === "你好 丙 127.0.0.1", "抄来的那份也开得起来");
  await two.act("discard");

  // ---------- 不用装东西的 ----------
  rmSync(join(folder, "requirements.txt"));
  put({ "app.py": 'import http.server, os, socketserver\nos.makedirs("d", exist_ok=True)\nopen("d/x.db", "w").write("1")\nhttp.server.ThreadingHTTPServer(("", 8000), http.server.SimpleHTTPRequestHandler).serve_forever()\n', "index.html": "<p>自带的" });
  const three = await work('w("b.txt","1")');
  ok(three.job().tryout.deps === "none" && await text(await three.preview()) === "<p>自带的", "只用 Python 自带的，不用装就能开", three.job().tryout);
  ok(!existsSync(join(folder, "d")) && !existsSync(join(three.dir, "work", "d")), "它写的文件只在预览的那一份里");
  await three.act("discard");
  ok(!existsSync(`/tmp/jianshi-ran-${process.pid}`), "从头到尾没有在外面运行过副本里的代码");
  ok(!/Error/.test(app.log()), "后台无报错", app.log());
} finally {
  await app.stop();
  pypi.close();
}
ok(leftovers(app.dir) === 0 && !readdirSync("/tmp").includes(`jianshi-ran-${process.pid}`), "没有留在后台的程序");
end();
