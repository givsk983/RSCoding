// 工作台的页面：在真的（看不见的）窗口里，像用户一样点。AI 是假的。没装 Electron 就跳过。后台那一半在 bench.mjs。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, hasElectron, openPage, openProject, start } from "./lib.mjs";

const { ok, end } = checker("工作台的页面");
if (!hasElectron) {
  console.log("没装 Electron，这一组跳过。\n✓ 工作台的页面: 0/0");
  process.exit(0);
}
let app = await start("bench-page", 4522);
const folder = join(app.home, "网页");
mkdirSync(folder);
writeFileSync(join(folder, "index.html"), "<!doctype html><meta charset=utf-8><h1>旧的</h1>");
const { work, id: board } = await openProject(app, folder);
const PAGE = (title) => `<!doctype html><meta charset=utf-8><h1>${title}</h1><button onclick='said.textContent="问了"+confirm("?")'>问</button><button onclick='window.open("https://example.com")'>开</button><a href='https://example.com/'>走</a><a target='_top' href='https://example.com/'>全走</a><p id=said></p><input autofocus>`;
const make = (title) => `w("index.html",${JSON.stringify(PAGE(title))});`;
const one = await work(`text("我先看看。");tool("Read",{file_path:cwd+"/index.html"});tool("Edit",{file_path:cwd+"/index.html"});${make("第一版")}last="做好了第一版。"`);
const two = await work('say2(\'【要问你】{"question":"要哪种？","options":["日历","列表"]}\');');
const page = await openPage("bench-page");
const { run, until, inside } = page;
/** 点写着这几个字的按钮。只找看得见的、点得了的。 */
const click = (text, root = "main") => run(`const all=[...document.querySelectorAll(${JSON.stringify(`${root} button, ${root} a`)})].filter((b)=>b.textContent.trim()===${JSON.stringify(text)}&&b.offsetParent&&!b.disabled);if(!all.length)throw new Error("没有按钮：${text}");all[0].click()`);
const type = (text) => run(`const i=document.querySelector(".bench textarea");i.focus();i.value=${JSON.stringify(text)};i.dispatchEvent(new Event("input",{bubbles:true}))`);
const send = () => run('document.querySelector(".bench form").requestSubmit()');
const text = (selector) => run(`return document.querySelector(${JSON.stringify(selector)})?.innerText??""`);
/** 对话里 AI 那边的话，不算用户说的（用户的话里写着脚本，什么字都有）。 */
const spoken = () => run('return [...document.querySelector(".bench-messages").children].filter((n)=>!n.matches(".user,.said")).map((n)=>n.innerText).join("\\n")');
const inOrder = (whole, words) => words.every((word, i) => whole.indexOf(word) > (i ? whole.indexOf(words[i - 1]) : -1));
const shown = (selector) => run(`const n=document.querySelector(${JSON.stringify(selector)});return Boolean(n?.offsetParent&&n.getBoundingClientRect().width)`);
const title = () => inside('return document.querySelector("h1")?.textContent');
/** 等嵌着的网页换成这个样子。 */
const becomes = async (want) => {
  for (let i = 0; i < 160; i++) {
    if (await title().catch(() => "") === want) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
};

try {
  // ---------- 进得来 ----------
  await page.load(`${app.O}/#board/${board}`);
  await until('document.querySelector(".job-title")');
  await run(`[...document.querySelectorAll(".job-title")].find((b)=>b.textContent==="${one.job().title}").click()`);
  await until('document.querySelector(".bench")?.innerText.includes("做好了第一版。")');
  ok(inOrder(await spoken(), ["我先看看。", "看了 1 处 · 改了 1 处", "做好了第一版。"]) && (await text(".bench-messages .user")).startsWith(one.job().title), "点卡片进工作台，对话按先后排，步骤收成一行", await spoken());
  ok((await run("return location.hash")).endsWith(one.id) && await shown(".bench-talk") && await shown(".bench-result"), "网址记得住是哪件事，两边都看得到");

  // ---------- 成品 ----------
  await click("预览", ".bench");
  ok(await becomes("第一版"), "预览嵌在页面里");
  ok(!existsSync(join(app.home, "open.log")) && !(await page.seen()).outside.length, "没有弹出浏览器");
  const reach = await inside('try{return parent.document.title}catch(e){return e.name}');
  await inside('document.querySelector("button").click();document.querySelectorAll("button")[1].click();document.querySelectorAll("a")[1].click()');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const { outside, left } = await page.seen();
  ok(reach === "SecurityError" && await inside('return document.querySelector("#said").textContent') === "问了false" && !outside.length && !left.length && await shown(".bench"), "成品碰不到渐识渐行，也不能弹窗、开新窗口、把整个窗口带走", { reach, outside, left });
  await inside('document.querySelector("a").click()').catch(() => {}); // 它走开了，不会回答
  await new Promise((resolve) => setTimeout(resolve, 500));
  await click("刷新", ".bench");
  ok(await becomes("第一版"), "点到外面的网址打不开，刷新就回来");
  await click("手机宽度", ".bench");
  ok(await run('return document.querySelector("iframe").getBoundingClientRect().width') <= 392, "能按手机的宽度看");
  await click("手机宽度", ".bench");
  await click("在浏览器里打开", ".bench");
  ok(/^http:\/\/127\.0\.0\.1:\d+\//.test((await page.seen()).outside.join()), "想在平时的浏览器里看也行", (await page.seen()).outside);

  // ---------- 说一句，边改边看 ----------
  await type(`标题换掉 脚本:text("这就换");await until("放行");${make("第二版")}last="换好了。"`);
  await send();
  await until('[...document.querySelectorAll(".bench-messages .assistant")].some((n)=>n.innerText.includes("这就换"))');
  ok(await text(".bench-status").then((note) => note.includes("正在改")) && await run('return document.querySelector(".bench textarea").value') === "", "发出去就清空，旁边写着正在改");
  await type("我正在打的字");
  writeFileSync(join(app.home, "放行"), "");
  ok(await becomes("第二版"), "改完自动换成新样子");
  await new Promise((resolve) => setTimeout(resolve, 200));
  ok(await run('return document.activeElement.value') === "我正在打的字", "换的时候，正在打的字和光标都不动");
  await click("改了哪些文件（1）", ".bench");
  await run('document.querySelector(".bench-files summary").click()');
  await until('document.querySelector(".bench-files .diff")?.innerText.includes("第二版")');
  ok(await shown(".bench-files .diff") && !await shown("iframe"), "另一栏看改了什么");
  await click("网页", ".bench");
  ok(await becomes("第二版"), "切回来，网页还在");

  // ---------- 贴截图 ----------
  await run(`const c=document.createElement("canvas");c.width=c.height=2000;c.getContext("2d").fillRect(0,0,900,900);const blob=await new Promise((r)=>c.toBlob(r,"image/png"));
    const data=new DataTransfer();data.items.add(new File([blob],"截图.png",{type:"image/png"}));document.querySelector(".bench textarea").dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}))`);
  await until('document.querySelector(".bench-drafts img")');
  await type('照这张图改 脚本:last="照着改了。"');
  await send();
  await until('[...document.querySelectorAll(".bench-messages .assistant")].some((n)=>n.innerText.includes("照着改了。"))');
  await until('document.querySelector(".bench-messages .user img")?.naturalWidth');
  const [picture] = app.calls().filter(({ args }) => args.includes("--permission-mode")).at(-1).pictures;
  ok(Buffer.from(picture, "base64").readUIntBE(0, 3) === 0xffd8ff && !await shown(".bench-drafts img"), "贴的截图送到了 AI 手里，对话里也看得到");

  // ---------- 窄窗口 ----------
  await page.size(820);
  await until('innerWidth===820');
  ok(await shown(".bench-talk") && !await shown(".bench-result"), "窗口窄时先看对话");
  await click("成品", ".bench");
  ok(!await shown(".bench-talk") && await shown("iframe") && await run("return document.documentElement.scrollWidth<=innerWidth"), "点一下换成看成品，不用左右拖");
  await page.size(1180);

  // ---------- 提问，从系统通知进来 ----------
  await run(`dispatchEvent(new CustomEvent("open-work",{detail:{board:"${board}",job:"${two.id}"}}))`);
  await until('document.querySelector(".bench-ask")?.innerText.includes("要哪种？")');
  ok((await text(".bench-head")).includes(two.job().title), "点系统通知，直接到那件事");
  await click("日历", ".bench");
  await two.until(({ turns, status }) => turns.length === 2 && status === "ready");
  await until('document.querySelector(".bench").dataset.state==="ready"');
  ok(two.job().turns.at(-1).request === "日历" && (await text(".bench-messages")).includes("日历"), "点一下就是回答", two.job().turns);

  // ---------- 停下，空着发就是接着做 ----------
  await type('脚本:text("做到一半。\\n【问题】{\\"kind\\":\\"found\\",\\"title\\":\\"按钮点不动\\",\\"detail\\":\\"\\"}");w(H+"/一半","");await until("不会有")');
  await send();
  while (!existsSync(join(app.home, "一半"))) await new Promise((resolve) => setTimeout(resolve, 20));
  await until('document.querySelector(".bench-messages").innerText.includes("做到一半。")');
  ok((await text(".bench-messages")).includes("按钮点不动") && !(await spoken()).includes("【问题】"), "报告的问题列在下面，记号不露出来", await spoken());
  await click("停止", ".bench");
  await until('document.querySelector(".bench").dataset.state==="stopped"');
  ok(await run('return document.querySelector(".bench form .primary").textContent') === "接着做", "停下后，空着也能接着做");
  await send();
  await two.until(({ turns, status }) => turns.length === 4 && status === "ready");
  ok(two.job().turns.at(-1).request === "" && JSON.parse(app.calls().filter(({ args }) => args.includes("--permission-mode")).at(-1).text).interrupted === true, "它知道是停下之后接着做", two.job().turns);

  // ---------- 关掉再打开、采用 ----------
  await page.load(`${app.O}/?again#board/${board}/${one.id}`);
  await until('document.querySelector(".bench")?.innerText.includes("照着改了。")');
  await until('document.querySelector(".bench-messages")?.innerText.includes("我先看看。")');
  ok(inOrder(await spoken(), ["我先看看。", "做好了第一版。", "这就换", "换好了。", "照着改了。"]) && await run('return document.querySelectorAll(".bench-messages .user").length') === 3, "重新打开，整段对话都在", await spoken());
  await click("采用", ".bench");
  await until('document.querySelector(".bench").dataset.state==="applied"');
  ok(readFileSync(join(folder, "index.html"), "utf8").includes("第二版") && !await shown(".bench form") && (await text(".bench-closed")).includes("撤销"), "采用后不能再发，写着怎么办");
  await click("撤销", ".bench");
  await until('document.querySelector(".bench").dataset.state==="ready"');
  ok(readFileSync(join(folder, "index.html"), "utf8").includes("旧的") && await shown(".bench form"), "撤销后又能接着说");
  // ---------- 刚插完话，后台就断了 ----------
  await type('脚本:text("慢慢做");await until("不会有")');
  await send();
  await until('[...document.querySelectorAll(".bench-messages .assistant")].some((n)=>n.innerText.includes("慢慢做"))');
  await type("字大一点");
  await send();
  await until('document.querySelector(".bench-messages").innerText.includes("字大一点")');
  await app.stop();
  await until('document.querySelector(".bench-notice").innerText.trim()');
  ok(/后台|连不上|断/.test(await text(".bench-notice")), "后台断了，写在输入框上面", await text(".bench-notice"));
  ok(!/Error/.test(app.log()), "后台无报错", app.log());
  app = await start("bench-page", 4522, { data: app.dir });
  await page.load(`${app.O}/?back#board/${board}/${one.id}`);
  await until('document.querySelector(".bench")?.dataset.state==="stopped"');
  ok((await text(".bench-messages")).includes("它还没看到这句"), "再打开，写明哪一句它还没看到", (await text(".bench-messages")).slice(-300));
  const { errors } = await page.seen();
  const surprises = errors.filter((message) => !/example\.com|confirm|Unsafe attempt|autofocus|ERR_CONNECTION_REFUSED|ERR_INCOMPLETE_CHUNKED/.test(message));
  ok(!surprises.length, "页面没有报错", surprises);
  ok(!/Error/.test(app.log()), "后台无报错", app.log());
} finally {
  await page.close();
  await app.stop();
}
end();
