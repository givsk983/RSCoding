// “放开干活”的页面：在真的（看不见的）窗口里，像用户一样点。AI 和外面的网站都是假的。没装 Electron 就跳过。后台那一半在 wide.mjs。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openSite } from "./fakes/outside.mjs";
import { checker, hasElectron, openPage, openProject, start } from "./lib.mjs";

const { ok, end } = checker("放开干活的页面");
if (!hasElectron) {
  console.log("没装 Electron，这一组跳过。\n✓ 放开干活的页面: 0/0");
  process.exit(0);
}
const site = await openSite();
const app = await start("wide-page", 4542, { env: site.env });
const folder = join(app.home, "项目");
mkdirSync(folder);
writeFileSync(join(folder, "index.html"), "旧标题");
const { work, id: board, B } = await openProject(app, folder);
await app.post("/api/claude/hands", { own: false }); // 这个开关只管 GPT、Gemini 和 Claude 的旧接法
const page = await openPage("wide-page");
const { run, until } = page;
const click = (text, root = "main") => run(`const all=[...document.querySelectorAll(${JSON.stringify(`${root} button, ${root} a`)})].filter((b)=>b.textContent.trim()===${JSON.stringify(text)}&&b.offsetParent&&!b.disabled);if(!all.length)throw new Error("没有按钮：${text}");all[0].click()`);
const text = (selector) => run(`return document.querySelector(${JSON.stringify(selector)})?.innerText??""`);
const SWITCH = '[...document.querySelectorAll(".setting input")].find((n)=>n.getAttribute("aria-label")==="放开干活")';
const wide = async () => (await app.get(B)).wide;
const fits = () => run("return document.documentElement.scrollWidth<=innerWidth&&[...document.querySelectorAll('dialog')].every((d)=>d.scrollWidth<=d.clientWidth)");
const box = (command) => `tool("mcp__jianshi__run_command",{title:"上网看看"});await see("run_command",{title:"上网看看",command:${JSON.stringify(command)}});`;

