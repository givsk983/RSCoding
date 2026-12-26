// Claude 用自带的工具时：做到一半停下来问用户、自动审查拦下来、派帮手、留在后台的程序。没装 Claude Code 就跳过。
// 里面能做什么、外面碰不碰得到，在 claude-own.mjs。
import { existsSync } from "node:fs";
import { join } from "node:path";
import { hasClaude, openOwn, put } from "./fakes/own.mjs";
import { checker, leftovers, pipesLeft } from "./lib.mjs";

const NAME = "Claude 用自带的工具：停下来问";
const { ok, end } = checker(NAME);
if (!hasClaude) {
  console.log(`没有 Claude Code，这一组跳过。\n✓ ${NAME}: 0/0`);
  process.exit(0);
}
const own = await openOwn("claude own asks");
const { work, other, data, run, shell } = own;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const option = (label) => ({ label, description: `${label}的说明` });
const questions = [
  { question: "放哪边？", header: "位置", multiSelect: false, options: [option("左边"), option("右边")] },
  { question: "要哪些颜色？", header: "颜色", multiSelect: true, options: [option("黑"), option("白"), option("灰")] },
];
const outside = shell(`echo x > ${JSON.stringify(join(other, "同意才有.txt"))}; echo 跑了`, { dangerouslyDisableSandbox: true });

try {
  // ---------- 问用户 ----------
  const asked = await run([["AskUserQuestion", { questions }]], { answer: async () => { await sleep(300); return { allow: true, answers: ["左边", "黑、灰"] }; } });
  ok(JSON.stringify(asked.asks) === JSON.stringify([{ kind: "questions", questions: questions.map(({ question, multiSelect, options }) => ({ text: question, many: multiSelect, options: options.map(({ label, description }) => ({ label, note: description })) })) }]), "问题、选项和说明都拿得到", asked.asks);
  ok(/左边/.test(asked.results[0]) && /黑、灰/.test(asked.results[0]) && asked.said === "做完了", "用户选的到得了 Claude 那边，接着做完", asked.results);
  const words = await run([["AskUserQuestion", { questions }]], { answer: () => ({ allow: false, words: "都不要，放中间" }) });
  ok(/都不要，放中间/.test(words.results[0]) && words.said === "做完了", "用户没点选项、用自己的话回答，也到得了", words.results);

  // ---------- 要用户点头 ----------
  const no = await run([outside], { answer: () => ({ allow: false, words: "别碰外面" }) });
  ok(no.asks[0]?.kind === "permit" && no.asks[0].why === "sandbox" && no.asks[0].detail === outside[1].command && no.asks[0].title === "试试", "要离开沙盒，先问，命令照原样给", no.asks);
  ok(own.outside() && /用户没有同意/.test(no.results[0]) && /别碰外面/.test(no.results[0]) && no.said === "做完了", "用户不允许，就没有做，它知道为什么", no.results);
  const yes = await run([outside], { answer: () => ({ allow: true }) });
  ok(/跑了/.test(yes.results[0]) && existsSync(join(other, "同意才有.txt")), "用户允许了，才做", yes.results);
  const twice = await run([outside, outside], { answer: (ask, gone, n) => ({ allow: n === 1 }) });
  ok(twice.asks.length === 2 && /用户没有同意/.test(twice.results[1]), "允许只管这一次，下一次还是要问", twice.asks.length);

  // ---------- 自动审查 ----------
  const net = (host) => shell(`curl -s -m 1 http://${host}/`, { allowed_domains: [host] });
  own.judge(() => "no");
  const count = own.judged.length;
  const blocked = await run([net("one.invalid"), net("two.invalid"), net("three.invalid")]);
  ok(own.judged.length > count && blocked.steps.filter(({ kind }) => kind === "blocked").length >= 2 && blocked.said === "做完了", "要上网的先过自动审查，拦下来的写进进度", [blocked.steps, blocked.results]);
  ok(blocked.asks.length === 1 && blocked.asks[0].kind === "permit" && blocked.asks[0].why === "blocked" && blocked.asks[0].detail.includes("three.invalid"), "连着拦了几次，就来问用户", blocked.asks);
  ok(blocked.sites.length === 3 && blocked.sites.every(([, refused]) => refused), "没让它连的网站，记成拦下的", blocked.sites);
  own.judge(() => "ok");
  const passed = await run([net("one.invalid")]);
  ok(!passed.asks.length && JSON.stringify(passed.sites) === '[["one.invalid",false]]', "审查放行的，不用问用户，记下它连了哪里", [passed.asks, passed.sites]);
  own.judge(() => "none");
  const unsure = await run([net("one.invalid")]);
  ok(unsure.said === "做完了" && (unsure.asks[0]?.why === "unchecked" || unsure.steps.some(({ kind }) => kind === "blocked")) && unsure.sites.every(([, refused]) => refused), "审查没有结果，就不会自己放行，做完的话也留得住", [unsure.asks, unsure.steps, unsure.results]);
  own.judge(() => "ok");

  // ---------- 问到一半停下 ----------
  const stop = new AbortController();
  let gone = false;
  const cut = await run([["AskUserQuestion", { questions }]], {
    signal: stop.signal,
    answer: (ask, signal) => new Promise((resolve) => {
      signal.addEventListener("abort", () => { gone = true; resolve({ allow: false }); });
      setTimeout(() => stop.abort(), 200);
    }),
  });
  ok(gone && cut.said === "" && !leftovers(data), "用户还没回答就点了停止，马上停下，不再等", [gone, cut.said]);

  // ---------- 帮手和后台 ----------
  const helped = await run([["Agent", { description: "找一找", prompt: "帮手的任务", subagent_type: "Explore", run_in_background: false }], "合起来说完了"]);
  ok(helped.said === "合起来说完了" && helped.steps.some(({ kind, detail }) => kind === "helper" && detail === "找一找") && !helped.texts.some((text) => text.includes("帮手说的话")), "能派帮手，帮手说的话不当成它说的", [helped.said, helped.steps, helped.texts]);
  put(join(work, "wait.mjs"), "setInterval(() => {}, 1000);");
  const began = Date.now();
  const back = await run([shell("node wait.mjs", { run_in_background: true })]);
  ok(back.said === "做完了" && Date.now() - began < 15_000 && !leftovers(data), "留在后台的程序不会让它一直不结束，做完就停掉", [back.said, Date.now() - began, leftovers(data)]);
  const peek = await run([shell("echo 后台说的", { run_in_background: true }), shell("sleep 1"), (messages) => ["Read", { file_path: messages.match(/written to: (.*?\.output)/)[1] }]]);
  ok(/后台说的/.test(peek.results[2]), "看得到后台程序说了什么", peek.results);
  ok(!pipesLeft(data).length, "临时的都收拾掉了", pipesLeft(data));
} finally {
  own.judge(() => "ok");
}
end();
own.close();
