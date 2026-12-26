// 装成 Mac app 时，后台由外壳（desktop/main.js）启动，窗口、选文件夹这些事交给外壳做。
// 用“启动.command”时没有外壳，inApp 是 false。
import { randomUUID } from "node:crypto";

interface Port {
  postMessage(message: object): void;
  on(event: "message", listener: (event: { data: any }) => void): void;
}
const port = (process as unknown as { parentPort?: Port }).parentPort;
export const inApp = Boolean(port);

const waiting = new Map<string, (answer: any) => void>();
const quitListeners: (() => void)[] = [];

port?.on("message", ({ data }) => {
  if (data.type === "quit") {
    for (const listener of quitListeners) listener();
  } else if (data.type === "answer") {
    waiting.get(data.id)?.(data);
    waiting.delete(data.id);
  }
});

/** 用户退出 app 时调用。 */
export const onQuit = (listener: () => void) => { quitListeners.push(listener); };

export const tellShell = (message: object) => port?.postMessage(message);

/** 请外壳做一件事，等它的回答。 */
export function askShell(message: object): Promise<any> {
  const id = randomUUID();
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    tellShell({ ...message, id });
  });
}

/** 请外壳弹出选文件夹的窗口。用户取消时返回 undefined。 */
export const askFolder = async (prompt: string): Promise<string | undefined> => (await askShell({ type: "pick-folder", prompt })).folder;
