// “项目”页面：和几位 AI 轮流讨论，点子记成思维导图和待办（同一份数据的两种看法），
// 派出去的 AI 做得怎么样在“进展”，文件夹和说明在“项目设置”。每件派出去的事有自己的对话（bench.js），也由这里打开。
import { openBench } from "/bench.js";
import { problemCard, problemKey, renderCrew, updateCrew } from "/crew.js";
import { ask, errorText, field, openDialog, openForm, textInput } from "/dialog.js";
import { api, button, el, postJson, readEvents, shortTime } from "/dom.js";
import { chooseFolder, jobButton, onlineNames, renderJobs, renderVersions, stateOf, updateSteps } from "/jobs.js";
import { renderMarkdown } from "/markdown.js";
import { effortFor, modelPicker } from "/models.js";
import { closeMenu } from "/pick.js";
import { settingRow, showGeminiHelp } from "/settings.js";
import t from "/strings.zh.js";
import { renderOpened } from "/tryout.js";

const s = t.boards;
const page = document.getElementById("board");
const SEATS_KEY = "jianshi.seats";
const SUMMARY_KEY = "jianshi.summary";
const STATUSES = Object.keys(s.statuses);
const TABS = Object.keys(s.tabs);

let app;            // app.js 给的：座位、登录、刷新侧栏、打开某一场
let boardId = null;
let data;           // 后台发来的整份内容
let ui;             // 页面上要反复更新的部分
let view = 0;       // 每次换页面加一，让旧的一轮不再更新页面
let connection;     // 和后台的连接，离开页面时要断开：浏览器对同一地址只能同时开几条
let sending = false; // 刚按下按钮，在等后台回应
let bench;          // 打开着的那件事。去了别的标签页也留着，回来时预览还在
let benchFrom;      // 从哪个标签页进的那件事，点项目名就回到那里
let expected;       // 刚派出去、后台的消息还没到的那件，到了就打开它

const modelName = (id) => app.models().find((model) => model.id === id)?.name ?? id;
const codeText = (code) => errorText(new Error(code));
const busy = () => sending || Boolean(data?.run);
const kids = (parentId) => data.ideas.filter((idea) => idea.parent_id === parentId);

export function closeBoard() {
  view++;
  boardId = null;
  data = null;
  sending = false;
  connection?.abort();
  bench?.close();
  bench = expected = null;
  document.querySelector("dialog")?.remove();
}

/** id 为 null 时显示新建页面。hooks：{ models, workers, maxRunning, maxSeats, signIn, refresh, open, remove, at }，at 是告诉侧栏现在看的是哪件事。 */
export async function showBoard(id, hooks) {
  closeBoard();
  app = hooks;
  page.replaceChildren();
  delete page.dataset.tab;
  if (!id) return showNew();
  boardId = id;
  await new Promise((resolve) => watch(resolve));
}

