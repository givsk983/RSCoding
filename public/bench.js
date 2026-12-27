// 一件事的页面：中间是和干活的 AI 的一整段对话，右边是成品和改动。右边能收起；窗口窄时平时收着，点了才盖住中间。
import { openComposer } from "/composer.js";
import { errorText } from "/dialog.js";
import { box, button, el, iconButton, setIcon } from "/dom.js";
import { picture } from "/images.js";
import {
  actButton, answerButtons, discardButton, dismissButton, errorOf, installButtons, isRestored, isWanting, markdown, openedButton, operate, pendingNodes, reasonOf, reportedBy, spentOf, stateOf,
  stepText, summaryText, swapWorker,
} from "/jobs.js";
import { workerPick } from "/pick.js";
import t from "/strings.zh.js";
import { errorNotes, installNotes, statusLine, unsupported } from "/tryout.js";

const s = t.bench;
const j = t.jobs;
const SIDE_KEY = "jianshi.side";
/** 一段步骤最多直接列这么多行，再多就把前面的收起来。 */
const MAX_LINES = 8;
/** 改动自动取这么多个文件来看，再多的点了才取。 */
const MAX_DIFFS = 20;
/** 改动卡片上最多列这么多个文件。 */
const MAX_FILES = 8;

const drafts = new Map();   // 每件事写了一半的话和图，换到别的页面再回来还在
const watching = new Map(); // 用户在看哪几件事的预览，和最近一次是在第几次之后开的。AI 改完会自动换成新的
let phone = false;          // 预览按手机的宽度看
const wide = matchMedia("(min-width: 1021px)"); // 和 style.css 里的一样

/** 让 parent 里正好是这几块。没变的一动不动，免得冲掉选中的文字、打断正在点的按钮。 */
function patch(parent, items) {
  const old = parent.parts ?? new Map();
  const parts = new Map();
  for (const { key, sig, make, update } of items) {
    const mark = JSON.stringify(sig) ?? "";
    let part = old.get(key);
    if (part && part.mark !== mark) {
      if (update) update(part.node);
      else part = undefined;
    }
    parts.set(key, { mark, node: part?.node ?? make() });
  }
  for (const [key, { node }] of old) if (parts.get(key)?.node !== node) node.remove();
  let at = parent.firstChild;
  for (const { node } of parts.values()) {
    if (node === at) at = at.nextSibling;
    else parent.insertBefore(node, at);
  }
  parent.parts = parts;
}

const sizeText = (bytes) => (bytes < 100_000 ? "不到 0.1 MB" : `${(bytes / 1_000_000).toFixed(1)} MB`);

/** 加了几行、去掉几行。不知道的不写。 */
function numbers({ add = 0, del = 0 } = {}) {
  if (!add && !del) return [];
  const node = el("span", "num");
  if (add) node.append(el("span", "add", `+${add}`));
  if (del) node.append(el("span", "del", `−${del}`));
  return [node];
}

/** 从对比里数出加了几行、去掉几行。 */
const count = (diff) => ({ add: diff.match(/^\+/gm)?.length, del: diff.match(/^-/gm)?.length });

/** 一串步骤，每步写成一行。看过的文件合成一行，同一个文件改了几回也合成一行，不然一长串都是它们。 */
function linesOf(steps) {
  const lines = [];
  for (const { kind, detail, add = 0, del = 0 } of steps) {
    const old = (kind === "read" || kind === "edit") && lines.find((line) => line.kind === kind && (kind === "read" || line.names.has(detail)));
    if (old) {
      old.names.add(detail);
      old.add += add;
      old.del += del;
    } else lines.push({ kind, names: new Set([detail]), add, del });
  }
  return lines;
}

function lineNode({ kind, names, add, del }) {
  const [first] = names;
  const line = el("p");
  line.append(el("b", "", s.did[kind]), ...(first ? [` ${names.size > 1 ? s.filesRead(names.size) : first}`] : []), ...numbers({ add, del }));
  line.title = [...names].join("\n");
  return line;
}

