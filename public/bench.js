// 工作台：派出去的每件事自己的一页。左边和干活的 AI 来回说，右边直接看成品和改动。窗口窄时两边切换着看。
import { errorText, textInput } from "/dialog.js";
import { button, el, setIcon } from "/dom.js";
import { base64Of, draftNodes, imageFiles, MAX_IMAGES, pastedImages, picture, prepareImage } from "/images.js";
import {
  actButton, answerButtons, discardButton, errorOf, factsOf, installButtons, isWanting, markdown, openedButton, operate, pendingNodes, reasonOf, reportedBy, stateOf,
  stepText, summaryText, swapWorker,
} from "/jobs.js";
import t from "/strings.zh.js";
import { errorNotes, installNotes, statusLine, unsupported } from "/tryout.js";

const s = t.bench;
const j = t.jobs;

const drafts = new Map();   // 每件事写了一半的话和图，换到别的页面再回来还在
const watching = new Map(); // 用户在看哪几件事的预览，和最近一次是在第几次之后开的。AI 改完会自动换成新的
let phone = false;          // 预览按手机的宽度看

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

const box = (className, ...nodes) => {
  const node = el("div", className);
  node.append(...nodes);
  return node;
};
const pressed = (node, on) => { node.setAttribute("aria-pressed", String(on)); return node; };

