// AI 动手时停下来问用户：从它最后说的话里挑出问题，用户回答后，它在原来的对话里接着做。
import type { Question } from "./db.ts";
import { clip, splitMarks } from "./marks.ts";

const MARK = "【要问你】";
const MAX_TEXT = 200;
const MAX_OPTION = 60;
const MAX_OPTIONS = 4;
const MAX_NOTE = 1000;

/** 写给动手的 AI 的提问方法。 */
export const askGuide = `问用户：
有的事只有用户能定，而且猜错了就要大改或者白做，例如要做成哪一种东西、数据从哪里来、要不要去掉原来就有的功能。这时先别往下做，停下来问。写法是最后一条回复的末尾单独写一行${MARK}加一个 JSON，不要放进列表或代码块：
${MARK}{"question":"…","options":["…","…"]}
- question：只问一件事，不超过 60 个字，用大白话，让没写过代码的人也答得上来。
- options：2 到 4 种选法，每种不超过 20 个字，你推荐的放第一个。不好列就写空的 []，用户会自己写。
- 问题前面用一两句话说清楚为什么要问、几种选法各有什么好坏，不要写别的。
- 小事不要问：颜色、文字、摆在哪里、用什么技术，都选最合理的做，在总结里说明。要求里已经说清楚的也不要再问。
- 用户没在电脑前时，你会一直停着，所以能不问就不问；同时有几件要问的，挑最要紧的一件，其余自己定。
- 用户回答后你会接着做，之前看过的、改过的都还在。`;

/** 挑出要问用户的那个问题，剩下的是问题前面的说明。没按格式写的，整行当作问题。 */
export function takeQuestion(text: string): { rest: string; question?: Question } {
  const { rest, found } = splitMarks(text, MARK);
  const last = found.at(-1);
  if (!last) return { rest };
  const asked = clip(last.value ? last.value.question : last.line, MAX_TEXT);
  if (!asked) return { rest };
  const options = Array.isArray(last.value?.options) ? last.value.options.map((one: unknown) => clip(one, MAX_OPTION)).filter(Boolean) : [];
  return { rest, question: { text: asked, options: [...new Set<string>(options)].slice(0, MAX_OPTIONS), note: clip(rest, MAX_NOTE) } };
}
