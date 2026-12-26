// 派给 AI 的事：交代任务、“进展”里的卡片、历史版本。每件事的对话和成品在 bench.js。
import { ask, errorText, field, openDialog, openForm, textInput } from "/dialog.js";
import { button, el, shortTime } from "/dom.js";
import { renderMarkdown } from "/markdown.js";
import { base64Of } from "/images.js";
import { effortFor, modelPicker } from "/models.js";
import t from "/strings.zh.js";
import { installNotes, openProject } from "/tryout.js";

const s = t.jobs;
const WORKER_KEY = "jianshi.worker";
const SHOWN_STEPS = 6;

/** 每件事最近一次操作的报错。后台的变化会让页面重画，所以记下来；又做了一次之后就不算数了。 */
const errors = new Map();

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
export const keepWorker = (model) => localStorage.setItem(WORKER_KEY, model);

/** 选这个型号来做的话，文件发给谁、用谁的额度、它碰得到哪里、能不能上网（见后台的 wide.ts）。wide 是这个项目开没开“放开干活”。 */
export function privacyOf(id, { workers, wide, claudeOwn, online, noGpt }) {
  const { provider } = workers.find((one) => one.id === id);
  const reach = provider === "claude" && claudeOwn ? "own" : wide ? "wide" : online[provider] ? "online" : "usual";
  return s.privacy(t.companies[provider], s.plans[provider], reach) + (provider === "gemini" ? s.geminiPrivacy : "") + (noGpt ? s.noGpt[noGpt] : "");
}
/** 平时动手就能上网的有哪几家。 */
export const onlineNames = (online) => Object.keys(online).filter((provider) => online[provider]).map((provider) => t.makers[provider]);

/** 选谁来做，下面写清楚文件会发给谁、用谁的额度。id 是先选中谁，默认是上次选的。value 直接发给后台。 */
export function workerPicker(context, id = chosenWorker(context).model) {
  const note = el("p", "muted small");
  const explain = (chosen) => { note.textContent = privacyOf(chosen, { ...context, wide: context.data.wide }); };
  const picker = modelPicker({
    models: context.workers, place: "work", id,
    onChange: (chosen) => { keepWorker(chosen.id); explain(chosen.id); },
  });
  const row = el("div", "worker");
  row.append(...picker.nodes);
  explain(id);
  return { nodes: [field(s.worker, row), note], get value() { return { model: picker.value.id, effort: picker.value.effort }; } };
}

/** 派活时先说好：要用依赖就直接装。每次都要自己勾，不记住。能上网的自己会装，不用问；三家都会自己装，就不摆出来。 */
export function installSwitch({ data, claudeOwn, online }) {
  const selves = [...(claudeOwn ? [t.makers.claude] : []), ...onlineNames(online)];
  if (data.wide || selves.length === 3) return { nodes: [], value: {} };
  const input = el("input");
  input.type = "checkbox";
  const label = el("label", "switch");
  label.append(input, el("span", "", s.mayInstall));
  return { nodes: [label, el("p", "muted small", s.mayInstallNote + (selves.length ? s.mayInstallSelf(selves) : ""))], get value() { return { install: input.checked }; } };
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
  const install = installSwitch(context);
  openForm(s.startTitle(idea.text), [
    el("p", "muted", s.how(context.maxRunning)),
    field(s.extra, extra),
    ...worker.nodes,
    ...install.nodes,
  ], async () => {
    const { id } = await context.act("jobs", { idea: idea.id, ...worker.value, ...install.value, text: extra.value });
    context.goToJob(id);
  }, s.go);
}

/** “进展”里正在处理的任务，一件一张卡片。 */
export const renderJobs = (context) => context.data.jobs.map((job) => card(job, context));

/** 停下来要装依赖，在等用户点头。理由可能是空的。 */
export const isWanting = ({ wants }) => typeof wants === "string";
/** 采用之后，又从历史版本退回过：改动不一定还在项目里，它自己的“退回”也用不了了。 */
export const isRestored = ({ status, turns }) => status === "applied" && Boolean(turns.at(-1).restored);
/** 现在怎么样了。停下来问用户的，单独算一种。 */
export const stateOf = (job) => (job.asking || job.pending || isWanting(job) ? "asking" : job.status);

