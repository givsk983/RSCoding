import { closeBoard, redrawSeats, showBoard, showWork } from "/boards.js";
import { showClues } from "/clues.js";
import { ask, tell } from "/dialog.js";
import { api, button, el, getJson, icon, readEvents, setIcon } from "/dom.js";
import { base64Of, imageFiles, MAX_IMAGES, prepareImage } from "/images.js";
import { renderMarkdown } from "/markdown.js";
import { modelPicker } from "/models.js";
import { showSettings } from "/settings.js";
import t from "/strings.zh.js";

const $ = (id) => document.getElementById(id);
const MODEL_KEY = "jianshi.model";

let picker;             // 选型号和思考强度
let state;              // 服务端状态：模型、登录情况、对话列表
let currentId = null;   // 当前对话，null 表示新对话
let boardId = null;     // 当前打开的项目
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

function sidebarItem(title, current, onOpen) {
  const item = el("div", "item");
  const open = button("", onOpen);
  open.append(el("span", "name", title));
  open.title = title;
  if (current) open.setAttribute("aria-current", "true");
  item.append(open);
  return item;
}

/** 项目名字旁边的小字：先说等用户看的，再说在忙的。 */
function boardStatus(board) {
  const status = ["asking", "ready", "running", "stopped"].find((name) => board[name]);
  return status ? [el("span", `status is-${status}`, t.boards.sidebar[status](board[status]))] : [];
}

function renderSidebar() {
  const key = JSON.stringify([state.boards, state.conversations, boardId, currentId]);
  if (key === sidebarKey) return;
  sidebarKey = key;

  const create = button("", () => openBoard(null), "add");
  create.id = "new-board";
  setIcon(create, "plus", t.boards.create);
  const projects = el("h2", "", t.boards.title);
  projects.append(create);

  $("lists").replaceChildren(
    projects,
    ...state.boards.map((board) => {
      const item = sidebarItem(board.topic, board.id === boardId, () => openBoard(board.id));
      item.firstChild.append(...boardStatus(board));
      return item;
    }),
    ...(state.boards.length ? [] : [button(t.boards.first, () => openBoard(null), "hint")]),
    ...(state.conversations.length ? [el("h2", "", t.conversations)] : []),
    ...state.conversations.map(({ id, title }) => {
      const item = sidebarItem(title, id === currentId, () => openConversation(id));
      const remove = button("×", () => removeConversation(id), "remove");
      remove.title = t.remove;
      remove.setAttribute("aria-label", t.removeConversation(title));
      item.append(remove);
      return item;
    }),
  );
}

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
  $("drafts").replaceChildren(...drafts.map((source, i) => {
    const item = el("div", "draft");
    const remove = button("×", () => {
      drafts.splice(i, 1);
      renderDrafts();
      renderComposer();
    }, "remove");
    remove.setAttribute("aria-label", t.removeImage);
    item.append(picture(source), remove);
    return item;
  }));
}

