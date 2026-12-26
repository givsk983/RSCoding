// 对照用：同一个网页，用一个什么都不拦的窗口打开。证明 look-limits.mjs 里那些办法平时真的连得出去，拦住才有意义。
import { app, BrowserWindow, session } from "electron";

app.setPath("userData", process.env.CHECK_WINDOW);
app.setActivationPolicy("prohibited");
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_, permission, answer) => answer(false)); // 不让它真的去问用户要摄像头
  session.defaultSession.on("will-download", (event) => event.preventDefault());
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, disableDialogs: true } });
  win.webContents.setWindowOpenHandler(() => ({ action: "allow", overrideBrowserWindowOptions: { show: false } }));
  await win.loadURL(process.argv.at(-1));
  for (let i = 0; i < 150 && win.webContents.getTitle() !== "试完了"; i++) await new Promise((resolve) => setTimeout(resolve, 100));
  await new Promise((resolve) => setTimeout(resolve, 2000));
  app.exit();
}).catch((error) => { console.error(error); app.exit(1); });
