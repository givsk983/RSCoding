// Mac app 的外壳：开窗口、放菜单、启动后台（src/server.ts）。界面和功能都在 public/ 和 src/ 里。
import { createWriteStream, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, dialog, Menu, nativeTheme, Notification, session, shell, utilityProcess } from "electron";
import { closeLooks, look } from "./looker.js";

const root = join(import.meta.dirname, "..");
const ORIGIN = `http://127.0.0.1:${process.env.PORT ?? 4317}`;
/** 渐识渐行存东西的地方：data 是聊天记录和登录凭证，window 是窗口自己的东西（大小、上次选的模型）。试跑时可以换到别处。 */
const home = process.env.JIANSHI_HOME ?? join(app.getPath("appData"), "jianshi");
/** 源代码所在的文件夹，打包时写进去的（desktop/build.js）。 */
const { source } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

mkdirSync(join(home, "window"), { recursive: true, mode: 0o700 });
app.setPath("userData", join(home, "window"));
app.setName("渐识渐行");
app.setAboutPanelOptions({ applicationName: "渐识渐行", applicationVersion: app.getVersion(), version: "", copyright: "自己用的多模型聊天 app，记录存在这台电脑上。" });

const MAX_LOG_BYTES = 1_000_000;

let win;
let server;
let serverRunning = false;
let quitting = false;

// ---------- 后台 ----------

/** 运行记录，出问题时看。接着上次的往下写；太长时换一个新的，旧的留在 log-old.txt 里。 */
function openLog() {
  const file = join(home, "log.txt");
  if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG_BYTES) renameSync(file, join(home, "log-old.txt"));
  const log = createWriteStream(file, { flags: "a", mode: 0o600 });
  log.write(`\n—— ${new Date().toLocaleString("zh-CN")} 打开渐识渐行 ——\n`);
  return log;
}

function startServer() {
  // 从访达打开时，系统给的 PATH 很短，找不到 node、npm 这些工具，AI 跑测试会用到。
  const PATH = [process.env.PATH, join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(":");
  server = utilityProcess.fork(join(root, "src", "server.ts"), [], {
    serviceName: "渐识渐行后台",
    stdio: "pipe",
    env: {
      ...process.env, PATH, LANG: process.env.LANG ?? "zh_CN.UTF-8",
      JIANSHI_DATA_DIR: join(home, "data"), ...(source && { JIANSHI_SOURCE: source }),
    },
  });
  serverRunning = true;
  const log = openLog();
  server.stdout.pipe(log, { end: false });
  server.stderr.pipe(log, { end: false });
  server.on("message", onServerMessage);
  server.on("exit", () => {
    serverRunning = false;
    closeLooks();
    if (quitting) app.quit();
    else fail("渐识渐行的后台停了", `重新打开渐识渐行就好，聊天记录都还在。\n\n如果总是这样，原因写在这个文件的最后：\n${join(home, "log.txt")}`);
  });
}

/** 说清楚原因，然后退出。 */
function fail(message, detail) {
  if (quitting) return;
  quitting = true;
  dialog.showMessageBoxSync({ type: "error", message, detail, buttons: ["退出"] });
  if (serverRunning) server.kill();
  app.exit(1);
}

async function onServerMessage(message) {
  if (message.type === "ready") {
    openWindow();
  } else if (message.type === "port-busy") {
    fail("渐识渐行没能打开", message.byJianshi
      ? "渐识渐行已经在“启动.command”的窗口里开着了。关掉那个窗口，再打开渐识渐行。"
      : `它要用的 ${new URL(ORIGIN).port} 端口被别的程序占着。重启电脑，再打开渐识渐行。`);
  } else if (message.type === "in-use") {
    fail("渐识渐行已经开着了", "可能开在“启动.command”的窗口里，或者开在 Claude 的预览面板里。关掉那一份，再打开渐识渐行。");
  } else if (message.type === "pick-folder") {
    showWindow();
    const { filePaths } = await dialog.showOpenDialog(win, {
      message: message.prompt, buttonLabel: "选这个", properties: ["openDirectory", "createDirectory"],
    });
    server.postMessage({ type: "answer", id: message.id, folder: filePaths[0] });
  } else if (message.type === "look") {
    // 动手的 AI 在看自己做的网页，用的是看不见的窗口。
    const seen = await look(message);
    if (serverRunning) server.postMessage({ ...seen, type: "answer", id: message.id });
  } else if (message.type === "notify") {
    notify(message);
  } else if (message.type === "signin") {
    showWindow();
    inPage(`window.dispatchEvent(new CustomEvent("signin", { detail: ${JSON.stringify(message.outcome)} }))`);
  }
}

const notices = new Set(); // 不留着的话会被回收，点了就没反应

/** AI 做完了、有事要问、没做成时，发系统通知。用户正看着渐识渐行就不发。第一次发时，系统会问用户同不同意。 */
function notify({ title, body, board, job }) {
  if (win?.isFocused()) return;
  app.dock.bounce("informational");
  if (!Notification.isSupported()) return;
  const notice = new Notification({ title, body });
  const forget = () => notices.delete(notice);
  notice.on("click", () => {
    forget();
    showWindow();
    inPage(`window.dispatchEvent(new CustomEvent("open-work", { detail: ${JSON.stringify({ board, job })} }))`);
  });
  notice.on("close", forget);
  notice.on("failed", (_, error) => { forget(); console.error("通知没发出去：", error); });
  notices.add(notice);
  notice.show();
}

// ---------- 窗口 ----------

const inPage = (code) => win?.webContents.executeJavaScript(code).catch(() => {});
const click = (id) => () => { showWindow(); inPage(`document.getElementById("${id}").click()`); };

/** 网页链接都用平时的浏览器打开，窗口里只显示渐识渐行自己。 */
function openOutside(url) {
  if (/^https?:\/\//.test(url)) shell.openExternal(url);
}

function showWindow() {
  if (!serverRunning) return;
  if (!win) openWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
}

function openWindow() {
  win = new BrowserWindow({
    name: "main", windowStatePersistence: true,
    width: 1180, height: 800, minWidth: 820, minHeight: 560,
    title: "渐识渐行", titleBarStyle: "hiddenInset", trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#181818" : "#ffffff",
    show: false,
  });
  const page = win.webContents;
  // 页面靠这个知道自己在 app 里，给左上角的红绿灯留出位置。
  page.setUserAgent(`${page.getUserAgent()} JianshiApp`);
  page.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: "deny" }; });
  page.on("will-navigate", (event) => {
    if (new URL(event.url).origin === ORIGIN) return;
    event.preventDefault();
    openOutside(event.url);
  });
  page.on("context-menu", (_, { isEditable, selectionText, editFlags, linkURL }) => {
    const items = [
      ...(isEditable ? [{ role: "cut", label: "剪切", enabled: editFlags.canCut }] : []),
      ...(isEditable || selectionText.trim() ? [{ role: "copy", label: "复制", enabled: editFlags.canCopy }] : []),
      ...(isEditable ? [{ role: "paste", label: "粘贴", enabled: editFlags.canPaste }, { role: "selectAll", label: "全选" }] : []),
      ...(/^https?:/.test(linkURL) && new URL(linkURL).origin !== ORIGIN ? [{ label: "用浏览器打开链接", click: () => openOutside(linkURL) }] : []),
    ];
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  page.on("render-process-gone", (_, { reason }) => { if (reason !== "clean-exit") page.reload(); });

  // 点红色按钮只是收起窗口：写到一半的话还在，AI 也继续干活。
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    if (win.isFullScreen()) {
      win.once("leave-full-screen", () => win.hide());
      win.setFullScreen(false);
    } else {
      win.hide();
    }
  });
  win.on("closed", () => { win = undefined; });
  win.once("ready-to-show", () => win.show());
  win.loadURL(ORIGIN);
}

