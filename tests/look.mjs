// AI 自己看网页：打开、点、填、换手机宽度、截图，告诉它的话对不对。真的 Electron 窗口，AI 是假的。没装 Electron 就跳过。
// 拦不拦得住在 look-limits.mjs，打不开、停下、收拾在 look-ends.mjs。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, hasElectron, openProject, start } from "./lib.mjs";

const { ok, end } = checker("看网页");
if (!hasElectron) {
  console.log("没装 Electron，这一组跳过。\n✓ 看网页: 0/0");
  process.exit(0);
}
const app = await start("look", 4502, { electron: true });
const make = async (name, files) => {
  const folder = join(app.home, name);
  mkdirSync(folder);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);
  return openProject(app, folder);
};
/** 看到的，照当时问的那一句（label）找。 */
const seen = () => readFileSync(join(app.home, "seen.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
/** 让假 AI 照着看一串，返回每一次看到的。几串可以同时看。 */
const look = async (project, code) => {
  const tag = `一${Math.random()}`;
  const one = await project.work(`const all=[],note=(p)=>p.then(t=>{all.push(t);return t});const O=(i)=>note(open(i)),U=(s,i)=>note(use(s,i));${code};w("${tag}.json",JSON.stringify(all))`);
  const file = join(one.dir, "work", `${tag}.json`);
  return Object.assign(JSON.parse(readFileSync(file, "utf8")), { one });
};

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const todo = await make("待办", {
  "index.html": `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>我的 待办</title>
<style>body{font:16px sans-serif;margin:24px}.faint{color:#eee}.cut{width:60px;height:20px;overflow:hidden;white-space:nowrap}.cover{position:relative;width:200px;height:40px}.cover i{position:absolute;inset:0;background:#fff}
@media(max-width:500px){.wide{width:700px}}.menu{display:none}.menubox:hover .menu{display:block}</style><link rel="stylesheet" href="missing.css"><link rel="stylesheet" href="https://fonts.example.com/a.css">
<h1>我的待办</h1><p>今天有 <b id="n">0</b> 件事，看看<a href="about.html?from=1">关于</a>吧。<span hidden>藏起来的字</span></p>
<form id="f"><label>新的一件事 <input id="t"></label><select aria-label="分类"><option>工作<option>家里</select><button>添加</button></form><ul id="l"></ul>
<button id="c">清空</button><button disabled>还不能点</button><label><input type="checkbox" id="k">只看没做完的</label><input type="date" aria-label="哪一天" id="d"><input type="password" aria-label="密码"><input type="file" aria-label="附件">
<div class="cover"><button>被挡住的</button><i></i></div><p class="faint">几乎看不见</p><div class="cut">这一行字太长了会被切掉</div><div class="wide">宽宽的一块</div><img src="nope.png" alt="头像"><img src="${PNG}" alt="小点">
<div class="menubox">更多<div class="menu"><button>藏在菜单里</button></div></div><div id="card" style="cursor:pointer">一张卡片</div><table><tr><th>名字<th>数量<tr><td>苹果<td>3</table><p id="said"></p>
<button id="copy">复制</button><button id="new">新标签</button><button id="slow">慢慢来</button><button id="dup">一样</button><button>一样</button>
<script>
const tell=(x)=>{said.textContent=x};f.onsubmit=(e)=>{e.preventDefault();if(!t.value)return;const li=document.createElement("li");li.textContent=t.value+"/"+f.querySelector("select").value;l.append(li);t.value="";n.textContent=l.children.length};
c.onclick=()=>{if(confirm("真的清空吗？"))l.innerHTML="";notThere()};k.onchange=()=>tell(k.checked?"勾了":"没勾");d.onchange=()=>tell("日期"+d.value);card.onclick=(e)=>tell("卡片"+e.isTrusted);
copy.onclick=()=>navigator.clipboard.writeText("抄走的字").then(()=>tell("复制好了"));window.new.onclick=()=>window.open("about.html");slow.onclick=()=>setTimeout(()=>fetch("late.txt").then(()=>tell("来了")),200);
document.onkeydown=(e)=>{if(e.key==="Escape")tell("按了退出")};console.error("出了个错",{a:1},new Error("坏了"));console.log("平常的话");
</script></html>`,
  "about.html": "<!doctype html><meta charset=utf-8><title>关于</title><h1>关于这里</h1><p>第二页</p>", "late.txt": "x",
});
const store = await make("存东西", {
  "index.html": `<!doctype html><meta charset=utf-8><title>存</title><p id=p></p><p id=q></p><canvas width=30 height=20></canvas><iframe srcdoc="<p>里面的字</p>" title="小窗"></iframe><script type=module>
import {word} from "./word.js";const had=localStorage.getItem("a")??"空的";localStorage.setItem("a","JIANSHI-MARK");document.cookie="b=JIANSHI-MARK;max-age=9999";sessionStorage.setItem("c","1");
const db=await new Promise((y)=>{const r=indexedDB.open("x");r.onsuccess=()=>y("库开了")});const blob=URL.createObjectURL(new Blob(["postMessage('工人好了')"]));const worker=await new Promise((y)=>{new Worker(blob).onmessage=(e)=>y(e.data)});
const picture=await new Promise((y)=>{const i=new Image();i.onload=()=>y("图好了");i.onerror=()=>y("图坏了");document.createElement("canvas").toBlob((b)=>{i.src=URL.createObjectURL(b)})});
p.textContent=[had,word,db,worker,picture,window.isSecureContext,innerWidth,navigator.userAgent.includes("Electron")].join(" ");</script>`,
  "word.js": 'export const word = "模块好了";',
});
const long = await make("很长", { "index.html": `<!doctype html><meta charset=utf-8><title>长</title><script>for(let i=1;i<=1500;i++)document.write("<p>第 "+i+" 行，写几个字占地方</p>");for(let i=0;i<40;i++)console.error("错"+i+"，"+"长".repeat(400))</script>` });

const moving = await make("会动", { "index.html": '<!doctype html><meta charset=utf-8><title>动</title><p id=p></p><script>let n=0;const f=()=>{p.textContent="画了"+ ++n;requestAnimationFrame(f)};f()</script>' });

const [a, b, c] = await Promise.all([
  look(todo, `await O();
    await U([{do:"type",on:"新的一件事",text:"买菜"},{do:"choose",on:"分类",text:"家里"},{do:"press",on:"新的一件事",text:"Enter"},{do:"type",on:"[2]",text:"洗碗"},{do:"click",on:"4"}]);
    await U([{do:"click",on:"清空"},{do:"click",on:"没有这个"},{do:"click",on:"添加"}]);
    await U([{do:"click",on:"只看没做完的"}]);await U([{do:"type",on:"哪一天",text:"2026-01-31"},{do:"type",on:"密码",text:"abc"}]);await U([{do:"click",on:"一张卡片"}]);
    await U([{do:"click",on:"被挡住的"}]);await U([{do:"click",on:"还不能点"}]);await U([{do:"click",on:"一样"}]);await U([{do:"click",on:"附件"}]);`),
  look(store, `await O();await U([{do:"reload"}]);await O();const T=Date.now();await U(null,{view:"picture"});await U(null,{phone:true,view:"picture"});`),
  look(long, `const t=await O();await U(null,{from:Number(t.match(/from 填 (\\d+)/)[1])});await U(null,{from:1495});await U(null,{from:9999});await U([{do:"scroll",text:"bottom"}],{from:1499});await U([{do:"scroll",text:"up"}],{from:1499,view:"layout"});`),
]);
const [first, added, stuck, ticked, dated, card, covered, off, same, file] = a;
const d = await look(todo, `await O({page:"/about.html"});await O({page:"没有这页.html"});await O({phone:true});await U(null,{phone:false});await U([{do:"hover",on:"更多"}]).catch(()=>{});
  await U([{do:"click",on:"关于"}]);await U([{do:"back"}]);await U([{do:"click",on:"复制"},{do:"click",on:"新标签"},{do:"click",on:"慢慢来"},{do:"wait",text:"0.3"}]);await U(null,{view:"layout"});await U([{do:"press",text:"Escape"},{do:"press",text:"乱写的键"}]);
  await U([{do:"飞"}]);await U(Array(13).fill({do:"reload"}));`);
const [about, missing, phone, wide, , went, back, busy, layout, badKey, badStep, tooMany] = d;

ok(/现在是 \/index\.html，标题“我的 待办”，电脑宽度 1280。/.test(first), "说清楚是哪一页、多宽", first.slice(0, 100));
ok(first.includes("# 我的待办\n今天有 0 件事，看看 [1]链接“关于” 吧。\n") && !first.includes("藏起来的字") && first.includes("苹果 | 3"), "看得见的字照顺序写，藏起来的不写", first);
ok(/\[2\]输入框“新的一件事”（空着） \[3\]下拉框“分类”（选着“工作”，可选：工作、家里） \[4\]按钮“添加”/.test(first) && /按钮“还不能点”（不能点）/.test(first) && /勾选框“只看没做完的”（没勾）/.test(first) && /可以点的“一张卡片”/.test(first), "能点能填的带编号和现在的样子", first);
ok(/- 出了个错 \{a: 1\} Error: 坏了/.test(first) && !first.includes("平常的话"), "控制台报错写得明白，平常的话不写", first.match(/控制台报错[\s\S]{0,200}/)?.[0]);
ok(/没加载到：\n- \/missing\.css（404）\n- \/nope\.png（404）/.test(first), "没加载到的文件", first.match(/没加载到[\s\S]{0,100}/)?.[0]);
ok(/没给连（用户自己打开时会连，不用为这个改）：\n- https:\/\/fonts\.example\.com\/a\.css/.test(first), "外面的没给连，说清楚不用改");
ok(/图片没显示出来：“nope\.png”\n/.test(first) && /看不清：“几乎看不见”/.test(first) && /切掉了一截：“这一行字太长了会被切掉”/.test(first) && /点不到的：\[\d+\]/.test(first) && !/会左右晃/.test(first), "指出可能的毛病", first.match(/可能的毛病[\s\S]{0,300}/)?.[0]);
ok(/^做了：1\. 在输入框“新的一件事”里填了“买菜”；2\. 在下拉框“分类”里选了“家里”；3\. 在输入框“新的一件事”上按了 Enter；4\. 在输入框“新的一件事”里填了“洗碗”；5\. 点了按钮“添加”。/.test(added), "做了什么说得明白", added.slice(0, 200));
ok(/- 买菜\/家里\n- 洗碗\/家里/.test(added) && /今天有 2 件事/.test(added) && /没有新的报错/.test(added), "点和填真的管用，报过的错不重复报", added);
ok(/停在第 2 步：没找到能点能填的“没有这个”。后面的没有做/.test(stuck) && /已经替你点了“确定”/.test(stuck) && /notThere is not defined/.test(stuck) && !/买菜/.test(stuck), "做到一半做不成，说停在哪里；弹窗替它点", stuck.slice(0, 400));
ok(/勾上了/.test(ticked) && /\n勾了\n/.test(ticked) && /日期2026-01-31/.test(dated) && /写着“•••”/.test(dated) && !/abc/.test(dated.split("网页里的字")[1]) && /卡片true/.test(card), "勾选、日期、密码、卡片", [ticked, dated, card].map((text) => text.slice(-300)));
ok(/被.*盖住了，点不到/.test(covered) && /现在不能点/.test(off) && /有 2 个“一样”，用编号说清楚/.test(same) && /选文件的，这里试不了/.test(file), "点不了的说清楚为什么", [covered, off, same, file].map((text) => text.slice(0, 80)));
ok(/标题“关于”/.test(about) && /# 关于这里/.test(about) && /没有报错，该加载的都加载到了。/.test(about) && !/可能的毛病/.test(about), "能直接看某一页；没毛病就明说", about);
ok(/没加载到：\n- \/%E6.*（404）/.test(missing), "没有这一页，看得出来", missing.slice(0, 200));
ok(/手机宽度 390/.test(phone) && /比屏幕宽了 \d+，会左右晃。伸出去的：“宽宽的一块”/.test(phone) && /电脑宽度 1280/.test(wide), "手机宽度看得出会左右晃", phone.match(/可能的毛病[\s\S]{0,200}/)?.[0]);
ok(/现在是 \/about\.html\?from=1/.test(went) && /退回了上一页/.test(back) && /我的待办/.test(back), "点链接换页、退回来", [went.slice(0, 120), back.slice(0, 120)]);
ok(/复制了“抄走的字”/.test(busy) && /想在新的标签页打开 \/about\.html/.test(busy) && /\n来了\n/.test(busy) && !/还没加载完/.test(busy), "复制、新标签都告诉它，慢一点出来的也等得到", busy.slice(0, 500));
ok(/\n\(\d+,\d+ \d+×\d+ 32px #000000\/#ffffff\) # 我的待办\n/.test(layout) && /\) \[\d+\]按钮“添加”/.test(layout), "layout 有位置、大小、字号、颜色", layout.slice(-600));
ok(/不认识这个键/.test(badKey) && /\n按了退出\n/.test(badKey) && /do 只能是/.test(badStep) && /最多 12 步/.test(tooMany), "用错了说得清", [badKey.slice(0, 60), badStep, tooMany]);

ok(/空的 模块好了 库开了 工人好了 图好了 true 1280 false/.test(b[0]) && /画布 30×20/.test(b[0]) && /嵌在里面的另一个网页“小窗”/.test(b[0]), "常用的网页本事都能用，网页看不出是 Electron", b[0]);
ok(/JIANSHI-MARK 模块好了/.test(b[1]) && /空的 模块好了/.test(b[2]), "刷新时存下的还在，重新打开就是全新的", [b[1].slice(-200), b[2].slice(-200)]);
const pictures = seen().filter(({ picture }) => picture).map(({ picture }) => Buffer.from(picture, "base64"));
const sizeOf = (jpeg) => { for (let i = 2; ;) { const [type, length] = [jpeg[i + 1], jpeg.readUInt16BE(i + 2)]; if (type >= 0xc0 && type <= 0xc2) return `${jpeg.readUInt16BE(i + 7)}×${jpeg.readUInt16BE(i + 5)}`; i += length + 2; } };
ok(pictures.map(sizeOf).join() === "1280×800,390×844" && pictures.every(({ length }) => length < 300_000), "截图是网页的大小", pictures.map(sizeOf));

ok(c.every((text) => Buffer.byteLength(text) <= 9000), "每次都不超过 Gemini 能收到的大小", c.map((text) => Buffer.byteLength(text)));
const next = Number(c[0].match(/from 填 (\d+)/)?.[1]);
ok(c[0].includes(`第 ${next - 1} 行，写`) && !c[0].includes(`第 ${next} 行，写`) && c[1].includes(`第 ${next} 行，写`) && next > 50, "长网页一段一段地看，接得上", [next, c[0].slice(-200)]);
ok(/- 错0，长+/.test(c[0]) && /还有 \d+ 条/.test(c[0]) && /第 1500 行，写/.test(c[2]) && /网页只有 1500 行/.test(c[3]), "报错太多时只列一些；看到头了会说", c[3].slice(-120));
ok(/上面还有 \d+/.test(c[4]) && !/下面还有 [1-9]/.test(c[4]) && /下面还有 [1-9]\d*/.test(c[5]), "滚动", [c[4].slice(0, 150), c[5].slice(0, 150)]);

const [, idle, active] = (await look(moving, 'await O();await sleep(2000);await U();await U([{do:"wait",text:"1"}]);')).map((text) => Number(text.match(/画了(\d+)/)[1]));
ok(idle < 120 && active - idle > 40, "没在看的时候不费力气画，看的时候照常动", [idle, active]);

const { open, shown } = await app.windows();
ok(open === 0 && shown === 0, "窗口从来没露出来过，做完都关了", { open, shown });
await app.stop();
end();
