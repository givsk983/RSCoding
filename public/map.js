// 思维导图：一眼看全，也在这里定。点一条，旁边就是说明，和“要做、以后做、不做”。
import { errorText } from "/dialog.js";
import { box, button, el, iconButton } from "/dom.js";
import { jobButton } from "/jobs.js";
import t from "/strings.zh.js";

const s = t.boards;
const m = s.map;
/** 用户能直接选的三种。再点一下，就回到“等你定”。 */
const CHOICES = ["todo", "later", "dropped"];
/** 上面那排数字。“在做”和“做完了”没有的时候不写。 */
const COUNTED = ["idea", "todo", "doing", "later", "done", "dropped"];

export const kidsOf = (ideas, id) => ideas.filter((idea) => idea.parent_id === id);
/** 最上层、下面还有点子的，只是个方向；除非用户给它定了状态，才算一件事。 */
export const isTask = (idea, ideas) => Boolean(idea.parent_id) || idea.status !== "idea" || !kidsOf(ideas, idea.id).length;
/** 状态写成字。“以后做”带上原因。 */
const statusText = ({ status, wait }) => (wait ? `${s.statuses[status]}，${s.waits[wait]}` : s.statuses[status]);

let place;    // 导图放在哪。换了一场就是新的一块，下面几样从头来
let parts;    // 上面那排、图、右边那一栏。留着不换，拖到哪里、滚到哪里就不会变
let given;    // 最近一次要画的内容，和点了以后做什么
let chosen;   // 正在看哪一条
let only;     // 只看哪一类
let trouble;  // 上一次没定成的原因

/**
 * given：{ data, known, context, act, edit, add, discuss, source }。
 * known 是上次画过的点子，刚长出来的会亮一下；act(id, body) 改一条点子，source(idea) 说它来自谁、点了去看原话。
 */
export function renderMap(node, next) {
  if (node !== place) {
    place = node;
    parts = { head: el("div", "map-head"), canvas: el("div", "map-canvas"), side: el("div", "map-side") };
    parts.side.setAttribute("role", "group");
    chosen = null;
    only = trouble = "";
    place.replaceChildren(parts.head, parts.canvas, parts.side);
  }
  given = next;
  draw();
}

/** 图上从上到下的顺序。 */
const inOrder = (ideas, parent = null) => kidsOf(ideas, parent).flatMap((idea) => [idea, ...inOrder(ideas, idea.id)]);
const tasks = () => inOrder(given.data.ideas).filter((idea) => isTask(idea, given.data.ideas));

/** 这一条往下，下一条等用户定的；到底了从头找。 */
function nextWaiting() {
  const all = tasks();
  const at = all.findIndex(({ id }) => id === chosen);
  return [...all.slice(at + 1), ...all.slice(0, Math.max(at, 0))].find(({ status }) => status === "idea");
}

