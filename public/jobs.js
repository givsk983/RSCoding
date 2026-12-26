// 待办里的“让 AI 动手”：交代任务、看进度、看改动、采用和撤销。
import { ask, errorText, field, openDialog, openForm, textInput } from "/dialog.js";
import { button, el, shortTime } from "/dom.js";
import { renderMarkdown } from "/markdown.js";
import { effortFor, modelPicker } from "/models.js";
import t from "/strings.zh.js";
import { renderTryout } from "/tryout.js";

const s = t.jobs;
const WORKER_KEY = "jianshi.worker";
const SHOWN_STEPS = 6;

const diffs = new Map();    // 已经取回来的改动对比，重画时不用再取
const errors = new Map();   // 每个任务最近一次操作的报错
const openFiles = new Set();

/**
 * “让 AI 做”的按钮。已经交给 AI、还没处理完的不能再交一次。
 * 待办里只有决定要做的才有；fresh 为 true 时，还只是想法的也能直接交出去。
 */
export function jobButton(idea, context, fresh = false) {
  if (!["todo", "doing", ...(fresh ? ["idea"] : [])].includes(idea.status)) return undefined;
  if (context.data.jobs.some((job) => job.idea_id === idea.id && job.status !== "applied")) return undefined;
  return button(s.start, async () => {
    if (!context.data.board.folder && !await chooseFolder(context)) return;
    openStart(idea, context);
  }, "primary");
}

/** 选谁来做，记住上次选的。返回的内容直接发给后台。 */
export function chosenWorker({ workers }) {
  const model = workers.find(({ id }) => id === localStorage.getItem(WORKER_KEY)) ?? workers[0];
  return { model: model.id, effort: effortFor(model, "work") };
}

/** 选谁来做，下面写清楚文件会发给谁、用谁的额度。id 是先选中谁，默认是上次选的。value 直接发给后台。 */
export function workerPicker(context, id = chosenWorker(context).model) {
  const note = el("p", "muted small");
  const explain = (chosen) => {
    const { provider } = context.workers.find((one) => one.id === chosen);
    note.textContent = s.privacy(t.companies[provider], s.plans[provider]) + (provider === "gemini" ? s.geminiPrivacy : "") + (context.noGpt ? s.noGpt[context.noGpt] : "");
  };
  const picker = modelPicker({
    models: context.workers, place: "work", id,
    onChange: (chosen) => { localStorage.setItem(WORKER_KEY, chosen.id); explain(chosen.id); },
  });
  const row = el("div", "worker");
  row.append(...picker.nodes);
  explain(id);
  return { nodes: [field(s.worker, row), note], get value() { return { model: picker.value.id, effort: picker.value.effort }; } };
}

/** 弹出系统的选文件夹窗口。返回是否已经选好，选不成时说明原因。 */
export async function chooseFolder(context) {
  try {
    return await context.chooseFolder();
  } catch (error) {
    const row = el("div", "row end");
    row.append(button(t.boards.close, () => dialog.close(), "primary"));
    const dialog = openDialog(s.folder, el("p", "error", errorText(error)), row);
    return false;
  }
}

function openStart(idea, context) {
  const extra = textInput("", 10000, 4, s.extraPlaceholder);
  const worker = workerPicker(context);
  openForm(s.startTitle(idea.text), [
    el("p", "muted", s.how(context.maxRunning)),
    field(s.extra, extra),
    ...worker.nodes,
  ], () => context.act("jobs", { idea: idea.id, ...worker.value, text: extra.value }), s.go);
}

/** “进展”里正在处理的任务，一件一张卡片。 */
export const renderJobs = (context) => context.data.jobs.map((job) => card(job, context));

/** 现在怎么样了。停下来问用户的，单独算一种。 */
export const stateOf = (job) => (job.asking ? "asking" : job.status);

export const stepText = ({ kind, detail }) => s.steps[kind](detail);

const stepRows = ({ steps }) =>
  (steps.length ? steps.slice(-SHOWN_STEPS).map((step) => el("li", "", stepText(step))) : [el("li", "", s.preparing)]);

/** 只换掉正在做的那几步，不重画整张卡片，免得打断用户点按钮。 */
export const updateSteps = (job) =>
  document.querySelector(`[data-job="${job.id}"] .steps`)?.replaceChildren(...stepRows(job));

// ---------- 历史版本 ----------

const versionName = ({ kind, title }) => s.versionKinds[kind](kind === "restore" ? shortTime(title) : title);

