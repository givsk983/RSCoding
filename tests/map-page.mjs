// 在思维导图上定：要做、以后做、不做，没看过的带绿点，一条接一条往下定。在真的（看不见的）窗口里，像用户一样点。
// AI 是假的。没装 Electron 就跳过。
import { checker, hasElectron, openPage, start } from "./lib.mjs";

const { ok, end } = checker("在思维导图上定");
if (!hasElectron) {
  console.log("没装 Electron，这一组跳过。\n✓ 在思维导图上定: 0/0");
  process.exit(0);
}
const M = "claude-sonnet-5-6";
const app = await start("map-page", 4577);
const page = await openPage("map-page");
const { run, until } = page;
const q = JSON.stringify;
const { id } = await app.json("/api/boards", { topic: "菜谱", background: `整理:{new_ideas:[
  {id:"a",parent:null,text:"记录做法",note:"",n:ai},{id:"b",parent:"a",text:"拍照认菜名",note:"拍一张就填好",n:ai},{id:"c",parent:"a",text:"说话记步骤",note:"",n:ai},
  {id:"d",parent:null,text:"买菜",note:"",n:ai},{id:"e",parent:"d",text:"列购物单",note:"",n:ai},{id:"f",parent:"e",text:"按超市分区",note:"",n:ai}]}` });
const B = `/api/boards/${id}`;
await app.drive(id, "round", { text: "", seats: [M] });
const ideas = async () => (await app.get(B)).ideas;
const idea = async (name) => (await ideas()).find(({ text }) => text === name);

const find = (text, root) => `[...document.querySelectorAll(${q(`${root} button`)})].filter((b)=>[b.textContent.trim(),b.getAttribute("aria-label")].includes(${q(text)})&&b.checkVisibility()&&!b.disabled)`;
const click = (text, root = ".map-side") => run(`const [b]=${find(text, root)};if(!b)throw new Error("没有按钮：${text}");b.focus();b.click()`);
const has = (text, root = ".map-side") => run(`return Boolean(${find(text, root)}.length)`);
const text = (selector) => run(`return document.querySelector(${q(selector)})?.innerText??""`);
const node = (name) => `[...document.querySelectorAll(".idea")].find((b)=>b.firstChild.textContent===${q(name)})`;
const open = (name) => run(`${node(name)}.click()`);
const chips = () => run('return [...document.querySelectorAll(".map-head .chip")].map((n)=>n.innerText).join()');
/** 等到上面那排数字变成这样。 */
const counts = async (want) => { await until(`[...document.querySelectorAll(".map-head .chip")].map((n)=>n.innerText).join()===${q(want)}`).catch(() => {}); return await chips() === want; };