function choose(id) {
  chosen = id;
  trouble = "";
  const idea = given.data.ideas.find((one) => one.id === id);
  if (idea && !idea.seen) {
    idea.seen = 1; // 先在页面上去掉绿点，再告诉后台
    change(id, {});
  }
  draw();
  if (id) card(id)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

const card = (id) => parts.canvas.querySelector(`[data-key="idea-${id}"]`);

async function change(id, body) {
  const here = place;
  try {
    trouble = "";
    await given.act(id, body);
  } catch (error) {
    if (here !== place) return;
    trouble = errorText(error);
    draw();
  }
}

/** key 是给重画用的：换了新的按钮，光标还在原来那一个上。 */
function keyed(key, node, pressed) {
  node.dataset.key = key;
  if (pressed !== undefined) node.setAttribute("aria-pressed", String(pressed));
  return node;
}

function draw() {
  const held = place.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
  if (!given.data.ideas.some(({ id }) => id === chosen)) chosen = null;
  drawHead();
  drawTree();
  drawSide();
  if (!held) return;
  const same = [...place.querySelectorAll("[data-key]")].find((node) => node.dataset.key === held && !node.disabled);
  (same ?? card(chosen))?.focus({ preventScroll: true });
}

// ---------- 上面：各有几条 ----------

function drawHead() {
  const all = tasks();
  const count = (status) => all.filter((idea) => idea.status === status).length;
  if (only && !count(only)) only = "";
  const chips = COUNTED.filter((status) => count(status) || !["doing", "done"].includes(status)).map((status) => {
    const node = keyed(`only-${status}`, button(`${s.statuses[status]} ${count(status)}`, () => { only = only === status ? "" : status; draw(); }, "chip"), only === status);
    node.disabled = !count(status);
    return node;
  });
  const row = box("chips", ...chips);
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", m.only);
  if (count("idea") && !chosen) row.append(keyed("start", button(m.start, () => choose(nextWaiting().id), "link")));
  // 要做的都做完了，“以后做”才拿出来提醒，免得放进去就忘了。正看着某一条时不打扰。
  const remind = !chosen && count("later") && count("done") && !count("todo") && !count("doing")
    ? [box("map-remind muted small", el("span", "", m.remind(count("later"))), keyed("remind", button(m.look, () => { only = "later"; draw(); }, "link")))] : [];
  parts.head.hidden = !all.length;
  parts.head.replaceChildren(row, ...remind);
}

// ---------- 图 ----------

function drawTree() {
  const { data, add } = given;
  /** “不做”的收起来。下面还有别的点子的留着，不然那些也跟着看不见了。 */
  const hidden = (idea) => idea.status === "dropped" && only !== "dropped" && kidsOf(data.ideas, idea.id).every(hidden);
  const branches = (parent) => {
    const all = kidsOf(data.ideas, parent);
    const shown = all.filter((idea) => !hidden(idea));
    if (shown.length) return [box("children", ...shown.map(branch))];
    return all.length ? [el("span", "all-dropped", m.allDropped)] : [];
  };
  const branch = (idea) => box("branch", ideaCard(idea), ...branches(idea.id));
  const empty = data.ideas.length ? [] : [el("p", "muted blank", s.emptyMap)];
  parts.canvas.replaceChildren(...empty, box("tree", el("div", "root", data.board.topic), ...branches(null)), keyed("add", button(s.addDirection, () => add(null), "link")));
}

function ideaCard(idea) {
  const node = keyed(`idea-${idea.id}`, button(idea.text, () => choose(idea.id), `idea is-${idea.status}`), idea.id === chosen);
  if (idea.status !== "idea") node.append(el("span", "badge", statusText(idea)));
  const task = isTask(idea, given.data.ideas); // 只是个方向的，没什么要定，也就不用提醒去看
  if (only && task && idea.status !== only) node.classList.add("aside");
  if (given.known && !given.known.has(idea.id)) node.classList.add("fresh");
  if (task && !idea.seen) {
    node.append(el("span", "unseen"));
    node.setAttribute("aria-label", m.unseen(node.textContent));
  }
  return node;
}

// ---------- 正在看的那一条 ----------

function drawSide() {
  const { data, context, edit, add, discuss, source } = given;
  const idea = data.ideas.find(({ id }) => id === chosen);
  place.classList.toggle("has-side", Boolean(idea));
  parts.side.hidden = !idea;
  if (!idea) return parts.side.replaceChildren();
  parts.side.setAttribute("aria-label", idea.text);

  const close = keyed("close", iconButton("close", m.close, () => {
    const from = chosen;
    choose(null);
    card(from)?.focus({ preventScroll: true });
  }));
  const from = source(idea);
  const top = [
    box("map-title", el("h3", "", idea.text), close),
    ...(from ? [box(`map-from from-${from.provider}`, el("span", "mark"), keyed("source", button(from.text, from.go, "link")))] : []),
    ...(idea.note ? [el("p", "map-note", idea.note)] : []),
  ];

  const below = inOrder(data.ideas, idea.id);
  const work = isTask(idea, data.ideas) && jobButton(idea, context, true);
  if (work) work.className = idea.status === "todo" ? "primary" : "";
  const tools = box("row tools",
    ...(work ? [keyed("work", work)] : []),
    ...(isTask(idea, data.ideas) ? [] : [keyed("below", button(s.addBelow, () => add(idea.id), "link"))]),
    keyed("discuss", button(s.discuss, () => discuss(idea), "link")), keyed("edit", button(s.edit, () => edit(idea), "link")));

  const next = nextWaiting();
  const left = tasks().some(({ status }) => status === "idea");
  const foot = box("map-foot muted small", next ? keyed("next", button(m.next, () => choose(nextWaiting().id))) : el("span", "", left ? m.last : m.allDone));
  parts.side.replaceChildren(...top, ...decide(idea, below), el("p", "error", trouble), tools, foot);
}

/** 定下来的几个按钮。只是个方向的没有；已经交给 AI 或做完的，和待办里一样。 */
function decide(idea, below) {
  const { ideas } = given.data;
  if (!isTask(idea, ideas)) {
    const waiting = below.filter((one) => one.status === "idea" && isTask(one, ideas)).length;
    return [el("p", "muted small", m.direction(below.length, waiting))];
  }
  if (idea.status === "doing" || idea.status === "done") {
    return [box("row", el("span", "muted", s.statuses[idea.status]), ...s.moves[idea.status].map(([status, label]) => keyed(`move-${status}`, button(label, () => change(idea.id, { status })))))];
  }
  const choices = box("choices", ...CHOICES.map((status) => keyed(`pick-${status}`,
    button(s.statuses[status], () => change(idea.id, { status: idea.status === status ? "idea" : status })), idea.status === status)));
  choices.setAttribute("role", "group");
  choices.setAttribute("aria-label", m.decide);
  if (idea.status !== "later") return [choices];
  const why = box("chips", el("span", "muted small", m.why), ...Object.entries(s.waits).map(([wait, label]) => keyed(`wait-${wait}`,
    button(label, () => change(idea.id, { status: "later", wait: idea.wait === wait ? "" : wait }), "chip"), idea.wait === wait)));
  return [choices, why];
}
