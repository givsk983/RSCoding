// Claude 停下来问用户的页面：在真的（看不见的）窗口里，像用户一样点。AI 是假的。没装 Electron 就跳过。后台那一半在 own.mjs。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, hasElectron, openPage, openProject, start } from "./lib.mjs";

const NAME = "Claude 停下来问用户的页面";
const { ok, end } = checker(NAME);
if (!hasElectron) {
  console.log(`没装 Electron，这一组跳过。\n✓ ${NAME}: 0/0`);
  process.exit(0);
}
const app = await start("own-page", 4562);
const folder = join(app.home, "项目");
mkdirSync(folder);
writeFileSync(join(folder, "a.txt"), "一\n");
const { work, id: board, B } = await openProject(app, folder);
const page = await openPage("own-page");
const { run, until } = page;
const q = JSON.stringify;
const click = (text, root = "main") => run(`const all=[...document.querySelectorAll(${q(`${root} button, ${root} a`)})].filter((b)=>b.textContent.trim()===${q(text)}&&b.offsetParent&&!b.disabled);if(!all.length)throw new Error("没有按钮：${text}");all[0].click()`);
const text = (selector) => run(`return document.querySelector(${q(selector)})?.innerText??""`);
const disabled = (label) => run(`return [...document.querySelectorAll(".bench-ask button")].find((b)=>b.textContent.trim()===${q(label)})?.disabled`);
const fits = () => run("return document.documentElement.scrollWidth<=innerWidth");
const show = async (one) => {
  await page.load(`${app.O}/?${one.id}#board/${board}/${one.id}`);
  await until('document.querySelector(".bench-ask .question")');
};
const over = '!document.querySelector(".bench-ask")&&document.querySelector(".bench").dataset.state==="ready"';
const waiting = ({ pending }) => pending;