try {
  await page.load(`${app.O}/#board/${id}`);
  await until('document.querySelector(".tabs")');
  await click("思维导图", ".tabs");
  await until(`${node("拍照认菜名")}?.checkVisibility()`);

  // ---------- 一眼看得出哪些等着定 ----------
  ok(await counts("等你定 4,要做 0,以后做 0,不做 0"), "数得出几条等你定，两个方向不算", await chips());
  ok(await run('return document.querySelectorAll(".unseen").length') === 4 && (await ideas()).every(({ seen }) => seen === 0), "AI 新提的都带绿点，方向不用定，没有");
  ok(!await run('return document.querySelector(".map-side").checkVisibility()'), "没点之前，图占满");
  await open("拍照认菜名");
  await until(`!${node("拍照认菜名")}.querySelector(".unseen")`);
  ok((await text(".map-side")).includes("拍一张就填好") && await has("来自 Claude Sonnet 5.6，看原话"), "点开就有说明，和是谁提的", await text(".map-side"));
  for (let i = 0; i < 40 && !(await idea("拍照认菜名")).seen; i++) await new Promise((resolve) => setTimeout(resolve, 25));
  ok((await idea("拍照认菜名")).seen === 1 && (await idea("拍照认菜名")).status === "idea", "看过了会记住，光看不算定");

  // ---------- 按一下就定 ----------
  await click("以后做");
  ok(await counts("等你定 3,要做 0,以后做 1,不做 0"), "按一下就定了", await chips());
  ok(await run('return document.activeElement.innerText') === "以后做", "光标还在刚按的地方");
  await click("等额度");
  await until(`${node("拍照认菜名")}.innerText.includes("等额度")`);
  ok((await idea("拍照认菜名")).wait === "quota" && (await idea("拍照认菜名")).status === "later", "能写上是在等额度");
  await click("等额度");
  await until(`!${node("拍照认菜名")}.innerText.includes("等额度")`);
  ok((await idea("拍照认菜名")).wait === "" && (await idea("拍照认菜名")).status === "later", "再按一下，原因去掉，还是以后做");
  await click("不急");
  await until(`${node("拍照认菜名")}.innerText.includes("不急")`);
  await click("以后做");
  ok(await counts("等你定 4,要做 0,以后做 0,不做 0") && (await idea("拍照认菜名")).wait === "", "再按一下就取消，原因也没了", await chips());
  await click("要做");
  await counts("等你定 3,要做 1,以后做 0,不做 0");
  ok(await has("让 AI 做"), "定了要做，旁边就能交给 AI", await text(".map-side"));

  // ---------- 一条接一条 ----------
  await click("下一条等你定的");
  await until('document.querySelector(".map-title h3")?.innerText==="说话记步骤"');
  await click("不做");
  await until(`!${node("说话记步骤")}`);
  ok(await counts("等你定 2,要做 1,以后做 0,不做 1"), "不做的从图上收起来", await chips());
  await click("不做 1", ".map-head");
  ok(await run(`return Boolean(${node("说话记步骤")}?.checkVisibility())`) && await run(`return ${node("拍照认菜名")}.classList.contains("aside")`), "点上面的“不做”又看得到，别的退到后面");
  await click("不做 1", ".map-head");
  await click("下一条等你定的");
  await until('document.querySelector(".map-title h3")?.innerText==="列购物单"');
  await click("不做");
  await counts("等你定 1,要做 1,以后做 0,不做 2");
  ok(await run(`return Boolean(${node("列购物单")}&&${node("按超市分区")})`), "不做的下面还有没定的，就先不收，免得那条也看不见");
  await click("下一条等你定的");
  await until('document.querySelector(".map-title h3")?.innerText==="按超市分区"');
  ok((await text(".map-foot")) === "只剩这一条等你定。", "到最后一条会说", await text(".map-foot"));
  await click("不做");
  await until(`!${node("列购物单")}`);
  ok((await text(".map-foot")) === "都定好了。" && (await text(".all-dropped")) === "都不做", "都定完了", await text(".map-foot"));
  await open("买菜");
  await until('document.querySelector(".map-title h3")?.innerText==="买菜"');
  ok((await text(".map-side")).includes("这是一个方向，下面有 2 条。") && !await has("要做") && await has("在它下面加一条"), "方向没有要做不做", await text(".map-side"));
  await click("收起");
  ok(!await run('return document.querySelector(".map-side").checkVisibility()') && await run('return document.activeElement.firstChild.textContent') === "买菜", "收起后，光标回到那一条");

  // ---------- 要做的都做完了，提醒一次“以后做” ----------
  await app.json(`${B}/ideas/${(await idea("说话记步骤")).id}`, { status: "later", wait: "calm" });
  await counts("等你定 0,要做 1,以后做 1,不做 2");
  ok(!await text(".map-remind"), "还有要做的，不提醒");
  await app.json(`${B}/ideas/${(await idea("拍照认菜名")).id}`, { status: "done" });
  await until('document.querySelector(".map-remind")');
  ok((await text(".map-remind")).includes("“以后做”里还有 1 件"), "要做的都做完了，提醒还有以后做的", await text(".map-remind"));
  await click("看看", ".map-head");
  ok(await run(`return ${node("拍照认菜名")}.classList.contains("aside")&&!${node("说话记步骤")}.classList.contains("aside")`), "点“看看”，只看以后做的");

  // ---------- 待办页也有 ----------
  await click("待办", ".tabs");
  ok((await text(".tasks")).includes("以后做（1）") && (await text(".tasks")).includes("不急") && await has("现在做", ".tasks"), "待办里单独一组，写着原因", await text(".tasks"));
  await click("现在做", ".tasks");
  await until('document.querySelector(".tasks").innerText.includes("要做（1）")');
  ok((await idea("说话记步骤")).status === "todo" && (await idea("说话记步骤")).wait === "", "能挑回来现在做");

  // ---------- 后台 ----------
  const one = `${B}/ideas/${(await idea("说话记步骤")).id}`;
  ok((await app.post(one, { status: "later", wait: "乱写" })).status === 400 && (await idea("说话记步骤")).status === "todo", "没有的原因不收");
  // AI 听得懂“以后再说”，也知道这不是否定。
  await app.json(`${B}/edit`, { topic: "菜谱", background: '整理:{new_ideas:[],decisions:[{id:k("说话记步骤"),status:"later",n:me}]}' });
  await app.drive(id, "round", { text: "说话记步骤先放着，以后再说", seats: [M] });
  ok((await idea("说话记步骤")).status === "later", "聊天里说“以后再说”也算数");
  await app.json(one, { status: "later", wait: "quota" });
  await app.drive(id, "round", { text: "", seats: [M] });
  const spoken = app.calls().filter(({ text: said }) => said?.includes('"discussion"')).at(-1).text;
  ok(spoken.includes('"status":"later","wait":"quota"'), "在座的 AI 知道它是在等额度", spoken.slice(0, 600));

  // ---------- 换宽度 ----------
  await click("思维导图", ".tabs");
  const bad = [];
  for (const width of [420, 820, 1180, 1500]) {
    await page.size(width);
    await open("说话记步骤");
    await until('document.querySelector(".map-side").checkVisibility()');
    const fits = await run(`const side=document.querySelector(".map-side").getBoundingClientRect(),canvas=document.querySelector(".map-canvas").getBoundingClientRect();
      return document.documentElement.scrollWidth<=innerWidth&&side.right<=innerWidth+1&&side.bottom<=innerHeight+1&&canvas.width>200&&canvas.height>120&&(side.left>=canvas.right-1||side.top>=canvas.bottom-1)`);
    if (!fits) bad.push(width);
  }
  ok(!bad.length, "窄的宽的都放得下，图和说明不叠在一起", bad);
  await click("讨论", ".tabs");
  ok(await run('return document.querySelector(".map-side").checkVisibility()&&document.querySelector(".talk-composer").checkVisibility()'), "屏幕够宽时，聊天旁边也能定");
  await click("细聊这一条");
  ok((await run('return document.querySelector(".talk-composer textarea").value')).includes("说话记步骤"), "细聊会替他起个头");

  const { errors } = await page.seen();
  ok(!errors.length && !/Error/.test(app.log()), "页面和后台都没有报错", [errors, app.log()]);
} finally {
  await page.close();
  await app.stop();
}
end();