/** 一直接收后台的变化，断开了就重连。收到第一份内容、或者确定打不开时，调用 onReady。 */
async function watch(onReady) {
  const mine = view;
  const { signal } = connection = new AbortController();
  data = null;
  while (mine === view) {
    let failure = "offline";
    try {
      const response = await api(`/api/boards/${boardId}/stream`, undefined, signal);
      for await (const event of readEvents(response.body)) {
        if (mine !== view) return;
        receive(event);
        onReady();
        if (!data.board) return; // 已经被删掉
      }
    } catch (error) {
      if (mine !== view) return;
      if (error.message in t.errors) failure = error.message;
      else if (!(error instanceof TypeError)) console.error(error);
    }
    if (mine !== view) return;
    if (data) {
      data.lost = codeText(failure);
      ui.notice.replaceChildren(el("p", "error", data.lost));
      renderBench();
    } else page.replaceChildren(el("p", "error", codeText(failure)));
    onReady();
    if (failure !== "offline") return;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

function receive(event) {
  if (event.type === "text") {
    data.run.text += event.text;
    paintLive();
  } else if (event.type === "step") {
    const job = data.jobs.find(({ id }) => id === event.id);
    if (!job) return;
    job.steps = event.steps;
    updateCrew(job);
    updateSteps(job);
    if (bench?.id === job.id) bench.step();
  } else if (event.type === "jobs") {
    const stick = nearBottom();
    const before = problemKeys();
    const { wide } = data;
    Object.assign(data, event);
    if (data.wide !== wide) renderSetup(); // 别的头脑风暴也选了这个项目，在那边开关的
    if (problemKeys() !== before) renderMessages();
    renderWork();
    renderMap();
    if (stick) scrollToEnd();
    if (expected && data.jobs.some(({ id }) => id === expected.id)) goToJob(expected.id, expected.more);
    app.refresh().catch(() => {}); // 侧栏上写着几个在忙、几件等你看。后台正好断了的话，输入框上面会写着
  } else {
    const first = !data;
    const ended = data?.run && !event.run;
    data = event;
    if (!data.board) return;
    if (first) build();
    const stick = first || nearBottom();
    render();
    if (stick) scrollToEnd();
    if (ended) app.refresh().catch(() => {}); // 侧栏按最近讨论的时间排序
  }
}

// ---------- 座位 ----------

/** 坐在桌边的，按发言的先后排。 */
function chosenSeats() {
  const models = app.models().filter(({ available }) => available);
  let saved;
  try { saved = JSON.parse(localStorage.getItem(SEATS_KEY)); } catch { /* 当作没选过 */ }
  // 第一次用：每家各坐一位。
  if (!Array.isArray(saved)) return models.filter((one, i) => models.findIndex(({ provider }) => provider === one.provider) === i);
  // 以前 Gemini 的强度写在型号名字里。
  const ids = saved.map((id) => (id === "gemini-4-hydrogen-medium" ? "gemini-4-hydrogen" : id));
  return ids.map((id) => models.find((one) => one.id === id)).filter(Boolean);
}

/** 发给后台的座位：型号和各自的思考强度。 */
const seatsToSend = () => chosenSeats().map((one) => ({ id: one.id, effort: effortFor(one, "table") }));

let drawSeats;
/** 登录 ChatGPT 之后，让“谁坐在桌边”重新画一次。 */
export const redrawSeats = () => drawSeats?.();

function savedSummary() {
  try { return JSON.parse(localStorage.getItem(SUMMARY_KEY)) ?? {}; } catch { return {}; }
}

/** 谁来总结。用户没选过时，用在座的某一家的小模型，不把讨论发给没参加的公司。一家都用不了时没有。 */
function summarizer() {
  const models = app.models().filter(({ available }) => available);
  const small = models.filter(({ id }) => app.light().includes(id));
  return models.find(({ id }) => id === savedSummary().id)
    ?? chosenSeats().map(({ provider }) => small.find((one) => one.provider === provider)).find(Boolean) ?? small[0];
}

const autoSummary = () => savedSummary().on !== false;
/** 只有一位在座时，没什么要理的。 */
const willSummarize = () => autoSummary() && chosenSeats().length > 1 && Boolean(summarizer());
const summaryToSend = () => { const one = summarizer(); return { id: one.id, effort: effortFor(one, "summary") }; };

/** 谁坐在桌边，和谁来总结。 */
function tablePicker(onChange) {
  const row = el("div", "summary-row");
  const draw = () => {
    const one = summarizer();
    if (!one) return row.replaceChildren();
    const save = (more) => {
      localStorage.setItem(SUMMARY_KEY, JSON.stringify({ ...savedSummary(), ...more }));
      onChange();
    };
    const seat = el("span", `seat on from-${one.provider}`);
    const picker = modelPicker({
      models: app.models().filter(({ available }) => available), place: "summary", id: one.id, short: true,
      onChange: ({ id }) => { save({ id }); draw(); },
    });
    seat.append(...picker.nodes);
    const auto = el("label", "switch");
    auto.title = s.summary.autoHint;
    const check = el("input");
    check.type = "checkbox";
    check.checked = autoSummary();
    check.addEventListener("change", () => save({ on: check.checked }));
    auto.append(check, el("span", "", s.summary.auto));
    row.replaceChildren(el("span", "muted", s.summary.who), seat, auto);
  };
  draw();
  // 换了在座的人，默认由谁总结可能也跟着变。
  const seats = seatPicker(() => { draw(); onChange(); });
  const again = drawSeats;
  drawSeats = () => { again(); draw(); };
  return [seats, row];
}

function seatPicker(onChange) {
  const box = el("div", "seats");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", s.seats);
  const models = app.models().filter(({ available }) => available);
  const save = (ids) => {
    localStorage.setItem(SEATS_KEY, JSON.stringify(ids));
    onChange();
  };

  const draw = () => {
    const ids = chosenSeats().map(({ id }) => id);
    const providerAt = (i) => models.find(({ id }) => id === ids[i]).provider;
    const pickers = [];
    const seats = ids.map((id, i) => {
      const node = el("span", `seat on from-${providerAt(i)}`);
      const picker = modelPicker({
        models, place: "table", id, short: true, taken: () => ids,
        onChange: (next) => {
          ids[i] = next.id;
          node.className = `seat on from-${providerAt(i)}`;
          remove.setAttribute("aria-label", s.removeSeat(modelName(next.id)));
          pickers.forEach((one) => one.refresh());
          save(ids);
        },
      });
      pickers.push(picker);
      const remove = button("×", () => { save(ids.toSpliced(i, 1)); draw(); }, "link leave");
      remove.setAttribute("aria-label", s.removeSeat(modelName(id)));
      node.append(...picker.nodes, remove);
      return node;
    });
    pickers.forEach((one) => one.refresh());

    // 先请还没来的那一家；要另外花钱的不自动请。
    const free = models.filter(({ id, extra }) => !extra && !ids.includes(id));
    const next = free.find(({ provider }) => !ids.some((_, i) => providerAt(i) === provider)) ?? free[0];
    const add = next && ids.length < app.maxSeats() ? [button(s.addSeat, () => { save([...ids, next.id]); draw(); }, "seat add")] : [];

    const missing = [...new Set(app.models().filter(({ available }) => !available).map(({ provider }) => provider))].map((provider) => {
      const connect = { chatgpt: () => app.signIn(), gemini: showGeminiHelp }[provider];
      const node = el("span", "seat off");
      node.append(el("span", "", t.makers[provider]),
        connect ? button(s.connect[provider], connect, "link") : el("span", "muted", t.clues.unavailable[provider]));
      return node;
    });
    box.replaceChildren(...seats, ...add, ...missing);
  };
  drawSeats = draw;
  draw();
  return box;
}

function seatNote() {
  const chosen = chosenSeats();
  if (!chosen.length) return s.noSeats;
  const extra = willSummarize() ? [summarizer()] : [];
  const companies = new Set([...chosen, ...extra].map(({ provider }) => t.companies[provider]));
  return s.usage(chosen.length, [...companies].join("、"), extra[0]?.name);
}

// ---------- 项目设置 ----------

const nameOfFolder = (folder) => folder.split("/").at(-1);

/** 和项目有关的设置都在这一页：文件夹、说明、AI 了解到的概况，还有删除。 */
function renderSetup() {
  const { board, overview } = data;
  const { folder } = board;
  const rows = [
    settingRow(t.jobs.folder, folder ? el("code", "", folder) : t.jobs.noFolder,
      button(folder ? t.jobs.changeFolder : t.jobs.chooseFolder, () => chooseFolder(context()), folder ? "" : "primary")),
  ];
  if (folder) {
    const look = el("label", "switch");
    const check = el("input");
    check.type = "checkbox";
    check.checked = Boolean(board.look);
    check.setAttribute("aria-label", s.look);
    check.addEventListener("change", () => quickChange("look", { on: check.checked }));
    look.append(check, el("span", "", board.look ? s.lookOn : s.lookOff));
    rows.push(settingRow(s.look, s.lookNote, look));
    if (overview && board.look) {
      rows.push(settingRow(s.overview, s.overviewWhen(shortTime(overview.created_at)), button(s.showOverview, showOverview)));
    }
  }
  if (folder) rows.push(settingRow(t.wide.title, [t.wide.note, ...(onlineNames(app.online()).length ? [t.wide.noteOnline(onlineNames(app.online()))] : []), ...(app.claudeOwn() ? [t.wide.noteOwn] : [])], wideSwitch()));
  const background = board.background ? el("p", "muted excerpt", board.background) : s.noBackground;
  rows.push(
    settingRow(s.editTitle, background, button(s.edit, editBoard)),
    settingRow(s.remove, s.removeNote, button(t.remove, () => app.remove(), "delete")),
  );
  ui.setup.replaceChildren(...rows);
}

/** “放开干活”的开关。打开前先说清楚放开了什么、坏处是什么、什么还锁着，用户点了才算。 */
function wideSwitch() {
  const label = el("label", "switch");
  const check = el("input");
  check.type = "checkbox";
  check.checked = data.wide;
  check.setAttribute("aria-label", t.wide.title);
  check.addEventListener("change", () => {
    if (!check.checked) return quickChange("wide", { on: false });
    check.checked = false;
    const parts = t.wide.points.map(([title, items]) => {
      const part = el("section", "points");
      const list = el("ul");
      list.append(...items.map((item) => el("li", "", item)));
      part.append(el("h3", "", title), list);
      return part;
    });
    openForm(t.wide.openTitle, [...parts, el("p", "muted small", t.wide.when)], () => change("wide", { on: true }), t.wide.open);
  });
  label.append(check, el("span", "", data.wide ? s.lookOn : s.lookOff));
  return label;
}

function showOverview() {
  const body = el("div", "body overview");
  body.innerHTML = renderMarkdown(data.overview.text);
  const row = el("div", "row end");
  row.append(
    button(s.relook, () => { dialog.close(); quickChange("relook", {}); }),
    button(s.close, () => dialog.close(), "primary"),
  );
  const dialog = openDialog(s.overviewTitle, el("p", "muted", s.overviewNote(shortTime(data.overview.created_at))), body, row);
}

// ---------- 新建 ----------

function showNew() {
  const topic = textInput("", 200, 0, s.topicPlaceholder);
  const background = textInput("", 30000, 5, s.backgroundPlaceholder);
  const note = el("p", "muted", seatNote());
  const pick = el("label", "seat pick");
  const pickCheck = el("input");
  pickCheck.type = "checkbox";
  pick.append(pickCheck, el("span", "", s.pickFirst));
  const error = el("p", "error");
  const start = button(s.start, null, "primary");
  start.type = "submit";
  const update = () => {
    note.textContent = seatNote();
    start.disabled = !topic.value.trim() || !chosenSeats().length;
  };
  topic.addEventListener("input", update);
  const form = el("form", "new-board");
  form.append(
    el("h2", "", s.newTitle), el("p", "muted", s.newIntro),
    field(s.topic, topic), field(s.background, background, s.backgroundHint),
    pick, el("p", "muted small", s.pickHint),
    el("h3", "", s.seats), ...tablePicker(update), note, error, start,
  );
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    start.disabled = true;
    try {
      const { id } = await postJson("/api/boards", { topic: topic.value, background: background.value });
      await app.refresh();
      await app.open(id);
      if (pickCheck.checked) {
        // 没选成、或者选的时候已经去了别的页面，就先不开始。
        await quickChange("folder", {});
        if (boardId !== id || !data?.board?.folder) return;
      }
      await round("");
    } catch (failure) {
      error.textContent = errorText(failure);
      update();
    }
  });
  page.append(form);
  update();
  topic.focus();
}