/** “进展”下半部分：每次采用、撤销、退回留下的版本。 */
export function renderVersions(context) {
  const list = el("ol", "versions");
  const error = el("p", "error");
  for (const version of context.data.versions) {
    const row = el("li");
    const text = el("div", "text");
    text.append(el("strong", "", versionName(version)), el("span", "muted", shortTime(version.created_at)));
    const back = button(s.goBack, async () => {
      back.disabled = true;
      error.textContent = "";
      try {
        const { changes } = await context.act(`versions/${version.id}/preview`);
        if (changes.length) confirmBack(version, changes, context);
        else error.textContent = s.alreadyThere;
      } catch (failure) {
        error.textContent = errorText(failure);
      }
      back.disabled = false;
    });
    row.append(text, back);
    list.append(row);
  }
  return [el("h3", "", s.versionsTitle), el("p", "muted", s.versionsNote), error, list];
}

function confirmBack(version, changes, context) {
  const list = el("ul", "changed-files");
  // 退回时这些文件会怎么变：版本里有、现在没有的，会重新出现。
  list.append(...changes.slice(0, 30).map(({ path, kind }) => {
    const item = el("li");
    item.append(el("span", "text", path), el("span", `muted is-${kind}`, s.backKinds[kind]));
    return item;
  }));
  if (changes.length > 30) list.append(el("li", "muted", s.more(changes.length - 30)));
  const pending = context.data.jobs.filter(({ status }) => status !== "applied").length;
  openForm(s.backTitle(shortTime(version.created_at)), [
    el("p", "", versionName(version)), el("p", "muted", s.backNote(changes.length)), list,
    ...(pending ? [el("p", "muted", s.backPending(pending))] : []),
  ], async () => {
    try {
      await context.act(`versions/${version.id}/restore`);
    } catch (failure) {
      if (failure.files) failure.files[failure.files.length - 1] += s.conflictHints.restore;
      throw failure;
    }
  }, s.goBack);
}

function card(job, context) {
  const node = el("article", `job is-${stateOf(job)}`);
  node.dataset.job = job.id;
  const head = el("div", "job-head");
  head.append(el("strong", "", job.title), el("span", "muted", `${context.modelName(job.model)} · ${s.statuses[stateOf(job)]}`));
  node.append(head);

  const error = el("p", "error act-error", errors.get(job.id) ?? "");
  const act = (action, label, className, body) => button(label, async (event) => {
    const { target } = event;
    target.disabled = true;
    errors.delete(job.id);
    error.textContent = "";
    try {
      await context.act(`jobs/${job.id}/${action}`, body);
    } catch (failure) {
      // 采用时撞车的，卡片会重画，里面写着是哪些文件、怎么办，不用再报一遍。
      if (action === "apply" && failure.files) return;
      // 后台的变化会让卡片重画，所以把报错也记下来，显示在现在的那张上。
      errors.set(job.id, errorText(failure) + (failure.files ? s.conflictHints[action] : ""));
      const shown = document.querySelector(`[data-job="${job.id}"] > .error.act-error`) ?? error;
      shown.textContent = errors.get(job.id);
    }
    target.disabled = false;
  }, className);
  /** 写几句话给它。say 是插话，continue 是接着做。 */
  const write = (action, title, label, { text = "", placeholder = s.againPlaceholder, hint, required = false } = {}) => {
    const request = textInput(text, 10000, 5, placeholder);
    request.required = required;
    openForm(title, [field(label, request), ...(hint ? [el("p", "muted small", hint)] : [])], async () => {
      await context.act(`jobs/${job.id}/${action}`, { text: request.value });
      forget(job.id);
    }, action === "say" ? s.saySend : s.go);
  };
  const openAgain = (title, text = "") => write("continue", title, s.again, { text });
  const again = (label, title) => button(label, () => openAgain(title));
  /** 没做成，换一个 AI 接着做。先选中别家的，多半是这一家的额度用完了。 */
  const swap = () => {
    const providerOf = (id) => context.workers.find((one) => one.id === id)?.provider;
    const other = context.workers.find(({ provider }) => provider !== providerOf(job.model));
    const worker = workerPicker(context, other?.id);
    const request = textInput("", 10000, 4, s.againPlaceholder);
    openForm(s.swapTitle, [el("p", "muted", s.swapHint), ...worker.nodes, field(s.again, request)], async () => {
      await context.act(`jobs/${job.id}/continue`, { ...worker.value, text: request.value });
      forget(job.id);
    }, s.go);
  };
  const row = el("div", "row job-actions");

  if (job.status === "running") {
    forget(job.id); // 重新开始做了，之前看过的对比和报错都作废
    const steps = el("ul", "steps");
    steps.append(...stepRows(job));
    const { request } = job.turns.at(-1);
    if (job.turns.length > 1 && request) node.append(el("p", "muted said", s.youSaid(request)));
    node.append(steps);
    row.append(
      button(s.say, () => write("say", s.say, s.sayLabel, { placeholder: s.sayPlaceholder, hint: s.sayHint, required: true })), act("stop", t.stop),
    );
  } else if (job.asking) {
    const { text, note, options } = job.asking;
    if (note) {
      const body = el("div", "body");
      body.innerHTML = renderMarkdown(note);
      node.append(body);
    }
    node.append(el("p", "question", text));
    const answers = el("div", "row answers");
    answers.append(
      ...options.map((option) => act("continue", option, "", { text: option })),
      act("continue", s.youDecide, "", { text: s.youDecideText }),
      button(s.ownAnswer, () => write("continue", text, s.ownAnswerLabel, { placeholder: s.ownAnswerPlaceholder, required: true })),
    );
    node.append(answers);
    row.append(button(t.crew.discuss, () => context.discuss(t.crew.discussText(text)), "link"));
  } else {
    if (job.status === "stopped") node.append(el("p", "error", job.error ? errorText(new Error(job.error)) : s.stoppedByYou));
    else {
      const body = el("div", "body");
      body.innerHTML = renderMarkdown(summaryOf(job));
      node.append(body);
    }
    const tryout = renderTryout(job, context, { act, fix: (text) => openAgain(s.reviseTitle, text) });
    if (job.status === "ready") {
      node.append(job.changes.length ? files(job, context) : el("p", "muted", s.noChanges), ...tryout.notes);
      if (job.overlap.length) {
        node.append(el("p", "error", s.clash(job.overlap.join("、"))), el("p", "muted", s.clashHint));
        row.append(act("merge", s.merge, "primary"), act("apply", s.applyAgain));
      } else if (job.changes.length) row.append(act("apply", s.apply, "primary"));
      row.append(...tryout.buttons, again(s.revise, s.reviseTitle), act("reveal", s.reveal));
    } else if (job.status === "stopped") {
      node.append(...tryout.notes);
      row.append(again(s.resume, s.resumeTitle), ...(job.error ? [button(s.swap, swap)] : []), ...tryout.buttons);
    } else {
      node.append(el("p", "muted", job.self ? s.appliedSelf : s.applied));
      if (job.overlap.length) node.append(el("p", "muted", s.merged(job.overlap.join("、"))));
      row.append(act("undo", s.undo), act("dismiss", s.dismiss));
    }
  }
  if (job.status === "ready" || job.status === "stopped") {
    row.append(button(s.discard, async () => {
      if (!await ask(s.discardConfirm, s.discard)) return;
      try {
        await context.act(`jobs/${job.id}/discard`);
        forget(job.id);
      } catch (failure) {
        error.textContent = errorText(failure);
      }
    }, "link delete"));
  }
  for (const { id, kind, title } of context.data.problems.filter((item) => item.job_id === job.id && item.status === "open")) {
    const line = el("p", "reported");
    line.append(el("span", "", `${t.crew.kinds[kind]}：${title}`), button(s.toProblem, () => context.goToProblem(id), "link"));
    node.append(line);
  }
  node.append(error, row);
  return node;
}