export const stepText = ({ kind, detail }) => s.steps[kind](detail);
/** 做过的步骤，不算它中途说的话。 */
export const doneSteps = ({ steps }) => steps.filter(({ kind }) => !["say", "ask", "reply"].includes(kind));

const stepRows = (job) => {
  const steps = doneSteps(job);
  return steps.length ? steps.slice(-SHOWN_STEPS).map((step) => el("li", "", stepText(step))) : [el("li", "", s.preparing)];
};

/** 只换掉正在做的那几步，不重画整张卡片，免得打断用户点按钮。 */
export const updateSteps = (job) =>
  document.querySelector(`[data-job="${job.id}"] .steps`)?.replaceChildren(...stepRows(job));

// ---------- 对一件事的操作，卡片和它的对话页共用 ----------

export const errorOf = ({ id, turns }) => (errors.get(id)?.turn === turns.length ? errors.get(id).text : "");

/** 返回做成了没有。没做成的，原因由 errorOf 给出。 */
export async function operate(job, context, action, body) {
  errors.delete(job.id);
  try {
    await context.act(`jobs/${job.id}/${action}`, body);
    return true;
  } catch (failure) {
    // 采用时撞车的，页面上会写着是哪些文件、怎么办，不用再报一遍。
    if (action !== "apply" || !failure.files) {
      errors.set(job.id, { turn: job.turns.length, text: errorText(failure) + (failure.files ? s.conflictHints[action] : "") });
    }
    context.redraw();
    return false;
  }
}

/** 做一个按钮，点了就去做，做的时候不能再点。 */
export const actButton = (job, context) => (action, label, className, body) => button(label, async ({ target }) => {
  target.disabled = true;
  await operate(job, context, action, body);
  target.disabled = false;
}, className);

/** 换一个 AI 接着做。先选中别家的，多半是这一家的额度用完了。text 和 images 是用户已经写了的。 */
export function swapWorker(job, context, { text = "", images = [], done = () => {} } = {}) {
  const providerOf = (id) => context.workers.find((one) => one.id === id)?.provider;
  const other = context.workers.find(({ provider }) => provider !== providerOf(job.model));
  const worker = workerPicker(context, other?.id);
  const request = textInput(text, 10000, 4, s.againPlaceholder);
  openForm(s.swapTitle, [
    el("p", "muted", s.swapHint), ...worker.nodes, field(s.again, request), ...(images.length ? [el("p", "muted small", s.withPictures(images.length))] : []),
  ], async () => {
    await context.act(`jobs/${job.id}/continue`, { ...worker.value, text: request.value, images: images.map(base64Of) });
    done();
  }, s.go);
}

/** 不要了：连对话和副本一起删，所以先问一句。 */
export const discardButton = (job, context, className = "link delete") => button(s.discard, async () => {
  const before = job.turns.some(({ applied, restored }) => applied !== undefined && !restored);
  if (await ask(s.discardConfirm + (before ? s.discardBefore : ""), s.discard)) operate(job, context, "discard");
}, className);

/** 已经采用的，收起来：对话和副本也会删掉，所以先问一句。 */
export const dismissButton = (job, context, className = "") => button(s.dismiss, async () => {
  if (await ask(isRestored(job) ? s.dismissRestored : s.dismissConfirm, s.dismiss)) operate(job, context, "dismiss");
}, className);

/** 做完的，一共用了多久。以前没记时间的是空的。 */
export const spentOf = ({ status, spent }) => ((status === "ready" || status === "applied") && spent !== null ? s.spent(Math.floor(spent / 60_000)) : "");

/** 用哪个型号、现在怎么样、用了多久。 */
const factsOf = (job, context) =>
  [context.modelName(job.model), job.turns.at(-1).wide && t.wide.title, s.statuses[stateOf(job)], spentOf(job)].filter(Boolean).join(" · ");

