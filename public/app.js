import { closeBoard, leaveWork, redrawSeats, showBoard, showWork } from "/boards.js";
import { showClues } from "/clues.js";
import { usageCorner } from "/corner.js";
import { ask, tell } from "/dialog.js";
import { ago, api, box, button, el, fit, getJson, icon, isSendKey, readEvents, setIcon } from "/dom.js";
import { base64Of, draftNodes, imageFiles, MAX_IMAGES, pastedImages, picture, prepareImage } from "/images.js";
import { renderMarkdown } from "/markdown.js";
import { modelPicker } from "/models.js";
import { closeMenu, menuRow, openMenuFrom } from "/pick.js";
import { showSettings } from "/settings.js";
import { redrawStart, showStart } from "/start.js";
import t from "/strings.zh.js";
import { refreshUsage, setUsage } from "/usage.js";

const $ = (id) => document.getElementById(id);
const MODEL_KEY = "jianshi.model";

let picker;             // 选型号和思考强度
let state;              // 服务端状态：模型、登录情况、对话列表
let currentId = null;   // 当前对话，null 表示新对话
let lastChat = null;    // 这次打开过的最后一段对话
let boardId = null;     // 当前打开的项目
let jobId = null;       // 当前打开的那件事
let sidebarKey = "";    // 侧栏上次画的内容，没变就不重画
let watching;           // 有 AI 在忙时，过几秒再看一次
let answering = false;  // 当前对话是否正在回答
let drafts = [];        // 准备发送的图片
let view = 0;           // 每次切换对话加一，让旧对话的流不再更新页面

const currentModel = () => state.models.find((model) => model.id === picker.value.id);
const providerOf = (id) => state.models.find((model) => model.id === id)?.provider;
const modelName = (id) => state.models.find((model) => model.id === id)?.name ?? id;

// ---------- 提示条 ----------

function notify(text, ...actions) {
  // 提示条在聊天页里，别的页面上看不到。
  if ($("chat").hidden) return void tell(text);
  $("notice").replaceChildren(el("span", "", text), ...actions);
  $("notice").hidden = false;
}

const clearNotice = () => { $("notice").hidden = true; };

function showError(code, detail) {
  const signIn = code === "chatgpt_login" || code === "chatgpt_plan_disabled";
  const text = t.errors[code] ?? t.errors.unknown;
  // 能说清原因的错误不显示英文细节，免得看不懂。
  const vague = ["claude_failed", "chatgpt_failed", "incomplete"].includes(code);
  notify(detail && vague ? `${text}（${detail}）` : text,
    signIn ? button(t.chatgpt.signIn, signInChatGPT) : button(t.retry, retry));
  $("notice").lastChild.hidden = !signIn && !canRetry();
}

// ---------- 画面 ----------

const MAX_APPLIED = 3;          // 每个项目下面，已经采用的只列最近这么几件，其余的点了才列
const unfolded = new Set();     // 点开了“再看几件”的项目

/** 左栏里的一行。key 是重画之后用来找回光标的。 */
function sideRow(key, className, onClick, ...content) {
  const row = button("", onClick, `side-row ${className}`);
  row.dataset.key = key;
  row.append(...content);
  return row;
}

/** 一件事右边的小记号：绿点是等你看，橙点是在问你，转圈是在做，其余写多久以前。 */
function markOf({ state: now, at }) {
  if (now === "running") return el("i", "spin");
  if (now === "ready" || now === "asking") return el("i", `dot is-${now}`);
  return el("small", "", now === "stopped" ? t.boards.stopped : ago(at));
}

function projectRows(board) {
  const { id, topic, jobs } = board;
  const waiting = ["asking", "ready"].find((name) => board[name]);
  const name = sideRow(id, "name", () => openProject(id), icon("fold"), el("span", "text", topic),
    ...(waiting ? [el("small", `is-${waiting}`, t.boards.sidebar[waiting](board[waiting]))] : []));
  name.title = topic;
  if (id === boardId && !jobId) name.setAttribute("aria-current", "true");

  let applied = 0;
  const shown = jobs.filter((job) => job.state !== "applied" || ++applied <= MAX_APPLIED || job.id === jobId || unfolded.has(id));
  const rows = shown.map((job) => {
    const row = sideRow(job.id, "work-row", () => openWork(id, job.id), el("span", "text", job.title), markOf(job));
    const label = `${job.title}\n${t.jobs.statuses[job.state]}`;
    row.title = label;
    row.setAttribute("aria-label", label.replace("\n", "，"));
    if (job.id === jobId) row.setAttribute("aria-current", "true");
    return row;
  });
  const left = jobs.length - shown.length;
  if (left) rows.push(sideRow(`${id}/more`, "work-row more", () => { unfolded.add(id); renderSidebar(); }, el("span", "text", t.boards.moreJobs(left))));
  return [name, ...rows];
}

