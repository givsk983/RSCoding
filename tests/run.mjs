// 一次跑完全部检查：node tests/run.mjs。只跑几组：node tests/run.mjs jobs merge
// 用的都是假的 AI，不花额度，也不碰聊天记录。大约 1 分半。
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { boxed } from "./lib.mjs";

const here = import.meta.dirname;
const wanted = process.argv.slice(2);
/** 要自己开隔离的。在渐识渐行的副本里跑时，外面已经有一层，macOS 不让再套，所以跑不了。 */
const BOXES = ["codex", "gemini-work", "codex-limits", "gemini-limits", "claude-limits", "claude-own", "claude-own-asks", "isolation", "install", "python", "lock", "furnish", "preview", "preview-errors", "opened", "opened-deps",
  "look", "look-ends", "look-stops", "look-limits", "bench", "bench-page", "main-page", "map-page", "usage-page", "gate", "wide", "wide-page", "own-page", "online", "preview-online"];
const all = readdirSync(here).filter((name) => name.endsWith(".mjs") && !["lib.mjs", "run.mjs"].includes(name))
  .map((name) => name.slice(0, -4)).filter((name) => !wanted.length || wanted.includes(name));
const skipped = boxed ? all.filter((name) => BOXES.includes(name)) : [];
const groups = all.filter((name) => !skipped.includes(name));
if (skipped.length) console.log(`在副本里跑不了，没有检查这 ${skipped.length} 组：${skipped.join("、")}\n`);
const dir = mkdtempSync(join(boxed ? process.env.TMPDIR : "/tmp", "jianshi-check-"));
/** 要开真的程序或窗口、时间长的，先跑。 */
const LONG = ["look-ends", "look-limits", "gemini-limits", "codex-limits", "preview-errors", "look", "claude-limits", "claude-own-asks", "claude-own", "install"];
groups.sort((a, b) => (LONG.indexOf(b) >= 0) - (LONG.indexOf(a) >= 0) || LONG.indexOf(a) - LONG.indexOf(b));

const run = (name) => new Promise((resolve) => {
  const child = spawn(process.execPath, [join(here, `${name}.mjs`)], { env: { ...process.env, JIANSHI_TEST_DIR: join(dir, name) } });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  child.on("close", (code) => {
    // 没报错却没数完，也算失败。
    const good = code === 0 && /^✓ .*: \d+\/\d+$/m.test(output);
    console.log(good ? output.trim() : `✗ ${name} 没通过：\n${output.trim()}`);
    resolve({ good, count: Number(output.match(/: (\d+)\/\d+$/m)?.[1] ?? 0) });
  });
});

// 不能全部一起跑：电脑忙不过来时，等得够不够久会判断错。
const results = [];
const waiting = [...groups];
await Promise.all(Array.from({ length: availableParallelism() + 2 }, async () => {
  for (let name; (name = waiting.shift());) {
    results.push(await run(name));
  }
}));
const bad = results.filter(({ good }) => !good).length;
if (!groups.length) {
  console.log(skipped.length ? "这几组要在副本外面跑。" : "没有叫这个名字的检查。");
  process.exitCode = 1;
} else if (bad) {
  console.log(`\n有 ${bad} 组没通过。当时的文件留在 ${dir}`);
  process.exitCode = 1;
} else {
  console.log(`\n${skipped.length ? "能跑的都通过了" : "全部通过"}：${groups.length} 组，${results.reduce((sum, { count }) => sum + count, 0)} 项。`);
  rmSync(dir, { recursive: true, force: true });
}