/** 最近一次的总结。最近是在处理撞车的话，连同之前那次一起给，不然看不到这件事本身做了什么。 */
function summaryOf({ turns }) {
  const start = turns.findLastIndex(({ summary, merge }) => summary && !merge);
  return turns.slice(Math.max(start, 0)).map(({ summary, merge }) => (summary && merge ? `**${s.mergedTitle}** ${summary}` : summary))
    .filter(Boolean).join("\n\n");
}

function forget(jobId) {
  errors.delete(jobId);
  for (const store of [diffs, openFiles]) {
    for (const key of [...store.keys()]) if (key.startsWith(jobId)) store.delete(key);
  }
}

function files(job, context) {
  const box = el("div", "files");
  box.append(el("p", "muted", s.files(job.changes.length)));
  for (const { path, kind } of job.changes) {
    const key = `${job.id}/${job.turns.length}/${path}`;
    const node = el("details");
    const summary = el("summary");
    summary.append(el("span", "text", path), el("span", `muted is-${kind}`, s.kinds[kind]));
    const content = el("div");
    node.append(summary, content);
    const load = async () => {
      if (!diffs.has(key)) {
        content.textContent = s.loading;
        try {
          diffs.set(key, (await context.act(`jobs/${job.id}/diff`, { path })).diff);
        } catch (error) {
          content.textContent = errorText(error);
          return;
        }
      }
      content.replaceChildren(diffView(diffs.get(key)));
    };
    node.open = openFiles.has(key);
    if (node.open) load();
    node.addEventListener("toggle", () => {
      if (node.open === openFiles.has(key)) return;
      if (!node.open) return void openFiles.delete(key);
      openFiles.add(key);
      load();
    });
    box.append(node);
  }
  return box;
}

function diffView(diff) {
  if (!diff) return el("p", "muted", s.noPreview);
  const view = el("pre", "diff");
  // 从第一行开始的，前面没有省略内容，不用标出来。
  const lines = diff.replace(/^@@ -[01](,\d+)? .*\n/, "").replace(/\n$/, "").split("\n");
  view.append(...lines.map((line) => {
    const kind = { "+": "plus", "-": "minus", "@": "place" }[line[0]] ?? "";
    return el("span", kind, kind === "place" ? "⋯" : line);
  }));
  return view;
}