// ---------- 页面骨架 ----------

function build() {
  const title = el("h2");
  const tabs = el("div", "tabs");
  tabs.setAttribute("role", "group");
  for (const tab of TABS) {
    const node = button(s.tabs[tab], () => showTab(tab));
    node.dataset.tab = tab;
    tabs.append(node);
  }
  const head = el("header", "board-head");
  head.append(title, tabs);

  const crew = el("details", "crew");
  crew.open = matchMedia("(min-width: 701px)").matches; // 窄屏幕上先收起，给讨论留地方
  const messages = el("div", "talk-messages");
  const scroll = el("div", "talk-scroll");
  scroll.append(messages);
  const notice = el("div", "board-notice");
  notice.setAttribute("role", "status");
  const input = textInput("", 10000, 1, s.inputPlaceholder);
  input.setAttribute("aria-label", s.inputPlaceholder);
  const send = button("", null, "primary");
  send.type = "submit";
  const note = el("p", "note");
  const composer = el("form", "talk-composer");
  const row = el("div", "row");
  const project = el("div", "project-row");
  row.append(project, send);

  // 平时只写谁在座，点“换人”才展开。一个人都没有时直接展开。
  const table = el("details", "table-side");
  const seated = el("summary");
  const showSeated = () => {
    const names = chosenSeats().map(({ name, provider }) => el("span", `seated from-${provider}`, name));
    const summary = willSummarize() ? [el("span", "seated-summary muted", s.summary.by(summarizer().name))] : [];
    seated.replaceChildren(el("span", "muted", s.seated), ...(names.length ? names : [el("span", "error", s.nobody)]), ...summary, el("span", "change", table.open ? s.seatsDone : s.changeSeats));
  };
  table.addEventListener("toggle", showSeated);
  table.append(seated, ...tablePicker(() => { showSeated(); note.textContent = seatNote(); renderProject(); renderSend(); }));
  table.open = !chosenSeats().length;
  showSeated();

  composer.append(table, input, row);
  composer.addEventListener("submit", (event) => {
    event.preventDefault();
    if (data.run) stop();
    else if (!send.disabled) round(input.value);
  });
  input.addEventListener("input", () => { fitInput(); renderSend(); });
  input.addEventListener("keydown", (event) => {
    // 用输入法选字时按回车，不能当成发送（keyCode 229 是 Safari 的情况）。
    if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!busy() && input.value.trim() && !send.disabled) round(input.value);
  });

  const talk = el("section", "talk");
  talk.append(crew, scroll, notice, composer, note);
  const map = el("section", "map");
  const tasks = el("section", "tasks");
  const work = el("section", "work");
  const opened = el("div", "opened");
  const jobs = el("div");
  const versions = el("div");
  work.append(opened, jobs, versions);
  const setup = el("section", "setup");
  const benchPlace = el("section", "bench-place");
  const body = el("div", "board-body");
  body.append(talk, map, tasks, work, setup, benchPlace);
  ui = {
    title, tabs: Object.fromEntries([...tabs.children].map((node) => [node.dataset.tab, node])), crew, scroll, messages, notice, project, note,
    input, send, map, tasks, opened, jobs, versions, versionsKey: "", setup, benchPlace, nodes: new Map(), seen: null, live: null,
  };
  page.replaceChildren(head, body);
  showTab("talk");
}

