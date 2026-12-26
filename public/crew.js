// 讨论页里“后面在干活的 AI”：谁在忙什么、报告了什么问题、当场派人去处理。
import { errorText, field, openForm, textInput } from "/dialog.js";
import { button, el } from "/dom.js";
import { chosenWorker, doneSteps, installSwitch, isWanting, stateOf, stepText, workerPicker } from "/jobs.js";
import t from "/strings.zh.js";

const s = t.crew;
const ORDER = ["asking", "running", "ready", "stopped"];

// ---------- 谁在忙什么 ----------

function progress(job) {
  if (job.asking) return s.asking(job.asking.text);
  if (isWanting(job)) return s.wants;
  if (job.pending) return job.pending.kind === "questions" ? s.asking(job.pending.questions[0]?.text ?? "") : s.permit;
  if (job.status === "running") {
    const step = doneSteps(job).at(-1);
    return step ? stepText(step) : t.jobs.preparing;
  }
  if (job.status === "ready") return job.overlap.length ? s.clash : s.ready;
  return job.error ? errorText(new Error(job.error)) : s.stopped;
}

/** box 是一个 details，展开还是收起由用户决定，重画时不变。 */
export function renderCrew(box, context) {
  const jobs = ORDER.flatMap((status) => context.data.jobs.filter((job) => stateOf(job) === status));
  box.hidden = !jobs.length;
  const counts = ORDER.map((status) => [status, jobs.filter((job) => stateOf(job) === status).length]);
  const rows = el("div", "crew-rows");
  rows.append(...jobs.map((job) => {
    const row = button("", () => context.goToJob(job.id), `crew-row is-${stateOf(job)}`);
    row.dataset.crew = job.id;
    row.append(el("strong", "", job.title), el("span", "muted", progress(job)));
    return row;
  }));
  box.replaceChildren(el("summary", "", counts.filter(([, n]) => n).map(([status, n]) => s.counts[status](n)).join(" · ")), rows);
}

/** 只换掉正在做的那一步，不重画别的，免得打断用户点按钮。 */
export function updateCrew(job) {
  const node = document.querySelector(`[data-crew="${job.id}"] .muted`);
  if (node) node.textContent = progress(job);
}

// ---------- 报告的问题 ----------

/** 讨论里的一条问题。 */
export function problemCard(problem, context) {
  const { id, kind, title, detail, source, model, status, handler_id } = problem;
  const jobs = context.data.jobs;
  const reporter = jobs.find((job) => job.id === problem.job_id);
  const handler = jobs.find((job) => job.id === handler_id);
  const node = el("article", `problem is-${status}`);
  node.append(el("div", "who", s.from(context.modelName(model), source)), el("strong", "", title));
  if (detail) node.append(el("p", "", detail));

  const error = el("p", "error");
  const row = el("div", "row problem-actions");
  const act = (label, action, className) => button(label, async (event) => {
    const { target } = event;
    target.disabled = true;
    error.textContent = "";
    try {
      await context.act(`problems/${id}/${action}`, action === "send" ? chosenWorker(context) : {});
    } catch (failure) {
      error.textContent = errorText(failure);
      target.disabled = false;
    }
  }, className);

  // “做不下去”和“要你决定”，在原来那份副本里接着做；别的毛病另派一个。
  const same = kind !== "found" && reporter && reporter.status !== "applied";
  const withWords = (label, className) => button(label, () => {
    const worker = same ? null : workerPicker(context);
    const install = same ? null : installSwitch(context);
    const text = textInput("", 10000, 4, kind === "decide" ? s.answerPlaceholder : s.wordsPlaceholder);
    text.required = kind === "decide";
    openForm(title, [
      ...(detail ? [el("p", "muted", detail)] : []),
      field(kind === "decide" ? s.answer : s.words, text),
      ...(worker?.nodes ?? [el("p", "muted small", s.sameCopy(context.modelName(reporter.model)))]),
      ...(install?.nodes ?? []),
    ], () => context.act(`problems/${id}/send`, { ...(worker?.value ?? chosenWorker(context)), ...install?.value, text: text.value }), t.jobs.go);
  }, className);

  if (status === "open") {
    const main = kind === "decide" ? [withWords(s.answer, "primary")] : [act(s.send, "send", "primary"), withWords(s.sendWith)];
    if (same && reporter.status === "running") {
      main.forEach((item) => { item.disabled = true; });
      row.append(...main, el("span", "muted", s.wait));
    } else row.append(...main);
    row.append(button(s.discuss, () => context.discuss(s.discussText(title)), "link"), act(s.drop, "drop", "link"));
  } else if (status === "dropped") {
    row.append(el("span", "muted", s.dropped), act(s.reopen, "reopen", "link"));
  } else {
    row.append(el("span", "muted", status === "done" ? s.done : s.handling[handler && stateOf(handler)] ?? s.handling.running));
    if (handler) row.append(button(s.look, () => context.goToJob(handler.id), "link"));
  }
  node.append(error, row);
  // 用颜色之外的方式也能看出是哪一种。
  node.querySelector(".who").append(el("span", `kind is-${kind}`, s.kinds[kind]));
  return node;
}

/** 有变化才重画讨论，免得打断用户选文字。 */
export const problemKey = (problem, { jobs }) =>
  JSON.stringify([problem, ...[problem.job_id, problem.handler_id].map((id) => jobs.find((job) => job.id === id)).map((job) => job && stateOf(job))]);
