// 主界面：左边每个项目下的每件事、“新的一件事”、聊天的历史、采用之后接着说。在真的（看不见的）窗口里，像用户一样点。
// AI 是假的。没装 Electron 就跳过。一件事自己的页面在 bench-page.mjs，后台那一半在 direct.mjs。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, hasElectron, openPage, start } from "./lib.mjs";

const { ok, end } = checker("主界面");
if (!hasElectron) {
  console.log("没装 Electron，这一组跳过。\n✓ 主界面: 0/0");
  process.exit(0);
}
const app = await start("main-page", 4576);
const folder = join(app.home, "项目");
mkdirSync(folder);
writeFileSync(join(folder, "a.txt"), "一\n");
const page = await openPage("main-page");
const { run, until } = page;
const q = JSON.stringify;
const find = (text, root) => `[...document.querySelectorAll(${q(`${root} button`)})].filter((b)=>[b.textContent.trim(),b.getAttribute("aria-label")].includes(${q(text)})&&b.checkVisibility()&&!b.disabled)`;
/** 点写着这几个字、或者叫这个名字的按钮。先按下去再点，和真的鼠标一样。 */
const click = (text, root = "body") => run(`const [b]=${find(text, root)};if(!b)throw new Error("没有按钮：${text}");b.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));b.click()`);
const has = (text, root = "body") => run(`return Boolean(${find(text, root)}.length)`);
const text = (selector) => run(`return document.querySelector(${q(selector)})?.innerText??""`);
const texts = (selector) => run(`return [...document.querySelectorAll(${q(selector)})].map((n)=>n.innerText.trim())`);
const shown = (selector) => run(`return Boolean(document.querySelector(${q(selector)})?.checkVisibility())`);
const type = (words, box = "#start textarea") => run(`const i=document.querySelector(${q(box)});i.focus();i.value=${q(words)};i.dispatchEvent(new Event("input",{bubbles:true}))`);
const key = (name) => run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:${q(name)},bubbles:true,cancelable:true}))`);
const hash = () => run("return location.hash");
const fits = () => run("return document.documentElement.scrollWidth<=innerWidth");
const row = (name) => `[...document.querySelectorAll("#lists .work-row")].find((b)=>b.innerText.startsWith(${q(name)}))`;
/** 左栏里这一行读出来是什么。 */
const label = (name) => run(`return ${row(name)}?.getAttribute("aria-label")??""`);
const state = (want) => until(`document.querySelector(".bench")?.dataset.state===${q(want)}`);

try {
  // ---------- 第一次打开：还没有项目 ----------
  await page.load(`${app.O}/`);
  await until('document.querySelector("#start textarea")');
  ok(await text("#start h1") === "想做什么？" && await run('return document.activeElement.matches("#start textarea")'), "打开就能写");
  ok((await texts("aside > .nav, #foot > .nav")).join() === "新的一件事,聊天,关于我,设置" && await has("新项目", "#lists"), "左边四个入口，和新项目", await texts("aside > .nav, #foot > .nav"));
  ok(await run('return document.querySelector("#start .send").disabled'), "什么都没写，发不出去");
  await type("把字改大");
  await key("Enter");
  await until('document.querySelector(".menu")');
  ok((await text("#start .notice")).includes("先选一个项目") && await run('return document.querySelector("#start textarea").value') === "把字改大", "没有项目的，请他选一个，写的话还在", await text("#start .notice"));
  await click("新项目…", ".menu");
  await until('document.querySelector("dialog[open] input")');
  await run('document.querySelector("dialog input").value="记账本"');
  await click("建好", "dialog");
  await until('document.querySelector("#start .pick").innerText.includes("记账本")');
  ok((await texts("#lists .name")).join() === "记账本" && !app.calls().length, "只填名字就建好，没有用 AI");

  // ---------- 说一句就动手 ----------
  await click("发送", "#start");
  await until('document.querySelector("#start .notice").innerText.includes("文件夹")');
  ok(await run('return document.querySelector("#start textarea").value') === "把字改大" && !app.calls().length, "没选文件夹就不开工，写的话还在");
  writeFileSync(join(app.home, "pick"), folder);
  await type('把字改大。背景也换掉 脚本:text("这就改");tool("Edit",{file_path:cwd+"/a.txt"});w("a.txt","一\\n二\\n");await until("放行");last="改好了。"');
  await key("Enter");
  await until('document.querySelector(".bench")?.innerText.includes("这就改")');
  const [{ id: board, jobs: [{ id: one }] }] = (await app.get("/api/state")).boards;
  ok(await hash() === `#board/${board}/${one}` && await text(".bench .title") === "把字改大", "直接到它的对话，名字是第一句", await hash());
  ok((await texts(".bench-messages .user")).length === 1 && (await text(".bench-messages .user")).startsWith("把字改大。背景也换掉"), "自己说的话只写一遍", await texts(".bench-messages .user"));
  await until(`${row("把字改大")}?.querySelector(".spin")`);
  ok(await label("把字改大") === "把字改大，正在做" && await run(`return ${row("把字改大")}.getAttribute("aria-current")`) === "true", "左栏多了一行，在转圈，标着正在看它");
  ok(await shown(".bench .stop") && !await shown(".bench .send") && await run('return document.querySelector(".bench .pick").disabled'), "在做的时候，发送键变成停下，不能换 AI");
  await type("顺便加一行", ".bench textarea");
  ok(await shown(".bench .stop") && await shown(".bench .send") && await has("插话", ".bench"), "写了字，停下和插话都在");
  await type("", ".bench textarea");
  writeFileSync(join(app.home, "放行"), "");
  await state("ready");
  await until(`${row("把字改大")}?.querySelector(".dot")`);
  await until('document.querySelector(".bench .card .num")');
  ok(await label("把字改大") === "把字改大，做完了，等你看" && (await text("#lists .name")).includes("1 件等你看"), "做完了，变成绿点，数得出几件等着看", await text("#lists .name"));
  ok((await text(".bench .card .file")).replace(/\s+/g, " ") === "a.txt +1" && /改了 a\.txt\s*\+1/.test((await texts(".bench .steps")).join()), "写着哪个文件、加了几行", [await text(".bench .card"), await texts(".bench .steps")]);
  await run('document.querySelector(".bench .card .file").click()');
  await until('document.querySelector(".bench-files .plus")?.checkVisibility()');
  ok(await text(".bench-files .plus") === "+二", "点文件名，右边看改了哪一行");

  // ---------- 采用之后接着说 ----------
  await click("采用", ".bench");
  await state("applied");
  await until(`${row("把字改大")}?.getAttribute("aria-label").includes("已采用")`); // 左栏晚一点点才换
  ok(readFileSync(join(folder, "a.txt"), "utf8") === "一\n二\n" && await has("退回", ".bench") && /刚刚|分钟/.test(await run(`return ${row("把字改大")}.innerText`)), "采用后能退回，左栏写多久以前");
  await type('再加一行 脚本:w("a.txt",r("a.txt","utf8")+"三\\n");last="又加了一行。"', ".bench textarea");
  await run('document.querySelector(".bench form").requestSubmit()');
  await until('document.querySelector(".bench-messages").innerText.includes("又加了一行。")');
  await state("ready");
  const talk = await text(".bench-messages");
  ok(talk.indexOf("改好了。") < talk.indexOf("已采用 · 1 个文件") && talk.indexOf("已采用 · 1 个文件") < talk.indexOf("再加一行"), "整段对话接着往下，写着前面那次已经采用", talk);
  await click("不要了", ".bench");
  await until('document.querySelector("dialog[open]")');
  ok((await text("dialog")).includes("之前采用过的改动还留在项目里"), "不要之前说清楚，前面采用的还在", await text("dialog"));
  await click("取消", "dialog");
  await click("采用", ".bench");
  await state("applied");
  await click("收起", ".bench");
  await until('document.querySelector("dialog[open]")');
  ok((await text("dialog")).includes("对话和副本会删除"), "收起之前先问一句");
  await click("取消", "dialog");

  // ---------- 从历史版本退回，对话留着 ----------
  const { versions } = await app.get(`/api/boards/${board}`);
  await app.json(`/api/boards/${board}/versions/${versions.at(-1).id}/restore`);
  await until('document.querySelector(".bench .card")?.innerText.includes("采用过")');
  ok(readFileSync(join(folder, "a.txt"), "utf8") === "一\n" && (await text(".bench-messages")).includes("又加了一行。") && Boolean(await label("把字改大")), "项目退回去了，对话和左栏那一行都还在");
  ok((await text(".bench .card")).includes("可能已经不在项目里了") && !await has("退回", ".bench") && await has("收起", ".bench"), "卡片上说清楚，对不上的“退回”不再摆出来", await text(".bench .card"));
  await type('再来一遍 脚本:w("a.txt","一\\n二\\n三\\n");last="又做了一遍。"', ".bench textarea");
  await run('document.querySelector(".bench form").requestSubmit()');
  await until('document.querySelector(".bench-messages").innerText.includes("又做了一遍。")');
  await state("ready");
  ok((await text(".bench-messages")).includes("后来从“历史版本”退回过"), "接着说之后，前面那次写着后来退回过", await text(".bench-messages"));
  await click("采用", ".bench");
  await state("applied");
  await until(`${find("退回", ".bench")}.length`);
  ok(readFileSync(join(folder, "a.txt"), "utf8") === "一\n二\n三\n", "再采用，又进项目，也又能退回");

  // ---------- 换个 AI ----------
  await click("新的一件事");
  await until('document.querySelector("#start textarea")?.checkVisibility()');
  ok((await text("#start .pick")).includes("记账本"), "记得刚才是哪个项目");
  await run('const [b]=[...document.querySelectorAll("#start .pick")].slice(-1);b.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));b.click()');
  await until('document.querySelector(".menu")');
  ok(await run('return document.querySelectorAll(".menu .menu-group").length') === 4 && await run('return document.activeElement.matches(".menu [aria-current]")'), "三家分开列，下面是思考强度，光标在现在用的那个上");
  const before = await run("return document.activeElement.innerText");
  await key("ArrowDown");
  ok(await run("return document.activeElement.innerText") !== before && await run('return document.activeElement.matches(".menu .menu-row")'), "上下键能选");
  await click("GPT-6.2 Sol", ".menu");
  await until('!document.querySelector(".menu")');
  ok((await text("#start .note")).includes("OpenAI") && (await text("#start .note")).includes("ChatGPT 套餐"), "换了就写明发给谁、用谁的额度", await text("#start .note"));
  await click("它能碰到什么", "#start");
  await until('document.querySelector("dialog[open]")');
  ok((await text("dialog")).includes("它能上网、能自己装依赖，所以有可能把项目里的内容带到网上"), "点开看得到它能碰到什么", await text("dialog"));
  await click("知道了", "dialog");
  await run('const [b]=[...document.querySelectorAll("#start .pick")].slice(-1);b.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));b.click()');
  await until('document.querySelector(".menu .levels")');
  await click("高", ".menu .levels");
  ok((await run('return [...document.querySelectorAll("#start .pick")].at(-1).innerText')).includes("GPT-6.2 Sol · 高"), "思考强度写在型号后面");
  await type('用 GPT 做 脚本:w("b.txt","1");last="GPT 做好了。"');
  await run('document.querySelector("#start form").requestSubmit()');
  await until('document.querySelector(".bench-messages")?.innerText.includes("GPT 做好了。")');
  const two = (await app.get(`/api/boards/${board}`)).jobs.find(({ title }) => title.startsWith("用 GPT 做"));
  ok(two.model === "gpt-6.2-sol" && two.effort === "high" && (await text(".bench .by")).includes("GPT-6.2 Sol"), "真的派给了它", [two.model, two.effort]);
  await state("ready");
  // 接着说的时候也能换：换了一家，先说清楚要重新交代。
  await run('const b=document.querySelector(".bench .pick");b.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));b.click()');
  await until('document.querySelector(".menu")');
  await click("Claude Haiku 5.5", ".menu");
  ok(/Claude Haiku 5\.5.*重新发给 Anthropic/.test(await text(".bench .note")), "换一家之前，说明会重新交代", await text(".bench .note"));
  await type('接着 脚本:last="Haiku 接着做好了。"', ".bench textarea");
  await run('document.querySelector(".bench form").requestSubmit()');
  await until('document.querySelector(".bench-messages").innerText.includes("Haiku 接着做好了。")');
  ok((await texts(".bench .by")).join() === "GPT-6.2 Sol,Claude Haiku 5.5", "每一轮写着是谁做的", await texts(".bench .by"));

  // ---------- 原来的项目页 ----------
  await click("记账本", ".bench");
  await until('document.querySelector(".tabs button")?.checkVisibility()');
  ok((await texts(".tabs button")).map((words) => words.split(" ")[0]).join() === "讨论,思维导图,待办,进展,项目设置" && await hash() === `#board/${board}`, "点项目名字，回到项目页，五个标签都在", await texts(".tabs button"));
  const { ideas } = await app.json(`/api/boards/${board}/ideas`, { text: "做个新页面" });
  await app.json(`/api/boards/${board}/ideas/${ideas.at(-1).id}`, { status: "todo" });
  await run('[...document.querySelectorAll(".tabs button")].find((b)=>b.innerText.startsWith("待办")).click()');
  await until(`${find("让 AI 做", ".tasks")}.length`);
  await click("让 AI 做", ".tasks");
  await until('document.querySelector("dialog[open] textarea")');
  await run('const s=document.querySelector("dialog select");s.value="claude-sonnet-5-6";s.dispatchEvent(new Event("change",{bubbles:true}));document.querySelector("dialog textarea").value=\'脚本:last="页面做好了。"\'');
  await click("开始做", "dialog");
  await until('document.querySelector(".bench-messages")?.innerText.includes("页面做好了。")');
  ok(await text(".bench .title") === "做个新页面" && await shown(".bench-talk"), "待办上点“让 AI 做”，也落在它的对话里");

  // ---------- 左栏：做完很久的收起来 ----------
  for (const n of [1, 2, 3, 4]) {
    const { id } = await app.json(`/api/boards/${board}/jobs`, { text: `小事${n} 脚本:w("${n}.txt","1")`, model: "claude-sonnet-5-6", effort: "medium" });
    const watching = await app.watch(board);
    await watching.until(({ jobs }) => jobs.find((job) => job.id === id)?.status === "ready");
    watching.close();
    await app.post(`/api/boards/${board}/jobs/${id}/apply`);
  }
  await click("新的一件事");
  await page.load(`${app.O}/?again`);
  await until(`${row("小事4")}`);
  ok(await run(`return Boolean(${row("小事2")}&&!${row("小事1")}&&!${row("把字改大")}&&${row("用 GPT 做")})`) && await has("再看 2 件", "#lists"), "已经采用的只列最近三件，等着看的都列着", await texts("#lists button"));
  await click("再看 2 件", "#lists");
  ok(await run(`return Boolean(${row("小事1")}&&${row("把字改大")})`) && !await has("再看 2 件", "#lists"), "点开就都有");
  await run(`${row("把字改大")}.click()`);
  await until('document.querySelector(".bench-messages")?.innerText.includes("又加了一行。")');
  ok((await hash()).endsWith(one), "从左栏打开以前的事，整段对话都在");

  // ---------- 单独聊天 ----------
  await click("聊天");
  await until('document.querySelector("#input")?.checkVisibility()');
  ok(await hash() === "#chat" && await text("#chat-title") === "新对话", "没聊过，打开就是新的一段");
  await run('document.querySelector("#open-history").dispatchEvent(new PointerEvent("pointerdown"));document.querySelector("#open-history").click()');
  await until('document.querySelector(".menu")');
  ok((await text(".menu")).includes("还没有聊过"), "历史是空的，也说一声");
  await run('document.querySelector(".menu").hidePopover()');
  await type("利率是什么", "#input");
  await run('document.querySelector("#composer").requestSubmit()');
  await until('document.querySelector("#messages .foot")');
  await until('document.querySelector("#chat-title").innerText==="利率是什么"');
  const old = await hash();
  await click("新对话", "#chat");
  ok(await hash() === "#chat" && await text("#messages .user") === "", "能开一段新的");
  await click("设置");
  ok(await shown("#settings") && await run('return document.querySelector("#open-settings").getAttribute("aria-current")') === "true", "设置在左下角");
  await click("聊天");
  await run('document.querySelector("#open-history").dispatchEvent(new PointerEvent("pointerdown"));document.querySelector("#open-history").click()');
  await until('document.querySelector(".menu .menu-row")');
  await click("利率是什么", ".menu");
  await until('document.querySelector("#messages .assistant")');
  ok(await hash() === old, "历史记录里点开以前那段");
  await click("关于我");
  await click("聊天");
  await until('document.querySelector("#messages .assistant")');
  ok(await hash() === old, "去了别的页面再点聊天，回到刚才那段");
  await page.load(`${app.O}/?old${old}`);
  await until('document.querySelector("#messages .assistant")');
  ok(await text("#chat-title") === "利率是什么", "以前的网址还能用");
  await run('document.querySelector("#open-history").dispatchEvent(new PointerEvent("pointerdown"));document.querySelector("#open-history").click()');
  await until('document.querySelector(".menu .remove")');
  await click("删除对话：利率是什么", ".menu");
  await until('document.querySelector("dialog[open]")');
  await click("删除", "dialog");
  await until('document.querySelector("#chat-title").innerText==="新对话"');
  ok(!(await app.get("/api/state")).conversations.length, "历史里能删掉，删之前会问");

  // ---------- 刚打开就走 ----------
  await page.load(`${app.O}/?quick`);
  await until(`${row("用 GPT 做")}`);
  // 改动还在取的时候就离开，取完了不能再去找那件事。
  await run(`${row("用 GPT 做")}.click();while(!document.querySelector(".bench-messages .card"))await new Promise((r)=>setTimeout(r));document.querySelector("#new-board").click();await new Promise((r)=>setTimeout(r,500))`);
  ok(await shown(".new-board") && !(await page.seen()).errors.length, "刚打开一件事就去别的页面，不出错", (await page.seen()).errors);

  // ---------- 新项目：等用户说了方向才开始聊 ----------
  const asked = app.calls().length;
  await type("菜谱", ".new-board input");
  await click("建好", ".new-board");
  await until('document.querySelector(".talk-composer textarea")?.checkVisibility()');
  await until('document.activeElement.matches(".talk-composer textarea")');
  await new Promise((resolve) => setTimeout(resolve, 500)); // 要是会自己开聊，这时候已经开了
  const fresh = (await app.get("/api/state")).boards.find(({ topic }) => topic === "菜谱").id;
  const quiet = await app.get(`/api/boards/${fresh}`);
  ok(!quiet.run && !quiet.messages.length && app.calls().length === asked, "建好项目，AI 不会自己开聊", [quiet.run, quiet.messages]);
  ok((await text(".talk-messages")).includes("等你开口") && await has("让他们先说", ".talk-composer"), "写着在等他开口，也能让 AI 先说", await text(".talk"));
  await key("Enter");
  await new Promise((resolve) => setTimeout(resolve, 300));
  ok(!(await app.get(`/api/boards/${fresh}`)).run && app.calls().length === asked, "什么都没写就按回车，也不会开始");
  await type("先聊怎么记配料", ".talk-composer textarea");
  await key("Enter");
  let talked;
  for (let i = 0; i < 160 && !(talked?.messages.length > 1 && !talked.run); i++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    talked = await app.get(`/api/boards/${fresh}`);
  }
  ok(talked.messages[0].model === null && talked.messages[0].content === "先聊怎么记配料" && talked.messages[1]?.model, "说了方向才开始，第一句是用户的", talked.messages);
  await app.post(`/api/boards/${fresh}/delete`);

  // ---------- 换宽度 ----------
  const everywhere = async (width) => {
    await page.size(width);
    const bad = [];
    for (const [name, open, ready] of [
      ["新的一件事", 'document.querySelector("#new-work").click()', "#start textarea"], ["聊天", 'document.querySelector("#open-chat").click()', "#input"],
      ["一件事", `${row("用 GPT 做")}.click()`, ".bench-messages .card"], ["项目", 'document.querySelector(".bench .where").click()', ".tabs"], ["新项目", 'document.querySelector("#new-board").click()', ".new-board"],
    ]) {
      await run(open);
      await until(`document.querySelector(${q(ready)})?.checkVisibility()`);
      if (!await fits()) bad.push(name);
    }
    return bad;
  };
  ok(!(await everywhere(420)).length, "很窄也不用左右拖", await everywhere(420));
  ok(!(await everywhere(820)).length, "app 窗口缩到最小也放得下");
  await page.size(1180);

  // ---------- 项目没了 ----------
  await app.post(`/api/boards/${board}/delete`);
  await page.load(`${app.O}/?gone#board/${board}/${one}`);
  await until('document.querySelector(".new-board")');
  await run(`dispatchEvent(new CustomEvent("open-work",{detail:{board:"${board}",job:"${one}"}}))`);
  ok(!(await texts("#lists .work-row")).length, "项目删掉了，老地址和通知都不出错");
  const { errors } = await page.seen();
  ok(!errors.length && !/Error/.test(app.log()), "页面和后台都没有报错", [errors, app.log()]);
} finally {
  await page.close();
  await app.stop();
  rmSync(folder, { recursive: true, force: true });
}
end();