function showTab(tab) {
  closeMenu();
  page.dataset.tab = tab;
  for (const node of Object.values(ui.tabs)) node.setAttribute("aria-pressed", String(node.dataset.tab === tab));
  // 记在网址里，刷新后还在这一页。
  history.replaceState(null, "", `#board/${boardId}${tab === "bench" ? `/${bench.id}` : ""}`);
  app.at(tab === "bench" ? bench.id : null);
}

// ---------- 一件事的对话 ----------

/** 打开一件事。more 见 bench.js 的 enter。刚派出去的，等后台说有这件事了再打开。 */
function goToJob(id, more) {
  expected = null;
  if (!data?.board) return;
  if (!data.jobs.some((job) => job.id === id)) return void (expected = { id, more });
  if (page.dataset.tab !== "bench") benchFrom = page.dataset.tab;
  if (bench?.id !== id) {
    bench?.close();
    bench = openBench(id, { context, back: () => showTab(benchFrom) });
    ui.benchPlace.replaceChildren(bench.node);
  }
  showTab("bench");
  bench.enter(more);
}

function renderBench() {
  if (!bench) return;
  if (data.jobs.some(({ id }) => id === bench.id)) return bench.render(page.dataset.tab === "bench");
  // 收起了、不要了，或者跟着退回版本一起收起了。
  const open = page.dataset.tab === "bench";
  bench.close();
  bench = null;
  if (open) showTab("work");
}

