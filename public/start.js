// “新的一件事”：选好项目和 AI，说一句就动手，不用先有待办。
import { openComposer } from "/composer.js";
import { errorText, field, openForm, tell, textInput } from "/dialog.js";
import { box, button, el, icon, postJson } from "/dom.js";
import { chosenWorker, keepWorker, privacyOf } from "/jobs.js";
import { menuRow, openMenuFrom, pickButton, workerPick } from "/pick.js";
import t from "/strings.zh.js";

const s = t.start;
const page = document.getElementById("start");
const PROJECT_KEY = "jianshi.project";
const draft = { text: "", images: [] }; // 写了一半的，换到别的页面再回来还在

let redraw = () => {};
/** 项目变了，或者换了能用的 AI：重画选项目、选 AI 那两个按钮。 */
export const redrawStart = () => { if (!page.hidden) redraw(); };

/** app：{ state, refresh, openWork, isHere }，都由 app.js 给。board 是先替用户选好哪个项目。 */
export function showStart(app, board) {
  if (board) localStorage.setItem(PROJECT_KEY, board);
  let trouble = "";
  const boards = () => app.state().boards;
  /** 上次用的那个；没有就是最近动过的。 */
  const project = () => boards().find(({ id }) => id === localStorage.getItem(PROJECT_KEY)) ?? boards()[0];
  const providerOf = (model) => app.state().workers.find(({ id }) => id === model)?.provider;

  const projects = pickButton(s.project);
  const openProjects = openMenuFrom(projects.node, s.project, (close) => [
    ...(boards().length ? [box("menu-group", ...boards().map(({ id, topic }) => menuRow(topic, () => {
      localStorage.setItem(PROJECT_KEY, id);
      close();
      trouble = "";
      redraw();
    }, { mark: icon("fold"), current: id === project()?.id })))] : []),
    box("menu-group", menuRow(s.create, () => { close(); create(); }, { mark: icon("plus") })),
  ]);

  /** 只建项目，不开讨论，也不用 AI。 */
  function create() {
    const name = textInput("", 200, 0, s.namePlaceholder);
    name.required = true;
    openForm(s.createTitle, [field(s.name, name, s.nameHint)], async () => {
      const { id } = await postJson("/api/boards", { topic: name.value, background: "" });
      localStorage.setItem(PROJECT_KEY, id);
      await app.refresh();
      redraw();
    }, s.createGo);
  }

  const pick = workerPick({
    workers: () => app.state().workers, name: (id) => app.state().models.find((one) => one.id === id)?.name ?? id, value: chosenWorker(app.state()),
    onChange: ({ model }) => { keepWorker(model); redraw(); },
    foot: () => (app.state().noGpt ? [t.jobs.noGpt[app.state().noGpt]] : []),
  });

  /** 返回派出去了没有。 */
  async function send({ text, images }) {
    trouble = "";
    const board = project();
    if (!board) {
      trouble = s.pickFirst;
      redraw();
      openProjects();
      return false;
    }
    try {
      // 第一次用这个项目，先选它在哪个文件夹。
      if (!board.folder && !(await postJson(`/api/boards/${board.id}/folder`, {})).board.folder) {
        trouble = s.noFolder;
        redraw();
        return false;
      }
      const { id } = await postJson(`/api/boards/${board.id}/jobs`, { ...pick.value, text, images });
      localStorage.setItem(PROJECT_KEY, board.id);
      await app.refresh().catch(() => {});
      if (app.isHere()) app.openWork(board.id, id);
      return true;
    } catch (failure) {
      trouble = errorText(failure);
      redraw();
      return false;
    }
  }

  const composer = openComposer({ draft, left: [projects.node], right: [pick.node], onSend: send, onEdit: () => { if (trouble) { trouble = ""; redraw(); } } });
  redraw = () => {
    const { workers } = app.state();
    if (!workers.some(({ id }) => id === pick.value.model)) pick.set(chosenWorker(app.state()));
    const { model } = pick.value;
    const provider = providerOf(model);
    projects.write(icon("fold"), el("span", "text", project()?.topic ?? s.project));
    composer.note.replaceChildren(s.note(t.companies[provider], t.jobs.plans[provider]),
      button(s.more, () => tell(privacyOf(model, { ...app.state(), wide: Boolean(project()?.wide) })), "link"));
    composer.update({ at: model, placeholder: s.placeholder, noPictures: provider === "gemini" ? t.errors.job_image : "", trouble });
  };
  page.replaceChildren(el("div", "top"), box("start-box", el("h1", "", s.title), composer.node));
  page.ondrop = composer.drop;
  redraw();
  composer.fit();
  composer.input.focus();
}