function renderSidebar() {
  const times = state.boards.map(({ jobs }) => jobs.map(({ at }) => ago(at)));
  const key = JSON.stringify([state.boards, times, boardId, jobId, [...unfolded]]);
  if (key === sidebarKey) return;
  sidebarKey = key;
  const create = sideRow("new", "", () => openBoard(null), icon("plus"), el("span", "text", t.boards.create));
  create.id = "new-board";
  const lists = $("lists");
  const focused = lists.contains(document.activeElement) ? document.activeElement.dataset.key : undefined;
  lists.replaceChildren(...state.boards.flatMap(projectRows), create);
  // 重画的时候，光标还在原来那一行。
  if (focused) [...lists.children].find((row) => row.dataset.key === focused)?.focus({ preventScroll: true });
}

function renderTitle() {
  $("chat-title").textContent = state.conversations.find(({ id }) => id === currentId)?.title ?? t.newChat;
}

/** 单独聊天的历史：点了打开，右边的叉是删除。 */
const historyRows = (close) => (state.conversations.length ? state.conversations.map(({ id, title }) => {
  const remove = button("×", () => { close(); removeConversation(id); }, "remove");
  remove.title = t.remove;
  remove.setAttribute("aria-label", t.removeConversation(title));
  return box("menu-item", menuRow(title, () => { close(); openConversation(id); }, { current: id === currentId }), remove);
}) : [el("p", "menu-foot", t.noHistory)]);

function renderComposer() {
  const { provider } = currentModel();
  const needSignIn = provider === "chatgpt" && !(state.chatgpt.signedIn && state.chatgpt.planEnabled);
  $("privacy").textContent = t.privacy(t.companies[provider], provider !== "gemini");
  setIcon($("send"), answering ? "stop" : "up", answering ? t.stop : t.send);
  $("send").disabled = !answering && (needSignIn || !($("input").value.trim() || drafts.length));

  $("plan").hidden = provider !== "chatgpt";
  if (needSignIn) {
    $("plan").replaceChildren(button(t.chatgpt.signIn, signInChatGPT, "primary"));
    $("plan").title = t.chatgpt.signInHint;
  } else {
    const link = el("a", "", t.chatgpt.manage);
    link.href = "https://chatgpt.com/settings/usage";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    $("plan").replaceChildren(`${t.chatgpt.using} · `, link);
    $("plan").title = "";
  }
}

function renderDrafts() {
  $("drafts").hidden = !drafts.length;
  $("drafts").replaceChildren(...draftNodes(drafts, (i) => {
    drafts.splice(i, 1);
    renderDrafts();
    renderComposer();
  }));
}

async function attach(files) {
  if (!files.length) return;
  clearNotice();
  if (currentModel().provider === "gemini") return notify(t.noImages(currentModel().name));
  for (const file of files) {
    if (drafts.length >= MAX_IMAGES) {
      notify(t.tooManyImages(MAX_IMAGES));
      break;
    }
    try {
      drafts.push(await prepareImage(file));
    } catch {
      notify(t.errors.bad_image);
    }
  }
  renderDrafts();
  renderComposer();
  $("input").focus();
}

function addMessage({ role, model, content, complete = 1, images = [] }) {
  const node = el("article", role);
  if (role === "assistant") {
    node.classList.add(`from-${providerOf(model)}`);
    node.append(el("div", "who", modelName(model)));
  }
  const body = el("div", "body");
  node.append(body);
  if (role === "user") {
    body.textContent = content;
    body.hidden = !content;
    if (images.length) {
      const pictures = el("div", "pictures");
      pictures.append(...images.map(picture));
      node.prepend(pictures);
    }
  } else {
    body.innerHTML = renderMarkdown(content);
    finishMessage(node, content, complete);
  }
  $("messages").append(node);
  return node;
}

function finishMessage(node, content, complete) {
  const foot = el("div", "foot");
  if (!complete) foot.append(el("span", "", t.stopped));
  const copy = button(t.copy, async () => {
    await navigator.clipboard.writeText(content);
    copy.textContent = t.copied;
    setTimeout(() => { copy.textContent = t.copy; }, 1500);
  }, "link");
  foot.append(copy);
  node.append(foot);
}