/** 打开一件事。context() 给出最新的内容和能做的操作；back 是回到来的地方。 */
export function openBench(id, { context, back }) {
  if (!drafts.has(id)) drafts.set(id, { text: "", images: [] });
  const draft = drafts.get(id);
  const openSteps = new Set(); // 用户点开的步骤和文件，重画时还开着
  const openFiles = new Set();
  const diffs = new Map();
  const live = new Map();      // 正在做的那几次的记录，停下来之后、存好的取回来之前先用着
  let log = { key: "", turns: [] };
  let asked = "";              // 正在取哪一份记录
  let pane = null;             // 用户选了看网页还是看改动；没选过就看有没有网页
  let sending = false;
  let notice = { text: "" };   // 图没加成的原因。换了 AI、又做了一次之后就不算数了
  let loaded = "";             // 预览里现在是哪个网址
  let framed = false;          // 预览里有东西，AI 正在改的时候也留着
  let opening = false;         // 刚让后台开预览，还没回话
  let stick = true;            // 停在最底下时，有新的话就跟着往下
  let closed = false;
  const jobNow = () => context().data.jobs.find((job) => job.id === id);

  // ---------- 骨架 ----------

  const node = el("section", "bench");
  const goBack = button("", back, "link back");
  const title = el("h2");
  const facts = el("span", "muted facts");
  const sides = el("div", "bench-sides");
  const actions = el("div", "row bench-actions");
  const head = box("bench-head", goBack, box("bench-title", title, facts), sides, actions);
  const alert = el("div", "bench-alert");

  const messages = el("div", "bench-messages");
  messages.setAttribute("aria-live", "polite");
  const scroll = box("talk-scroll", messages);
  const problem = el("p", "error");
  problem.setAttribute("role", "status");
  const closedNote = el("p", "muted bench-closed", s.closed);
  const pictures = el("div", "bench-drafts");
  const input = textInput(draft.text, 10000, 1);
  const file = el("input");
  Object.assign(file, { type: "file", accept: "image/*", multiple: true, hidden: true });
  const addPicture = button("", () => file.click(), "round attach");
  setIcon(addPicture, "image", t.attach);
  const swap = button(j.swap, () => swapWorker(jobNow(), context(), { ...draft, done: () => fill("", []) }), "link");
  const stop = button(t.stop, async () => {
    stop.disabled = true;
    await operate(jobNow(), context(), "stop");
    stop.disabled = false;
  });
  const send = el("button", "primary");
  send.type = "submit";
  const row = box("row", addPicture, file, swap, el("span", "gap"), stop, send);
  const composer = el("form", "talk-composer");
  composer.append(pictures, input, row);
  const privacy = el("p", "note");
  const talk = box("bench-talk", scroll, box("bench-notice", problem), closedNote, composer, privacy);

  const panes = el("div", "bench-panes");
  const tools = el("div", "row bench-tools");
  const status = el("div", "bench-status");
  const stage = el("div", "bench-stage");
  const files = el("div", "bench-files");
  const result = box("bench-result", box("bench-bar", panes, tools), status, stage, files);
  node.append(head, alert, box("bench-body", talk, result));
  node.dataset.side = "talk";

  // ---------- 左边：来回说 ----------

  function fitInput() {
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  }

  function fill(text, images) {
    Object.assign(draft, { text, images });
    input.value = text;
    fitInput();
    renderDrafts();
  }

  function renderDrafts() {
    pictures.hidden = !draft.images.length;
    pictures.replaceChildren(...draftNodes(draft.images, (i) => { draft.images.splice(i, 1); renderDrafts(); }));
    renderComposer(jobNow());
  }

  const placeOf = (job) => `${job.model}/${job.turns.length}`;
  const seesNoPictures = (job) => context().workers.find((one) => one.id === job.model)?.provider === "gemini";

  async function attach(images) {
    const job = jobNow();
    if (!images.length || !job || job.status === "applied") return;
    notice = { text: seesNoPictures(job) ? t.errors.job_image : "", at: placeOf(job) };
    if (!notice.text) {
      for (const image of images) {
        if (draft.images.length >= MAX_IMAGES) {
          notice.text = t.tooManyImages(MAX_IMAGES);
          break;
        }
        try {
          draft.images.push(await prepareImage(image));
        } catch {
          notice.text = t.errors.bad_image;
        }
      }
    }
    renderDrafts();
    renderNotice();
    input.focus();
  }

  async function submit() {
    const job = jobNow();
    if (!job || sending || send.disabled) return;
    const { text, images } = draft;
    notice.text = "";
    sending = true;
    stick = true;
    fill("", []);
    const done = await operate(job, context(), job.status === "running" ? "say" : "continue", { text, images: images.map(base64Of) });
    sending = false;
    // 没发出去：把内容放回输入框，免得白写。等的时候又写了的，接在后面。
    if (!done) Object.assign(draft, { text: [text, draft.text].filter(Boolean).join("\n"), images: [...images, ...draft.images] });
    if (!closed) fill(draft.text, draft.images);
  }

  function renderNotice() {
    const job = jobNow();
    problem.textContent = [job && notice.at === placeOf(job) && notice.text, job && errorOf(job), context().data.lost].filter(Boolean).join(" ");
  }

  function renderComposer(job) {
    if (!job) return;
    const state = stateOf(job);
    const ended = state === "applied";
    composer.hidden = privacy.hidden = ended;
    closedNote.hidden = !ended;
    const running = job.status === "running";
    const mode = job.asking || job.pending?.kind === "questions" ? "answer" : job.pending ? "permit" : isWanting(job) ? "wants" : state;
    input.placeholder = s.placeholder[mode] ?? "";
    input.setAttribute("aria-label", input.placeholder);
    const empty = !draft.text.trim() && !draft.images.length;
    send.textContent = state === "stopped" && empty ? j.resume : s.send[mode] ?? t.send;
    send.disabled = sending || (empty && state !== "stopped");
    stop.hidden = !running;
    swap.hidden = running;
    const { provider } = context().workers.find((one) => one.id === job.model) ?? {};
    addPicture.disabled = seesNoPictures(job);
    addPicture.title = addPicture.disabled ? t.errors.job_image : t.attach;
    privacy.textContent = provider ? s.privacy(t.companies[provider]) : "";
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

  function userNode(images, foot, ...content) {
    const body = box("body", ...content);
    const bubble = el("article", "user");
    if (images.length) bubble.append(box("pictures", ...images.map(picture)));
    if (content.some((one) => one !== "")) bubble.append(body);
    return foot ? box("said", bubble, el("p", "muted small", foot)) : bubble;
  }

  /** 一串步骤收成一行，点开看每一步。正在做的，那一行就是手里这一步。 */
  function stepsNode(key) {
    const steps = el("details", "bench-steps");
    steps.append(el("summary"), el("ol"));
    steps.firstChild.append(el("span", "text"));
    steps.open = openSteps.has(key);
    steps.firstChild.addEventListener("click", () => { stick = false; }); // 点开时停在原地
    steps.addEventListener("toggle", () => openSteps[steps.open ? "add" : "delete"](key));
    return steps;
  }

  function fillSteps(steps, list, now) {
    steps.classList.toggle("is-running", now);
    const counts = Object.groupBy(list, ({ kind }) => kind);
    const total = Object.entries(counts).filter(([kind]) => s.did[kind]).map(([kind, { length }]) => s.did[kind](length)).join(" · ");
    const words = ({ kind, detail }) => s.done[kind](detail);
    steps.querySelector(".text").textContent = now ? stepText(list.at(-1)) : (list.length > 1 && total) || words(list.at(-1));
    steps.lastChild.replaceChildren(...list.map((step) => el("li", "", words(step))));
    return steps;
  }

  /** 能上网的那次，连过哪些网站、想连哪些被拦下了。收成一行，点开看。 */
  function fillSites(node, sites, searched) {
    const refused = sites.filter((site) => site.refused);
    const visited = sites.filter((site) => !site.refused);
    node.querySelector(".text").textContent = [visited.length && t.wide.visited(visited.length), refused.length && t.wide.refused(refused.length)].filter(Boolean).join(" · ") || t.wide.none;
    node.lastChild.replaceChildren(...visited.map(({ host }) => el("li", "", host)), ...refused.map(({ host }) => el("li", "", t.wide.refusedOne(host))), ...(searched ? [el("li", "", t.wide.searchNote)] : []));
    return node;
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
        add("u0", [job.title, job.note, request, images, foot], () => userNode(images, foot, ...[el("strong", "", job.title), ...[job.note, request].filter(Boolean).map((text) => el("p", "", text))]));
      } else if (request || images.length) add(`u${i}`, [request, images, foot], () => userNode(images, foot, request));
      else add(`u${i}`, 0, () => el("p", "muted bench-event", wordless(turn, job.turns[i - 1])));

      const steps = logOf(job, i);
      const parts = [];
      for (const step of steps) {
        if (step.kind === "say") parts.push(step.detail);
        else if (step.kind === "ask" || step.kind === "reply") parts.push(step);
        else if (Array.isArray(parts.at(-1))) parts.at(-1).push(step);
        else parts.push([step]);
      }
      const model = turn.model ?? job.model;
      const provider = now.workers.find((one) => one.id === model)?.provider;
      if (doing || steps.length || summary || question || wants !== undefined) {
        add(`w${i}`, [model, doing], () => box(`assistant from-${provider}${doing ? " pending" : ""}`, el("div", "who", now.modelName(model))));
      }
      parts.forEach((part, n) => {
        const key = `${i}.${n}`;
        if (typeof part === "string") return add(`t${key}`, part, () => speech(part));
        if (part.kind === "ask") return add(`a${key}`, part, () => el("p", "question asked", part.detail));
        if (part.kind === "reply") return add(`r${key}`, part, () => userNode([], "", part.detail));
        const last = doing && !job.pending && n === parts.length - 1;
        add(`g${key}`, [part, last], () => fillSteps(stepsNode(key), part, last), (node) => fillSteps(node, part, last));
      });
      const sites = job.sites.filter((site) => site.turn === i);
      if (turn.wide ? sites.length || !doing : sites.length) {
        const about = [sites, steps.some(({ kind }) => kind === "search")];
        add(`n${i}`, about, () => fillSites(stepsNode(`n${i}`), ...about), (node) => fillSites(node, ...about));
      }
      if (doing && job.pending) add(`p${job.pending.id}`, 0, () => box("bench-ask", ...pendingNodes(job, context())));
      else if (doing) {
        if (!Array.isArray(parts.at(-1))) add(`b${i}`, parts.length, () => el("p", "muted bench-working", parts.length ? s.working : j.preparing));
      } else if (summary) add(`e${i}`, [summary, turn.merge], () => speech(summaryText(turn)));
      else if (question) {
        const { text, note } = question;
        if (note) add(`e${i}`, note, () => speech(note));
        if (latest && job.asking) {
          add(`q${i}`, question, () => box("bench-ask", el("p", "question", text), box("row answers", ...answerButtons(job, act)),
            button(t.crew.discuss, () => context().discuss(t.crew.discussText(text)), "link")));
        } else add(`q${i}`, 0, () => el("p", "question", text));
      } else if (wants !== undefined) {
        if (wants) add(`e${i}`, wants, () => speech(wants));
        if (latest && isWanting(job)) {
          add(`q${i}`, job.tryout, () => box("bench-ask", el("p", "question", j.wants), ...(job.tryout ? installNotes(job.tryout) : []), box("row answers", ...installButtons(act))));
        } else add(`q${i}`, 0, () => el("p", "question", j.wants));
      } else if (!latest) add(`e${i}`, 0, () => el("p", "muted bench-event", s.cutOff));
    });

    if (job.saying) {
      const { text, pictures: count } = job.saying;
      add("saying", job.saying, () => userNode([], s.saying, [text, count && s.pictures(count)].filter(Boolean).join("\n")));
    }
    const last = job.turns.length;
    if (stateOf(job) === "stopped") add(`x${last}`, job.error, () => el("p", job.error ? "error" : "muted", reasonOf(job)));
    if (job.status === "ready" && !job.changes.length) add(`x${last}`, "none", () => el("p", "muted", j.noChanges));
    if (job.status === "applied") {
      add(`x${last}`, job.overlap, () => box("bench-note", el("p", "muted", job.self ? j.appliedSelf : j.applied),
        ...(job.overlap.length ? [el("p", "muted", j.merged(job.overlap.join("、")))] : [])));
    }
    const reported = now.data.problems.filter((item) => item.job_id === id && item.status === "open");
    if (reported.length) add("reported", reported, () => box("bench-ask", el("p", "muted", s.reported), ...reportedBy(job, context())));
    patch(messages, items);
  }

  const speech = (text) => {
    const said = el("article", "assistant");
    said.append(markdown(text));
    return said;
  };

  // ---------- 右边：成品和改动 ----------

  const start = async (job, install) => {
    watching.set(id, job.turns.length);
    opening = true;
    await operate(job, context(), "preview", install ? { install: true } : undefined);
    opening = false;
  };

  function renderPage(job, visible) {
    const { doing, url, alone, error, way, deps } = job.tryout ?? {};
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

    const outside = (className) => {
      const link = el("a", className, s.outside);
      Object.assign(link, { href: url, target: "_blank", rel: "noreferrer" });
      return link;
    };
    const close = () => run(j.tryout.stop, () => { watching.delete(id); return operate(job, context(), "close"); }, "link");
    patch(tools, on ? [{ key: "on", sig: [url, alone, phone], make: () => box("row", ...(alone ? [] : [
      button(s.refresh, () => show(url), "link"),
      pressed(button(s.phone, () => { phone = !phone; render(); }, "link"), phone),
    ]), outside("link"), close()) }] : []);

    const note = (key, sig, ...nodes) => ({ key, sig, make: () => box("bench-note", ...nodes) });
    const parts = [];
    if (on) {
      if (alone) parts.push(note("alone", url, el("p", "", s.alone), outside("button")));
      else parts.push(note("on", way, el("p", "muted small", `${way === "script" ? j.tryout.scriptNote : j.tryout.staticNote}${s.frameNote}`)));
    } else if (doing) {
      parts.push(note("doing", [doing, framed], statusLine({ doing }, framed && doing === "starting" ? s.renewing : j.tryout[doing], close())));
    } else if (again) parts.push(note("doing", "again", statusLine({ doing: "starting" }, s.renewing)));
    else if (running) {
      parts.push(note("running", [framed, watching.has(id)], el("p", framed ? "tryout is-starting" : "muted", framed ? (watching.has(id) ? s.changing : s.old) : s.notYet)));
    } else if (job.status === "applied") parts.push(note("applied", Boolean(context().data.opened), el("p", "muted", s.inProject), ...openedButton(context())));
    else {
      const key = [job.turns.length, job.tryout, framed, job.changes.length];
      if (error) parts.push(note("error", key, ...errorNotes(id, error, errorText(new Error(error.code)), j.tryout.fix, (text) => write(text))));
      if (job.status === "stopped") {
        if (!error) parts.push(note("stopped", framed, el("p", "muted", framed ? s.old : s.notYet)));
      } else if (canOpen) {
        parts.push(note("open", key,
          ...(missing ? [...(deps === "changed" ? [el("p", "muted", j.tryout.changed)] : []), ...installNotes(job.tryout)] : error ? [] : [el("p", "muted", s.canOpen)]),
          run(missing ? j.tryout.installAndPreview : error ? s.again : j.tryout.preview, () => start(job, missing), "primary")));
      } else parts.push(note("none", key, el("p", "muted", job.tryout && deps === "unsupported" ? unsupported(job.tryout) : s.noPage)));
      // 它自己正在问能不能装的，左边已经问着了。
      if (job.tryout && !isWanting(job) && way !== "script" && (deps === "todo" || deps === "changed")) {
        parts.push(note("deps", key, ...installNotes(job.tryout), run(j.tryout.install, () => operate(job, context(), "install", { install: true }))));
      } else if (deps === "done" && !error && job.status === "ready") {
        const locked = job.changes.some(({ path }) => path === "package-lock.json");
        const { skipped } = job.tryout;
        parts.push(note("installed", key, el("p", "muted small", j.tryout.done + (locked ? j.tryout.doneLock : "") + (skipped.length ? j.tryout.skipped(skipped) : ""))));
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
    const typing = document.activeElement === input;
    frame.addEventListener("load", () => { if (typing && document.activeElement === frame) input.focus(); }, { once: true });
    stage.replaceChildren(frame);
  }

  function renderFiles(job) {
    const state = job.pending ? "running" : stateOf(job); // 做到一半停下来问的，改动还没算好
    if (state === "running") {
      diffs.clear();
      openFiles.clear();
    }
    const listed = state === "ready" || state === "applied" || state === "asking";
    const act = actButton(job, context());
    patch(files, [
      { key: "note", sig: [state, job.changes.length], make: () => box("bench-note",
        el("p", "muted", !listed ? s.filesLater : job.changes.length ? j.files(job.changes.length) : j.noChanges)) },
      ...(listed ? job.changes.map(({ path, kind }) => ({ key: `f${path}`, sig: [job.turns.length, kind], make: () => fileNode(job, path, kind) })) : []),
      ...(state === "running" ? [] : [{ key: "reveal", sig: state, make: () => box("bench-note", act("reveal", j.reveal, "link")) }]),
    ]);
  }

  function fileNode(job, path, kind) {
    const key = `${job.turns.length}/${path}`;
    const item = el("details");
    const summary = el("summary");
    summary.append(el("span", "text", path), el("span", `muted is-${kind}`, j.kinds[kind]));
    const content = el("div");
    item.append(summary, content);
    const load = async () => {
      if (!diffs.has(key)) {
        content.textContent = j.loading;
        try {
          diffs.set(key, (await context().act(`jobs/${id}/diff`, { path })).diff);
        } catch (error) {
          content.textContent = errorText(error);
          return;
        }
      }
      content.replaceChildren(diffView(diffs.get(key)));
    };
    item.open = openFiles.has(key);
    if (item.open) load();
    item.addEventListener("toggle", () => {
      if (item.open === openFiles.has(key)) return;
      if (!item.open) return void openFiles.delete(key);
      openFiles.add(key);
      load();
    });
    return item;
  }

  // ---------- 整页 ----------

  function renderHead(job) {
    const now = context();
    const state = stateOf(job);
    node.dataset.state = state;
    title.textContent = title.title = job.title;
    facts.textContent = factsOf(job, now);
    patch(sides, [{ key: "sides", sig: node.dataset.side, make: () => box("row", ...["talk", "result"].map((side) =>
      pressed(button(s.sides[side], () => { node.dataset.side = side; render(); }), node.dataset.side === side))) }]);

    const act = actButton(job, now);
    const clash = state === "ready" && job.overlap.length > 0;
    const buttons = !job.pending && {
      ready: () => [discardButton(job, now), ...(job.changes.length && !clash ? [act("apply", j.apply, "primary")] : [])],
      stopped: () => [discardButton(job, now)], asking: () => [discardButton(job, now)],
      applied: () => [act("undo", j.undo), act("dismiss", j.dismiss)],
    }[state];
    patch(actions, buttons ? [{ key: "actions", sig: [state, job.turns.length, job.changes.length, clash], make: () => box("row", ...buttons()) }] : []);
    patch(alert, clash ? [{ key: "clash", sig: [job.turns.length, job.overlap], make: () => box("bench-clash",
      el("p", "error", j.clash(job.overlap.join("、"))), el("p", "muted", j.clashHint), box("row", act("merge", j.merge, "primary"), act("apply", j.applyAgain))) }] : []);
  }

  function renderResult(job, visible) {
    renderPage(job, visible);
    renderFiles(job);
    const hasPage = framed || Boolean(job.tryout?.way) || !job.changes.length || job.status !== "ready";
    const chosen = pane ?? (hasPage ? "page" : "files");
    node.dataset.pane = chosen;
    stage.hidden = !framed;
    const count = job.status === "running" ? 0 : job.changes.length;
    patch(panes, [{ key: "panes", sig: [chosen, count], make: () => box("row", ...["page", "files"].map((name) =>
      pressed(button(s.panes[name](count), () => { pane = name; render(); }), chosen === name))) }]);
  }

  /** visible 为 false 时用户在别的页面，不替他开预览。 */
  function render(visible = true) {
    const job = jobNow();
    if (!job || closed) return;
    renderHead(job);
    renderTalk(job);
    renderNotice();
    renderComposer(job);
    renderResult(job, visible);
    loadLog(job);
  }

  /** 替用户起个头，或者只是把光标放好。 */
  function write(text) {
    node.dataset.side = "talk";
    if (text) fill([draft.text, text].filter(Boolean).join("\n"), draft.images);
    render();
    input.focus();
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

  input.addEventListener("input", () => { draft.text = input.value; fitInput(); renderComposer(jobNow()); });
  input.addEventListener("keydown", (event) => {
    // 用输入法选字时按回车，不能当成发送（keyCode 229 是 Safari 的情况）。
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (draft.text.trim() || draft.images.length) submit(); // 空着按回车不算“接着做”，免得误触
  });
  input.addEventListener("paste", (event) => {
    const images = pastedImages(event);
    if (!images.length) return;
    event.preventDefault();
    attach(images);
  });
  file.addEventListener("change", async () => {
    await attach([...file.files]);
    file.value = "";
  });
  node.addEventListener("drop", (event) => attach(imageFiles(event.dataTransfer)));
  composer.addEventListener("submit", (event) => { event.preventDefault(); submit(); });

  renderDrafts();
  return {
    id, node, render,
    /** 正在做的那件有了新的一步。 */
    step: () => { const job = jobNow(); if (job && !closed) renderTalk(job); },
    /** backTo 是来的那一页的名字。focus：光标放进输入框。preview：看成品，能开就直接打开。 */
    enter({ backTo, focus = false, preview = false }) {
      const job = jobNow();
      goBack.textContent = `‹ ${backTo}`;
      if (preview) {
        node.dataset.side = "result";
        pane = "page";
        const { way, doing, deps } = job.tryout ?? {};
        if (job.status === "ready" && way && !doing && (way === "static" || deps === "none" || deps === "done")) start(job);
      }
      render();
      fitInput();
      if (stick) toEnd();
      if (focus) write("");
    },
    close() {
      closed = true;
      sizes.disconnect();
      node.remove();
    },
  };
}

function diffView(diff) {
  if (!diff) return el("p", "muted", j.noPreview);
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
