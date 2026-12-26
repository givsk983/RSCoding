// 总结：每轮说完，由用户选的模型把大家说的理清楚。它不算谁的意见，不进待办，但后面的 AI 看得懂用户在指它。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALL, checker, start } from "./lib.mjs";

const { ok, end } = checker("总结");
const HAIKU = { id: "claude-haiku-5-5", effort: "medium" };
const LUNA = { id: "gpt-6-luna", effort: "medium" };
const [app, limited] = await Promise.all([start("summary", 4493), start("summary-limit", 4494, { env: { MOCK_GPT: "limit" } })]);
const open = async (on) => { const { id } = await on.json("/api/boards", { topic: "记账本" }); return { id, B: `/api/boards/${id}` }; };
/** 某个 AI 每次收到的东西：总结的、发言的、记点子的。 */
const inputs = (kind) => app.calls().filter(({ sys }) => sys?.includes({ summary: "把一场讨论理清楚", record: "做记录" }[kind] ?? "正在参加一场头脑风暴"))
  .map(({ text, model }) => ({ model, ...JSON.parse(text) }));
const summaries = (state) => state.messages.filter(({ angle }) => angle === "summary");
const speeches = (state) => state.messages.filter(({ model, angle }) => model && angle !== "summary");

ok((await app.get("/api/state")).light.join() === "claude-haiku-5-5,gpt-6-luna,gemini-helium", "告诉页面每家的小模型是哪个");

// ---------- 每轮说完就总结 ----------
const { id, B } = await open(app);
let s = await app.drive(id, "round", { text: "", seats: ALL, summary: HAIKU });
ok(s.messages.length === 5 && s.messages[4].angle === "summary" && s.messages[4].model === HAIKU.id, "四位说完，最后是总结", s.messages.map(({ angle }) => angle));
ok(s.messages[4].content.startsWith("总结第 1 次，理了 4 条") && s.messages[4].complete === 1 && !s.failures.length, "总结的是这四条", [s.messages[4], s.failures]);
const stages = s.events.filter(({ type }) => type === "state").map(({ run }) => run?.stage).filter((stage, i, list) => stage !== list[i - 1]);
ok(stages.join() === "speaking,summarizing,recording,", "先总结再记点子，不用等", stages);
const from = s.events.findIndex(({ run }) => run?.stage === "summarizing");
ok(s.events[from + 1]?.type === "text", "边写边显示");
let [first] = inputs("summary");
ok(first.discussion.length === 4 && first.discussion[1].speaker === "Claude Opus 5.6" && !("previous_summary" in first) && first.topic === "记账本", "拿到的是各人的原话", first);
ok(inputs("record")[0].messages.length === 4 && s.messages.every(({ recorded }) => recorded), "总结不拿去记点子", inputs("record")[0].messages);
ok(!inputs("record")[0].earlier, "这一轮的总结不混进“前面说过的”");

// ---------- 下一轮：用户说的“第 2 条”，大家都知道指什么 ----------
const angles = Object.fromEntries(speeches(s).map(({ model, angle }) => [model, angle]));
s = await app.drive(id, "round", { text: "照总结第 2 条来", seats: ALL, summary: HAIKU });
const heard = inputs("speech").filter(({ discussion }) => discussion.some(({ text }) => text === "照总结第 2 条来"))[0];
ok(heard.discussion.at(-2).speaker === "总结" && heard.discussion.at(-2).text.includes("等你定") && heard.discussion.at(-1).speaker === "用户", "发言的看得到总结", heard.discussion.slice(-2));
ok(inputs("record")[1].earlier.at(-1).speaker === "总结" && inputs("record")[1].messages[0].speaker === "用户", "记点子的也看得到", inputs("record")[1].earlier);
ok(speeches(s).slice(4).every(({ model, angle }) => angle !== angles[model]), "总结不算发言，同一位每轮换一个角度", speeches(s).map(({ model, angle }) => [model, angle]));
const second = inputs("summary")[1];
ok(second.previous_summary.startsWith("总结第 1 次") && second.discussion.length === 5 && second.discussion[0].speaker === "用户", "第二次只理新说的，附上上一次的总结", second.discussion.map(({ speaker }) => speaker));
ok(summaries(s).length === 2 && s.messages.at(-1).content.startsWith("总结第 2 次"), "两次都留着");

// ---------- 不总结的时候 ----------
s = await app.drive(id, "round", { text: "", seats: ALL.slice(0, 2) });
ok(summaries(s).length === 2 && s.messages.at(-1).angle !== "summary", "关掉就不总结");
s = await app.drive(id, "round", { text: "", seats: ALL.slice(0, 1), summary: HAIKU });
ok(summaries(s).length === 2, "只有一位说话，不自动总结");

// ---------- 自己点“总结一下” ----------
s = await app.drive(id, "summary", LUNA);
ok(summaries(s).length === 3 && s.messages.at(-1).model === LUNA.id && speeches(s).length === 11, "点了就总结，没有人再发言", s.messages.length);
const asked = JSON.parse(readFileSync(join(app.home, "gpt.jsonl"), "utf8").trim().split("\n").at(-1));
ok(JSON.stringify(asked).includes("把一场讨论理清楚") && asked.model === LUNA.id, "交给了选的那一个", asked.model);
const count = s.messages.length;
s = await app.drive(id, "summary", HAIKU);
ok(s.messages.length === count && inputs("summary").length === 2 && !s.failures.length, "没有新的话就不重复总结，不花额度");
ok((await app.post(`${B}/summary`, { id: "没有这个" })).status === 400 && (await app.post(`${B}/round`, { seats: ALL, summary: { id: HAIKU.id, effort: "没有这档" } })).status === 400, "型号不对就不做");
ok((await app.get(B)).messages.length === count, "不对的时候一句话也没多");

// ---------- 写到一半停下 ----------
const half = await open(app);
writeFileSync(join(app.home, "agy-mode"), "slow");
const watching = await app.watch(half.id);
await app.post(`${half.B}/round`, { text: "", seats: ALL.slice(0, 2), summary: { id: "gemini-helium", effort: "low" } });
await watching.until(({ run }) => run?.stage === "summarizing");
ok((await app.post(`${half.B}/summary`, HAIKU)).status === 409, "正在总结时不能再点一次");
while ((await watching.next()).type !== "text");
await app.post(`${half.B}/stop`);
await watching.until(({ run }) => !run);
ok(!summaries(watching.data).length && speeches(watching.data).length === 2 && !watching.data.failures.length, "写到一半的总结不留，发言都在", watching.data.messages);
watching.close();
s = await app.drive(half.id, "summary", HAIKU);
ok(summaries(s).length === 1 && s.messages.every(({ recorded }) => recorded) && s.ideas.length > 0, "再点一次，总结和点子都补上");

// ---------- 总结的那家额度用完 ----------
const broke = await open(limited);
s = await limited.drive(broke.id, "round", { text: "", seats: ALL.slice(0, 2), summary: LUNA });
ok(s.failures.length === 1 && s.failures[0].stage === "summarizing" && s.failures[0].model === LUNA.id, "说清楚是总结没成", s.failures);
ok(!summaries(s).length && speeches(s).length === 2 && s.ideas.length > 0, "发言和点子不受影响");

ok(!/Error|error/.test(app.log()), "后台无报错", app.log());
await Promise.all([app.stop(), limited.stop()]);
end();