/** 停下来的原因。 */
export const reasonOf = ({ error }) => (error ? errorText(new Error(error)) : s.stoppedByYou);

export function markdown(text) {
  const body = el("div", "body");
  body.innerHTML = renderMarkdown(text);
  return body;
}

/** 它问的问题下面，点一下就能回答的那几个。 */
export const answerButtons = ({ asking: { options } }, act) => [
  ...options.map((option) => act("continue", option, "", { text: option })),
  act("continue", s.youDecide, "", { text: s.youDecideText }),
];
/** 它要先装依赖：点头，或者不装。 */
export const installButtons = (act) => [
  act("continue", s.installAndGo, "primary", { install: true }), act("continue", s.goWithout, "", { install: false }),
];

/** 几个问题一起问、或者能选几个的，用户已经选了哪些。后台一有变化就会重画，所以记在外面。 */
const picked = new Map();

/** 做到一半停下来问的那一件：选答案，或者点头。按下去它就接着做，不用重新开始。 */
export function pendingNodes(job, context) {
  const { id, kind, ...ask } = job.pending;
  const act = actButton(job, context);
  const answers = (...buttons) => {
    const row = el("div", "row answers");
    row.append(...buttons);
    return row;
  };
  if (kind === "permit") {
    const { why, title, detail } = ask;
    return [
      el("p", "question", s.pending.why[why]), ...(title ? [el("p", "", title)] : []), ...(detail ? [el("pre", "raw", detail)] : []), el("p", "muted small", s.pending.hint),
      answers(act("answer", s.pending.refuse, "", { answer: { id, allow: false } }), act("answer", s.pending.allow, "", { answer: { id, allow: true } })),
    ];
  }
  const { questions } = ask;
  const reply = (list) => ({ answer: { id, allow: true, answers: list } });
  const optionRow = (make) => ({ label, note }) => {
    const row = el("div", "option");
    row.append(make(label), ...(note ? [el("span", "muted small", note)] : []));
    return row;
  };
  // 只有一个问题、只选一个的，点一下就算答了。
  if (questions.length === 1 && !questions[0].many) {
    const [{ text, options }] = questions;
    return [el("p", "question", text), ...options.map(optionRow((label) => act("answer", label, "", reply([label])))), answers(act("answer", s.youDecide, "", reply([s.youDecideText])))];
  }
  if (!picked.has(id)) picked.set(id, questions.map(() => []));
  const chosen = picked.get(id);
  const done = button(s.pending.done, async () => {
    done.disabled = true;
    if (await operate(job, context, "answer", reply(chosen.map((list) => list.join("、"))))) picked.delete(id);
    else check();
  }, "primary");
  const check = () => { done.disabled = chosen.some((list) => !list.length); };
  const parts = questions.map(({ text, options, many }, i) => {
    const part = el("div", "options");
    const buttons = [];
    const paint = () => { for (const one of buttons) one.setAttribute("aria-pressed", String(chosen[i].includes(one.textContent))); };
    part.append(el("p", "question", text), ...(many ? [el("p", "muted small", s.pending.many)] : []), ...options.map(optionRow((label) => {
      const one = button(label, () => {
        const on = chosen[i].includes(label);
        chosen[i] = many ? (on ? chosen[i].filter((item) => item !== label) : [...chosen[i], label]) : [label];
        paint();
        check();
      });
      buttons.push(one);
      return one;
    })));
    paint();
    return part;
  });
  check();
  return [...parts, answers(done, act("answer", s.youDecide, "", reply(questions.map(() => s.youDecideText))))];
}

/** 打开项目现在的样子。没选文件夹、或者改的是渐识渐行自己时没有。 */
export const openedButton = (context) => (context.data.opened ? [button(s.opened.look, () => { context.goToOpened(); openProject(context); }, "primary")] : []);

