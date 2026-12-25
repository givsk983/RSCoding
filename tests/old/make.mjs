// 改数据库之前运行：node tests/old/make.mjs。用现在的程序和假的 AI 聊几句，导出成 old/v<版本>.sql，给升级检查用。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { start } from "../lib.mjs";

const M = "claude-sonnet-5-6";
const app = await start("make-old", 4480);
await (await app.post("/api/chat", { model: M, text: "升级前说的话" })).text();
const project = join(app.home, "p");
mkdirSync(project);
writeFileSync(join(project, "index.html"), "旧标题");
writeFileSync(join(app.home, "pick"), project); // 假的选文件夹窗口会选它
const { id } = await app.json("/api/boards", { topic: "T" });
const B = `/api/boards/${id}`;
const { ideas } = await app.json(`${B}/ideas`, { text: "一" });
await app.json(`${B}/folder`);
await app.drive(id, "round", { text: "说过的话", seats: [M] });
await app.post(`${B}/jobs`, { idea: ideas[0].id, model: M, text: "" });
const watching = await app.watch(id);
await watching.until(({ jobs }) => jobs[0]?.status === "ready");
watching.close();
await app.stop();

const file = join(app.dir, "jianshi.db");
const db = new DatabaseSync(file);
const { user_version: version } = db.prepare("PRAGMA user_version").get();
db.prepare("UPDATE jobs SET changes = ?").run(JSON.stringify([{ path: "index.html", kind: "modified" }]));
db.close();
const target = join(import.meta.dirname, `v${version}.sql`);
if (existsSync(target)) throw new Error(`已经有了：${target}`);
const dump = execFileSync("sqlite3", [file, ".dump"], { encoding: "utf8" }).replaceAll(app.home, "{{HOME}}");
writeFileSync(target, `${dump}PRAGMA user_version = ${version};\n`);
console.log(`好了：${target}`);