const canRetry = () => !answering && $("messages").lastElementChild?.className === "user";
const nearBottom = () => $("scroll").scrollHeight - $("scroll").scrollTop - $("scroll").clientHeight < 80;
const scrollToEnd = () => { $("scroll").scrollTop = $("scroll").scrollHeight; };

const fitInput = () => fit($("input"));

// ---------- 对话 ----------

const PAGES = ["start", "chat", "clues", "settings", "board"];
/** 左栏固定的几行，各自打开哪一页。 */
const NAV = { start: "new-work", chat: "open-chat", clues: "open-clues", settings: "open-settings" };

function resetView(id, page = "chat") {
  view++;
  closeBoard();
  closeMenu();
  currentId = page === "chat" ? id : null;
  boardId = page === "board" ? id : null;
  jobId = null;
  answering = false;
  clearNotice();
  const hash = { start: "", chat: id ?? "chat", clues: "clues", settings: "settings", board: `board/${id ?? ""}` }[page];
  history.replaceState(null, "", hash ? `#${hash}` : location.pathname);
  for (const name of PAGES) $(name).hidden = page !== name;
  for (const [name, row] of Object.entries(NAV)) {
    if (page === name) $(row).setAttribute("aria-current", "true");
    else $(row).removeAttribute("aria-current");
  }
  $("messages").replaceChildren();
  renderSidebar();
}

/** 新的一件事。从某个项目点过来的，先替用户选好那个项目。 */
function openStart() {
  const from = boardId;
  resetView(null, "start");
  showStart({ state: () => state, refresh: refreshState, openWork, isHere: () => !$("start").hidden }, from);
}

/** 打开一件事。项目已经开着的，不用重新连。 */
async function openWork(board, job) {
  if (boardId !== board) await openBoard(board);
  if (boardId === board) showWork(job);
}

/** 点了左栏里的项目名字。 */
const openProject = (id) => (id === boardId ? leaveWork() : openBoard(id));

/** 回到这次打开过的最后一段对话，没有就开一段新的。 */
function openChat() {
  if (state.conversations.some(({ id }) => id === lastChat)) openConversation(lastChat);
  else newConversation();
}

/** 按时间挑一句问候，只看这台电脑的时钟。 */
const greeting = () => t.greetings.findLast(([from]) => from <= new Date().getHours())[1];

function newConversation() {
  resetView(null);
  lastChat = null;
  $("messages").append(el("p", "empty", greeting()));
  renderTitle();
  renderComposer();
  $("input").focus();
}

function openClues() {
  resetView(null, "clues");
  showClues(openConversation);
}

function openSettings() {
  resetView(null, "settings");
  showSettings({ state, signIn: signInChatGPT, signOut: signOutChatGPT });
}

/** id 为 null 时打开新建页面。 */
function openBoard(id) {
  resetView(id, "board");
  return showBoard(id, {
    models: () => state.models, workers: () => state.workers, noGpt: () => state.noGpt, claudeOwn: () => state.claudeOwn, online: () => state.online, maxRunning: () => state.maxRunning, maxSeats: () => state.maxSeats, light: () => state.light,
    signIn: signInChatGPT, refresh: refreshState, open: openBoard, remove: () => removeBoard(id),
    at: (job) => { jobId = job; renderSidebar(); },
  });
}

async function removeBoard(id) {
  if (!await ask(t.boards.removeConfirm, t.remove)) return;
  try {
    await api(`/api/boards/${id}/delete`, {});
    if (id === boardId) openStart();
    await refreshState();
  } catch (error) {
    tell(t.errors[error.message] ?? t.errors.unknown);
  }
}

async function openConversation(id) {
  resetView(id);
  const opened = view;
  lastChat = id;
  renderTitle();
  renderComposer();
  try {
    const { messages, answering: answeringModel } = await getJson(`/api/conversations/${id}`);
    if (opened !== view) return;
    messages.forEach(addMessage);
    const lastModel = answeringModel ?? messages.findLast((message) => message.model)?.model;
    if (state.models.some((model) => model.id === lastModel)) picker.set(lastModel);
    renderComposer();
    scrollToEnd();
    if (answeringModel) {
      await follow(() => api(`/api/conversations/${id}/stream`));
    } else if (canRetry()) {
      notify(t.unanswered, button(t.retry, retry));
    }
  } catch (error) {
    if (opened === view) showError(error.message);
  }
}