/** 做的时候发现的问题，去讨论里处理。 */
export const reportedBy = (job, context) => context.data.problems.filter((item) => item.job_id === job.id && item.status === "open").map(({ id, kind, title }) => {
  const line = el("p", "reported");
  line.append(el("span", "", `${t.crew.kinds[kind]}：${title}`), button(s.toProblem, () => context.goToProblem(id), "link"));
  return line;
});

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

/** 看个大概，做最要紧的决定。来回说、看成品、看改动，点标题进它的对话。 */
function card(job, context) {
  const node = el("article", `job is-${stateOf(job)}`);
  node.dataset.job = job.id;
  const act = actButton(job, context);
  const go = (label, more, className) => button(label, () => context.goToJob(job.id, more), className);
  const head = el("div", "job-head");
  head.append(go(job.title, {}, "job-title"), el("span", "muted", factsOf(job, context)));
  node.append(head);
  const row = el("div", "row job-actions");
  const answers = (...buttons) => {
    const line = el("div", "row answers");
    line.append(...buttons, go(s.ownAnswer, { focus: true }));
    return line;
  };

  if (job.status === "running") {
    const steps = el("ul", "steps");
    steps.append(...stepRows(job));
    const { request } = job.turns.at(-1);
    if (job.turns.length > 1 && request) node.append(el("p", "muted said", s.youSaid(request)));
    node.append(steps, ...(job.pending ? pendingNodes(job, context) : []));
    row.append(go(job.pending ? s.ownAnswer : s.say, { focus: true }), act("stop", t.stop));
  } else if (job.asking) {
    const { text, note } = job.asking;
    node.append(...(note ? [markdown(note)] : []), el("p", "question", text), answers(...answerButtons(job, act)));
    row.append(button(t.crew.discuss, () => context.discuss(t.crew.discussText(text)), "link"));
  } else if (isWanting(job)) {
    node.append(...(job.wants ? [markdown(job.wants)] : []), el("p", "question", s.wants), ...(job.tryout ? installNotes(job.tryout) : []), answers(...installButtons(act)));
  } else if (job.status === "stopped") {
    node.append(el("p", "error", reasonOf(job)));
    row.append(go(s.resume, { focus: true }), ...(job.error ? [button(s.swap, () => swapWorker(job, context))] : []));
  } else {
    node.append(markdown(summaryOf(job)));
    if (job.status === "ready") {
      node.append(el("p", "muted", job.changes.length ? s.changed(job.changes.length) : s.noChanges));
      if (job.overlap.length) {
        node.append(el("p", "error", s.clash(job.overlap.join("、"))), el("p", "muted", s.clashHint));
        row.append(act("merge", s.merge, "primary"), act("apply", s.applyAgain));
      } else if (job.changes.length) row.append(act("apply", s.apply, "primary"));
      if (job.tryout?.way) row.append(go(s.tryout.preview, { preview: true }));
      row.append(go(s.revise, { focus: true }));
    } else {
      const back = isRestored(job);
      node.append(el("p", "muted", back ? s.restored : job.self ? s.appliedSelf : s.applied));
      if (job.overlap.length) node.append(el("p", "muted", s.merged(job.overlap.join("、"))));
      row.append(...openedButton(context), ...(back ? [] : [act("undo", s.undo)]), dismissButton(job, context));
    }
  }
  if (job.status === "ready" || job.status === "stopped") row.append(discardButton(job, context));
  node.append(...reportedBy(job, context), el("p", "error", errorOf(job)), row);
  return node;
}

/** 最近一次的总结。最近是在处理撞车的话，连同之前那次一起给，不然看不到这件事本身做了什么。 */
function summaryOf({ turns }) {
  const start = turns.findLastIndex(({ summary, merge }) => summary && !merge);
  return turns.slice(Math.max(start, 0)).map(summaryText).filter(Boolean).join("\n\n");
}

/** 一次的总结。是在处理撞车的，开头写明。 */
export const summaryText = ({ summary, merge }) => (summary && merge ? `**${s.mergedTitle}** ${summary}` : summary);
