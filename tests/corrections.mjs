// 讨论时更正已有的待办：谁的话能改什么、改了能看到、能改回去。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { checker, start } from "./lib.mjs";

const { ok, end } = checker("更正待办");
const M = "claude-sonnet-5-6";
const app = await start("corrections", 4481);
const { id } = await app.json("/api/boards", { topic: "记账本" });
const B = `/api/boards/${id}`;
let s = await app.get(B);
const idea = (text) => s.ideas.find((one) => one.text === text);
const parentOf = (text) => s.ideas.find((one) => one.id === idea(text)?.parent_id)?.text;
const last = (n = 1) => s.edits.slice(-n);

const add = async (text, { under, status, note = "" } = {}) => {
  s = await app.json(`${B}/ideas`, { text, note, parent: under ? idea(under).id : null });
  if (status) s = await app.json(`${B}/ideas/${idea(text).id}`, { status });
};
/** 聊一轮，记点子的小模型照 output 返回。没有 text 时，用户没说话。 */
const round = async (output, text = "") => {
  await app.json(`${B}/edit`, { topic: "记账本", background: `整理:${output}` });
  s = await app.drive(id, "round", { text, seats: [M] });
};
const undo = async (edit) => {
  const response = await app.post(`${B}/edits/${edit.id}/undo`);
  const body = await response.json();
  s = await app.get(B);
  return response.ok ? null : body.error;
};

await add("记录方式");
await add("分享");
await add("拍照记账", { under: "记录方式", note: "拍小票" });
await add("语音记账", { under: "记录方式" });
await add("每月总结", { under: "记录方式", status: "todo", note: "月底看一眼" });

// AI 说的话：能改还是想法的，改不动用户定过的
await round(`{new_ideas:[],edits:[{id:k("拍照记账"),text:"拍小票自动记账",note:"拍一张，金额自动填好",n:ai},{id:k("每月总结"),text:"每周总结",n:ai}]}`);
ok(idea("拍小票自动记账")?.note === "拍一张，金额自动填好" && !idea("拍照记账"), "AI 能更正还只是想法的", s.ideas);
ok(idea("每月总结") && !idea("每周总结"), "AI 改不动用户定下的");
ok(s.edits.length === 1 && last()[0].before.text === "拍照记账" && last()[0].can_undo, "改了什么都记着", s.edits);
ok(last()[0].message_id === s.messages.find(({ model }) => model)?.id, "记着是照哪句话改的");