/** 从侧栏、系统通知进来，或者刷新了页面。那件事可能已经收起了，就看“进展”。 */
export function showWork(job, more) {
  if (!data?.board) return;
  showTab("work");
  if (data.jobs.some(({ id }) => id === job)) goToJob(job, more);
}

/** 点侧栏上的项目名字：正看着它的一件事时，回到项目自己的页面。 */
export function leaveWork() {
  if (data?.board && page.dataset.tab === "bench") showTab("talk");
}

/** AI 的发言，不算总结。 */
const isSpeech = ({ model, angle }) => Boolean(model) && angle !== "summary";
/** 上次总结之后，又说了几句。 */
const notSummarized = () => data.messages.slice(data.messages.findLastIndex(({ angle }) => angle === "summary") + 1).filter(isSpeech).length;

/** 输入框下面那一行：这一轮会不会先看项目；有没总结过的，可以现在就总结。 */
function renderProject() {
  const { folder, look } = data.board;
  const toSetup = (text) => button(text, () => showTab("setup"), "link");
  const canSum = !data.run && notSummarized() > 1 && summarizer();
  ui.project.replaceChildren(
    ...(!folder ? [toSetup(s.letThemLook)] : look ? [toSetup(s.looking(nameOfFolder(folder)))] : []),
    ...(canSum ? [button(s.summary.now(canSum.name), () => { if (!busy()) begin("summary", summaryToSend()); }, "link")] : []),
  );
}

function fitInput() {
  ui.input.style.height = "auto";
  ui.input.style.height = `${ui.input.scrollHeight}px`;
}

const nearBottom = () => ui.scroll.scrollHeight - ui.scroll.scrollTop - ui.scroll.clientHeight < 80;
const scrollToEnd = () => { ui.scroll.scrollTop = ui.scroll.scrollHeight; };

// ---------- 进行一轮 ----------

async function begin(path, body) {
  const mine = view;
  sending = true;
  renderSend();
  try {
    await api(`/api/boards/${boardId}/${path}`, body);
    return true;
  } catch (error) {
    if (mine === view) ui.notice.replaceChildren(el("p", "error", errorText(error)));
    return false;
  } finally {
    if (mine === view) {
      sending = false;
      renderSend();
    }
  }
}

async function round(text) {
  const { input } = ui;
  const typed = input.value;
  input.value = "";
  fitInput();
  if (await begin("round", { text, seats: seatsToSend(), summary: willSummarize() ? summaryToSend() : null })) return;
  // 没发出去：把内容放回输入框，免得白写。
  input.value = typed;
  fitInput();
  renderSend();
}
const stop = () => begin("stop", {});

