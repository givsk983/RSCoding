// 额度显示的样子：左栏最下面三个圆环，和“设置”排在一行，点开看详细；选 AI 的地方写着剩多少，没额度的标出来。在真的（看不见的）窗口里看。
// AI 是假的。没装 Electron 就跳过。
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, hasElectron, openPage, start } from "./lib.mjs";

const { ok, end } = checker("额度显示");
if (!hasElectron) {
  console.log("没装 Electron，这一组跳过。\n✓ 额度显示: 0/0");
  process.exit(0);
}
const app = await start("usage-page", 4581, { env: { MOCK_GPT: "limit" } });
const page = await openPage("usage-page");
const { run, until } = page;
const q = JSON.stringify;
const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
const set = (values) => writeFileSync(join(app.home, "usage.json"), JSON.stringify(values));
const claude = (...limits) => ({ rate_limits: { limits: limits.map(([group, percent, days, name]) => ({ group, percent, resets_at: inDays(days), scope: name ? { model: { display_name: name } } : null })) } });

/** 每个圆环：哪一家、什么颜色档、旁边写的字、每一段是哪一种（底色 track、剩的 left、快用完的 left is-low）。 */
const rings = () => run('return [...document.querySelectorAll("#usage .usage-ring")].map((n)=>({who:n.className.replace("usage-ring from-",""),level:n.dataset.level,words:n.textContent,title:n.title,parts:[...n.querySelectorAll("path")].map((p)=>p.getAttribute("class"))}))');
const ringOf = async (who) => (await rings()).find((one) => one.who === who);
/** 等到这一家的圆环停上去写着 want。 */
const saying = async (who, want) => { await until(`document.querySelector("#usage .from-${who}")?.title.includes(${q(want)})`).catch(() => {}); return ((await ringOf(who))?.title ?? "").includes(want); };
/** 某一段弧占它那条底色的几成，和它在圆环的上半还是下半。 */
const arcs = (who) => run(`const paths=[...document.querySelectorAll("#usage .from-${who} path")],out=[];paths.forEach((p,i)=>{if(p.classList.contains("track"))return;const b=p.getBBox();out.push([Math.round(p.getTotalLength()/paths[i-1].getTotalLength()*100),paths.length===2?"whole":b.y+b.height<=13?"up":"down"])});return out`);
const click = (selector) => run(`const n=document.querySelector(${q(selector)});n.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));n.click()`);
const menu = () => run('return document.querySelector(".menu")?.innerText??""');
const inMenu = (text) => run(`const b=[...document.querySelectorAll(".menu button")].find((n)=>n.textContent===${q(text)});if(!b)throw new Error("没有："+${q(text)});b.click()`);
/** 换成新的数字，再点“再查一次”。三家是先后查到的，前后都等全查完，不然还在查的那家拿到的是旧的。 */
const recheck = async (values) => {
  while ((await app.json("/api/usage", {})).checking);
  set(values);
  await inMenu("再查一次");
  await until('document.querySelector(".menu").innerText.includes("查的。")');
};
/** 和“设置”排在一行，不压住它，也不出左栏。 */
const inLine = () => run('const u=document.querySelector("#usage"),words=document.createRange();words.selectNodeContents(document.querySelector("#open-settings .text"));const box=u.getBoundingClientRect(),n=document.querySelector("#open-settings").getBoundingClientRect(),a=document.querySelector("aside").getBoundingClientRect();return document.documentElement.scrollWidth<=innerWidth&&Math.abs((box.top+box.bottom)-(n.top+n.bottom))<2&&box.left>=words.getBoundingClientRect().right+6&&box.right<=a.right&&box.bottom<=a.bottom&&u.scrollWidth<=u.clientWidth');
const color = (selector) => run(`return getComputedStyle(document.querySelector(${q(selector)})).backgroundColor`);
const option = (id) => run(`return document.querySelector('#model option[value="${id}"]').textContent`);

