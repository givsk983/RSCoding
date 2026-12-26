// AI 看网页：打不开时说清原因，次数有上限，三家都用得上，做完收拾干净。真的 Electron 窗口，AI 是假的。没装 Electron 就跳过。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, hasElectron, leftovers, nodeProject, openProject, pack, start } from "./lib.mjs";

const { ok, end } = checker("看网页：打不开和收拾");
if (!hasElectron) {
  console.log("没装 Electron，这一组跳过。\n✓ 看网页：打不开和收拾: 0/0");
  process.exit(0);
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** 等到 ready 为止。一起跑很多组时电脑很忙，所以最多等半分钟；平时一好就往下走。 */
const gone = async (ready) => { for (let i = 0; i < 600 && !await ready(); i++) await wait(50); return ready(); };
const app = await start("look-ends", 4503, { electron: true, env: { JIANSHI_PREVIEW_WAIT: "4000" } });
const seen = () => (existsSync(join(app.home, "seen.jsonl")) ? readFileSync(join(app.home, "seen.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const mark = `jianshi-${createHash("sha256").update(app.dir).digest("hex").slice(0, 12)}-`;
const temps = () => readdirSync("/private/tmp").filter((name) => name.startsWith(mark)).length;
/** 这份副本旁边，看网页留下的东西。 */
const rest = (dir) => (existsSync(dir) ? readdirSync(dir).filter((name) => ["look", "show"].includes(name)) : []);
const clean = async (dir) => gone(async () => (await app.windows()).open === 0 && !leftovers(app.dir) && !temps() && !rest(dir).length);

const site = join(app.home, "网页");
mkdirSync(site);
writeFileSync(join(site, "index.html"), "<!doctype html><title>好</title><h1>好好的</h1><button onclick=\"while(1);\">死循环</button><button onclick=\"window.close();document.title='还在'\">关掉</button>");
writeFileSync(join(site, "说明.md"), "x");
const code = join(app.home, "程序");
nodeProject(code, { dev: "node server.js" });
const server = (more = "") => `const h=require("http");h.createServer((q,a)=>{${more}a.setHeader("content-type","text/html;charset=utf-8");a.end("<title>程序</title><h1>程序开着</h1><p id=p></p><script>const s=new WebSocket('ws://'+location.host);s.onopen=()=>{p.textContent='一直连着'}</script>")}).on("upgrade",(q,s)=>{const k=require("crypto").createHash("sha1").update(q.headers["sec-websocket-key"]+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");s.write("HTTP/1.1 101 x\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: "+k+"\\r\\n\\r\\n")}).listen(process.env.PORT)`;
writeFileSync(join(code, "server.js"), server());
const needy = join(app.home, "要依赖");
nodeProject(needy, { dev: "node server.js" }, [pack(needy, "xiao", { "index.js": "module.exports=1" })]);
writeFileSync(join(needy, "server.js"), `require("xiao");${server()}`);
const empty = join(app.home, "没网页");
mkdirSync(empty);
writeFileSync(join(empty, "a.py"), "1");
const [pages, programs, deps, none] = [await openProject(app, site), await openProject(app, code), await openProject(app, needy), await openProject(app, empty)];
const say = async (project, script, model) => (await project.work(script, model)).job().turns.at(-1).summary;
const js = JSON.stringify;

// ---------- 打不开的原因 ----------
const [noPage, noDeps, broken] = await Promise.all([
  say(none, "last=await open()"), say(deps, "last=await open()+await open()"),
  programs.work(`const all=[];const t=async(s,then)=>{w("server.js",s);all.push(await open());if(then)all.push(await then())};
    await t("let a = ;");await t('require("没有这个包")');await t('setInterval(()=>{},1000)');
    await t(${js(server('if(q.url==="/bad"){console.error("数据库忘了开");a.statusCode=500;return a.end("坏")}'))},()=>open({page:"bad"}));
    await t(${js(server('if(q.url==="/bye"){console.log("我先走了");process.exit(1)}'))},()=>open({page:"bye"}));w("server.js",${js(server("a.x=1;"))});all.push(await open());last=JSON.stringify(all)`),
]);
ok(/没有能打开的网页/.test(noPage) && /如实写/.test(noPage), "没有网页时说清楚", noPage);
ok(/要先装依赖/.test(noDeps) && /照“要装依赖”的写法停下来/.test(noDeps) && !existsSync(join(needy, "node_modules")), "要装依赖的不会自己装，告诉它只有用户能点头", noDeps);
const unused = await say(deps, `w("server.js",${js(server('if(q.url==="/bad"){a.statusCode=500;return a.end("坏")}'))});last=JSON.stringify([await open(),await open({page:"bad"})])`);
const [opens, bad] = JSON.parse(unused);
ok(/程序开着/.test(opens) && !/依赖/.test(opens) && /依赖还没装/.test(bad), "没装依赖也打得开的，就直接看，不拦着", [opens, bad]);
const [syntax, lacking, silent, fine, failed, alive, died, fixed] = JSON.parse(broken.job().turns.at(-1).summary);
ok(/代码里有错/.test(syntax) && /SyntaxError/.test(syntax) && /缺少它要用的东西/.test(lacking) && /没有这个包/.test(lacking) && /还没有打开网页/.test(silent) && ![syntax, lacking].join().includes(app.dir), "程序起不来，说清原因，附上它的原话", [syntax, lacking, silent]);
ok(/程序开着/.test(fine) && /一直连着/.test(fine), "带服务的项目也能看，网页和服务之间能一直连着", fine);
ok(/\/bad（500）/.test(failed) && /数据库忘了开/.test(failed), "后台出错时，附上程序自己说的话", failed);
ok(/程序开着/.test(alive) && /打不开|自己停了|没加载到/.test(died) && /程序开着/.test(fixed), "程序中途停了会说，改好了能重新打开", [died, fixed]);

// ---------- 次数、卡死、照着改完的看 ----------
const before = seen().length;
const [counted, stuck, live] = await Promise.all([
  pages.work('for(let i=0;i<22;i++)await see(i%2||i<8?"use_page":"open_page",i===0?{}:i<8&&i>1?{view:"picture"}:{}).catch(()=>{});'),
  say(pages, 'await open();const a=[await use([{do:"click",on:"死循环"}]),await use()].join();const b=await open();const c=await use([{do:"click",on:"关掉"}]);last=JSON.stringify([a,b,c])'),
  pages.work('const a=await open();w("index.html","<h1>改过的</h1><a href=b.html>去</a>");w("b.html","<h1>新加的一页</h1>");const b=await open(),c=await use([{do:"click",on:"去"}]);last=JSON.stringify([a,b,c,fs.readdirSync(cwd+"/..").sort()])'),
]);
const twenty = seen().slice(before).filter(({ text }) => /次数（20 次）用完了/.test(text));
ok(twenty.length === 2 && twenty.every(({ isError }) => isError), "一次动手最多看 20 次", twenty.length);
const frozen = JSON.parse(stuck);
ok(/网页卡住了/.test(frozen[0]) && /网页没有开着/.test(frozen[0]) && /好好的/.test(frozen[1]) && /还在|网页把自己关掉了/.test(frozen[2]), "网页卡死了会说，重新打开又能看", frozen);
const [was, changed, clicked, beside] = JSON.parse(live.job().turns.at(-1).summary);
ok(/好好的/.test(was) && /改过的/.test(changed) && /新加的一页/.test(clicked), "看到的是刚改完的样子", [changed, clicked]);
ok(readdirSync(join(live.dir, "work")).sort().join() === "b.html,index.html,说明.md" && beside.includes("look"), "在另抄的一份上看，不会弄脏副本", beside);

// ---------- 截图次数、三家 ----------
const watching = await app.watch(pages.id);
const total = watching.data.jobs.length + 3;
const [shots, gpt, gemini] = await Promise.all([
  say(pages, 'await open({phone:true});for(let i=0;i<4;i++)last=await use(null,{view:"picture"});'),
  say(pages, 'last=JSON.stringify([await see("open_page"),await see("use_page",{view:"picture"}),config.includes("tools.mcp__jianshi__open_page")])', "gpt-6.2-sol"),
  say(pages, 'last=JSON.stringify([await tool("open_page",{}),await tool("use_page",{view:"picture"}),await tool("use_page",{view:"layout"})])', "gemini-4-hydrogen"),
]);
await watching.until(({ jobs }) => jobs.length === total && jobs.every(({ status }) => status !== "running"));
const steps = watching.all.filter(({ type }) => type === "step").flatMap((event) => event.steps);
watching.close();
ok(/截图的次数用完了/.test(shots) && seen().filter(({ picture }) => picture).length >= 3, "最多截三张图", shots);
const [gptPage, gptShot, gptKnows] = JSON.parse(gpt);
ok(/好好的/.test(gptPage) && /有图：image\/jpeg/.test(gptShot) && gptKnows, "GPT 从它的隔离里也能看", [gptPage, gptShot]);
const [geminiPage, geminiShot, geminiLayout] = JSON.parse(gemini);
ok(/好好的/.test(geminiPage) && /看不了图，用 layout 看/.test(geminiShot) && !/截图/.test(geminiPage) && /32px/.test(geminiLayout), "Gemini 看不了图，靠文字和 layout", [geminiPage, geminiShot]);
const asked = app.calls().findLast(({ tool }) => tool === "agy-work");
ok(asked.input.look === true && Object.keys(asked.config.mcpServers[0].tools).includes("use_page") && asked.system.includes("你有 open_page 和 use_page 两个工具"), "交代过怎么看", asked.input);
ok(steps.some(({ kind, detail }) => kind === "look" && detail === "打开首页") && steps.some(({ kind, detail }) => kind === "look" && detail === "打开首页（手机宽度）") && steps.some(({ kind, detail }) => kind === "look" && detail === "截图"), "用户在进展里看得到它在看网页", steps.filter(({ kind }) => kind === "look").slice(0, 6));
ok(await clean(live.dir) && (await app.windows()).shown === 0, "做完就收拾干净", [leftovers(app.dir), temps(), await app.windows()]);
const url = await live.preview();
ok(await (await fetch(url)).text() === "<h1>改过的</h1><a href=b.html>去</a>", "用户自己的预览照常能开", url);
await live.act("close");

await app.stop();
end();