/** 改动点子或项目说明，后台会把最新的整份内容还回来。 */
async function change(path, body) {
  const mine = view;
  const next = await postJson(`/api/boards/${boardId}/${path}`, body);
  if (mine !== view) return;
  data = next;
  render();
}

const quickChange = (path, body) =>
  change(path, body).catch((error) => { ui.notice.replaceChildren(el("p", "error", errorText(error))); });

// ---------- 画面 ----------

function render() {
  ui.title.textContent = data.board.topic;
  ui.title.title = data.board.topic;
  renderMessages();
  renderNotice();
  renderProject();
  ui.note.textContent = seatNote();
  renderMap();
  renderWork();
  renderSetup();
  renderSend();
  ui.seen = new Set(data.ideas.map(({ id }) => id));
}

function renderSend() {
  const seats = chosenSeats().length;
  ui.send.textContent = data.run ? t.stop : ui.input.value.trim() ? t.send : data.messages.length ? s.goOn : s.begin;
  ui.send.disabled = sending || (!data.run && !seats);
}

function speech({ model, angle }) {
  const node = el("article", model ? `assistant from-${app.models().find(({ id }) => id === model)?.provider}` : "user");
  if (angle === "summary") {
    node.classList.add("summary");
    const who = el("div", "who", s.summary.title);
    who.append(el("span", "angle", modelName(model)));
    node.append(who);
  } else if (model) {
    const who = el("div", "who", modelName(model));
    if (s.angles[angle]) who.append(el("span", "angle", s.angles[angle]));
    node.append(who);
  }
  const body = el("div", "body");
  node.append(body);
  return { node, body };
}

const problemKeys = () => data.problems.map((problem) => problemKey(problem, data)).join();

/** 问题的状态会变，变了才换一张新的。 */
function problemNode(problem) {
  const key = problemKey(problem, data);
  const old = ui.nodes.get(problem.id);
  if (old?.problemKey === key) return old;
  const node = Object.assign(problemCard(problem, context()), { problemKey: key });
  ui.nodes.set(problem.id, node);
  return node;
}

/** 一处更正，用一两句话说清楚改了什么。 */
function editText({ before, after }) {
  const name = (id) => data.ideas.find((idea) => idea.id === id)?.text ?? s.edits.gone;
  if (after.merged_into) return s.edits.merged(before.text, name(after.merged_into));
  return [
    before.text !== after.text && s.edits.text(before.text, after.text),
    before.parent_id !== after.parent_id && s.edits.moved(after.text, name(after.parent_id)),
    before.note !== after.note && s.edits.note(after.text, after.note),
  ].filter(Boolean).join("；");
}

/** 照这句话更正了哪些待办，放在这句话下面。 */
function editsNode(messageId) {
  const mine = data.edits.filter((edit) => edit.message_id === messageId);
  if (!mine.length) return [];
  const node = el("div", "edits");
  node.append(el("div", "edits-title", s.edits.title));
  for (const edit of mine) {
    const row = el("div", edit.undone ? "edit is-undone" : "edit");
    row.append(el("span", "", editText(edit)));
    if (edit.undone) row.append(el("span", "edit-state", s.edits.undone));
    else if (edit.can_undo) row.append(button(s.edits.undo, () => quickChange(`edits/${edit.id}/undo`, {}), "link"));
    node.append(row);
  }
  return [node];
}

function renderMessages() {
  // 发言和后面报告的问题，按时间排在一起。
  const items = [...data.messages, ...data.problems].sort((a, b) => (a.created_at < b.created_at ? -1 : Number(a.created_at > b.created_at)));
  const shown = items.flatMap((message) => {
    if ("source" in message) return problemNode(message);
    if (!ui.nodes.has(message.id)) {
      const { node, body } = speech(message);
      if (message.model) body.innerHTML = renderMarkdown(message.content);
      else body.textContent = message.content;
      if (!message.complete) node.append(el("div", "foot", t.stopped));
      ui.nodes.set(message.id, node);
    }
    return [ui.nodes.get(message.id), ...editsNode(message.id)];
  });

  ui.live = null;
  if (["speaking", "summarizing"].includes(data.run?.stage) && data.run.model) {
    ui.live = speech(data.run);
    ui.live.node.classList.add("pending");
    ui.live.body.textContent = data.run.stage === "summarizing" ? s.summary.working : t.thinking;
    shown.push(ui.live.node);
    if (data.run.queue.length) shown.push(el("p", "muted next", s.next(data.run.queue.map(modelName).join("、"))));
  } else if (data.run?.stage === "reading") {
    shown.push(el("p", "muted next", s.reading(data.run.reading)));
  } else if (data.run?.stage === "recording") {
    shown.push(el("p", "muted next", s.recording));
  }
  if (!shown.length) shown.push(el("p", "muted next", s.emptyTalk));
  ui.messages.replaceChildren(...shown);
  if (data.run?.text) paintLive();
}