try {
  // ---------- 左栏最下面 ----------
  const { id } = await app.json("/api/boards", { topic: "菜谱", background: "" });
  await page.load(app.O);
  await until('document.querySelectorAll("#usage .usage-ring").length===3&&![...document.querySelectorAll("#usage .usage-ring")].some((n)=>n.dataset.level==="unknown")');
  const first = await rings();
  ok(first.map(({ who }) => who).join() === "claude,chatgpt,gemini" && first.every(({ level, words }) => level === "ok" && !words), "三家各一个圆环，平时不写字", first);
  ok(q(await arcs("claude")) === '[[64,"up"],[56,"down"]]' && q(await arcs("chatgpt")) === '[[60,"up"],[51,"down"]]', "上半是每 5 小时，下半是每周，画的长短对得上", [await arcs("claude"), await arcs("chatgpt")]);
  ok(await inLine(), "和“设置”排在一行，不压住它");
  ok(new Set(await run('return [...document.querySelectorAll("#usage .mark")].map((n)=>getComputedStyle(n).maskImage)')).size === 3 && new Set(await run('return [...document.querySelectorAll("#usage .mark")].map((n)=>getComputedStyle(n).backgroundColor)')).size === 3, "中间的图形和颜色三家都不一样");
  ok(/^Claude\n每 5 小时 剩 64% .+ 恢复\n每周 剩 56% .+ 恢复$/.test(first[0].title), "鼠标停上去写着是哪一家、每一份剩多少", first[0].title);
  ok((await run('return document.querySelector("#usage").getAttribute("aria-label")')).startsWith("额度：Claude 剩 56%，"), "读屏软件也念得出来");

  // ---------- 点开看详细 ----------
  await click("#usage");
  const detail = await menu();
  ok(/每 5 小时\s*剩 64%/.test(detail) && /每周\s*剩 56%/.test(detail) && detail.includes("只问数字，不花额度") && detail.includes("圆环上半是每 5 小时"), "点开看得到每一份各剩多少、几点查的、圆环怎么看", detail);
  ok(await run('const m=document.querySelector(".menu").getBoundingClientRect(),u=document.querySelector("#usage").getBoundingClientRect();return m.top>=0&&m.bottom<=u.top'), "单子在它上面，不盖住它");
  const gpt = (percent) => ({ account: { type: "chatgpt", email: "Test@example.com", planType: "plus" }, rateLimits: { primary: { usedPercent: percent, windowDurationMins: 10080, resetsAt: Date.parse(inDays(3)) / 1000 }, secondary: null } });
  await recheck({ claude: claude(["session", 82, 0.1], ["weekly", 50, 1]), chatgpt: gpt(85), gemini: { status: "SUCCESS", command: { data: { groups: [{ name: "Gemini Models", buckets: [{ id: "gemini-weekly", window: "weekly", remaining_fraction: 0.11, reset_time: inDays(3) }] }] } } } });
  await saying("gemini", "剩 11%");
  ok((await rings()).map(({ level, words }) => level + words).join() === "low,low15%,low11%" && await inLine(), "三家都快用完时，只写最少的两个，不挤到“设置”", await rings());
  await recheck({ claude: claude(["session", 92, 0.1], ["weekly", 60, 1, "Opus"], ["weekly", 50, 1]) });
  ok(await saying("claude", "剩 8%") && /每周 · Opus\s*剩 40%/.test(await menu()), "“再查一次”查到新的，单子不用关", [await rings(), await menu()]);
  const low = await ringOf("claude");
  ok(low.level === "low" && low.words === "8%" && low.parts.join() === "track,left is-low,track,left", "快用完的那半圈变黄，旁边写着还剩百分之几；另一半不变", low);
  ok(await inLine(), "写了字也排得下");

  // ---------- 选 AI 的地方 ----------
  await run('document.querySelector(".menu").hidePopover()');
  const pick = '#start [aria-label^="选 AI"]';
  ok((await run(`return document.querySelector(${q(pick)}).innerText`)).includes("剩 8%"), "选好的那位快没额度了，不点开也看得到");
  await click(pick);
  ok(/Claude · 剩 8%/.test(await menu()) && /ChatGPT · 剩 51%/.test(await menu()) && /Gemini · 剩 40%/.test(await menu()), "选 AI 的单子里，每家名字旁边写着剩多少", await menu());
  await run('document.querySelector(".menu").hidePopover()');
  ok(await run('return [...document.querySelectorAll("#model optgroup")].map((n)=>n.label).join()') === "Claude · 剩 8%,ChatGPT · 剩 51%,Gemini · 剩 40%", "聊天和讨论选 AI 的单子里也有");

  // 正在查的时候点“再查一次”，不能当没点
  await run(`window.realFetch=fetch;window.fetch=async(url,init)=>{if(String(url).endsWith("/api/usage")){(window.asked??=[]).push(init.body);await new Promise((r)=>setTimeout(r,300))}return realFetch(url,init)}`);
  await click("#usage");
  await inMenu("再查一次");
  // 电脑忙的时候，点开时那一次可能还没查完，两次点击并成一次，所以不看它排第几个
  await until('window.asked?.some((body)=>body.includes("true"))');
  ok((await run("return asked")).some((body) => body.includes("true")), "正在查的时候点“再查一次”，查完接着再查", await run("return asked"));

  // ---------- 用的时候报没额度 ----------
  await app.events(await app.post("/api/chat", { text: "你好", model: "gpt-6.2-sol" }));
  await page.load(`${app.O}/#chat`);
  await page.load(app.O);
  ok(await saying("chatgpt", "没额度了") && (await ringOf("chatgpt")).level === "out", "GPT 报过没额度，就算没额度了，不看数字", await rings());
  const grey = (await color("#usage .from-chatgpt .mark"));
  ok((await ringOf("chatgpt")).words === "" && grey !== await color("#usage .from-gemini .mark") && grey !== await run('const n=document.createElement("i");n.className="mark from-chatgpt";document.body.append(n);const c=getComputedStyle(n).backgroundColor;n.remove();return c'), "用完的整个变灰，旁边不写字", [await ringOf("chatgpt"), grey]);
  await page.size(420);
  ok(await inLine(), "窗口很窄时也和“设置”排在一行");
  await page.size(1180);
  ok(await option("gpt-6.2-sol") === "GPT-6.2 Sol · 没额度了" && await option("claude-sonnet-5-6") === "Claude Sonnet 5.6", "每个 GPT 的名字后面都写着，别家的不变");
  await until('document.querySelector("#start [aria-label^=\\"选 AI\\"]")');
  await click(pick);
  ok(await run('return [...document.querySelectorAll(".menu-row.is-out")].map((n)=>n.textContent).join()') === "GPT-6.2 Sol,GPT-6.3 Astra,GPT-6.1 Terra,GPT-6 Luna", "没额度的变灰");
  await inMenu("GPT-6.2 Sol");
  ok((await run(`return document.querySelector(${q(pick)}).innerText`)).replace(/\s+/g, " ").includes("GPT-6.2 Sol · 没额度了"), "还是可以选，只是提醒");
  await click("#usage");
  ok(/它说没额度了/.test(await menu()) && /单独设了上限/.test(await menu()), "点开说得出为什么数字还有剩", await menu());

  await page.load(`${app.O}/#board/${id}`);
  await page.load(`${app.O}/?a#board/${id}`);
  await until('document.querySelector(".seated .warning")');
  ok(await run('return [...document.querySelectorAll(".seated")].map((n)=>n.textContent).join()') === "Claude Sonnet 5.6 · 剩 8%,GPT-6.2 Sol · 没额度了,Gemini Hydrogen", "讨论前，“在座”那一行就看得出谁没额度了", await run('return [...document.querySelectorAll(".seated")].map((n)=>n.textContent).join()'));
  await click("#usage");

  // ---------- 别的情形 ----------
  await recheck({ claude: claude(["session", 10, 0.1], ["weekly", 100, 2, "Opus"], ["weekly", 50, 1]), gemini: "fail", chatgpt: { account: { type: "chatgpt", email: "other@example.com" } } });
  ok(await saying("gemini", "查不到") && /登录过期/.test(await menu()) && (await ringOf("gemini")).parts.join() === "track", "查不到的照实说，圆环只有底色", [await menu(), await ringOf("gemini")]);
  await run('document.querySelector(".menu").hidePopover()');
  ok(await option("claude-opus-5-6") === "Claude Opus 5.6 · 没额度了" && await option("claude-sonnet-5-6") === "Claude Sonnet 5.6", "只有一个型号用完时，只标那一个");
  await app.post("/api/chatgpt/signout");
  await page.load(`${app.O}/#settings`);
  await page.load(app.O);
  await saying("claude", "剩 50%");
  ok((await rings()).length === 2, "没登录的那家不列", await rings());

  // ---------- 只有一种限制 ----------
  await click("#usage");
  await recheck({ claude: claude(["weekly", 88, 1]) });
  ok(await saying("claude", "剩 12%") && q(await arcs("claude")) === '[[12,"whole"]]', "没有 5 小时限制的是一整圈", await arcs("claude"));
} finally {
  await page.close();
  await app.stop();
}
end();
