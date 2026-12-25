// 一份数据同时只能给一个渐识渐行用。不然后开的那个会以为前一个正在干活的 AI 已经断了，还会重复整理线索。
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dataDir } from "./paths.ts";

let held: DatabaseSync | undefined;

/** 占住这份数据，已经被别的渐识渐行占着就返回 false。程序退出或意外断掉时，系统会自动放开。 */
export function lockData(): boolean {
  const lock = new DatabaseSync(join(dataDir, "lock.db"));
  try {
    lock.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
    held = lock; // 一直留着，不然会被回收，锁就松了
    return true;
  } catch {
    lock.close();
    return false;
  }
}
