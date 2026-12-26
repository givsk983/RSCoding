// 检查用的窗口：和 app 里一样的 Electron 窗口打开渐识渐行，只是看不见。要点什么、看什么由 lib.mjs 的 openPage 传过来。
import { app, BrowserWindow, session } from "electron";

app.setPath("userData", process.env.CHECK_WINDOW);
app.setActivationPolicy("prohibited");
app.on("window-all-closed", () => {});
const seen = { outside: [], errors: [], left: [] };
let win;
const jobs = {
  /** 在页面里运行。frame 是在页面里嵌着的那个网页里运行。 */
  run: ({ code, frame }) => (frame ? win.webContents.mainFrame.frames[0] : win.webContents.mainFrame).executeJavaScript(`(async()=>{${code}})()`, true),
  size: ({ width }) => win.setContentSize(width, 760),
  seen: () => ({ ...seen, frames: win.webContents.mainFrame.frames.map(({ url }) => url) }),
  load: ({ url }) => win.loadURL(url),
};
app.whenReady().then(() => {
  const allowed = (permission) => permission === "clipboard-sanitized-write";
  session.defaultSession.setPermissionRequestHandler((_, permission, answer) => answer(allowed(permission)));
  win = new BrowserWindow({ show: false, width: 1180, height: 760, useContentSize: true });
  win.webContents.setWindowOpenHandler(({ url }) => { seen.outside.push(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (event) => { seen.left.push(event.url); event.preventDefault(); });
  win.webContents.on("console-message", ({ level, message }) => { if (level === "error") seen.errors.push(message); });
  process.on("message", async ({ id, name, ...given }) => {
    try {
      process.send({ id, value: await jobs[name](given) ?? null });
    } catch (error) {
      process.send({ id, error: String(error?.message ?? error) });
    }
  });
  process.on("disconnect", () => app.exit());
  process.send({ id: 0 });
});
