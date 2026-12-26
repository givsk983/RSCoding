// 左栏最下面的额度：三家各一个圆环，和“设置”排在一行，点开看每一份各剩多少。
import { box, el } from "/dom.js";
import { menuRow, openMenuFrom } from "/pick.js";
import t from "/strings.zh.js";
import { clock, currentUsage, levelOf, refreshUsage, setUsage, showsUsage, usageOf } from "/usage.js";

const s = t.usage;

// ---------- 圆环 ----------

const R = 11.2;
const GAP = 13; // 上下两半之间，左右各空出这么多度

/** 圆上的一点，从最左边算起，正的往上。 */
function point(degrees) {
  const angle = (degrees * Math.PI) / 180;
  return `${(13 - R * Math.cos(angle)).toFixed(2)} ${(13 - R * Math.sin(angle)).toFixed(2)}`;
}

/** 半圈的前 part 这么多，都从左边开始画。 */
function half(part, up) {
  const end = GAP + (180 - 2 * GAP) * part;
  return `M${point(up ? GAP : -GAP)}A${R} ${R} 0 0 ${up ? 1 : 0} ${point(up ? end : -end)}`;
}

/** 整圈的前 part 这么多，从最上面开始顺着画。画满时差一点点，不然起点和终点重合，画不出来。 */
const whole = (part) => `M${point(90)}A${R} ${R} 0 ${part > 0.5 ? 1 : 0} 1 ${point(90 + 359.9 * part)}`;

/** 上半是时间短的那份，下半是时间长的；只有一份就是一整圈。查不到的只有底色。 */
function ring(spans) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 26 26");
  svg.setAttribute("aria-hidden", "true");
  const draw = (className, line) => {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("class", className);
    path.setAttribute("d", line);
    svg.append(path);
  };
  const own = spans.filter(({ only }) => !only).sort((a, b) => a.minutes - b.minutes);
  const parts = own.length > 1 ? [[own[0], (part) => half(part, true)], [own.at(-1), (part) => half(part, false)]] : [[own[0], whole]];
  for (const [span, shape] of parts) {
    draw("track", shape(1));
    if (span?.left) draw(levelOf(span.left) === "low" ? "left is-low" : "left", shape(span.left / 100));
  }
  return svg;
}

// ---------- 点开的详细 ----------

const describe = ({ minutes, left, resetsAt, only }) => ({
  name: s.span(minutes) + (only ? ` · ${only}` : ""), left: left ? s.left(left) : s.out, back: resetsAt && left < 100 ? s.back(clock(resetsAt)) : "",
});

function details() {
  const groups = currentUsage().makers.map(({ provider, spans, checkedAt, trouble, refusedAt }) => box("menu-group",
    box(`maker from-${provider}`, el("i", "mark"), el("p", "", s.plans[provider])),
    ...spans.toSorted((a, b) => a.minutes - b.minutes).map((span) => {
      const { name, left, back } = describe(span);
      const row = box("usage-span", el("span", "", name), el("b", "", left), el("small", "", back));
      row.dataset.level = levelOf(span.left);
      return row;
    }),
    ...(refusedAt ? [el("p", "", s.refused(clock(refusedAt)) + (provider === "chatgpt" && spans.length ? s.capped : ""))] : []),
    ...(spans.length ? [] : [el("p", "", checkedAt ? s.trouble[trouble] ?? s.trouble.failed : s.checking)]),
  ));
  const last = Math.min(...currentUsage().makers.map(({ checkedAt }) => checkedAt ?? Infinity));
  return [...groups, el("p", "menu-foot", s.legend), el("p", "menu-foot", currentUsage().checking || !Number.isFinite(last) ? s.checking : s.foot(clock(last)))];
}

// ---------- 左栏最下面 ----------

/** 快用完的在圆环旁边写百分比，最多写两个，再多就挤到“设置”了。用完的只变灰，不写字。 */
const MAX_WORDS = 2;

export function usageCorner(node) {
  showsUsage(node, () => {
    const { makers } = currentUsage();
    node.hidden = !makers.length;
    const lines = makers.map(({ provider, spans }) => ({ provider, spans, ...usageOf(provider) }));
    const worded = lines.filter(({ level }) => level === "low").sort((a, b) => a.left - b.left).slice(0, MAX_WORDS);
    node.replaceChildren(...lines.map((line) => {
      const { provider, spans, level, text, left } = line;
      const one = el("span", `usage-ring from-${provider}`);
      one.dataset.level = level;
      one.title = [s.plans[provider], ...(level === "out" || !spans.length ? [text] : []), ...spans.map((span) => Object.values(describe(span)).filter(Boolean).join(" "))].join("\n");
      one.append(ring(spans), el("i", "mark"), ...(worded.includes(line) ? [el("small", "", `${left}%`)] : []));
      return one;
    }));
    node.setAttribute("aria-label", `${s.title}：${lines.map(({ provider, text, back }) => `${s.plans[provider]} ${[text, back].filter(Boolean).join("，")}`).join("；")}`);
  });
  openMenuFrom(node, s.title, () => {
    refreshUsage();
    const list = box("usage-details");
    return [
      showsUsage(list, () => list.replaceChildren(...details())),
      box("menu-group",
        menuRow(s.again, () => { setUsage({ ...currentUsage(), checking: true }); refreshUsage(true); }),
        ...(currentUsage().makers.some(({ provider }) => provider === "chatgpt") ? [menuRow(s.manage, () => open("https://chatgpt.com/settings/usage", "_blank", "noopener"))] : [])),
    ];
  });
}
