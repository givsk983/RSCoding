// 聊天数据的自动备份，放在 data/backups/：每天一份，升级数据库之前另存一份，只留最近几份。
// 界面上说了“删除后不能恢复”，所以用户删掉的东西，备份里也不能留：删除之后，旧备份全部换成一份新的。
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { backupsDir } from "./paths.ts";

/** 留最近几份。界面上的说明（strings.zh.js 的 whereNote）里也写着这个数。 */
const KEEP = 7;
const CHECK_EVERY_MS = 60 * 60_000;
/** 连着删几条时，等删完再备份一次。 */
const AFTER_DELETE_MS = 1000;

/** 现有的备份，从旧到新。名字以日期开头，按名字排就是按时间排。 */
function list(): string[] {
  mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  return readdirSync(backupsDir).filter((name) => name.endsWith(".db")).sort();
}

/** 今天的日期，例如 2026-12-25，按这台电脑的时区。 */
const today = () => new Date().toLocaleDateString("sv-SE");

async function save(db: DatabaseSync, name: string): Promise<void> {
  list(); // 确保文件夹在
  const temp = join(backupsDir, `${name}.partial`);
  rmSync(temp, { force: true }); // 上次备份到一半就退出时会留下
  await backup(db, temp);
  chmodSync(temp, 0o600);
  // 先确认这一份是好的，再让它顶替旧的。数据要是坏了，就不能把以前好的备份挤掉。
  const copy = new DatabaseSync(temp);
  try {
    copy.exec("PRAGMA journal_mode = DELETE"); // 只留一个文件，不要旁边的日志
    const { quick_check: result } = copy.prepare("PRAGMA quick_check").get() as { quick_check: string };
    if (result !== "ok") throw new Error(`数据库有损坏，这次没有备份：${result}`);
  } finally {
    copy.close();
  }
  renameSync(temp, join(backupsDir, `${name}.db`));
  for (const old of list().slice(0, -KEEP)) rmSync(join(backupsDir, old), { force: true });
}

let last: Promise<void> = Promise.resolve();
/** 一份一份来。备份不成不影响使用，只记进运行记录。 */
function saveToday(db: DatabaseSync): void {
  last = last.then(() => save(db, today())).catch((error) => console.error("自动备份没成功：", error));
}

/** 升级数据库之前调用。这一份存不下来就不升级，免得升坏了没有退路。 */
export const backupBeforeUpgrade = (db: DatabaseSync, version: number) => save(db, `${today()}-升级前-版本${version}`);

/** 今天还没备份过就备份一份，之后每小时看一次。 */
export function backUpDaily(db: DatabaseSync): void {
  const check = () => { if (!list().includes(`${today()}.db`)) saveToday(db); };
  check();
  setInterval(check, CHECK_EVERY_MS).unref();
}

let timer: NodeJS.Timeout | undefined;
/** 用户删掉东西之后调用：旧备份马上删掉，再存一份删除之后的。 */
export function dropOldBackups(db: DatabaseSync): void {
  for (const name of list()) rmSync(join(backupsDir, name), { force: true });
  clearTimeout(timer);
  timer = setTimeout(() => saveToday(db), AFTER_DELETE_MS).unref();
}
