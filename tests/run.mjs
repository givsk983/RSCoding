// 一次跑完全部检查：node tests/run.mjs。只跑几组：node tests/run.mjs jobs merge
// 用的都是假的 AI，不花额度，也不碰聊天记录。大约 30 秒。
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const wanted = process.argv.slice(2);
const groups = readdirSync(here).filter((name) => name.endsWith(".mjs") && !["lib.mjs", "run.mjs"].includes(name))
  .map((name) => name.slice(0, -4)).filter((name) => !wanted.length || wanted.includes(name));
const dir = mkdtempSync("/tmp/jianshi-check-");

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

const results = await Promise.all(groups.map(run));
const bad = results.filter(({ good }) => !good).length;
if (!groups.length) {
  console.log("没有叫这个名字的检查。");
  process.exitCode = 1;
} else if (bad) {
  console.log(`\n有 ${bad} 组没通过。当时的文件留在 ${dir}`);
  process.exitCode = 1;
} else {
  console.log(`\n全部通过：${groups.length} 组，${results.reduce((sum, { count }) => sum + count, 0)} 项。`);
  rmSync(dir, { recursive: true, force: true });
}
