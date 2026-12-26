// 三家的额度还剩多少：向后台要、按时更新，再告诉写着额度的地方：左栏最下面的圆环（corner.js）和选 AI 的地方。
import { el, postJson } from "/dom.js";
import t from "/strings.zh.js";

const s = t.usage;
const LOW = 20; // 剩这么多以下，就提醒快用完了
/** 后台给的，见 src/usage.ts 的 usageState。 */
let usage = { makers: [], checking: false, again: null };
let asking; // 正在问后台
let hurry = false; // 用户点了“再查一次”，还没去问
let timer;

const pad = (n) => String(n).padStart(2, "0");
/** 几点几分；不是今天的，前面写上哪一天。 */
export function clock(at) {
  const date = new Date(at);
  const time = `${date.getHours()}:${pad(date.getMinutes())}`;
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  if (!days) return time;
  const day = days === 1 ? s.tomorrow : days > 1 && days < 7 ? s.weekday(date.getDay()) : s.date(date.getMonth() + 1, date.getDate());
  return `${day} ${time}`;
}

export const currentUsage = () => usage;
export const levelOf = (left) => (!left ? "out" : left <= LOW ? "low" : "ok");

/** 这一家现在怎么样：level 是 ok、low、out 或 unknown，left 是还剩百分之几，text 是一句话，back 是什么时候恢复。没接上的返回 undefined。 */
export function usageOf(provider) {
  const own = usage.makers.find((one) => one.provider === provider);
  if (!own) return undefined;
  if (own.refusedAt) return { level: "out", text: s.out, back: "" };
  // 剩得最少的那一份说了算；一样少的，看恢复得晚的。
  const [span] = own.spans.filter(({ only }) => !only).sort((a, b) => a.left - b.left || b.resetsAt - a.resetsAt);
  if (!span) return { level: "unknown", text: own.checkedAt ? s.unknown : s.checking, back: "" };
  const { left, resetsAt } = span;
  return { level: levelOf(left), left, text: left ? s.left(left) : s.out, back: resetsAt && left < 100 ? s.back(clock(resetsAt)) : "" };
}

/** 这个型号现在有没有额度。有的额度只管一个型号，例如 Opus。 */
export const isOut = ({ provider, name }) => usageOf(provider)?.level === "out"
  || Boolean(usage.makers.find((one) => one.provider === provider)?.spans.some(({ only, left }) => only && !left && name.includes(only)));

/** 接在名字后面的提醒。快用完了、没额度了才有，平时不占地方。 */
export function warningOf(model) {
  const { level, text } = isOut(model) ? { level: "out", text: s.out } : usageOf(model.provider) ?? {};
  if (level !== "low" && level !== "out") return [];
  const node = el("span", "warning", ` · ${text}`);
  node.dataset.level = level;
  return [node];
}

/** 哪一家，加上还剩多少。 */
export function makerLabel(provider) {
  const { text } = usageOf(provider) ?? {};
  return text ? `${s.plans[provider]} · ${text}` : s.plans[provider];
}

/** node 上写着额度，查到新的就用 paint 重画。 */
export function showsUsage(node, paint) {
  node.dataset.usage = "";
  node.paintUsage = paint;
  paint();
  return node;
}

export function setUsage(next) {
  usage = next;
  for (const node of document.querySelectorAll("[data-usage]")) node.paintUsage();
  clearTimeout(timer);
  // 用过之后、到了恢复的时间，自己再查一次。
  if (next.again !== null) timer = setTimeout(() => refreshUsage(), Math.min(Math.max(next.again - Date.now(), 1000), 2 ** 31 - 1));
}

/** 该查就查，刚查过的后台会直接回答。now 是不管多久都现在查。 */
export function refreshUsage(now = false) {
  hurry ||= now;
  asking ??= (async () => {
    try {
      for (let more = true; more;) {
        const asked = postJson("/api/usage", { now: hurry });
        hurry = false;
        const next = await asked;
        more = next.checking || hurry; // 等的时候用户又点了一次的，接着问
        setUsage({ ...next, checking: more });
      }
    } catch {
      // 后台断了，别的地方会说；下次再查
    } finally {
      asking = undefined;
    }
  })();
  return asking;
}
