// 打开要用依赖的项目：先问再装，装一次就行；预览时装过的，采用后不用再装；都不进用户的项目。用本地的小包，不联网。
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, leftovers, nodeProject, openProject, pack, start } from "./lib.mjs";

const { ok, end } = checker("打开项目：依赖");
const app = await start("opened-deps", 4496);
const text = async (url) => (await fetch(url)).text();
const snap = (folder) => JSON.stringify(readdirSync(folder, { recursive: true }).filter((path) => statSync(join(folder, path)).isFile()).sort()
  .map((path) => [path, readFileSync(join(folder, path), "hex")]));
const web = 'require("node:http").createServer((_, res) => { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(require("greet")) }).listen(3000)';
/** 要用一个小包的项目。 */
const make = (name) => {
  const folder = join(app.home, name);
  nodeProject(folder, { dev: "node server.js" }, [pack(folder, "greet", { "index.js": 'module.exports = "你好"' })]);
  writeFileSync(join(folder, "server.js"), web);
  return folder;
};
const openDir = (folder) => readdirSync(join(app.dir, "projects")).map((name) => join(app.dir, "projects", name, "open"))
  .find((dir) => existsSync(join(dir, "base", folder)));

// ---------- 先问再装，装一次就行 ----------
const one = make("甲");
writeFileSync(join(one, "是甲"), "");
let before = snap(one);
const first = await openProject(app, one);
const asked = await first.open();
ok(asked.needs?.deps === "todo" && asked.needs.count === 1 && asked.needs.way === "script" && !(await first.opened()).doing, "要装东西的，先问", asked);
ok(!existsSync(join(openDir("是甲"), "work", "node_modules")), "没点头就不装");
const url = await first.open(true);
ok(await text(url) === "你好", "点了头就装好并打开", url);
ok(snap(one) === before && !existsSync(join(one, "node_modules")), "项目文件夹一个字都没变");
await first.close();
ok(await first.open() === url && await text(url) === "你好", "第二次打开不用再装");
writeFileSync(join(one, "server.js"), web.replace('require("greet")', 'require("greet")+"呀"'));
ok(await first.open() === url && await text(url) === "你好呀", "只改了代码，也不用再装");

// 要的东西变了
const info = JSON.parse(readFileSync(join(one, "package.json"), "utf8"));
writeFileSync(join(one, "package.json"), JSON.stringify({ ...info, overrides: { x: "1" } }));
const changed = await first.open();
ok(changed.needs?.deps === "changed", "要的东西变了，再问一次", changed);
ok(await first.open(true) === url, "重装之后又能打开");
await first.close();

// ---------- 预览时装过的，采用后不用再装 ----------
const two = make("乙");
writeFileSync(join(two, "是乙"), "");
const second = await openProject(app, two);
const job = await second.work('w("新.txt","1")');
ok(await text(await job.preview(true)) === "你好", "（采用之前先装好、预览过）");
await job.act("apply");
await job.until(({ status }) => status === "applied");
const straight = await second.open();
ok(typeof straight === "string" && await text(straight) === "你好", "采用后直接打开，不用再装", straight);
ok(!existsSync(join(two, "node_modules")), "依赖没有进项目");
await job.act("dismiss");
ok(await text(straight) === "你好" && await second.open() === straight, "那件事收起了，也还能打开");
// 开着的时候又采用了一件，不能动正在运行的
const later = await second.work('w("又新.txt","1")');
ok(await text(await later.preview(true)) === "你好" && await later.act("apply") === null && await text(straight) === "你好", "开着的时候采用别的，不影响它");
ok((await second.opened()).stale === true && await second.open() === straight, "重新打开也不用再装");
await second.close();

// ---------- 没有锁文件的 ----------
const three = make("丙");
writeFileSync(join(three, "是丙"), "");
rmSync(join(three, "package-lock.json"));
before = snap(three);
const third = await openProject(app, three);
const fresh = await third.open();
ok(fresh.needs?.lock === "new" && fresh.needs.fresh.join() === "greet", "没有锁文件，也说得清要装什么", fresh);
const made = await third.open(true);
ok(await text(made) === "你好" && snap(three) === before, "补的锁文件不进项目", made);
ok(existsSync(join(openDir("是丙"), "work", "package-lock.json")), "（锁文件在那一份里）");
await third.close();
ok(await third.open() === made, "下次打开，不用重新补、重新装", await third.opened());
await third.close();

// ---------- 还不支持的、装的时候又点 ----------
const four = make("丁");
rmSync(join(four, "package-lock.json"));
writeFileSync(join(four, "yarn.lock"), "");
const fourth = await openProject(app, four);
const cannot = await fourth.open(true);
ok(cannot.needs?.deps === "unsupported" && cannot.needs.why === "yarn" && !(await fourth.opened()).doing, "还不支持的，如实说", cannot);
rmSync(join(four, "yarn.lock"));
await app.json(`${fourth.B}/open`, { install: true });
ok((await app.json(`${fourth.B}/open`)).error === "tryout_busy", "正在装的时候，不能再开一次");
await fourth.close();
ok((await fourth.opened()).doing === null && (await fourth.open()).needs?.deps === "todo", "装到一半停下，不会当成装好了");

ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
ok(leftovers(app.dir) === 0, "没有留在后台的程序", leftovers(app.dir));
end();
