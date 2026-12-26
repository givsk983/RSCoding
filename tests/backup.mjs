// 自动备份：每天一份、只留 7 份、删掉的东西不留、坏了的数据不会挤掉好的备份、备份能拿回来用。
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, start } from "./lib.mjs";

const { ok, end } = checker("自动备份");
const M = "claude-sonnet-5-6";
const day = new Date().toLocaleDateString("sv-SE");
let app = await start("backup", 4470);
const dir = join(app.dir, "backups");
const list = () => (existsSync(dir) ? readdirSync(dir).sort() : []);
const until = async (ready) => {
  for (let i = 0; i < 160 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  return ready();
};
const say = async (text) => { await (await app.post("/api/chat", { model: M, text })).text(); };
const again = async () => { await app.stop(); app = await start("backup", 4470, { data: app.dir }); };
const has = (text) => list().some((name) => readFileSync(join(dir, name)).includes(text));

ok(await until(() => list().includes(`${day}.db`)), "打开后就有今天的备份", list());
ok((statSync(join(dir, `${day}.db`)).mode & 0o077) === 0, "备份只有自己能读");
await say("今天已经备份过之后说的话");
await again();
await new Promise((resolve) => setTimeout(resolve, 300));
ok(!has("今天已经备份过之后说的话"), "一天只备份一次");

// 以前的备份留 7 份，再早的删掉
for (let i = 10; i < 20; i++) copyFileSync(join(dir, `${day}.db`), join(dir, `2025-01-${i}.db`));
rmSync(join(dir, `${day}.db`));
writeFileSync(join(dir, `${day}.partial`), "上次备份到一半就退出了");
await again();
ok(await until(() => list().includes(`${day}.db`) && list().length === 7), "只留最近 7 份", list());
ok(list()[0] === "2025-01-14.db", "删掉的是最早的几份", list());
ok(has("今天已经备份过之后说的话"), "新的备份里有后来说的话");

// 删掉的东西，备份里也不留
const { conversations } = await app.get("/api/state");
await say("要留下来的话");
await app.post(`/api/conversations/${conversations[0].id}/delete`);
ok(!has("今天已经备份过之后说的话"), "删掉对话，旧备份马上不留", list());
ok(await until(() => list().join() === `${day}.db`) && has("要留下来的话"), "接着存一份删除之后的", list()); // 写到一半的 .partial 不算
ok(!has("今天已经备份过之后说的话"), "新的备份里也没有删掉的话");
const { id } = await app.json("/api/boards", { topic: "要删掉的项目" });
rmSync(join(dir, `${day}.db`));
await again();
ok(await until(() => has("要删掉的项目")), "项目也会备份");
await app.post(`/api/boards/${id}/delete`);
ok(!has("要删掉的项目") && await until(() => list().length === 1) && !has("要删掉的项目"), "删掉项目，备份里也不留");

// 拿备份换回来
await app.stop();
ok(!/Error|没成功/.test(app.log()), "后台无报错", app.log());
const db = join(app.dir, "jianshi.db");
for (const end of ["-wal", "-shm"]) rmSync(db + end, { force: true });
renameSync(db, `${db}.坏的`);
copyFileSync(join(dir, `${day}.db`), db);
app = await start("backup", 4470, { data: app.dir });
const back = (await app.get("/api/state")).conversations;
ok(back.length === 1 && (await app.get(`/api/conversations/${back[0].id}`)).messages[0].content === "要留下来的话", "备份换回来，聊天都在", back);
await say("换回来之后还能聊");
ok((await app.get("/api/state")).conversations.length === 2, "换回来之后还能接着用");
await app.stop();

// 数据坏了的时候，不能拿坏的去顶替好的备份
for (let i = 20; i < 27; i++) copyFileSync(join(dir, `${day}.db`), join(dir, `2025-01-${i}.db`));
rmSync(join(dir, `${day}.db`));
const bytes = readFileSync(db);
const spot = bytes.lastIndexOf(Buffer.from("messages_by_conversation"));
ok(spot > 0, "找得到要弄坏的地方");
for (let page = 4096 * 2; page < bytes.length; page += 4096) bytes.fill(0xab, page, page + 40);
writeFileSync(db, bytes);
const good = list();
app = await start("backup", 4470, { data: app.dir });
await until(() => /没成功/.test(app.log()) || app.p.exitCode !== null);
ok(good.every((name) => list().includes(name)) && !list().includes(`${day}.db`), "数据坏了，好的备份都还在", list());
await app.stop();
end();
