// 假的 app 外壳：后台以为自己装在 app 里。它发给外壳的话记进 shell.jsonl，选文件夹时直接给 pick 里写的那个。
import { appendFileSync, readFileSync } from "node:fs";
const listeners = [];
process.parentPort = {
  on: (_, listener) => listeners.push(listener),
  postMessage: (message) => {
    appendFileSync(process.env.HOME + "/shell.jsonl", JSON.stringify(message) + "\n");
    if (message.type !== "pick-folder") return;
    const folder = readFileSync(process.env.HOME + "/pick", "utf8");
    setTimeout(() => listeners.forEach((listener) => listener({ data: { type: "answer", id: message.id, folder } })));
  },
};
