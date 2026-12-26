// AI 正看着网页时停下、删项目、退出、被强制退出，窗口、程序、抄出来的那一份都不留；没有外壳时照常做事。
// 真的 Electron 窗口，AI 是假的。没装 Electron 就跳过。
import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, hasElectron, leftovers, nodeProject, openProject, start } from "./lib.mjs";

const { ok, end } = checker("看网页：停下和退出");
if (!hasElectron) {
  console.log("没装 Electron，这一组跳过。\n✓ 看网页：停下和退出: 0/0");
  process.exit(0);
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const gone = async (ready) => { for (let i = 0; i < 100 && !await ready(); i++) await wait(50); return ready(); };
let app = await start("look-stops", 4504, { electron: true });
const mark = `jianshi-${createHash("sha256").update(app.dir).digest("hex").slice(0, 12)}-`;
const temps = () => readdirSync("/private/tmp").filter((name) => name.startsWith(mark)).length;
/** 这份副本旁边，看网页留下的东西。 */
const rest = (dir) => (existsSync(dir) ? readdirSync(dir).filter((name) => ["look", "show"].includes(name)) : []);
const clean = (dir) => gone(async () => (await app.windows()).open === 0 && !leftovers(app.dir) && !temps() && !rest(dir).length);
const code = join(app.home, "程序");
nodeProject(code, { dev: "node server.js" });
writeFileSync(join(code, "server.js"), 'require("http").createServer((q,a)=>{a.setHeader("content-type","text/html");a.end("<h1>开着</h1>")}).listen(process.env.PORT)');

/** 让 AI 打开网页，然后停在那里。后台没了，它也跟着停。 */
const half = async (project, script = 'await open();w(H+"/开着","")') => {
  const { ideas } = await app.json(`${project.B}/ideas`, { text: "半路" });
  const idea = ideas.at(-1).id;
  await app.post(`${project.B}/jobs`, { idea, model: "claude-sonnet-5-6", text: `脚本:${script};while(process.ppid!==1)await sleep(50)` });
  await gone(() => existsSync(join(app.home, "开着")));
  rmSync(join(app.home, "开着"));
  const { id } = (await app.get(project.B)).jobs.find((job) => job.idea_id === idea);
  const dir = join(app.dir, "jobs", id);
  return { id, dir, opened: (await app.windows()).open === 1 && leftovers(app.dir) > 1 && rest(dir).join() === "look,show" };
};

const first = await openProject(app, code);
const one = await half(first);
await app.post(`${first.B}/jobs/${one.id}/stop`);
ok(one.opened && await clean(one.dir), "停下：窗口、程序、抄出来的都没了", [one.opened, leftovers(app.dir), rest(one.dir)]);
// 正在打开的那一下就停
const early = await half(first, 'w(H+"/开着","");open()');
await app.post(`${first.B}/jobs/${early.id}/stop`);
await wait(500);
ok(await clean(early.dir), "正在打开时停下：也一样", [leftovers(app.dir), rest(early.dir)]);
const two = await half(first);
await app.post(`${first.B}/delete`);
ok(two.opened && await clean(two.dir) && await gone(() => !existsSync(two.dir)), "删项目：也一样", rest(two.dir));

const second = await openProject(app, code);
const three = await half(second);
await app.stop();
ok(three.opened && await gone(() => !leftovers(app.dir)) && !temps() && !rest(three.dir).length, "退出：也一样", [three.opened, leftovers(app.dir), temps(), rest(three.dir)]);

app = await start("look-stops", 4504, { electron: true, data: app.dir });
const four = await half(second);
app.p.kill("SIGKILL");
await gone(() => fetch(`${app.O}/api/state`).then(() => false, () => true));
app = await start("look-stops", 4504, { data: app.dir });
ok(four.opened && await gone(() => !leftovers(app.dir) && !temps() && !rest(four.dir).length), "被强制退出：下次打开时收拾", [four.opened, leftovers(app.dir), temps(), rest(four.dir)]);

// ---------- 用“启动.command”打开，没有外壳 ----------
const alone = await second.work.call(null, "last=JSON.stringify([(await rpc('tools/list',{})).tools.some(({name})=>/page/.test(name)),input.look??false])");
ok(alone.job().status === "ready" && alone.job().turns.at(-1).summary === "[false,false]", "没有外壳就不给它这个工具，照常做事", alone.job().turns.at(-1));
await app.stop();
end();
