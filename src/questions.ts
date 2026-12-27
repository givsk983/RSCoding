// AI 动手时停下来：有事要问用户，或者要先装依赖。从它最后说的话里挑出来，之后它在原来的对话里接着做。
import type { Question } from "./db.ts";
import { clip, splitMarks } from "./marks.ts";

const MARK = "【要问你】";
const INSTALL = "【要装依赖】";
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

/** 写给动手的 AI 的要装依赖的方法。 */
export const installGuide = `要装依赖：
你自己装不了，由应用来装。installed 不是 true，又真的用得上时（要跑的检查、构建、打开网页要用依赖，或者你往 package.json、requirements.txt 里加了依赖），停下来让它装。写法是最后一条回复的末尾单独写一行${INSTALL}，后面跟一句话，用大白话说清楚为什么要装：
${INSTALL}要先装好，才能跑项目自带的检查。
- 要加依赖的，先把 package.json 或者 requirements.txt 写好再停；不用依赖也能做的，先做完，尽量只停一次。
- 用不上依赖的事（例如只改文字），不要停。
- 应用会替你装，用户没有提前答应的，会先问他。装好后你接着做，那时 installed 是 true。
- trouble：如果有，是没装成的原因。你写错的就改好，再停下来装一次；不是你能改的，就换个办法检查，在总结里如实说明。
- declined：如果是 true，用户这次不想装。不要再要，用别的办法检查，在总结里说明哪些没检查。动了网页、还没看过的，再打开试一次，有的不装依赖也打得开。`;

/** 它是不是要先装依赖。why 是它说的理由，没说就是空的。 */
export function takeInstall(text: string): { rest: string; why?: string } {
  const { rest, found } = splitMarks(text, INSTALL);
  if (!found.length) return { rest };
  return { rest, why: clip([rest, found.at(-1)!.line].filter(Boolean).join("\n\n"), MAX_NOTE) };
}