/** 接收一次回答，边收边显示。onRejected：后台没有收下这条消息时调用。 */
async function follow(request, onRejected) {
  const mine = view;
  const active = () => mine === view;
  answering = true;
  clearNotice();
  renderComposer();

  const node = el("article", `assistant pending from-${currentModel().provider}`);
  const who = el("div", "who", currentModel().name);
  const body = el("div", "body", t.thinking);
  const searching = el("div", "searching", t.searching);
  searching.hidden = true;
  node.append(who, body, searching);
  $("messages").append(node);
  scrollToEnd();

  let text = "";
  let failure;
  let started = false;
  let ended = false;
  let complete = false;
  let painting = false;
  const paint = () => {
    painting = false;
    const stick = nearBottom();
    body.innerHTML = renderMarkdown(text);
    if (stick && active()) scrollToEnd();
  };

  try {
    const response = await request();
    for await (const event of readEvents(response.body)) {
      if (event.type === "start") {
        started = true;
        who.textContent = modelName(event.model);
        node.className = `assistant from-${providerOf(event.model)}${text ? "" : " pending"}`;
        if (active() && currentId !== event.conversationId) {
          currentId = lastChat = event.conversationId;
          history.replaceState(null, "", `#${currentId}`);
        }
        await refreshState();
      } else if (event.type === "text") {
        text += event.text;
        node.classList.remove("pending");
        searching.hidden = true;
        if (!painting) { painting = true; requestAnimationFrame(paint); }
      } else if (event.type === "search") {
        if (!text) body.textContent = "";
        searching.hidden = false;
        if (active() && nearBottom()) scrollToEnd();
      } else {
        ended = true;
        if (event.type === "error") failure = event;
        else complete = event.complete;
      }
    }
    if (!ended) failure = { code: "offline" };
  } catch (error) {
    failure = { code: error.message in t.errors ? error.message : "offline" };
  }

  if (!active()) return;
  answering = false;
  searching.remove();
  if (text) {
    paint();
    finishMessage(node, text, complete);
  } else {
    node.remove();
  }
  if (!started) onRejected?.();
  renderComposer();
  if (failure) showError(failure.code, failure.detail);
  else if (canRetry()) notify(t.unanswered, button(t.retry, retry));
}

async function send() {
  const text = $("input").value;
  const images = drafts;
  if (!(text.trim() || images.length) || answering || $("send").disabled) return;
  $("messages").querySelector(".empty")?.remove();
  const sent = addMessage({ role: "user", content: text.trim() ? text : "", images });
  const fill = (value, pictures) => {
    $("input").value = value;
    drafts = pictures;
    fitInput();
    renderDrafts();
  };
  fill("", []);
  await follow(() => api("/api/chat", {
    conversationId: currentId, model: picker.value.id, effort: picker.value.effort, text, images: images.map(base64Of),
  }), () => {
    // 没发出去：把内容放回输入框，免得白写。
    sent.remove();
    fill(text, images);
  });
}

function retry() {
  if (canRetry()) follow(() => api("/api/chat", { conversationId: currentId, model: picker.value.id, effort: picker.value.effort, retry: true }));
}

async function stop() {
  if (!currentId) return;
  await api(`/api/conversations/${currentId}/stop`, {}).catch((error) => showError(error.message));
}

async function removeConversation(id) {
  if (!await ask(t.removeConversationConfirm, t.remove)) return;
  try {
    await api(`/api/conversations/${id}/delete`, {});
    if (id === currentId) newConversation();
    await refreshState();
  } catch (error) {
    showError(error.message);
  }
}

async function refreshState() {
  state = await getJson("/api/state");
  setUsage(state.usage);
  refreshUsage();
  renderSidebar();
  renderTitle();
  redrawStart();
  watchWork();
}

/** 有 AI 在忙时隔几秒看一次，好让人在聊天时也知道哪件做完了。没人在忙就不看。 */
function watchWork() {
  clearTimeout(watching);
  if (state.boards.some(({ running }) => running)) watching = setTimeout(() => refreshState().catch(watchWork), 4000);
}

// ---------- ChatGPT 登录 ----------

async function signInChatGPT() {
  try {
    const { url } = await (await api("/api/chatgpt/signin", {})).json();
    location.href = url;
  } catch (error) {
    showError(error.message);
  }
}

async function signOutChatGPT() {
  if (!await ask(t.chatgpt.signOutConfirm, t.chatgpt.signOut)) return;
  await api("/api/chatgpt/signout", {}).catch((error) => showError(error.message));
  await refreshState();
  renderComposer();
  if (!$("settings").hidden) openSettings();
}

