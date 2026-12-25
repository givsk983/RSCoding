// 任务卡片上的“预览”和“装依赖”：采用之前先看看效果。
import { errorText, openForm } from "/dialog.js";
import { button, el } from "/dom.js";
import t from "/strings.zh.js";

const s = t.jobs.tryout;
/** 换个做法就可能好的，可以交给 AI 看看原因。 */
const FIXABLE = ["preview_missing", "preview_blocked", "preview_offline", "preview_code", "preview_failed", "preview_silent", "preview_died",
  "deps_mismatch", "deps_conflict", "deps_git", "deps_gone"];

const openReasons = new Set(); // 用户点开过的原话，重画时还开着

/** 下载安装别人写的程序之前，说清楚装什么、从哪来、装在哪，用户点了头才装。 */
function askInstall({ count, hosts, skipped, lock, fresh }, path, label, context) {
  openForm(s.installTitle, [
    el("p", "", lock ? s.whatFresh(fresh, lock) : s.what(count, hosts)),
    ...(lock ? [el("p", "muted", s.lockNote(lock))] : []),
    el("p", "muted", s.safe),
    ...(skipped.length ? [el("p", "muted", s.skipped(skipped))] : []),
  ], () => context.act(path, { install: true }), label);
}

/** 返回卡片上要显示的说明和按钮。act 做一个按钮；fix 打开“再改改”，里面先替用户写好原因。 */
export function renderTryout(job, context, { act, fix }) {
  const notes = [];
  const buttons = [];
  const state = job.tryout;
  if (!state) return { notes, buttons };
  const { deps, why, way, script, doing, url, error, skipped } = state;

  if (doing) {
    const line = el("p", `tryout is-${doing}`);
    line.append(el("span", "", s[doing]));
    if (doing === "on") {
      const link = el("a", "", url.replace(/^http:\/\//, ""));
      Object.assign(link, { href: url, target: "_blank", rel: "noreferrer" });
      line.append(link);
    }
    line.append(act("close", s.stop, "link"));
    notes.push(line);
    if (doing === "on") notes.push(el("p", "muted small", way === "script" ? s.scriptNote : s.staticNote));
    return { notes, buttons };
  }

  if (error) {
    const reason = errorText(new Error(error.code));
    notes.push(el("p", "error", reason));
    if (error.detail) {
      const box = el("details", "reason");
      box.append(el("summary", "", s.said), el("pre", "", error.detail));
      box.open = openReasons.has(job.id);
      box.addEventListener("toggle", () => openReasons[box.open ? "add" : "delete"](job.id));
      notes.push(box);
    }
    if (FIXABLE.includes(error.code)) {
      const line = el("p", "tryout");
      line.append(button(s.fix, () => fix(s.fixText(reason, error.detail)), "link"));
      notes.push(line);
    }
  }

  const missing = deps === "todo" || deps === "changed";
  if (deps === "unsupported" && way !== "static" && job.status === "ready") {
    notes.push(el("p", "muted", s.why[why] ?? (script ? s.otherTool(why) : s.otherKind(why))));
  } else if (deps === "changed") notes.push(el("p", "muted", s.changed));
  else if (deps === "done" && !error) {
    const locked = job.changes.some(({ path }) => path === "package-lock.json");
    notes.push(el("p", "muted small", s.done + (locked ? s.doneLock : "") + (skipped.length ? s.skipped(skipped) : "")));
  }

  const path = (action) => `jobs/${job.id}/${action}`;
  if (way === "static" || (way === "script" && !missing && deps !== "unsupported")) buttons.push(act("preview", s.preview));
  else if (way === "script" && missing) buttons.push(button(s.preview, () => askInstall(state, path("preview"), s.installAndPreview, context)));
  if (missing && way !== "script") buttons.push(button(s.install, () => askInstall(state, path("install"), s.install, context)));
  return { notes, buttons };
}
