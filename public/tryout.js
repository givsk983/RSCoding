// 装依赖和预览时说给用户听的话，“成品”和“打开项目”共用。采用之后，在“进展”最上面打开整个项目。
import { errorText, openForm } from "/dialog.js";
import { button, el } from "/dom.js";
import t from "/strings.zh.js";

const s = t.jobs.tryout;
/** 换个做法就可能好的，可以交给 AI 看看原因。 */
const FIXABLE = ["preview_missing", "preview_blocked", "preview_offline", "preview_unreached", "preview_code", "preview_failed", "preview_silent", "preview_died",
  "deps_mismatch", "deps_conflict", "deps_git", "deps_gone"];

const openReasons = new Set(); // 用户点开过的原话，重画时还开着

/** 下载安装别人写的程序之前，说清楚装什么、从哪来、装在哪。words 是说法不一样的地方。 */
export const installNotes = ({ count, hosts, skipped, lock, fresh, python, online, way }, words = s) => [
  el("p", "", lock ? s.whatFresh(fresh, lock, hosts) : s.what(count, hosts)),
  ...(python ? [el("p", "muted", s.more)] : []),
  ...(lock ? [el("p", "muted", words.lockNote(lock))] : []),
  el("p", "muted", words.safe),
  ...(online && way === "script" ? [el("p", "muted", s.online)] : []),
  ...(skipped.length ? [el("p", "muted", s.skipped(skipped))] : []),
];

/** 正在装、正在启动、开着：一行字，开着时带网址。 */
export function statusLine({ doing, url }, text, ...buttons) {
  const line = el("p", `tryout is-${doing}`);
  line.append(el("span", "", text));
  if (doing === "on") {
    const link = el("a", "", url.replace(/^http:\/\//, ""));
    Object.assign(link, { href: url, target: "_blank", rel: "noreferrer" });
    line.append(link);
  }
  line.append(...buttons);
  return line;
}

/** 没装成、没起来的原因。换个做法就可能好的，多一个按钮 fix，按钮上写 label。id 用来记住原话有没有点开。 */
export function errorNotes(id, { code, detail }, reason, label, fix) {
  const notes = [el("p", "error", reason)];
  if (detail) {
    const box = el("details", "reason");
    box.append(el("summary", "", s.said), el("pre", "", detail));
    box.open = openReasons.has(id);
    box.addEventListener("toggle", () => openReasons[box.open ? "add" : "delete"](id));
    notes.push(box);
  }
  if (FIXABLE.includes(code)) {
    const line = el("p", "tryout");
    line.append(button(label, () => fix(s.fixText(reason, detail)), "link"));
    notes.push(line);
  }
  return notes;
}

/** 这个项目的依赖为什么还不能装。 */
export const unsupported = ({ why, script }) => s.why[why] ?? (script ? s.otherTool(why) : s.otherKind(why));

// ---------- 打开整个项目 ----------

const o = t.jobs.opened;
/** 每个项目最近一次没打开的原因，后台的变化会让页面重画，所以记下来。 */
const refusals = new Map();

/** 打开项目现在的样子；已经开着的，换成最新的。要先装依赖的，先问用户。 */
export async function openProject(context) {
  const { id } = context.data.board;
  refusals.delete(id);
  try {
    const { needs } = await context.act("open");
    if (!needs) return;
    if (needs.way && needs.deps !== "unsupported") return openForm(s.installTitle, installNotes(needs, o), () => context.act("open", { install: true }), o.installAndOpen);
    refusals.set(id, needs.deps === "unsupported" ? unsupported(needs) : o.none);
  } catch (failure) {
    refusals.set(id, o.words(errorText(failure)));
  }
  context.redraw();
}

/** “进展”最上面那一块。没选文件夹、或者选的是渐识渐行自己时没有。 */
export function renderOpened(context) {
  const { board: { id }, opened } = context.data;
  if (!opened) return [];
  const { doing, way, error, moved, stale, online } = opened;
  const refused = refusals.get(id);
  const run = (label, work, className) => button(label, async ({ target }) => {
    target.disabled = true;
    await work();
    target.disabled = false;
  }, className);
  const open = (label, className) => run(label, () => openProject(context), className);
  const head = el("div", "opened-head");
  const text = el("div", "text");
  text.append(el("strong", "", o.title), el("span", "muted", o.note));
  head.append(text, ...(doing ? [] : [open(o.open)]));
  const notes = [];
  if (doing) {
    const stop = run(s.stop, () => context.act("close").catch((failure) => { refusals.set(id, errorText(failure)); context.redraw(); }), "link");
    notes.push(statusLine(opened, o[doing] ?? s[doing], ...(doing === "on" ? [open(o.again, "link")] : []), stop));
    if (stale) notes.push(el("p", "stale", o.stale));
    if (doing === "on") notes.push(el("p", "muted small", moved ? o.moved : way === "script" ? o.scriptNote(online) : o.staticNote));
  } else if (error && !refused) {
    notes.push(...errorNotes(id, error, o.words(errorText(new Error(error.code))), t.crew.discuss, context.discuss));
  }
  if (refused) notes.push(el("p", "error", refused));
  return [head, ...notes];
}
