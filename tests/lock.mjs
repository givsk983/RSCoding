// 补锁文件：从零做的项目、AI 新加的依赖也能装。npm 官网换成假的，经过本机代理去连，不联网。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { checker, leftovers, openProject, root, start } from "./lib.mjs";

const { ok, end } = checker("补锁文件");
const HOST = "http://registry.test/";

// ---------- 假的 npm 官网 ----------
const shelf = {};
const asked = [];
let slow = false;
/** 上架一个包。days 是几天前发布的。 */
function publish(name, version, days, more = {}) {
  const temp = join(root, "shelf", `${name}-${version}`);
  mkdirSync(join(temp, "package"), { recursive: true });
  const info = { name, version, ...more };
  writeFileSync(join(temp, "package", "package.json"), JSON.stringify(info));
  writeFileSync(join(temp, "package", "index.js"), `module.exports = "${name} ${version}"`);
  const tgz = execFileSync("/usr/bin/tar", ["-czf", "-", "-C", temp, "package"]);
  const file = `${name}/-/${name}-${version}.tgz`;
  shelf[file] = tgz;
  const entry = shelf[name] ??= { name, versions: {}, time: {}, "dist-tags": {} };
  const integrity = `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
  entry.versions[version] = { ...info, dist: { tarball: HOST + file, integrity }, ...(more.scripts && { hasInstallScript: true }) };
  entry.time[version] = new Date(Date.now() - days * 86_400_000).toISOString();
  entry["dist-tags"].latest = version;
}
publish("word", "1.0.0", 30);
publish("word", "1.1.0", 20);
publish("word", "1.2.0", 1);
publish("greet", "0.9.0", 40);
publish("greet", "1.0.0", 30, { dependencies: { word: "^1.0.0" } });
publish("greet", "1.1.0", 20, { dependencies: { word: "^1.0.0" } });
publish("greet", "1.2.0", 1, { dependencies: { word: "^1.0.0" } });
publish("greet", "2.0.0", 1);
publish("extra", "1.0.0", 30, { scripts: { postinstall: "touch ran.txt" } });
publish("other", "1.0.0", 30);
publish("picky", "1.0.0", 30, { peerDependencies: { greet: "0.9.0" } });
publish("rotten", "1.0.0", 30);
delete shelf["rotten/-/rotten-1.0.0.tgz"]; // 查得到，下载不到
publish("viagit", "1.0.0", 30, { dependencies: { x: "github:a/b" } });

const registry = createServer((req, res) => {
  const path = decodeURIComponent(req.url.replace(HOST, "").replace(/^\//, ""));
  asked.push(path);
  if (slow) return; // 一直不回
  const found = shelf[path];
  if (!found) return void res.writeHead(404, { "content-type": "application/json" }).end("{}");
  res.end(Buffer.isBuffer(found) ? found : JSON.stringify(found));
});
await new Promise((resolve) => registry.listen(0, "127.0.0.1", resolve));

const app = await start("lock", 4488, { env: { JIANSHI_NPM_REGISTRY: HOST, HTTP_PROXY: `http://127.0.0.1:${registry.address().port}` } });
const read = (...path) => readFileSync(join(...path), "utf8");
const settled = ({ tryout }) => tryout && !tryout.doing && (tryout.error || tryout.deps === "done");
const lockOf = (...path) => JSON.parse(read(...path, "package-lock.json")).packages;
const versionOf = (lock, name) => lock[`node_modules/${name}`]?.version;
const install = async (job) => { const refused = await job.act("install"); if (!refused) await job.until(settled); return refused?.error ?? job.job().tryout.error?.code; };
const paths = (job) => job.job().changes.map(({ path, kind }) => `${path} ${kind}`).join();
const modules = (job) => existsSync(join(job.dir, "work", "node_modules"));

// ---------- 从空文件夹做起 ----------
const empty = join(app.home, "从零做");
mkdirSync(empty);
const zero = await openProject(app, empty);
const web = 'require("node:http").createServer((_,res)=>{res.setHeader("content-type","text/html");res.end(require("greet"))}).listen(3000)';
const make = `w("package.json",JSON.stringify({name:"demo",scripts:{dev:"node server.js"},dependencies:{greet:"^1.0.0"}},null,2));w("server.js",${JSON.stringify(web)});w(".gitignore","node_modules\\n");`;
const first = await zero.work(make);
const { tryout } = first.job();
ok(tryout.deps === "todo" && tryout.lock === "new" && tryout.fresh.join() === "greet" && tryout.way === "script", "没有锁文件，也看得出要装什么", tryout);
ok((await first.act("preview"))?.error === "deps_needed" && !asked.length, "没点头就不装，也不去查");
const url = await first.preview(true);
ok(typeof url === "string" && await (await fetch(url)).text() === "greet 1.1.0", "点了头，装好就能预览", url);
const made = lockOf(first.dir, "work");
ok(versionOf(made, "greet") === "1.1.0" && versionOf(made, "word") === "1.1.0", "只挑发布满 7 天的版本，连带的也是", made);
ok(paths(first) === ".gitignore added,package-lock.json added,package.json added,server.js added", "锁文件算进这次的改动，node_modules 不算", paths(first));
ok(first.job().tryout.deps === "done" && first.job().tryout.lock === null && first.job().tryout.count === 2, "装好以后，说得出一共几个", first.job().tryout);
ok(!existsSync(join(empty, "package-lock.json")), "采用之前，你的项目没动");
ok(await first.act("apply") === null && versionOf(lockOf(empty), "greet") === "1.1.0" && !existsSync(join(empty, "node_modules")), "采用时锁文件一起放进项目");
await first.until(({ status }) => status === "applied");

// ---------- AI 新加依赖、改版本 ----------
// 项目锁着的版本，哪怕刚发布不久，也照旧
const kept = lockOf(empty);
Object.assign(kept["node_modules/word"], { version: "1.2.0", resolved: `${HOST}word/-/word-1.2.0.tgz`, integrity: shelf.word.versions["1.2.0"].dist.integrity });
writeFileSync(join(empty, "package-lock.json"), JSON.stringify({ name: "demo", lockfileVersion: 3, requires: true, packages: kept }, null, 2));
const original = read(empty, "package-lock.json");
const edit = (change) => `const p=JSON.parse(r("package.json","utf8"));${change};w("package.json",JSON.stringify(p,null,2))`;
const added = await zero.work(edit('p.dependencies.extra="^1.0.0"'));
ok(added.job().tryout.lock === "update" && added.job().tryout.fresh.join() === "extra", "看得出新加了哪个", added.job().tryout);
ok(await install(added) === undefined && modules(added), "新加的也装得上", added.job().tryout);
const updated = lockOf(added.dir, "work");
ok(versionOf(updated, "extra") === "1.0.0" && versionOf(updated, "greet") === "1.1.0" && versionOf(updated, "word") === "1.2.0", "原来锁着的版本不动", updated);
ok(paths(added) === "package-lock.json modified,package.json modified", "锁文件的变化算进改动", paths(added));
ok(added.job().tryout.skipped.join() === "extra" && !existsSync(join(added.dir, "work", "node_modules", "extra", "ran.txt")), "自带的安装脚本照样不跑", added.job().tryout);

// 接着做：装好的还在，锁文件没丢
await added.act("continue", { text: '脚本:w("b.txt","1")' });
await added.until(({ status, turns }) => turns.length === 2 && status === "ready");
ok(added.job().tryout.deps === "done" && paths(added) === "b.txt added,package-lock.json modified,package.json modified", "接着做以后，不用重装", [added.job().tryout, paths(added)]);

/** 做一份装一下，返回没装成的原因。没装成时要恢复原样。 */
const fails = async (code) => {
  const job = await zero.work(code);
  const before = paths(job);
  const reason = await install(job);
  const clean = !modules(job) && paths(job) === before && read(job.dir, "work", "package-lock.json") === original;
  await job.act("discard");
  return `${reason} ${clean}`;
};
ok(await fails(edit('p.dependencies.greet="^2.0.0"')) === "deps_gone true", "要的版本太新，不装，恢复原样");
ok(await fails(edit('p.dependencies.nosuch="^1.0.0"')) === "deps_gone true", "AI 编出来的名字，说得清");
ok(await fails(edit('p.dependencies.picky="^1.0.0"')) === "deps_conflict true", "互相要求的版本对不上，说得清");
ok(await fails(edit('p.dependencies.viagit="^1.0.0"')) === "deps_git true", "连带的要用 git，说得清");

ok(await fails(edit('p.dependencies.rotten="^1.0.0"')) === "deps_gone true", "锁文件补好了、程序却下载不到，也恢复原样");

// ---------- 锁文件本身有问题 ----------
const outside = join(app.home, "别的文件.json");
writeFileSync(outside, '{"packages":{}}');
const linked = await zero.work(`rm("package-lock.json");symlinkSync(${JSON.stringify(outside)},"package-lock.json")`);
ok(await install(linked) === undefined && read(outside) === '{"packages":{}}' && versionOf(lockOf(linked.dir, "work"), "greet") === "1.1.0", "AI 把锁文件换成链接，也写不到外面去", linked.job().tryout);
const broken = await zero.work('w("package-lock.json","<<<<<<< 坏的")');
ok(broken.job().tryout.lock === "new" && await install(broken) === undefined, "坏掉的重新生成", broken.job().tryout);
const partial = await zero.work('const l=JSON.parse(r("package-lock.json","utf8"));delete l.packages["node_modules/word"];w("package-lock.json",JSON.stringify(l))');
ok(partial.job().tryout.lock === null && await install(partial) === undefined && versionOf(lockOf(partial.dir, "work"), "word") === "1.1.0", "npm 才看得出的缺漏，也会补上", partial.job().tryout);
for (const job of [linked, broken, partial]) await job.act("discard");

// ---------- 做到一半 ----------
rmSync(join(app.dir, "npm-cache"), { recursive: true, force: true });
slow = true;
const half = await zero.work(edit('p.dependencies.other="^1.0.0"'));
const waiting = async () => { const n = asked.length; await half.act("install"); while (asked.length === n) await new Promise((resolve) => setTimeout(resolve, 20)); };
await waiting();
ok(await half.act("close") === null && leftovers(app.dir) === 0, "查到一半能停掉");
await half.until(({ tryout }) => !tryout.doing);
ok(!half.job().tryout.error && read(half.dir, "work", "package-lock.json") === original && paths(half) === "package.json modified", "停掉后恢复原样，也不报错", half.job().tryout);
await waiting();
ok(await half.act("apply") === null && leftovers(app.dir) === 0 && read(empty, "package-lock.json") === original, "装到一半点采用：先停下，再采用做好的");
await half.until(({ status }) => status === "applied");
ok(half.job().status === "applied" && !half.job().changes.some(({ path }) => path === "package-lock.json"), "半截的锁文件不会混进去", half.job());
slow = false;

// ---------- 两件事都加了依赖 ----------
await half.act("undo");
await half.until(({ status }) => status === "ready");
ok(await install(half) === undefined && await half.act("apply") === null && versionOf(lockOf(empty), "other") === "1.0.0", "撤销后装好，再采用", half.job().tryout);
ok((await added.act("apply"))?.error === "job_conflict", "都改了依赖，会撞车");
await added.until(({ overlap }) => overlap.length);
ok(added.job().overlap.join() === "package-lock.json,package.json", "两个文件都撞了", added.job().overlap);
await added.act("merge");
await added.until(({ status }) => status === "running");
await added.until(({ status }) => ["ready", "stopped"].includes(status));
const merges = read(app.home, "merges.jsonl").trim().split("\n").map((line) => JSON.parse(line).merge.map(({ path }) => path).join());
ok(added.job().status === "ready" && merges.join() === "package.json", "只让 AI 合 package.json，不让它逐行合锁文件", merges);
ok(!read(added.dir, "work", "package-lock.json").includes("<<<<<<<"), "锁文件里没有留下标记");
await added.act("continue", { text: '脚本:w("package.json",JSON.stringify({name:"demo",scripts:{dev:"node server.js"},dependencies:{greet:"^1.0.0",other:"^1.0.0",extra:"^1.0.0"}},null,2))' });
await added.until(({ status }) => status === "running");
await added.until(({ status }) => status === "ready");
ok(added.job().tryout.deps === "changed" && added.job().tryout.lock === "update", "合好以后，知道要重新补", added.job().tryout);
ok(await install(added) === undefined && await added.act("apply") === null, "补好就能采用", added.job().tryout);
ok(["greet", "word", "other", "extra"].every((name) => versionOf(lockOf(empty), name)), "两边加的都在", Object.keys(lockOf(empty)));

ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
registry.close();
registry.closeAllConnections();
ok(leftovers(app.dir) === 0, "没有留在后台的程序");
end();