/** 打开一件事。context() 给出最新的内容和能做的操作；back 是去它的项目。 */
export function openBench(id, { context, back }) {
  if (!drafts.has(id)) drafts.set(id, { text: "", images: [] });
  const unfolded = new Set();  // 用户点开的步骤和文件，重画时还开着
  const diffs = new Map();     // 每个文件的对比，还没取回来的是 null
  const live = new Map();      // 正在做的那几次的记录，停下来之后、存好的取回来之前先用着
  let log = { key: "", turns: [] };
  let asked = "";              // 正在取哪一份记录
  let pane = null;             // 用户选了看成品还是看改动；没选过就看有没有网页
  let peek = false;            // 窗口窄时，右边正盖着中间
  let chosen = null;           // 用户给下一次另选的 AI
  let loaded = "";             // 预览里现在是哪个网址
  let framed = false;          // 预览里有东西，AI 正在改的时候也留着
  let opening = false;         // 刚让后台开预览，还没回话
  let stick = true;            // 停在最底下时，有新的话就跟着往下
  let closed = false;
  /** 这件事现在的样子。用户已经离开这个项目时没有。 */
  const jobNow = () => (closed ? undefined : context().data?.jobs.find((job) => job.id === id));
  const providerOf = (model) => context().workers.find((one) => one.id === model)?.provider;

  // ---------- 骨架 ----------

  const node = el("section", "bench");
  const title = el("b", "title");
  const where = button("", back, "where back");
  where.title = s.toProject;
  const toggle = iconButton("side", s.toggle, () => {
    if (wide.matches) localStorage.setItem(SIDE_KEY, isShut() ? "" : "shut");
    else peek = true;
    render();
  }, "side-toggle");
  const messages = el("div", "bench-messages");
  messages.setAttribute("aria-live", "polite");
  const scroll = box("bench-scroll", messages);
  const pick = workerPick({
    workers: () => context().workers, name: (model) => context().modelName(model), value: { model: jobNow().model, effort: jobNow().effort },
    onChange: (next) => { chosen = next; renderComposer(jobNow()); },
    foot: () => (context().noGpt ? [j.noGpt[context().noGpt]] : []),
  });
  const composer = openComposer({ draft: drafts.get(id), right: [pick.node], onSend: send, onStop: () => operate(jobNow(), context(), "stop") });
  const talk = box("bench-talk", box("top", title, where, el("span", "gap"), toggle), scroll, composer.node);

  const tabs = el("div", "bench-panes");
  tabs.setAttribute("role", "tablist");
  const tools = el("div", "bench-tools");
  const status = el("div", "bench-status");
  const stage = el("div", "bench-stage");
  const files = el("div", "bench-files");
  const toTalk = iconButton("back", s.toTalk, () => { peek = false; render(); }, "to-talk");
  const result = box("bench-result", box("top", toTalk, tabs, el("span", "gap"), tools), stage, status, files);
  node.append(talk, result);

  const isShut = () => localStorage.getItem(SIDE_KEY) === "shut";
  const sideShown = () => (wide.matches ? !isShut() : peek);
  /** 让右边露出来，看成品或者改动。 */
  function showSide(name) {
    pane = name;
    if (wide.matches) localStorage.setItem(SIDE_KEY, "");
    else peek = true;
    render();
  }

  // ---------- 中间：来回说 ----------

  async function send({ text, images }) {
    const job = jobNow();
    if (!job) return false;
    stick = true;
    const done = await operate(job, context(), job.status === "running" ? "say" : "continue", { text, images, ...(job.status !== "running" && chosen) });
    if (done) chosen = null;
    return done;
  }

  function renderComposer(job) {
    if (!job) return;
    const state = stateOf(job);
    const running = job.status === "running";
    const mode = job.asking || job.pending?.kind === "questions" ? "answer" : job.pending ? "permit" : isWanting(job) ? "wants" : state;
    if (running) chosen = null;
    const worker = chosen ?? { model: job.model, effort: job.effort };
    if (JSON.stringify(worker) !== JSON.stringify(pick.value)) pick.set(worker);
    pick.node.disabled = running;
    const provider = providerOf(worker.model);
    const moved = provider && provider !== providerOf(job.model);
    composer.note.textContent = moved ? s.moving(context().modelName(worker.model), t.companies[provider]) : provider ? s.privacy(t.companies[provider]) : "";
    composer.update({
      at: `${worker.model}/${job.turns.length}`, running, mayBeEmpty: state === "stopped", emptyLabel: j.resume,
      placeholder: s.placeholder[mode] ?? s.placeholder.ready, sendLabel: s.send[mode] ?? t.send,
      noPictures: provider === "gemini" ? t.errors.job_image : "",
      trouble: [errorOf(job), context().data.lost].filter(Boolean).join(" "),
    });
  }

  /** 第 i 次里做过的步骤和说过的话。 */
  function logOf(job, i) {
    if (job.status === "running" && i === job.turns.length - 1) {
      live.set(i, job.steps);
      return job.steps;
    }
    const steps = live.get(i);
    if (!steps) return log.turns[i]?.log ?? [];
    // 最后那段话已经写成总结或者问题了，不说两遍。
    const { summary, question, wants } = job.turns[i];
    return steps.at(-1)?.kind === "say" && (summary || question || wants !== undefined) ? steps.slice(0, -1) : steps;
  }

  const keyOf = (job) => `${job.turns.length}/${job.status}`;

  /** 以前那几次的记录和图，有新的一次、或者做完了才去取。 */
  async function loadLog(job) {
    const key = keyOf(job);
    if (key === log.key || key === asked) return;
    asked = key;
    try {
      const { turns } = await context().act(`jobs/${id}/log`);
      if (closed || asked !== key) return;
      log = { key, turns };
      const now = jobNow();
      if (!now) return;
      if (keyOf(now) === key) for (const i of [...live.keys()]) if (now.status !== "running" || i < now.turns.length - 1) live.delete(i);
      renderTalk(now);
    } catch {
      if (asked === key) asked = ""; // 下次有变化时再取
    }
  }

  function userNode(images, foot, ...texts) {
    const bubble = el("article", "user");
    if (images.length) bubble.append(box("pictures", ...images.map(picture)));
    const said = texts.filter(Boolean);
    if (said.length) bubble.append(box("body", ...said.map((text) => el("p", "", text))));
    return foot ? box("said", bubble, el("p", "faint", foot)) : bubble;
  }

  const speech = (text) => {
    const said = el("article", "assistant");
    said.append(markdown(text));
    return said;
  };

  /** 一串步骤，每步一行。太多时前面的收起来，点了才列出来。 */
  function fillSteps(node, key, steps) {
    const lines = linesOf(steps);
    const folded = unfolded.has(key) || lines.length <= MAX_LINES ? 0 : lines.length - MAX_LINES + 1;
    node.replaceChildren(...(folded ? [button(s.earlier(folded), () => {
      stick = false; // 点开时停在原地
      unfolded.add(key);
      fillSteps(node, key, steps);
    }, "link")] : []), ...lines.slice(folded).map(lineNode));
    return node;
  }

  /** 能上网的那次，连过哪些网站、想连哪些被拦下了。收成一行，点开看。 */
  function sitesNode(key, sites, searched) {
    const refused = sites.filter((site) => site.refused);
    const visited = sites.filter((site) => !site.refused);
    const details = el("details", "steps bench-sites");
    details.open = unfolded.has(key);
    const list = el("ol");
    list.append(...visited.map(({ host }) => el("li", "", host)), ...refused.map(({ host }) => el("li", "", t.wide.refusedOne(host))), ...(searched ? [el("li", "", t.wide.searchNote)] : []));
    details.append(el("summary", "", [visited.length && t.wide.visited(visited.length), refused.length && t.wide.refused(refused.length)].filter(Boolean).join(" · ") || t.wide.none), list);
    details.firstChild.addEventListener("click", () => { stick = false; });
    details.addEventListener("toggle", () => unfolded[details.open ? "add" : "delete"](key));
    return details;
  }

  /** 没写话的那次，是点了什么按钮。 */
  function wordless({ merge, install, shut }, before) {
    if (merge) return s.merged;
    if (shut) return t.wide.shut[shut];
    if (before?.wants !== undefined) return install === "no" ? j.goWithout : j.installAndGo;
    return j.resume;
  }

  function renderTalk(job) {
    const now = context();
    const act = actButton(job, now);
    const running = job.status === "running";
    const heard = job.turns.findLastIndex((turn) => turn.heard || !turn.model);
    const items = [];
    const add = (key, sig, make, update) => items.push({ key, sig, make, update });

    job.turns.forEach((turn, i) => {
      const { request, question, wants, summary } = turn;
      const latest = i === job.turns.length - 1;
      const doing = latest && running;
      const images = log.turns[i]?.images ?? [];
      const foot = !running && i > heard ? s.unheard : "";
      if (!i) {
        // 直接说的一件事，名字就是从这句话里来的，不用再写一遍。
        const own = !job.note && (!request ? images.length : request.startsWith(job.title.replace(/…$/, "")));
        add("u0", [job.title, job.note, request, images, foot], () => userNode(images, foot, ...(own ? [] : [job.title, job.note]), request));
      } else if (request || images.length) add(`u${i}`, [request, images, foot], () => userNode(images, foot, request));
      else add(`u${i}`, 0, () => el("p", "bench-event", wordless(turn, job.turns[i - 1])));

      const steps = logOf(job, i);
      const parts = [];
      for (const step of steps) {
        if (step.kind === "say") parts.push(step.detail);
        else if (step.kind === "ask" || step.kind === "reply") parts.push(step);
        else if (Array.isArray(parts.at(-1))) parts.at(-1).push(step);
        else parts.push([step]);
      }
      const model = turn.model ?? job.model;
      if (doing || steps.length || summary || question || wants !== undefined) {
        const words = now.modelName(model) + (turn.wide ? ` · ${t.wide.title}` : "");
        add(`w${i}`, words, () => el("p", `by from-${providerOf(model)}`, words));
      }
      // 手里正在做的那一步写在最下面，带着转圈。
      const hand = doing && !job.pending && Array.isArray(parts.at(-1)) ? parts.at(-1).at(-1) : undefined;
      parts.forEach((part, n) => {
        const key = `${i}.${n}`;
        if (typeof part === "string") return add(`t${key}`, part, () => speech(part));
        if (part.kind === "ask") return add(`a${key}`, part, () => el("p", "question asked", part.detail));
        if (part.kind === "reply") return add(`r${key}`, part, () => userNode([], "", part.detail));
        const done = hand && n === parts.length - 1 ? part.slice(0, -1) : part;
        if (done.length) add(`g${key}`, done, () => fillSteps(el("div", "steps"), key, done), (node) => fillSteps(node, key, done));
      });
      const sites = job.sites.filter((site) => site.turn === i);
      if (turn.wide ? sites.length || !doing : sites.length) {
        const about = [sites, steps.some(({ kind }) => kind === "search")];
        add(`n${i}`, about, () => sitesNode(`n${i}`, ...about));
      }
      if (doing && job.pending) add(`p${job.pending.id}`, 0, () => box("bench-ask", ...pendingNodes(job, context())));
      else if (doing) {
        const words = hand ? stepText(hand).replace(/^在/, "正在") : parts.length ? s.working : j.preparing;
        add(`b${i}`, words, () => el("p", "bench-working", words), (node) => { node.textContent = words; });
      } else if (summary) add(`e${i}`, [summary, turn.merge], () => speech(summaryText(turn)));
      else if (question) {
        const { text, note } = question;
        if (note) add(`e${i}`, note, () => speech(note));
        if (latest && job.asking) {
          add(`q${i}`, question, () => box("bench-ask", el("p", "question", text), box("row answers", ...answerButtons(job, act)),
            box("row", button(t.crew.discuss, () => context().discuss(t.crew.discussText(text)), "link"), discardButton(job, now))));
        } else add(`q${i}`, 0, () => el("p", "question", text));
      } else if (wants !== undefined) {
        if (wants) add(`e${i}`, wants, () => speech(wants));
        if (latest && isWanting(job)) {
          add(`q${i}`, job.tryout, () => box("bench-ask", el("p", "question", j.wants), ...(job.tryout ? installNotes(job.tryout) : []),
            box("row answers", ...installButtons(act), discardButton(job, now))));
        } else add(`q${i}`, 0, () => el("p", "question", j.wants));
      } else if (!latest) add(`e${i}`, 0, () => el("p", "bench-event", s.cutOff));
      if (turn.applied !== undefined) add(`d${i}`, turn.applied, () => el("p", "bench-event", s.adopted(turn.applied)));
      if (turn.applied !== undefined && turn.restored) add(`r${i}`, 0, () => el("p", "bench-event", s.restored));
    });

    if (job.saying) {
      const { text, pictures } = job.saying;
      add("saying", job.saying, () => userNode([], s.saying, [text, pictures && s.pictures(pictures)].filter(Boolean).join("\n")));
    }
    if (["ready", "stopped", "applied"].includes(stateOf(job))) {
      add(`x${job.turns.length}`, [job.status, isRestored(job), job.changes, job.overlap, job.error, job.spent, job.changes.map(({ path }) => numbersOf(job, path))], () => cardOf(job, act));
    }
    const reported = now.data.problems.filter((item) => item.job_id === id && item.status === "open");
    if (reported.length) add("reported", reported, () => box("bench-ask", el("p", "muted", s.reported), ...reportedBy(job, context())));
    patch(messages, items);
  }

  // ---------- 改动卡片 ----------

  /** 它停下来之后，最下面的一张：改了哪些文件，要不要。 */
  function cardOf(job, act) {
    const { status, changes, overlap } = job;
    const card = el("div", "card");
    const foot = el("footer");
    const line = (text, ...buttons) => foot.append(el("p", "", [text, spentOf(job)].filter(Boolean).join(" · ")), ...buttons);
    if (status === "stopped") {
      card.append(el("p", job.error ? "card-note error" : "card-note", reasonOf(job)));
      line("", discardButton(job, context(), "pill"), ...(job.error ? [button(j.swap, () => swapWorker(job, context()), "pill")] : []), act("continue", j.resume, "pill main", { text: "" }));
    } else {
      card.append(...changes.slice(0, MAX_FILES).map(({ path, kind }) => {
        const row = button("", () => { showSide("files"); point(path); }, "file");
        row.append(el("span", "text", path), ...(kind === "modified" ? [] : [el("span", "faint", j.kinds[kind])]), ...numbers(numbersOf(job, path)));
        return row;
      }), ...(changes.length > MAX_FILES ? [button(j.more(changes.length - MAX_FILES), () => showSide("files"), "file faint")] : []));
      if (isRestored(job)) {
        card.append(el("p", "card-note", j.restored));
        line(s.appliedBefore, dismissButton(job, context(), "pill"));
      } else if (status === "applied") {
        const notes = [...(job.self ? [j.appliedSelf] : []), ...(overlap.length ? [j.merged(overlap.join("、"))] : [])];
        card.append(...notes.map((text) => el("p", "card-note", text)));
        line(s.applied, dismissButton(job, context(), "pill"), act("undo", j.undo, "pill"));
      } else if (!changes.length) line(j.noChanges, discardButton(job, context(), "pill"));
      else if (overlap.length) {
        card.append(el("p", "card-note error", j.clash(overlap.join("、"))), el("p", "card-note", j.clashHint));
        line("", discardButton(job, context(), "pill"), act("apply", j.applyAgain, "pill"), act("merge", j.merge, "pill main"));
      } else line(s.waiting, discardButton(job, context(), "pill"), act("apply", j.apply, "pill main"));
    }
    card.append(foot);
    return card;
  }

  // ---------- 右边：成品 ----------

  const start = async (job, install) => {
    watching.set(id, job.turns.length);
    opening = true;
    await operate(job, context(), "preview", install ? { install: true } : undefined);
    opening = false;
  };

  function renderPage(job, visible) {
    const { doing, url, alone, error, way, deps, online } = job.tryout ?? {};
    const missing = way === "script" && (deps === "todo" || deps === "changed");
    const canOpen = job.status === "ready" && way && !doing && !(way === "script" && deps === "unsupported");
    const on = doing === "on";
    const running = job.status === "running";
    const run = (label, work, className) => button(label, async ({ target }) => {
      target.disabled = true;
      await work();
      target.disabled = false;
    }, className);

    if (on && !watching.has(id)) watching.set(id, job.turns.length);
    // 用户看过预览的，AI 改完就自动换成新的，一次只试一回。要先装依赖的，等用户点。
    const due = visible && canOpen && !missing && !error && watching.has(id) && watching.get(id) !== job.turns.length;
    if (due) start(job);
    const again = canOpen && opening;

    if (on && !alone) {
      if (loaded !== url) show(url);
      framed = true;
    } else {
      loaded = "";
      if (on || error || job.status === "applied" || (job.status === "ready" && !doing && !again)) framed = false;
      if (!framed) stage.replaceChildren();
    }
    stage.classList.toggle("is-phone", phone);
    stage.classList.toggle("is-old", framed && !on);

    const outside = (className, content) => {
      const link = el("a", className);
      link.append(content);
      return Object.assign(link, { href: url, target: "_blank", rel: "noreferrer" });
    };
    const stop = () => { watching.delete(id); return operate(job, context(), "close"); };
    const close = () => run(j.tryout.stop, stop, "link");
    patch(tools, on ? [{ key: "on", sig: [url, alone, phone], make: () => {
      const toPhone = iconButton("phone", s.phone, () => { phone = !phone; render(); });
      toPhone.setAttribute("aria-pressed", String(phone));
      const link = outside("tool", "");
      setIcon(link, "outside", s.outside);
      return box("row", iconButton("stop", s.stop, stop), ...(alone ? [] : [toPhone, iconButton("again", s.refresh, () => show(url))]), link);
    } }] : []);

    const note = (key, sig, ...nodes) => ({ key, sig, make: () => box("bench-note", ...nodes) });
    const parts = [];
    const apk = running ? undefined : job.turns.at(-1).apk;
    if (apk) {
      parts.push(note("apk", [job.turns.length, apk], el("p", "", s.apk(sizeText(apk.size))), el("p", apk.stale ? "" : "muted", apk.stale ? s.apkStale : s.apkHow),
        run(s.apkShow, () => operate(job, context(), "apk"), apk.stale ? "" : "primary")));
    }
    if (on) {
      if (alone) parts.push(note("alone", url, el("p", "", s.alone), outside("button", s.outside)));
      else parts.push(note("on", [way, online], el("p", "faint", `${way === "script" ? j.tryout.scriptNote(online) : j.tryout.staticNote}${s.frameNote}`)));
    } else if (doing) {
      parts.push(note("doing", [doing, framed], statusLine({ doing }, framed && doing === "starting" ? s.renewing : j.tryout[doing], close())));
    } else if (again) parts.push(note("doing", "again", statusLine({ doing: "starting" }, s.renewing)));
    else if (running) {
      parts.push(note("running", [framed, watching.has(id)], el("p", framed ? "tryout is-starting" : "muted", framed ? (watching.has(id) ? s.changing : s.old) : s.notYet)));
    } else if (job.status === "applied") parts.push(note("applied", [isRestored(job), Boolean(context().data.opened)], el("p", "muted", isRestored(job) ? j.restored : s.inProject), ...openedButton(context())));
    else {
      const key = [job.turns.length, job.tryout, framed, job.changes.length];
      if (error) parts.push(note("error", key, ...errorNotes(id, error, errorText(new Error(error.code)), j.tryout.fix, (text) => write(text))));
      if (job.status === "stopped") {
        if (!error) parts.push(note("stopped", framed, el("p", "muted", framed ? s.old : s.notYet)));
      } else if (canOpen) {
        parts.push(note("open", key,
          ...(missing ? [...(deps === "changed" ? [el("p", "muted", j.tryout.changed)] : []), ...installNotes(job.tryout)] : error ? [] : [el("p", "muted", s.canOpen)]),
          run(missing ? j.tryout.installAndPreview : error ? s.again : s.open, () => start(job, missing), "primary")));
      } else if (!apk) parts.push(note("none", key, el("p", "muted", job.tryout && deps === "unsupported" ? unsupported(job.tryout) : s.noPage)));
      // 它自己正在问能不能装的，对话里已经问着了。
      if (job.tryout && !isWanting(job) && way !== "script" && (deps === "todo" || deps === "changed")) {
        parts.push(note("deps", key, ...installNotes(job.tryout), run(j.tryout.install, () => operate(job, context(), "install", { install: true }))));
      } else if (deps === "done" && !error && job.status === "ready") {
        const locked = job.changes.some(({ path }) => path === "package-lock.json");
        const { skipped } = job.tryout;
        parts.push(note("installed", key, el("p", "faint", j.tryout.done + (locked ? j.tryout.doneLock : "") + (skipped.length ? j.tryout.skipped(skipped) : ""))));
      }
    }
    patch(status, parts);
  }

  /** 打开预览的网址，或者从头再打开一次。每次都换一个新的框：里面点到打不开的地方也能回来，也不会多出“后退”的记录。 */
  function show(url) {
    loaded = url;
    const frame = el("iframe");
    // 弹窗、新窗口、带走整个页面都不许：里面跑的是 AI 刚写的网页。它的端口和渐识渐行不一样，所以碰不到外面这一页。
    frame.setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin");
    frame.title = s.frame;
    frame.src = url;
    // 网页打开时自己可能会抢走光标。用户正在打字的，还给他。
    const { input } = composer;
    const typing = document.activeElement === input;
    frame.addEventListener("load", () => { if (typing && document.activeElement === frame) input.focus(); }, { once: true });
    stage.replaceChildren(frame);
  }

  // ---------- 右边：改动 ----------

  /** 改动算好了、能看了没有。做到一半停下来问的，还没算好。 */
  const isListed = (job) => !job.pending && ["ready", "applied", "asking"].includes(stateOf(job));
  const diffKey = (job, path) => `${job.turns.length}/${path}`;
  const numbersOf = (job, path) => { const diff = diffs.get(diffKey(job, path)); return typeof diff === "string" ? count(diff) : undefined; };

  async function loadDiff(job, path) {
    const key = diffKey(job, path);
    if (diffs.has(key)) return;
    diffs.set(key, null);
    try {
      diffs.set(key, (await context().act(`jobs/${id}/diff`, { path })).diff);
    } catch (error) {
      diffs.set(key, error);
    }
  }

  /** 前面几个文件的对比先取好：卡片上要写加了几行，右边一点开就能看。一个一个取，免得电脑一下忙不过来。 */
  async function loadDiffs(job) {
    const paths = job.changes.slice(0, MAX_DIFFS).map(({ path }) => path).filter((path) => !diffs.has(diffKey(job, path)));
    if (!isListed(job) || !paths.length) return;
    for (const path of paths) if (!closed) await loadDiff(job, path);
    const now = jobNow();
    if (!now) return;
    renderTalk(now);
    renderFiles(now);
  }

  function renderFiles(job) {
    const state = job.pending ? "running" : stateOf(job);
    if (state === "running") diffs.clear();
    const listed = isListed(job);
    const act = actButton(job, context());
    patch(files, [
      ...(listed && job.changes.length ? job.changes.map(({ path, kind }) => {
        const diff = diffs.get(diffKey(job, path));
        return { key: `f${path}`, sig: [job.turns.length, kind, diff === undefined ? 0 : diff === null ? 1 : 2], make: () => fileNode(job, path, kind) };
      }) : [{ key: "note", sig: state, make: () => el("p", "muted", listed ? j.noChanges : s.filesLater) }]),
      ...(state === "running" ? [] : [{ key: "reveal", sig: state, make: () => box("bench-note", act("reveal", j.reveal, "link")) }]),
    ]);
  }

  function fileNode(job, path, kind) {
    const diff = diffs.get(diffKey(job, path));
    const head = el("h2");
    head.append(el("span", "text", path), ...(kind === "modified" ? [] : [el("span", "faint", j.kinds[kind])]), ...numbers(numbersOf(job, path)));
    const item = box("diff-file", head);
    item.dataset.path = path;
    if (diff === undefined && job.changes.findIndex((one) => one.path === path) >= MAX_DIFFS) {
      item.append(button(s.showDiff, async () => { await loadDiff(job, path); const now = jobNow(); if (now) renderFiles(now); }, "link"));
    } else if (diff === undefined || diff === null) item.append(el("p", "faint", j.loading));
    else item.append(diff instanceof Error ? el("p", "error", errorText(diff)) : diffView(diff));
    return item;
  }

  /** 翻到这个文件，亮一下。 */
  function point(path) {
    const found = [...files.children].find((one) => one.dataset.path === path);
    if (!found) return;
    found.scrollIntoView({ block: "start" });
    found.classList.add("found");
    setTimeout(() => found.classList.remove("found"), 1500);
  }

  // ---------- 整页 ----------

  function renderSide(job, visible) {
    node.classList.toggle("is-shut", isShut());
    node.classList.toggle("is-peek", peek);
    toggle.setAttribute("aria-expanded", String(sideShown()));
    renderPage(job, visible && sideShown());
    renderFiles(job);
    const hasPage = framed || Boolean(job.tryout?.way || job.turns.at(-1).apk) || !job.changes.length || job.status !== "ready";
    const now = pane ?? (hasPage ? "page" : "files");
    node.dataset.pane = now;
    stage.hidden = !framed;
    patch(tabs, ["page", "files"].map((name) => ({ key: name, sig: now === name, make: () => {
      const tab = button(s.panes[name], () => { pane = name; render(); }, "tab");
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(now === name));
      return tab;
    } })));
  }

  /** visible 为 false 时用户在别的页面，不替他开预览。 */
  function render(visible = true) {
    const job = jobNow();
    if (!job || closed) return;
    node.dataset.state = stateOf(job);
    title.textContent = title.title = job.title;
    where.textContent = context().data.board.topic;
    renderTalk(job);
    renderComposer(job);
    renderSide(job, visible);
    loadLog(job);
    loadDiffs(job);
  }

  /** 替用户起个头，或者只是把光标放好。 */
  function write(text) {
    peek = false;
    const draft = drafts.get(id);
    if (text) composer.fill([draft.text, text].filter(Boolean).join("\n"), draft.images);
    render();
    composer.input.focus();
  }

  // ---------- 动静 ----------

  const toEnd = () => { scroll.scrollTop = scroll.scrollHeight; };
  // 只有大小没变、位置变了，才是用户自己在翻。内容或输入框长高长矮时，位置也会跟着动，不能算。
  const sizeNow = () => `${scroll.scrollHeight}/${scroll.clientHeight}`;
  let size = "";
  scroll.addEventListener("scroll", () => {
    if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80) stick = true;
    else if (size === sizeNow()) stick = false;
    size = sizeNow();
  });
  const sizes = new ResizeObserver(() => {
    size = sizeNow();
    if (stick) toEnd();
  });
  sizes.observe(messages);
  sizes.observe(scroll);
  const widened = () => { peek = false; render(); };
  wide.addEventListener("change", widened);
  node.addEventListener("drop", composer.drop);

  return {
    id, node, render,
    /** 正在做的那件有了新的一步。 */
    step: () => { const job = jobNow(); if (job) renderTalk(job); },
    /** focus：光标放进输入框。preview：看成品，能开就直接打开。 */
    enter({ focus = false, preview = false } = {}) {
      const job = jobNow();
      if (preview) {
        const { way, doing, deps } = job.tryout ?? {};
        if (job.status === "ready" && way && !doing && (way === "static" || deps === "none" || deps === "done")) start(job);
        showSide("page");
      } else render();
      composer.fit();
      if (stick) toEnd();
      if (focus) write("");
    },
    close() {
      closed = true;
      sizes.disconnect();
      wide.removeEventListener("change", widened);
      node.remove();
    },
  };
}

function diffView(diff) {
  if (!diff) return el("p", "faint", j.noPreview);
  const view = el("pre", "diff");
  // 从第一行开始的，前面没有省略内容，不用标出来。反斜杠开头的是说文件最后没有换行，用不着看。
  const lines = diff.replace(/^@@ -[01](,\d+)? .*\n/, "").replace(/\n$/, "").split("\n").filter((line) => !line.startsWith("\\ "));
  view.append(...lines.map((line) => {
    const kind = { "+": "plus", "-": "minus", "@": "place" }[line[0]] ?? "";
    return el("span", kind, kind === "place" ? "⋯" : line);
  }));
  return view;
}

// 拖图片进来时，别让里面的网页把它接走。
const dragging = (on) => document.body.classList.toggle("dragging", on);
addEventListener("dragenter", () => dragging(true));
addEventListener("dragleave", ({ relatedTarget }) => { if (!relatedTarget) dragging(false); });
addEventListener("drop", () => dragging(false), true);
addEventListener("dragend", () => dragging(false));