try {
  // ---------- 开关和说明 ----------
  await page.load(`${app.O}/#board/${board}`);
  await until('[...document.querySelectorAll("main button")].some((b)=>b.textContent.includes("项目设置"))');
  await run('[...document.querySelectorAll("main button")].find((b)=>b.textContent.includes("项目设置")).click()');
  await until(SWITCH);
  ok(await run(`return ${SWITCH}.checked`) === false, "项目设置里有开关，默认关着");
  await run(`${SWITCH}.click()`);
  await until('document.querySelector("dialog[open]")');
  const told = await text("dialog");
  ok(["放开了什么", "坏处", "还锁着什么", "现在做不到的", "传出去", "别开", "点“采用”才进项目", "能打包安卓 app", "Go 语言的依赖下载不了"].every((words) => told.includes(words)) && !told.includes("照旧不能上网"), "打开前说清楚放开了什么、坏处、还锁着什么、做不到什么", told);
  ok(await run(`return ${SWITCH}.checked`) === false && !await wide(), "没点确认，就没有打开");
  await click("取消", "dialog");
  await until('!document.querySelector("dialog")');
  ok(!await wide() && await run(`return ${SWITCH}.checked`) === false, "取消了，还是关着");
  await page.size(420);
  await run(`${SWITCH}.click()`);
  await until('document.querySelector("dialog[open]")');
  ok(await fits(), "窄窗口里，说明也放得下");
  await page.size(1180);
  await click("打开", "dialog");
  await until(`!document.querySelector("dialog")&&${SWITCH}?.checked`);
  ok(await wide(), "点了“打开”才算");

  // ---------- 派活时 ----------
  const { ideas } = await app.json(`${B}/ideas`, { text: "做个新页面" });
  await app.json(`${B}/ideas/${ideas.at(-1).id}`, { status: "todo" });
  const START = '[...document.querySelectorAll("main button")].find((b)=>b.textContent.trim()==="让 AI 做"&&b.getBoundingClientRect().width)';
  await run('[...document.querySelectorAll("main button")].find((b)=>b.textContent.trim().startsWith("待办")).click()');
  await until(START);
  await run(`${START}.click()`);
  await until('document.querySelector("dialog[open]")');
  const offer = await text("dialog");
  ok(offer.includes("这个项目开着“放开干活”，它能上网") && !offer.includes("它不能联网") && !offer.includes("要用依赖就直接装"), "派活时写着它能上网，不再问要不要直接装依赖", offer);
  await click("取消", "dialog");

  // ---------- 它的对话 ----------
  const one = await work(`${box("curl -s http://site.test/ http://other.test/; curl -s http://local.test/")}tool("WebSearch",{query:"怎么写"});last="查好了。"`);
  await page.load(`${app.O}/?1#board/${board}/${one.id}`);
  await until('document.querySelector(".bench")?.innerText.includes("查好了。")');
  await until('document.querySelector(".bench-messages").innerText.includes("连过")');
  ok((await text(".bench .by")).includes("放开干活"), "对话里写着是放开着做的", await text(".bench .by"));
  const row = '[...document.querySelectorAll(".bench-sites")].find((n)=>n.innerText.includes("连过"))';
  ok(await run(`return ${row}.querySelector("summary").innerText.trim()`) === "连过 2 个网站 · 拦下 1 个", "收成一行：连过几个、拦下几个", await run(`return ${row}.innerText`));
  await run(`${row}.querySelector("summary").click()`);
  const list = await run(`return ${row}.innerText`);
  ok(["site.test", "other.test", "没让它连：local.test", "搜索是在 AI 公司那边做的"].every((words) => list.includes(words)), "点开看是哪些网站", list);
  ok((await text(".bench-messages")).includes("在网上搜了 怎么写"), "搜索也算一步", await text(".bench-messages"));
  await page.size(820);
  ok(await fits(), "窗口窄时也放得下");
  await page.size(1180);

  // ---------- 正在做时关掉 ----------
  await app.post(`${B}/jobs/${one.id}/continue`, { text: `接着 脚本:text("慢慢来");${box("sleep 20")}` });
  await until('[...document.querySelectorAll(".bench-messages .assistant")].some((n)=>n.innerText.includes("慢慢来"))');
  await app.post(`${B}/wide`, { on: false });
  await until(`document.querySelector(".bench-messages").innerText.includes("你关掉了“放开干活”，网断了")`);
  await until('document.querySelector(".bench").dataset.state==="ready"');
  const last = () => run('return [...document.querySelectorAll(".bench .by")].at(-1).innerText');
  ok(!(await last()).includes("放开干活") && !(await text(".bench-messages")).includes("放开着做的，没有连过网站\n你关掉"), "关掉后写明断了网，接着做的不再是放开的", await last());
  await run('document.querySelector(".bench .back").click()');
  await until(SWITCH);
  ok(await run(`return ${SWITCH}.checked`) === false, "开关跟着变");
  ok((await run(`return ${SWITCH}.closest(".setting").innerText`)).includes("GPT 和 Gemini 平时就能上网、自己装，打开后多的是能用电脑上的开发工具"), "写着对 GPT 和 Gemini 来说多了什么");

  // ---------- GPT 平时就能上网：关掉哪一个，话说得对 ----------
  const SLOW = `接着 脚本:run("ls");await sleep(20000)`;
  const two = await work('last="GPT 好了。"', "gpt-6.2-sol");
  await page.load(`${app.O}/?2#board/${board}/${two.id}`);
  await until('document.querySelector(".bench")?.innerText.includes("GPT 好了。")');
  const says = (words) => until(`document.querySelector(".bench-messages").innerText.includes(${JSON.stringify(words)})`);
  /** 让它慢慢做，做到一半关掉一个开关，等它自己接着做完。 */
  const cutOff = async (n, path, more) => {
    await app.post(`${B}/jobs/${two.id}/continue`, { text: SLOW });
    await two.until(({ turns, steps }) => turns.length === n && steps.length);
    await app.post(path, { ...more, on: false });
    await two.until(({ status, turns }) => status === "ready" && turns.length === n + 1);
  };
  await app.post(`${B}/wide`, { on: true });
  await cutOff(2, `${B}/wide`);
  await says("你关掉了“放开干活”。它停下手里这一步，照平时的规矩接着做");
  ok(!(await text(".bench-messages")).includes("网断了"), "关掉“放开干活”，GPT 还能上网，不说网断了", await text(".bench-messages"));
  await cutOff(4, "/api/online", { provider: "chatgpt" });
  await says("你关掉了 GPT 上网，网断了。它不上网，接着做");
  ok(true, "关掉 GPT 上网，写明断了网");
  ok(!(await page.seen()).errors.length && !/Error/.test(app.log()), "页面和后台都没有报错", [(await page.seen()).errors, app.log()]);
} finally {
  await page.close();
  await app.stop();
  site.close();
}
end();