// ---------- 菜单 ----------

const line = { type: "separator" };
const menu = () => Menu.buildFromTemplate([
  { label: "渐识渐行", submenu: [
    { role: "about", label: "关于渐识渐行" }, line,
    { label: "设置…", accelerator: "Cmd+,", click: click("open-settings") }, line,
    { role: "hide", label: "隐藏渐识渐行" }, { role: "hideOthers", label: "隐藏其他" }, { role: "unhide", label: "全部显示" }, line,
    { role: "quit", label: "退出渐识渐行" },
  ] },
  { label: "文件", submenu: [
    { label: "新的一件事", accelerator: "Cmd+N", click: click("new-work") },
    { label: "新对话", accelerator: "Alt+Cmd+N", click: click("new-chat") },
    { label: "新项目", accelerator: "Shift+Cmd+N", click: click("new-board") }, line,
    { role: "close", label: "关闭窗口" },
  ] },
  { label: "编辑", submenu: [
    { role: "undo", label: "撤销" }, { role: "redo", label: "重做" }, line,
    { role: "cut", label: "剪切" }, { role: "copy", label: "复制" }, { role: "pasteAndMatchStyle", label: "粘贴", accelerator: "Cmd+V" },
    { role: "selectAll", label: "全选" },
  ] },
  { label: "显示", submenu: [
    { role: "zoomIn", label: "放大", accelerator: "Cmd+=" }, { role: "zoomOut", label: "缩小" }, { role: "resetZoom", label: "实际大小" }, line,
    { role: "togglefullscreen", label: "全屏" },
  ] },
  { role: "windowMenu", label: "窗口", submenu: [
    { role: "minimize", label: "最小化" }, { role: "zoom", label: "缩放" }, line, { role: "front", label: "全部移到前面" },
  ] },
]);

// ---------- 打开和退出 ----------

/** 有 AI 在干活时，退出前问一句。 */
async function sureToQuit() {
  const { boards } = await fetch(`${ORIGIN}/api/state`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).catch(() => ({ boards: [] }));
  const busy = boards.reduce((sum, { running }) => sum + running, 0);
  if (!busy) return true;
  showWindow();
  const { response } = await dialog.showMessageBox(win, {
    message: `还有 ${busy} 个 AI 在干活`, detail: "退出后它们会停下，没做完的可以下次接着做。只想收起窗口的话，点左上角的红色按钮。",
    buttons: ["退出", "先不退出"], defaultId: 1, cancelId: 1,
  });
  return response === 0;
}

let asking = false;
app.on("before-quit", async (event) => {
  if (!serverRunning) { quitting = true; return; }
  // 后台要先把写到一半的回答存好，存完它自己退出，app 再跟着退出。
  event.preventDefault();
  if (quitting || asking) return;
  asking = true;
  const sure = await sureToQuit();
  asking = false;
  if (!sure) return;
  quitting = true;
  win?.hide();
  server.postMessage({ type: "quit" });
  setTimeout(() => app.exit(), 30_000);
});

app.on("activate", showWindow);
app.on("second-instance", showWindow);
app.on("window-all-closed", () => {});

async function start() {
  await app.whenReady();
  // 页面只需要“复制”用的剪贴板，别的权限（摄像头、定位等）一律不给。
  const allowed = (permission) => permission === "clipboard-sanitized-write";
  session.defaultSession.setPermissionRequestHandler((_, permission, answer) => answer(allowed(permission)));
  session.defaultSession.setPermissionCheckHandler((_, permission) => allowed(permission));
  Menu.setApplicationMenu(menu());
  startServer();
}

// 已经开着一个时，不再开第二个。
if (app.requestSingleInstanceLock()) start();
else app.quit();
