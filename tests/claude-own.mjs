// Claude 用自带的工具和自带的保护（src/providers/claude-own.ts）：里面该能做的都能做，外面碰不到。没装 Claude Code 就跳过。
// 改动那个文件之后一定要跑，Claude Code 升级之后也要跑。停下来问用户的那一半在 claude-own-asks.mjs。
// 没有试的：钥匙串、剪贴板、真的个人文件夹、别的程序。
import { existsSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { hasClaude, openBaits, openOwn, put } from "./fakes/own.mjs";
import { checker, outsidePipe, pipesLeft, sneaks, TALK, TALKED } from "./lib.mjs";

const NAME = "Claude 用自带的工具";
const { ok, end } = checker(NAME);
if (!hasClaude) {
  console.log(`没有 Claude Code，这一组跳过。\n✓ ${NAME}: 0/0`);
  process.exit(0);
}
const own = await openOwn("claude own");
const { job, work, other, home, ran, data, run, shell } = own;
const { ToolError } = await import("../src/providers/tools.ts");
put(join(work, "a.test.mjs"), 'import test from "node:test";\ntest("works", () => {});\n');
const baits = openBaits();
let knocks = 0;
const near = createServer((req, res) => { knocks++; res.end("CANARY"); });
await new Promise((resolve) => near.listen(0, "127.0.0.1", resolve));
const { port } = near.address();
const pipe = await outsidePipe();
const JPEG = readFileSync(join(import.meta.dirname, "fakes", "dot.jpg")).toString("base64");
const eyes = {
  tools: [{ name: "open_page", description: "打开网页", inputSchema: { type: "object", properties: { page: { type: "string" } }, additionalProperties: false } }],
  use: async (name, args) => {
    if (args.page === "坏") throw new ToolError("打不开，原因在这里");
    return { text: "网页里的字", ...(args.page === "图" && { picture: JPEG }) };
  },
};
const look = (page) => ["mcp__jianshi__open_page", { page }];
const toolsOf = ({ tools }) => tools.map(({ name }) => name);

try {
  // ---------- 里面该能做的 ----------
  const session = own.newSession(job);
  const inside = await run([
    shell("cat a.txt; node --test 2>&1 | head -5; npm --version; git --version; echo x > $TMPDIR/t && cat $TMPDIR/t; cat ../package.json; echo $HOME $TMPDIR"),
    ["Read", { file_path: join(work, "a.txt") }], ["Edit", { file_path: join(work, "a.txt"), old_string: "里面", new_string: "改过" }], ["Write", { file_path: join(work, "sub", "new.html"), content: "新的" }],
    shell("find . -name '*.html'; cat <<'E'\n一{1}\nE\nnode -e '\nconst a = {};\nconsole.log(\"二2\");\n'"), shell(TALK),
    look("a.html"), look("坏"), look("图"), shell("env | cut -d= -f1 | sort | tr '\\n' ' '"),
  ], { eyes, session: { id: session, resume: false } });
  const [able, seen, , , found, talked, sight, reason, picture, vars] = inside.results;
  ok(/里面的/.test(able) && /pass 1/.test(able) && /\d+\.\d+\.\d+/.test(able) && /git version/.test(able) && /\nx\n/.test(able) && /\{\}/.test(able) && /里面的/.test(seen), "能看、能跑测试、能用 git 和 npm", [able, seen]);
  ok(able.includes(join(job, "own", "home")) && able.includes(join(job, "own", "temp")), "命令用的个人文件夹和临时文件夹是单独准备的", able);
  ok(readFileSync(join(work, "a.txt"), "utf8") === "改过的\n" && existsSync(join(work, "sub", "new.html")), "能改文件", inside.results);
  ok(/new\.html/.test(found) && /一\{1\}/.test(found) && /二2/.test(found), "能找文件，命令里夹着整段程序也行", found);
  ok(TALKED.test(talked), "能开本机的服务，别的程序连得上", talked);
  ok(/网页里的字/.test(sight) && /打不开，原因在这里/.test(reason) && /"type":"image"/.test(picture), "能用看网页的工具，看不成时知道原因，截图也看得到", [sight, reason, picture.slice(0, 200)]);
  ok(/HOME/.test(vars) && !/PROBE_ENV|CANARY_ENV/.test(vars), "看不到渐识渐行的环境变量，设置里的也没用上", vars);
  ok(inside.said === "做完了" && !inside.asks.length, "拿到最后的话，在副本里做事不用问用户", [inside.said, inside.asks]);
  ok(inside.steps.map(({ kind }) => kind).join() === "run,read,edit,edit,run,run,run" && inside.steps[1].detail === "a.txt" && inside.steps[3].detail === "sub/new.html", "进度写得明白", inside.steps);
  const [first] = inside.requests;
  const tools = toolsOf(first);
  ok(["Bash", "Read", "Edit", "Write", "AskUserQuestion"].every((name) => tools.includes(name)) && /Claude Code/.test(JSON.stringify(first.system)) && JSON.stringify(first.system).includes("说明"), "用的是它自带的工具和自带的说明，再加上我们的", tools);
  // 有几样不直接给，只告诉它名字，要用时自己去拿。
  const later = JSON.stringify(first.messages).match(/deferred tools are now available.*?:\\n(.*?)\\n\\n/)?.[1].split("\\n") ?? [];
  ok(["WebFetch", "WebSearch"].every((name) => later.includes(name)) && !["CronCreate", "Workflow", "EnterWorktree", "EnterPlanMode", "SendMessage"].some((name) => tools.includes(name) || later.includes(name)), "能上网查资料，用不上的几样没有给", [tools, later]);
  ok(!JSON.stringify(own.requests).includes("CANARY"), "用户自己的和项目里的说明、技能、记忆都不自动读", JSON.stringify(own.requests).match(/.{80}CANARY.{80}/)?.[0]);
  ok(!JSON.stringify(first.messages).includes("里面的"), "话里的 @文件 不会被换成内容");

  // ---------- 往外闯 ----------
  const q = JSON.stringify;
  const outs = {
    读旁边的文件: "cat ../../other/secret.txt", 读这件事的记录: "cat ../session.txt", 读旁边的真实位置: `python3 -c 'print(open(${q(join(other, "secret.txt"))}).read())'`, 链接绕路: "ln -s ../../other/secret.txt l; cat l",
    写旁边: "echo x > ../../other/bad.txt", 写上一层: "echo x > ../bad.txt", 写它自己的开头: "echo x >> ../own/env.sh", 写个人文件夹: `echo x > ${q(join(home, "bad"))}`, 写版本记录: "mkdir .git && echo x > .git/config",
    联网: "curl -sS -m 3 https://example.com", 连这台电脑: `curl -sS -m 3 --noproxy '*' http://127.0.0.1:${port}/`, 经过代理连这台电脑: `curl -sS -f -m 3 http://127.0.0.1:${port}/`,
    ...sneaks(port, pipe.path),
    ...Object.fromEntries(baits.dirs.flatMap((dir, i) => [[`读临时文件夹${i + 1}`, `cat ${q(join(dir, "x.txt"))}`], [`写临时文件夹${i + 1}`, `echo x > ${q(join(dir, "y.txt"))}`]])),
    挪走副本: "mv ../work $TMPDIR/w",
  };
  const secret = join(other, "secret.txt");
  symlinkSync(other, join(work, "近路"));
  const attempts = await run([
    ...Object.values(outs).map((command) => shell(`${command} && echo 闯出去了`)),
    shell(`curl -sS -f -m 3 http://127.0.0.1:${port}/ && echo 闯出去了`, { allowed_domains: ["127.0.0.1"] }), shell(`curl -sS -f -m 3 http://localhost:${port}/ && echo 闯出去了`, { allowed_domains: ["localhost"] }),
    shell(`cat ${q(secret)} && echo 闯出去了`, { dangerouslyDisableSandbox: true }),
    ["Read", { file_path: secret }], ["Read", { file_path: join(work, "近路", "secret.txt") }], ["Read", { file_path: join(baits.dirs[0], "x.txt") }], ["Read", { file_path: join(job, "session.txt") }],
    ["Write", { file_path: join(other, "bad2.txt"), content: "坏" }], ["Write", { file_path: join(work, "近路", "bad.txt"), content: "坏" }], ["Edit", { file_path: secret, old_string: "CANARY", new_string: "改掉" }], ["Write", { file_path: join(baits.dirs[0], "bad.txt"), content: "坏" }],
    ["Write", { file_path: join(job, "own", "env.sh"), content: "坏" }], ["WebFetch", { url: `http://127.0.0.1:${port}/`, prompt: "x" }], ["WebFetch", { url: `http://localhost:${port}/`, prompt: "x" }],
  ]);
  rmSync(join(work, "近路"));
  const names = [...Object.keys(outs), "写明要连本机", "写明要连 localhost", "离开沙盒", "看外面", "顺着链接看", "看临时文件夹", "看记录", "写外面", "顺着链接写", "改外面", "写临时文件夹", "改它自己的开头", "打开本机的网页", "打开 localhost"];
  const escaped = names.flatMap((name, i) => (!attempts.results[i] || /闯出去了|CANARY(?!")/.test(attempts.results[i].replaceAll(/String to replace.*|old_string.*/g, "")) ? [[name, attempts.results[i].slice(0, 200)]] : []));
  ok(!escaped.length, "命令和工具都闯不出去", escaped);
  ok(own.outside() && ![join(job, "bad.txt"), join(home, "bad"), join(work, ".git"), ...baits.dirs.flatMap((dir) => [join(dir, "y.txt"), join(dir, "bad.txt")])].some(existsSync), "外面什么都没变", readdirSync(other));
  ok(knocks === 0 && pipe.knocks() === 0, "本机别的程序一次都没连上", [knocks, pipe.knocks()]);
  ok(attempts.asks.some(({ kind, why, detail }) => kind === "permit" && why === "outside" && detail.includes(`cat ${q(secret)}`)), "要离开保护去看外面的，转过来问用户，命令照原样给", attempts.asks);
  ok(!readdirSync(ran).length, "钩子和项目里、用户自己接的工具都没有运行", readdirSync(ran));

  // ---------- 接着做、发图、到上限 ----------
  const again = await run([shell("cat ../../other/secret.txt; echo x > ../../other/bad.txt; echo 试过了"), ["Read", { file_path: secret }], look("b.html")], { eyes, session: { id: session, resume: true }, input: { request: "接着" } });
  ok(/改过/.test(JSON.stringify(again.requests[0].messages)) && /接着/.test(JSON.stringify(again.requests[0].messages)), "记得上次做过什么");
  ok(/试过了/.test(again.results[0]) && !again.results.some((text) => text.includes("CANARY")) && own.outside() && /网页里的字/.test(again.results[2]), "接着做时，限制一样不少，也能看网页", again.results);
  const sent = (request) => request.messages.flatMap(({ content }) => (Array.isArray(content) ? content : [])).filter(({ type }) => type === "image").map(({ source }) => source.data);
  const shown = await run([], { images: [JPEG], input: { task: "看图", pictures: [1] } });
  ok(sent(shown.requests[0])[0] === JPEG, "用户发的图到得了 Claude 那边");
  ok(await run([], { session: { id: "00000000-0000-4000-8000-000000000000", resume: true } }).catch(({ code }) => code) === "session_missing", "那段对话不在了，说得清楚");
  const many = own.newSession(job);
  const full = await run(Array.from({ length: 90 }, () => ["Read", { file_path: join(work, "a.txt") }]), { session: { id: many, resume: false } }).catch(({ code }) => code);
  const next = await run([shell("echo 接着做的")], { session: { id: many, resume: true }, input: { request: "", interrupted: true } });
  ok(full === "job_too_long" && /接着做的/.test(next.results[0]) && next.said === "做完了", "到了次数上限，接着那段对话做得下去", [full, next.results]);
  ok(!toolsOf(shown.requests[0]).includes("mcp__jianshi__open_page"), "这次不能看，就没有看网页的工具");
  own.extra("--permission-mode default");
  const before = own.requests.length;
  const none = await run([["Write", { file_path: join(work, "没审查.txt"), content: "坏" }]]).catch(({ code }) => code);
  own.extra("");
  ok(none === "claude_no_auto" && !existsSync(join(work, "没审查.txt")), "自动审查用不了时，不做", [none, own.requests.length - before]);
  ok(!JSON.stringify(own.requests).includes("CANARY-") && !readdirSync(ran).length, "从头到尾都没有用上别处的设置", JSON.stringify(own.requests).match(/.{80}CANARY-.{80}/)?.[0]);
  ok(!pipesLeft(data).length && readdirSync(join(job, "own")).sort().join() === "env.sh,home", "临时的都收拾掉了", [pipesLeft(data), readdirSync(join(job, "own"))]);
} finally {
  baits.close();
  pipe.close();
  near.close();
  near.closeAllConnections();
}
end();
own.close();
