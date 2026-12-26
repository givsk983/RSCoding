// 以前每一版的数据，都要能升级到现在的版本，内容一样不少。old/ 里是用当时的程序生成的数据。
// 改了数据库、版本号加一时：把改之前的数据也导出一份放进 old/。
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { checker, prepare, start } from "./lib.mjs";

const { ok, end } = checker("旧数据升级");
const old = join(import.meta.dirname, "old");
const M = "claude-sonnet-5-6";
const versionOf = (db) => db.prepare("PRAGMA user_version").get().user_version;

const fresh = await start("fresh", 4440);
await fresh.stop();
const newest = new DatabaseSync(join(fresh.dir, "jianshi.db"));
const latest = versionOf(newest);
newest.close();
ok(!readdirSync(fresh.dir).includes("backups") || !readdirSync(join(fresh.dir, "backups")).some((name) => name.includes("升级前")), "全新的数据不算升级");

async function upgrade(file, port) {
  const from = Number(file.match(/\d+/)[0]);
  const say = (right, what, extra) => ok(right, `从版本 ${from}：${what}`, extra);
  const name = `v${from}`;
  const { home, dir } = prepare(name);
  let db = new DatabaseSync(join(dir, "jianshi.db"));
  db.exec(readFileSync(join(old, file), "utf8").replaceAll("{{HOME}}", home));
  say(versionOf(db) === from, "旧数据放好了");
  const conversation = db.prepare("SELECT id FROM conversations").get().id;
  const job = from >= 4 ? db.prepare("SELECT id FROM jobs").get() : undefined;
  // 版本 12 给点子换了一张新表：点子的先后、上下级、更正记录都不能丢。
  const kept = from >= 3 ? db.prepare("SELECT id, parent_id, text, note, status, message_id, created_at FROM ideas ORDER BY rowid").all() : [];
  if (from >= 8 && kept.length) {
    db.prepare("INSERT INTO idea_edits (id, board_id, idea_id, message_id, before, after, created_at) SELECT 'e1', board_id, id, message_id, '{}', '{}', created_at FROM ideas WHERE message_id IS NOT NULL LIMIT 1").run();
  }
  const edits = from >= 8 ? db.prepare("SELECT COUNT(*) AS n FROM idea_edits").get().n : 0;
  db.close();

  const project = join(home, "p");
  if (job) { // 升级前 AI 做好、还没采用的一件事
    const put = (path, text) => { mkdirSync(path, { recursive: true }); writeFileSync(join(path, "index.html"), text); };
    put(project, "旧标题");
    put(join(dir, "jobs", job.id, "base"), "旧标题");
    put(join(dir, "jobs", job.id, "work"), "新标题");
    put(join(dir, "jobs", job.id, "result"), "新标题");
  }

  let app = await start(name, port, { data: dir });
  const { conversations, boards } = await app.get("/api/state");
  say(conversations?.length === 1 && conversations[0].id === conversation, "旧对话还在", conversations);
  const { messages } = await app.get(`/api/conversations/${conversation}`);
  say(messages.length === 2 && messages[0].content === "升级前说的话", "旧消息还在", messages);
  say((await app.get("/api/clues")).waiting === 1, "没整理过的消息还等着整理");

  if (job) {
    const B = `/api/boards/${boards[0].id}`;
    const state = await app.get(B);
    say(state.messages.length === 2 && state.ideas.length >= 1 && state.overview && state.board.folder, "讨论、点子、概况都在");
    say(Array.isArray(state.problems) && Array.isArray(state.jobs[0].overlap) && state.jobs[0].status === "ready" && state.jobs[0].effort === "medium",
      "没处理完的事还在", state.jobs);
    if (from < 9) say(state.jobs[0].spent === null, "以前做完的不知道用了多久，留空", state.jobs[0].spent);
    const { turns } = await app.json(`${B}/jobs/${job.id}/log`);
    const noted = turns.length === 1 && !turns[0].images.length && (from < 10 ? !turns[0].log.length : turns[0].log.length === 2); // 版本 10 才开始记做过的步骤
    say(noted && state.jobs[0].turns[0].summary, "总结还在；以前没有记步骤的空着，记了的还在", turns);
    say(state.wide === false && !state.jobs[0].sites.length, "“放开干活”是关着的");
    const act = async (action) => (await app.post(`${B}/jobs/${job.id}/${action}`)).ok && readFileSync(join(project, "index.html"), "utf8");
    say(await act("apply") === "新标题", "升级前做好的，升级后能采用");
    say(await act("undo") === "旧标题", "也能撤销");
    if (from === 6) { // 版本 7 把强度从 Gemini 的型号名字里分了出来
      say(state.messages[1].model === "gemini-4-hydrogen", "以前 Gemini 说的话还认得", state.messages.map(({ model }) => model));
      say((await app.get("/api/clues")).extractor === "gemini-helium", "整理线索还是选的那个");
    }
  } else {
    say(Array.isArray(boards) && !boards.length, "新表可用");
    const { id } = await app.json("/api/boards", { topic: "升级后" });
    const state = await app.drive(id, "round", { text: "", seats: [M] });
    say(state.messages.length === 1 && state.ideas.length === 6, "讨论可用");
  }
  await app.stop();

  db = new DatabaseSync(join(dir, "jianshi.db"));
  say(versionOf(db) === latest, "到了最新版本", versionOf(db));
  const now = db.prepare("SELECT id, parent_id, text, note, status, message_id, created_at FROM ideas ORDER BY rowid").all();
  if (kept.length) {
    const same = kept.every((idea, i) => JSON.stringify({ ...idea, status: "" }) === JSON.stringify({ ...now[i], status: "" })); // 上面采用、撤销过，状态会变
    say(same && now.length === kept.length, "点子一条不少，先后和上下级都没变", [kept, now]);
    say(!db.prepare("SELECT COUNT(*) AS n FROM ideas WHERE wait <> '' OR seen <> 1").get().n, "以前的点子不会都冒出绿点");
  }
  if (from >= 8) say(edits > 0 && db.prepare("SELECT COUNT(*) AS n FROM idea_edits").get().n === edits, "更正记录还在", edits);
  say(db.prepare("PRAGMA integrity_check").get().integrity_check === "ok" && !db.prepare("PRAGMA foreign_key_check").all().length, "数据库完整");
  db.close();

  const backups = readdirSync(join(dir, "backups")).filter((item) => item.includes("升级前"));
  say(backups.length === 1, "升级前先备份了一份", backups);
  if (backups.length) {
    db = new DatabaseSync(join(dir, "backups", backups[0]));
    say(versionOf(db) === from && db.prepare("SELECT content FROM messages").get().content === "升级前说的话", "备份是升级之前的样子");
    db.close();
  }

  app = await start(name, port, { data: dir });
  say((await app.get("/api/state")).conversations.length === 1, "再次打开正常");
  say(readdirSync(join(dir, "backups")).filter((item) => item.includes("升级前")).length === 1, "没有升级，就不再多备份");
  await app.stop();
}

await Promise.all(readdirSync(old).filter((file) => file.endsWith(".sql")).sort().map((file, i) => upgrade(file, 4461 + i)));
end();