let painting = false;
function paintLive() {
  if (painting) return;
  painting = true;
  requestAnimationFrame(() => {
    painting = false;
    if (!ui.live || !data?.run?.text) return;
    const stick = nearBottom();
    ui.live.node.classList.remove("pending");
    ui.live.body.innerHTML = renderMarkdown(data.run.text);
    if (stick) scrollToEnd();
  });
}

function renderNotice() {
  const texts = {
    reading: (code) => s.notLooked(codeText(code), Boolean(data.overview)),
    speaking: (code, model) => s.missed(modelName(model), codeText(code)),
    summarizing: (code, model) => s.summary.failed(modelName(model), codeText(code)),
    recording: (code) => s.notRecorded(codeText(code)),
  };
  const lines = data.failures.map(({ stage, model, code }) => el("p", "error", texts[stage](code, model)));
  const waiting = !data.run && data.messages.some(({ model, recorded }) => model && !recorded);
  if (waiting) lines.push(button(s.record, () => { if (!busy()) begin("record", {}); }));
  ui.notice.replaceChildren(...lines);
}

// ---------- 思维导图 ----------

function renderMap() {
  const root = el("div", "root", data.board.topic);
  const tree = el("div", "tree");
  const top = kids(null);
  tree.append(root);
  if (top.length) {
    const children = el("div", "children");
    children.append(...top.map(branch));
    tree.append(children);
  }
  const add = button(s.addDirection, () => editIdea(null, null), "link");
  ui.map.replaceChildren(...(top.length ? [] : [el("p", "muted blank", s.emptyMap)]), tree, add);
}

function branch(idea) {
  const node = el("div", "branch");
  const card = button(idea.text, () => editIdea(idea), `idea is-${idea.status}`);
  if (idea.status !== "idea") card.append(el("span", "badge", s.statuses[idea.status]));
  if (idea.note) card.title = idea.note;
  if (ui.seen && !ui.seen.has(idea.id)) card.classList.add("fresh");
  node.append(card);
  const below = kids(idea.id);
  if (below.length) {
    const children = el("div", "children");
    children.append(...below.map(branch));
    node.append(children);
  }
  return node;
}

// ---------- 待办 ----------

function pathOf(idea) {
  const names = [];
  for (let id = idea.parent_id; id;) {
    const parent = data.ideas.find((other) => other.id === id);
    if (!parent) break;
    names.unshift(parent.text);
    id = parent.parent_id;
  }
  return names.join(" › ");
}

/** “让 AI 动手”需要的东西。 */
const context = () => ({
  data,
  workers: app.workers(), noGpt: app.noGpt(), claudeOwn: app.claudeOwn(), online: app.online(),
  maxRunning: app.maxRunning(),
  modelName,
  act: (path, body = {}) => postJson(`/api/boards/${boardId}/${path}`, body),
  chooseFolder: async () => {
    await change("folder", {});
    return Boolean(data?.board?.folder);
  },
  goToJob,
  goToOpened: () => {
    showTab("work");
    point(ui.opened);
  },
  /** 只是页面自己记的东西变了，重画“进展”和打开着的那件事。 */
  redraw: () => {
    if (!data?.board) return;
    renderProgress();
    renderBench();
  },
  goToProblem: (id) => {
    showTab("talk");
    point(ui.nodes.get(id));
  },
  discuss,
});

/** 滚到那里，亮一下。 */
function point(node) {
  if (!node) return;
  node.scrollIntoView({ block: "center" });
  node.classList.add("found");
  setTimeout(() => node.classList.remove("found"), 2000);
}

/** 回到讨论，替用户起个头。 */
function discuss(text) {
  showTab("talk");
  ui.input.value = text;
  fitInput();
  renderSend();
  ui.input.focus();
}

/** 后面在干活的 AI：讨论页上面那一条、待办、进展，和标签上的数字。 */
function renderWork() {
  renderCrew(ui.crew, context());
  renderTasks();
  renderProgress();
  renderBench();
  const open = data.problems.filter(({ status }) => status === "open").length;
  ui.tabs.talk.textContent = open ? s.talkWaiting(open) : s.tabs.talk;
  const asking = data.jobs.filter((job) => stateOf(job) === "asking").length;
  const waiting = data.jobs.filter(({ status }) => status === "ready").length;
  ui.tabs.work.textContent = asking ? s.workAsking(asking) : waiting ? s.workWaiting(waiting) : s.tabs.work;
}