try {
  // ---------- 一个问题 ----------
  const one = await work('text("我先看看。");const a=await ask(["放哪边？",["左边","右边"]]);last="放在"+a.updatedInput.answers["放哪边？"];', undefined, {}, false);
  await one.until(waiting);
  await show(one);
  const card = await text(".bench-ask");
  ok(["放哪边？", "左边", "左边的说明", "右边", "你来定"].every((words) => card.includes(words)), "写着问题、选法和每种的说明", card);
  ok(/问/.test(await text(".bench .facts")) && await run('return Boolean(document.querySelector(".bench textarea").placeholder.includes("自己的话"))'), "状态写着在问，也提示能打字回答", await text(".bench .facts"));
  await page.size(420);
  ok(await fits(), "窄窗口里放得下");
  await page.size(1180);
  await click("左边", ".bench-ask");
  await until(over);
  const talk = await text(".bench-messages");
  ok(talk.indexOf("我先看看。") < talk.indexOf("放哪边？") && talk.indexOf("放哪边？") < talk.lastIndexOf("左边") && talk.includes("放在左边"), "点一下就算答了，问答留在对话里", talk);
  await page.load(`${app.O}/?again#board/${board}/${one.id}`);
  await until('document.querySelector(".bench-messages .asked")');
  ok((await text(".bench-messages")).includes("放在左边") && (await text(".bench-messages .asked")) === "放哪边？", "重新打开，问答还在");

  // ---------- 几个问题 ----------
  const two = await work('const a=await ask(["放哪边？",["左","右"]],["什么颜色？",["黑","白","灰"],true]);last="答："+Object.values(a.updatedInput.answers).join("/");', undefined, {}, false);
  await two.until(waiting);
  await show(two);
  ok(await disabled("就这样") === true && (await text(".bench-ask")).includes("可以选几个"), "没选完，发不出去");
  await click("左", ".bench-ask");
  await click("右", ".bench-ask");
  await click("黑", ".bench-ask");
  await click("白", ".bench-ask");
  await click("灰", ".bench-ask");
  await click("白", ".bench-ask");
  ok(await run('return [...document.querySelectorAll(".bench-ask [aria-pressed=true]")].map((b)=>b.textContent).join()') === "右,黑,灰", "单选只留一个，多选能加能去");
  await click("就这样", ".bench-ask");
  await until(over);
  ok((await text(".bench-messages")).includes("答：右/黑、灰"), "选好的一起发出去", await text(".bench-messages"));

  // ---------- 要点头 ----------
  const three = await work('const a=await permit("cat <b>x</b> && rm -rf ~/x");last=a.behavior==="allow"?"做了":"没做";', undefined, {}, false);
  await three.until(waiting);
  await show(three);
  const permit = await text(".bench-ask");
  ok(["保护外面", "试一步", "cat <b>x</b> && rm -rf ~/x", "看不明白就点“不允许”"].every((words) => permit.includes(words)), "说清楚为什么要问，命令照原样给", permit);
  ok(await run('return [...document.querySelectorAll(".bench-ask button")].map((b)=>b.textContent).join()') === "不允许,允许这一次", "两个按钮，“不允许”在前");
  await click("不允许", ".bench-ask");
  await until(over);
  ok((await text(".bench-messages")).includes("没做"), "点了不允许，就没做");
  const four = await work('const a=await permit("ls");last=a.behavior==="allow"?"做了":"没做";', undefined, {}, false);
  await four.until(waiting);

  // ---------- 项目页上 ----------
  await page.load(`${app.O}/?board#board/${board}`);
  await until('[...document.querySelectorAll("main .crew-row, main [data-crew]")].some((n)=>n.textContent.includes("要你点头"))');
  const crew = await run('return document.querySelector("[data-crew]").closest("details").textContent');
  ok(crew.includes("1 件在问你") && crew.includes("有一步要你点头"), "讨论页上数得出来，写着要点头", crew);
  await show(four);
  await click("允许这一次", ".bench-ask");
  await until(over);
  ok((await text(".bench-messages")).includes("做了"), "点了允许，才做");
  const five = await work('await ask(["放哪边？",["左边","右边"]])', undefined, {}, false);
  await five.until(waiting);
  await show(five);
  await click(await run('return [...document.querySelectorAll(".bench button")].map((b)=>b.textContent.trim()).find((words)=>words.startsWith("停"))'));
  await until('document.querySelector(".bench").dataset.state==="stopped"&&!document.querySelector(".bench-ask")');
  ok(true, "问的时候也能停下");

  // ---------- 派活和设置 ----------
  const { ideas } = await app.json(`${B}/ideas`, { text: "做个新页面" });
  await app.json(`${B}/ideas/${ideas.at(-1).id}`, { status: "todo" });
  const START = '[...document.querySelectorAll("main button")].find((b)=>b.textContent.trim()==="让 AI 做"&&b.getBoundingClientRect().width)';
  const offer = async () => {
    await page.load(`${app.O}/?${Math.random()}#board/${board}`);
    await until('[...document.querySelectorAll("main button")].some((b)=>b.textContent.trim().startsWith("待办"))');
    await run('[...document.querySelectorAll("main button")].find((b)=>b.textContent.trim().startsWith("待办")).click()');
    await until(START);
    await run(`${START}.click()`);
    await until('document.querySelector("dialog[open]")');
    return text("dialog");
  };
  const told = await offer();
  ok(told.includes("它用自己带的工具") && !told.includes("要用依赖就直接装") && told.includes("要碰副本外面的会停下来问你") && !told.includes("它不能联网"), "派活时照实写着它能做什么", told);
  await page.load(`${app.O}/?set#settings`);
  const SWITCH = '[...document.querySelectorAll(".setting input")].find((n)=>n.getAttribute("aria-label")==="Claude 用它自带的工具")';
  await until(SWITCH);
  ok(await run(`return ${SWITCH}.checked`) === true && (await run(`return ${SWITCH}.closest(".setting").innerText`)).includes("不保证每次都判断对"), "设置里有开关，写着坏处");
  await run(`${SWITCH}.click()`);
  await until(`!${SWITCH}.checked&&!${SWITCH}.disabled`);
  ok((await app.get("/api/state")).claudeOwn === false, "关掉就换回以前的接法");
  const before = await offer();
  ok(before.includes("它不能联网") && !before.includes("它用自己带的工具"), "换回以前的，派活时的说明也跟着变", before);

  // ---------- GPT 和 Gemini 动手时能上网 ----------
  const pick = async (id = "gpt-6.2-sol") => {
    await offer();
    await run(`const s=[...document.querySelectorAll("dialog select")].find((n)=>[...n.options].some((o)=>o.value==="${id}"));s.value="${id}";s.dispatchEvent(new Event("change",{bubbles:true}))`);
    return text("dialog");
  };
  const online = await pick();
  ok(online.includes("它能上网、能自己装依赖，所以有可能把项目里的内容带到网上") && online.includes("GPT 和 Gemini 会自己装，不用打开"), "派给 GPT 时，写着它能上网和坏处", online);
  const google = await pick("gemini-4-hydrogen");
  ok(google.includes("它能上网、能自己装依赖") && google.includes("可能有人工查看"), "派给 Gemini 时，写着它能上网，和 Google 的条款", google);
  await page.load(`${app.O}/?net#settings`);
  const NET = SWITCH.replace("Claude 用它自带的工具", "GPT 动手时能上网");
  await until(NET);
  const words = await run(`return ${NET}.closest(".setting").innerText`);
  ok(await run(`return ${NET}.checked`) === true && ["可能把项目里的内容带到网上", "没有自动审查", "动手前先关掉", "它只能改副本"].every((part) => words.replace("不像 Claude 那样有自动审查", "没有自动审查").includes(part)), "设置里有开关，好处坏处都写了", words);
  await run(`${NET}.click()`);
  await until(`!${NET}.checked&&!${NET}.disabled`);
  const after = await app.get("/api/state");
  ok(after.online.chatgpt === false && after.online.gemini === true && after.claudeOwn === false, "能关掉，不碰另外两个开关");
  const GOOGLE = NET.replace("GPT 动手时能上网", "Gemini 动手时能上网");
  ok((await run(`return ${GOOGLE}.closest(".setting").innerText`)).includes("可能有人工查看") && await run(`return ${GOOGLE}.checked`), "Gemini 的开关单独一行");
  const offline = await pick();
  ok(offline.includes("它不能联网") && offline.includes("Gemini 会自己装，不用打开") && !offline.includes("GPT 和 Gemini 会自己装"), "关掉后，派活时的说明也跟着变", offline);
  ok(!(await page.seen()).errors.length && !/Error/.test(app.log()), "页面和后台都没有报错", [(await page.seen()).errors, app.log()]);
} finally {
  await page.close();
  await app.stop();
}
end();
