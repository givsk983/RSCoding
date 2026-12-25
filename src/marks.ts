// AI 说的话里，有的行是写给渐识渐行看的：一个记号加一个 JSON，例如【问题】{…}。从这里挑出来。
import { redact } from "./redact.ts";

export interface Marked {
  /** 记号后面的 JSON；没按格式写时是 undefined。 */
  value?: any;
  /** 记号后面那一行的原话。 */
  line: string;
}

export const clip = (value: unknown, max: number) => (typeof value === "string" ? [...redact(value.trim())].slice(0, max).join("") : "");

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

/** 把带记号的挑出来，剩下的是说给用户听的话。 */
export function splitMarks(text: string, mark: string): { rest: string; found: Marked[] } {
  const found: Marked[] = [];
  let rest = "";
  for (;;) {
    const at = text.match(new RegExp(`^[ \\t>*\\-\`]*${mark}[ \\t]*\\n?`, "m"));
    if (!at) break;
    rest += text.slice(0, at.index);
    text = text.slice(at.index! + at[0].length);
    const json = leadingJson(text);
    const line = text.split("\n", 1)[0];
    text = text.slice(json?.length ?? line.length).replace(/^[ \t*`]*/, "");
    found.push({ value: json?.value, line });
  }
  // 整段都是带记号的话时，可能剩下空的代码块。
  return { rest: (rest + text).replace(/^```\w*\s*```$/gm, "").replace(/\n{3,}/g, "\n\n").trim(), found };
}