function picture(source) {
  const image = el("img");
  image.src = source;
  image.alt = t.image;
  return image;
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

function fitInput() {
  $("input").style.height = "auto";
  $("input").style.height = `${$("input").scrollHeight}px`;
}

// ---------- 对话 ----------

function resetView(id, page = "chat") {
  view++;
  closeBoard();
  currentId = page === "chat" ? id : null;
  boardId = page === "board" ? id : null;
  answering = false;
  clearNotice();
  const hash = { chat: id ?? "", clues: "clues", settings: "settings", board: `board/${id ?? ""}` }[page];
  history.replaceState(null, "", hash ? `#${hash}` : location.pathname);
  for (const name of ["chat", "clues", "settings", "board"]) $(name).hidden = page !== name;
  for (const name of ["clues", "settings"]) {
    if (page === name) $(`open-${name}`).setAttribute("aria-current", "true");
    else $(`open-${name}`).removeAttribute("aria-current");
  }
  $("messages").replaceChildren();
}

/** 按时间挑一句问候，只看这台电脑的时钟。 */
const greeting = () => t.greetings.findLast(([from]) => from <= new Date().getHours())[1];

function newConversation() {
  resetView(null);
  $("messages").append(el("p", "empty", greeting()));
  renderSidebar();
  renderComposer();
  $("input").focus();
}

function openClues() {
  resetView(null, "clues");
  renderSidebar();
  showClues(openConversation);
}

function openSettings() {
  resetView(null, "settings");
  renderSidebar();
  showSettings({ state, signIn: signInChatGPT, signOut: signOutChatGPT });
}

/** id 为 null 时打开新建页面。 */
function openBoard(id) {
  resetView(id, "board");
  renderSidebar();
  return showBoard(id, {
    models: () => state.models, workers: () => state.workers, noGpt: () => state.noGpt, maxRunning: () => state.maxRunning, maxSeats: () => state.maxSeats, light: () => state.light,
    signIn: signInChatGPT, refresh: refreshState, open: openBoard, remove: () => removeBoard(id),
  });
}

async function removeBoard(id) {
  if (!await ask(t.boards.removeConfirm, t.remove)) return;
  try {
    await api(`/api/boards/${id}/delete`, {});
    if (id === boardId) newConversation();
    await refreshState();
  } catch (error) {
    tell(t.errors[error.message] ?? t.errors.unknown);
  }
}

async function openConversation(id) {
  resetView(id);
  const opened = view;
  renderSidebar();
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
          currentId = event.conversationId;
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
  renderSidebar();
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

// 点了系统通知：打开那个项目的“进展”。项目可能刚被删掉。
addEventListener("open-work", async ({ detail }) => {
  await refreshState().catch(() => {});
  if (!state.boards.some(({ id }) => id === detail)) return;
  if (boardId !== detail) await openBoard(detail);
  showWork();
});

// ---------- 启动 ----------

// 在 app 里，左上角要给关闭、缩小那三个按钮留位置。
document.body.classList.toggle("in-app", navigator.userAgent.includes("JianshiApp"));

// 名字由浅到深，就是“渐”。
$("app-name").replaceChildren(...[...t.appName].map((letter) => el("span", "", letter)));
$("new-chat").append(icon("pen"), t.newChat);
$("input").placeholder = t.inputPlaceholder;
$("input").setAttribute("aria-label", t.inputPlaceholder);

$("open-clues").append(icon("person"), t.clues.title);
$("open-settings").append(icon("sliders"), t.settings.title);
setIcon($("attach"), "image", t.attach);

$("open-clues").addEventListener("click", openClues);
$("new-chat").addEventListener("click", newConversation);
$("open-settings").addEventListener("click", openSettings);
$("input").addEventListener("input", () => { fitInput(); renderComposer(); });
$("input").addEventListener("keydown", (event) => {
  // 用输入法选字时按回车，不能当成发送（keyCode 229 是 Safari 的情况）。
  if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!answering) send();
});
$("attach").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", async () => {
  await attach([...$("file").files]);
  $("file").value = "";
});
$("input").addEventListener("paste", (event) => {
  const files = imageFiles(event.clipboardData);
  // 从网页或表格复制文字时，剪贴板里可能还带着一张图，这时以文字为准。
  const richText = event.clipboardData.types.includes("text/html") && event.clipboardData.getData("text/plain").trim();
  if (!files.length || richText) return;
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
  watchWork();
  picker = modelPicker({
    models: state.models, place: "chat", nodes: [$("model"), $("effort")], id: localStorage.getItem(MODEL_KEY),
    onChange: ({ id }) => {
      localStorage.setItem(MODEL_KEY, id);
      renderComposer();
    },
  });
  const id = location.hash.slice(1);
  const [, board] = id.match(/^board\/(.*)$/) ?? [];
  if (id === "clues") {
    openClues();
  } else if (id === "settings") {
    openSettings();
  } else if (board !== undefined) {
    await openBoard(state.boards.some((item) => item.id === board) ? board : null);
  } else if (state.conversations.some((conversation) => conversation.id === id)) {
    await openConversation(id);
  } else {
    newConversation();
    const result = new URLSearchParams(location.search).get("signin");
    if (result) {
      history.replaceState(null, "", location.pathname);
      showSignInResult(result);
    }
  }
} catch (error) {
  notify(t.errors[error.message] ?? t.errors.unknown);
}