// 用户自己说的：定过的也能改；没改的字段不变；状态不变
await round(`{new_ideas:[],edits:[{id:k("每月总结"),text:"每周总结",n:me}]}`, "总结改成每周一次");
ok(idea("每周总结")?.status === "todo" && idea("每周总结").note === "月底看一眼" && parentOf("每周总结") === "记录方式", "用户能更正定下的，别的不变", s.ideas);
const records = readFileSync(join(app.home, "records.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
ok(records[1].earlier?.length === 1 && records[1].earlier[0].speaker !== "用户" && records[1].messages.length === 2, "记录时附上前面说过的话", records[1]);

// 同一轮里，用户刚拍板的，AI 的更正不算数
await round(`{new_ideas:[],decisions:[{id:k("语音记账"),status:"todo",n:me}],edits:[{id:k("语音记账"),text:"对讲机记账",n:ai}]}`, "语音记账先做");
ok(idea("语音记账")?.status === "todo" && !idea("对讲机记账"), "刚拍板的不会被 AI 改掉");

// 换位置；不能挪到自己下面，也不能挪到不存在的地方
await round(`{new_ideas:[],edits:[{id:k("拍小票自动记账"),parent:k("分享"),n:ai},{id:k("分享"),parent:k("拍小票自动记账"),n:ai},{id:k("分享"),parent:"没有",n:ai},{id:k("分享"),parent:k("分享"),n:ai}]}`);
ok(parentOf("拍小票自动记账") === "分享" && idea("分享").parent_id === null, "能换位置，不会绕成圈", s.ideas);
ok(await undo(last()[0]) === null && parentOf("拍小票自动记账") === "记录方式", "换位置能改回去");

// 合并：下级跟过去，用户的决定不丢，能改回去
await add("说一句就记", { under: "记录方式" });
await add("识别方言", { under: "语音记账" });
const before = JSON.stringify([...s.ideas].sort((a, b) => a.id.localeCompare(b.id)));
await round(`{new_ideas:[],edits:[{id:k("说一句就记"),note:"开口说一句，自动记好",n:me},{id:k("语音记账"),into:k("说一句就记"),n:me},{id:k("语音记账"),note:"合并以后再说的，算在留下的那条上",n:me}]}`, "这两个是一回事，合成一条");
ok(!idea("语音记账") && parentOf("识别方言") === "说一句就记", "并成一条，下级跟过去", s.ideas);
ok(idea("说一句就记").status === "todo", "原来定了要做，并过去还是要做");
ok(idea("说一句就记").note === "合并以后再说的，算在留下的那条上", "合并后再提到旧的，改的是留下的那条");
ok(last(3)[1].after.merged_into === idea("说一句就记").id, "合并也记着");
const [first, merge, second] = last(3);
ok(await undo(first) === "edit_changed", "后来又改过的，不会冲掉后来的");
ok(await undo(second) === null && await undo(merge) === null && await undo(first) === null, "从后往前能一步步改回去");
ok(JSON.stringify([...s.ideas].sort((a, b) => a.id.localeCompare(b.id))) === before, "全改回去，和原来一模一样", s.ideas);
ok(await undo(merge) === "edit_changed" && s.edits.find((edit) => edit.id === merge.id).undone, "不能改回两次");

// 不能把上级并进自己的下级；AI 不能把用户定下的并走
await round(`{new_ideas:[],edits:[{id:k("语音记账"),into:k("识别方言"),n:me},{id:k("语音记账"),into:k("分享"),n:ai},{id:k("语音记账"),into:"没有",text:"乱改",n:me}]}`, "随便说说");
ok(idea("语音记账") && idea("识别方言") && !idea("乱改"), "不合规矩的合并都不做", s.ideas);

// 并进这一轮新添的点子
await add("甲", {});
await add("乙", {});
await round(`{new_ideas:[{id:"a1",parent:null,text:"甲乙合一",note:"",n:ai}],edits:[{id:k("甲"),into:"a1",n:ai},{id:k("乙"),into:"a1",n:ai}]}`);
ok(idea("甲乙合一") && !idea("甲") && !idea("乙"), "两条能并成新的一条");
const gone = idea("甲乙合一").id;
s = await app.json(`${B}/ideas/${gone}/delete`);
ok(!s.edits.some(({ before: { text } }) => text === "甲" || text === "乙"), "删掉留下的那条，并进来的也一起删");

// 定了以后做的，并过去还是以后做，原因也在；改回去又是等用户定
await add("丙");
await add("丁");
s = await app.json(`${B}/ideas/${idea("丙").id}`, { status: "later", wait: "quota" });
await round(`{new_ideas:[],edits:[{id:k("丙"),text:"乱改",n:ai},{id:k("丙"),into:k("丁"),n:me}]}`, "丙和丁是一回事");
ok(!idea("丙") && !idea("乱改") && idea("丁").status === "later" && idea("丁").wait === "quota", "定了以后做，并过去还是以后做，AI 也改不动", idea("丁"));
ok(await undo(last()[0]) === null && idea("丁").status === "idea" && idea("丁").wait === "" && idea("丙").wait === "quota", "改回去，两条都和原来一样", s.ideas);

// 已经交给后面 AI 的，不改
const project = join(app.home, "p");
mkdirSync(project);
writeFileSync(join(project, "index.html"), "旧标题");
writeFileSync(join(app.home, "pick"), project);
await app.json(`${B}/folder`);
await app.post(`${B}/jobs`, { idea: idea("每周总结").id, model: M, text: "" });
const watching = await app.watch(id);
await watching.until(({ jobs }) => jobs[0]?.status === "ready");
watching.close();
await round(`{new_ideas:[{id:"a1",parent:k("每周总结"),text:"总结发到手机",note:"",n:me}],edits:[{id:k("每周总结"),text:"每天总结",n:me},{id:k("语音记账"),into:k("每周总结"),n:me}]}`, "总结改成每天");
ok(idea("每周总结") && idea("语音记账") && parentOf("总结发到手机") === "每周总结", "交出去的不改，新要求记在它下面", s.ideas);
const sent = readFileSync(join(app.home, "records.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)).at(-1);
ok(sent.ideas.filter(({ locked }) => locked).map(({ text }) => text).join() === "每周总结", "小模型知道哪条不能改", sent.ideas);

// 乱七八糟的返回不会弄坏
await round(`{new_ideas:[],edits:[null,1,{},{id:5,n:me},{id:k("分享")},{id:k("分享"),text:"   ",n:me},{id:k("分享"),text:"分享",n:me},{id:k("分享"),text:"坏",n:99}]}`, "没什么");
ok(idea("分享") && !s.failures.length && s.messages.every(({ recorded }) => recorded), "不合规矩的更正都跳过", s.failures);
await round(`{new_ideas:[],edits:Array.from({length:15},(_,i)=>({id:k("分享"),note:"第"+i+"次",n:me}))}`, "改很多次");
ok(idea("分享").note === "第9次", "一次最多 10 处", idea("分享"));

// 别的项目的更正动不了；删掉项目后都不留
const other = await app.json("/api/boards", { topic: "另一个" });
ok(!(await app.post(`/api/boards/${other.id}/edits/${s.edits.at(-1).id}/undo`)).ok, "不能改别的项目的");
await app.post(`${B}/delete`);
ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
const db = new DatabaseSync(join(app.dir, "jianshi.db"));
ok(db.prepare("SELECT (SELECT COUNT(*) FROM idea_edits) + (SELECT COUNT(*) FROM ideas) AS n").get().n === 0, "删掉项目，更正也不留");
ok(!db.prepare("PRAGMA foreign_key_check").all().length, "数据库完整");
db.close();
end();