function showSignInResult(result) {
  if (result === "ok") {
    picker.set(state.models.find((model) => model.provider === "chatgpt").id);
    localStorage.setItem(MODEL_KEY, picker.value.id);
    renderComposer();
  }
  notify(result === "ok" && !state.chatgpt.planEnabled ? t.chatgpt.noPlan : t.chatgpt[result] ?? t.chatgpt.failed);
}

// 在 app 里，登录是在平时用的浏览器里做的，做完由外壳告诉这个页面。
addEventListener("signin", async ({ detail }) => {
  await refreshState().catch(() => {});
  renderComposer();
  if (!$("settings").hidden) openSettings();
  if (!$("board").hidden) redrawSeats();
  showSignInResult(detail);
});

// 点了系统通知：打开那件事。项目可能刚被删掉。
addEventListener("open-work", async ({ detail: { board, job } }) => {
  await refreshState().catch(() => {});
  if (state.boards.some(({ id }) => id === board)) openWork(board, job);
});

// ---------- 启动 ----------

// 在 app 里，左上角要给关闭、缩小那三个按钮留位置。
document.body.classList.toggle("in-app", navigator.userAgent.includes("JianshiApp"));

$("app-name").textContent = t.appName;
$("lists").setAttribute("aria-label", t.boards.title);
$("input").placeholder = t.inputPlaceholder;
$("input").setAttribute("aria-label", t.inputPlaceholder);

for (const [id, name, text, open] of [
  ["new-work", "pen", t.start.open, openStart], ["open-chat", "chat", t.chat, openChat],
  ["open-clues", "person", t.clues.title, openClues], ["open-settings", "sliders", t.settings.title, openSettings],
]) {
  $(id).append(icon(name), el("span", "text", text));
  $(id).addEventListener("click", open);
}
$("open-history").append(icon("clock"), el("span", "text", t.history));
openMenuFrom($("open-history"), t.history, historyRows);
setIcon($("new-chat"), "pen", t.newChat);
$("new-chat").addEventListener("click", newConversation);
setIcon($("attach"), "plus", t.attach);

$("input").addEventListener("input", () => { fitInput(); renderComposer(); });
$("input").addEventListener("keydown", (event) => {
  if (!isSendKey(event)) return;
  event.preventDefault();
  if (!answering) send();
});
$("attach").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", async () => {
  await attach([...$("file").files]);
  $("file").value = "";
});
$("input").addEventListener("paste", (event) => {
  const files = pastedImages(event);
  if (!files.length) return;
  event.preventDefault();
  attach(files);
});
// 图片拖到页面任何地方都算添加；不拦住的话，浏览器会直接打开图片，离开聊天页面。
document.addEventListener("dragover", (event) => event.preventDefault());
document.addEventListener("drop", (event) => {
  event.preventDefault();
  if (!$("chat").hidden) attach(imageFiles(event.dataTransfer));
});
$("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  if (answering) stop();
  else send();
});

try {
  state = await getJson("/api/state");
  setUsage(state.usage);
  usageCorner($("usage"));
  refreshUsage();
  addEventListener("focus", () => refreshUsage());
  watchWork();
  picker = modelPicker({
    models: state.models, place: "chat", nodes: [$("model"), $("effort")], id: localStorage.getItem(MODEL_KEY),
    onChange: ({ id }) => {
      localStorage.setItem(MODEL_KEY, id);
      renderComposer();
    },
  });
  setInterval(renderSidebar, 60_000); // “多久以前”要跟着变
  const id = location.hash.slice(1);
  const [, board, job] = id.match(/^board\/([^/]*)(?:\/(.*))?$/) ?? [];
  const signedIn = new URLSearchParams(location.search).get("signin");
  if (signedIn) {
    history.replaceState(null, "", location.pathname);
    newConversation();
    showSignInResult(signedIn);
  } else if (id === "chat") {
    newConversation();
  } else if (id === "clues") {
    openClues();
  } else if (id === "settings") {
    openSettings();
  } else if (board !== undefined) {
    const found = state.boards.some((item) => item.id === board);
    await openBoard(found ? board : null);
    if (found && job) showWork(job);
  } else if (state.conversations.some((conversation) => conversation.id === id)) {
    await openConversation(id);
  } else {
    openStart();
  }
} catch (error) {
  notify(t.errors[error.message] ?? t.errors.unknown);
}
