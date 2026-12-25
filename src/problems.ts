// AI 动手时报告的问题：从它说的话里挑出来，显示在讨论里，也讲给在座的 AI 听。
import { addProblem, type Job, listProblems, type Problem } from "./db.ts";
import { redact } from "./redact.ts";

const MARK = "【问题】";
const MAX_TITLE = 60;
const MAX_DETAIL = 500;
/** 一件事每次最多报告这么多条，免得刷屏。 */
const MAX_PER_TURN = 5;

/** 写给动手的 AI 的报告方法。 */
export const reportGuide = `报告问题：
遇到下面三种情况，单独写一行报告。写法是${MARK}加一个 JSON，写在同一行，不要放进列表或代码块：
${MARK}{"kind":"found","title":"…","detail":"…"}
- kind 有三种：stuck 这件事做不下去，或者只做成了一部分；decide 有个选择应该由用户来定；found 发现了和这件事无关的毛病，你没有动它。
- title：一句话说清楚是什么问题，不超过 30 个字。
- detail：不超过 150 字。写用户会看到什么影响；decide 要写清楚有哪几种选法，你暂时按哪一种做的。
- found 一发现就报告，然后接着做你的事；stuck 和 decide 在最后报告。
- 真的会影响用户才报告，最多 3 条；没有就不报告，也不用专门去找。known 里已经有的不要再报告。
- 因为环境限制没能检查的，写在总结里，不算问题。
- 用户和参加讨论的其他 AI 都会看到，所以用大白话，不贴代码，不写密码、密钥和文件里的私人内容。`;

type Report = Pick<Problem, "kind" | "title" | "detail">;

const clip = (value: unknown, max: number) => (typeof value === "string" ? [...redact(value.trim())].slice(0, max).join("") : "");

/** 从开头取出一个 JSON，返回它和它的长度。 */
function leadingJson(text: string): { value: any; length: number } | undefined {
  if (!text.startsWith("{")) return undefined;
  for (let end = text.indexOf("}"); end >= 0; end = text.indexOf("}", end + 1)) {
    try {
      return { value: JSON.parse(text.slice(0, end + 1)), length: end + 1 };
    } catch { /* 这个括号还不是结尾 */ }
  }
  return undefined;
}

/** 把报告的问题挑出来，剩下的是说给用户听的话。没按格式写的，整行当作标题，不丢掉。 */
export function splitProblems(text: string): { rest: string; reports: Report[] } {
  const reports: Report[] = [];
  let rest = "";
  for (;;) {
    const mark = text.match(new RegExp(`^[ \\t>*\\-\`]*${MARK}[ \\t]*\\n?`, "m"));
    if (!mark) break;
    rest += text.slice(0, mark.index);
    text = text.slice(mark.index! + mark[0].length);
    const json = leadingJson(text);
    const line = text.split("\n", 1)[0];
    const { kind, title, detail } = json?.value ?? { title: line };
    text = text.slice(json?.length ?? line.length).replace(/^[ \t*`]*/, "");
    const report: Report = {
      kind: ["stuck", "decide", "found"].includes(kind) ? kind : "found", title: clip(title, MAX_TITLE), detail: clip(detail, MAX_DETAIL),
    };
    if (report.title) reports.push(report);
  }
  // 整段都是报告时，可能剩下空的代码块。
  return { rest: (rest + text).replace(/^```\w*\s*```$/gm, "").replace(/\n{3,}/g, "\n\n").trim(), reports };
}

const squash = (text: string) => text.replace(/[\s，。、,.!！]+/g, "");

/** 收一件事报告的问题。同样的话只记一次；返回一个函数，每次说话都交给它，它把剩下的话还回来。 */
export function collector(job: Job, onNew: () => void): (text: string) => string {
  let count = 0;
  return (text) => {
    const { rest, reports } = splitProblems(text);
    const known = new Set(listProblems(job.board_id).filter(({ status }) => status !== "done").map(({ title }) => squash(title)));
    const fresh = reports.filter(({ title }) => !known.has(squash(title)) && known.add(squash(title))).slice(0, MAX_PER_TURN - count);
    for (const report of fresh) addProblem(job, report);
    count += fresh.length;
    if (fresh.length) onNew();
    return rest;
  };
}

const kinds = { stuck: "做不下去", decide: "需要用户决定", found: "发现了别的毛病" };
const states = { open: "还没处理", doing: "已经派了 AI 在处理", done: "处理好了", dropped: "用户说不用管" };

/** 讲给在座的 AI 听的一句话。 */
export const problemLine = ({ source, kind, title, detail, status }: Problem) =>
  `做“${source}”时报告的问题（${kinds[kind]}）：${title}${detail ? `。${detail}` : ""}（现在：${states[status]}）`;
