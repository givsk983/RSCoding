// 检查用的外壳：真的 Electron、真的后台、真的“看不见的窗口”，只是没有渐识渐行自己的窗口，也不在程序坞里出现。由 lib.mjs 的 start 启动。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, utilityProcess } from "electron";
import { closeLooks, look } from "../../desktop/looker.js";

const { CHECK_SERVER, CHECK_NETWORK, CHECK_WINDOW, ...env } = process.env;
app.setPath("userData", CHECK_WINDOW);
app.setActivationPolicy("prohibited");
app.on("window-all-closed", () => {});

/** 开过的窗口里，有没有哪个露出来过。 */
let shown = 0;
app.on("browser-window-created", (_, win) => win.on("show", () => { shown++; }));

app.whenReady().then(() => {
  const server = utilityProcess.fork(CHECK_SERVER, [], { stdio: "inherit", env, execArgv: ["--import", CHECK_NETWORK] });
  server.on("message", async (message) => {
    const answer = (what) => server.postMessage({ ...what, type: "answer", id: message.id });
    if (message.type === "look") answer(await look(message));
    if (message.type === "pick-folder") answer({ folder: readFileSync(join(env.HOME, "pick"), "utf8").trim() });
  });
  server.on("exit", () => { closeLooks(); app.exit(); });
  process.on("message", (message) => {
    if (message === "windows") process.send({ open: BrowserWindow.getAllWindows().length, shown, pid: process.pid });
    if (message === "quit") server.postMessage({ type: "quit" });
  });
  process.on("SIGTERM", () => server.postMessage({ type: "quit" }));
});