function renderProgress() {
  const { jobs, versions } = data;
  const opened = renderOpened(context());
  ui.opened.hidden = !opened.length;
  ui.opened.replaceChildren(...opened);
  ui.jobs.replaceChildren(...(jobs.length ? renderJobs(context()) : [el("p", "muted blank", t.jobs.none)]));
  // 版本没变就不重画，免得冲掉正在看的提示。
  const key = JSON.stringify(versions);
  if (key === ui.versionsKey) return;
  ui.versionsKey = key;
  ui.versions.replaceChildren(...(versions.length ? renderVersions(context()) : []));
}

/** 最上层、下面还有点子的，只是个方向；除非用户给它定了状态，才算一件事。 */
const isTask = (idea) => Boolean(idea.parent_id) || idea.status !== "idea" || !kids(idea.id).length;

function renderTasks() {
  const opened = new Set([...ui.tasks.querySelectorAll("details[open]")].map((node) => node.dataset.status));
  const items = data.ideas.filter(isTask);
  const groups = ["doing", "todo", "idea", "done", "dropped"].flatMap((status) => {
    const mine = items.filter((idea) => idea.status === status);
    if (!mine.length) return [];
    const rows = mine.map(taskRow);
    if (status !== "done" && status !== "dropped") return [el("h3", "", s.groups[status](mine.length)), ...rows];
    const box = el("details");
    box.dataset.status = status;
    box.open = opened.has(status);
    box.append(el("summary", "", s.groups[status](mine.length)), ...rows);
    return [box];
  });
  ui.tasks.replaceChildren(...(groups.length ? groups : [el("p", "muted blank", s.emptyTasks)]));
}

function taskRow(idea) {
  const row = el("div", `task is-${idea.status}`);
  const text = el("div", "task-text");
  text.append(button(idea.text, () => editIdea(idea)));
  const path = pathOf(idea);
  if (path) text.append(el("span", "muted", path));
  if (idea.note) text.append(el("p", "muted", idea.note));
  const work = jobButton(idea, context());
  row.append(text, ...(work ? [work] : []), ...s.moves[idea.status].map(([status, label]) =>
    button(label, () => quickChange(`ideas/${idea.id}`, { status }))));
  return row;
}

// ---------- 弹窗 ----------

function editBoard() {
  const topic = textInput(data.board.topic, 200);
  topic.required = true;
  const background = textInput(data.board.background, 30000, 10, s.backgroundPlaceholder);
  openForm(s.editTitle, [field(s.topic, topic), field(s.background, background, s.backgroundHint)], async () => {
    await change("edit", { topic: topic.value, background: background.value });
    await app.refresh();
  });
}

/** idea 为 null 时新加一条，挂在 parentId 下面。 */
function editIdea(idea, parentId) {
  const text = textInput(idea?.text ?? "", 60);
  text.required = true;
  const note = textInput(idea?.note ?? "", 1000, 5);
  const content = [field(s.ideaText, text), field(s.ideaNote, note)];
  if (!idea) {
    openForm(s.newIdea, content, () => change("ideas", { text: text.value, note: note.value, parent: parentId }));
    return;
  }

  const status = el("select");
  status.append(...STATUSES.map((value) => new Option(s.statuses[value], value)));
  status.value = idea.status;
  content.push(field(s.ideaStatus, status));

  const tools = el("div", "row tools");
  const work = isTask(idea) && jobButton(idea, context(), true);
  if (work) {
    work.className = ""; // 这个弹窗里，主要的按钮是“保存”
    tools.append(work);
  }
  const source = data.messages.find(({ id }) => id === idea.message_id);
  if (source) {
    tools.append(button(s.source(source.model ? modelName(source.model) : s.you), () => {
      dialog.close();
      showTab("talk");
      point(ui.nodes.get(source.id));
    }, "link"));
  }
  tools.append(
    button(s.discuss, () => {
      dialog.close();
      discuss(s.discussText(idea.text));
    }, "link"),
    button(s.addBelow, () => editIdea(null, idea.id), "link"),
    button(t.remove, async () => {
      const count = (function below(id) { return kids(id).reduce((sum, child) => sum + 1 + below(child.id), 0); })(idea.id);
      if (!await ask(s.removeIdea(count), t.remove)) return;
      dialog.close();
      quickChange(`ideas/${idea.id}/delete`, {});
    }, "link delete"),
  );
  content.push(tools);
  const dialog = openForm(s.ideaTitle, content,
    () => change(`ideas/${idea.id}`, { text: text.value, note: note.value, status: status.value }));
}
