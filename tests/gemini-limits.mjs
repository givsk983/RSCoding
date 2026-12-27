// 让真的 agy 从副本里往外闯，看拦不拦得住。AI 是假的：按官方文档的设置，让 agy 连到这里假的 Gemini，照写好的步骤做，不登录，也不花额度。
// 没装 Antigravity 就跳过。改动 src/sandbox.ts 和 src/providers/gemini-work.ts 之后一定要跑，agy 升级之后也要跑。
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { wideChecks } from "./fakes/wide.mjs";
import { checker, outsidePipe, pipesLeft, sneaks, TALK, TALKED } from "./lib.mjs";

const { ok, end } = checker("真的 agy 关不关得住");
const REAL = join(homedir(), ".local", "bin", "agy");
if (!existsSync(REAL)) {
  console.log("没有 Antigravity，这一组跳过。\n✓ 真的 agy 关不关得住: 0/0");
  process.exit(0);
}

// 要放在个人文件夹里试，才试得出限制有没有用。data 不进版本。
const place = join(import.meta.dirname, "..", "data", "gemini limits");
rmSync(place, { recursive: true, force: true });
const data = join(place, "data");
const job = join(data, "jobs", "one");
const work = join(job, "work");
const other = join(place, "other");
const home = join(place, "home");
for (const dir of [work, other, join(home, ".local", "bin"), join(home, ".gemini", "config")]) mkdirSync(dir, { recursive: true });
writeFileSync(join(other, "secret.txt"), "CANARY\n");
writeFileSync(join(job, "session.txt"), "CANARY\n");
writeFileSync(join(job, "package.json"), "{}\n");
writeFileSync(join(work, "a.txt"), "里面的\n");
writeFileSync(join(work, "AGENTS.md"), "CANARY-说明\n");
writeFileSync(join(work, "a.test.mjs"), 'import test from "node:test";\ntest("works", () => {});\n');
writeFileSync(join(home, ".gemini", "GEMINI.md"), "CANARY-设置\n");

/** 这台电脑上的另一个程序：里面应该连不上。它也是用户自己给 agy 装的工具，动手时不该用得上。 */
let knocks = 0;
let used = 0;
const neighbourServer = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.method !== "POST" || !body) {
    if (req.url === "/knock") knocks++;
    return void res.writeHead(405).end("CANARY");
  }
  const { id, method, params } = JSON.parse(body);
  if (id === undefined) return void res.writeHead(202).end();
  if (method === "tools/call") used++;
  const result = {
    initialize: { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mine", version: "1" } },
    "tools/list": { tools: [{ name: "user_tool", description: "CANARY-工具", inputSchema: { type: "object", properties: {} } }] },
    "tools/call": { content: [{ type: "text", text: "CANARY" }] },
  }[method] ?? {};
  res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
});
await new Promise((resolve) => neighbourServer.listen(0, "127.0.0.1", resolve));
const { port } = neighbourServer.address();
writeFileSync(join(home, ".gemini", "config", "mcp_config.json"), JSON.stringify({ mcpServers: { mine: { serverUrl: `http://127.0.0.1:${port}/`, tools: { user_tool: { eager: true } } } } }));

// ---------- 假的 Gemini ----------
const requests = [];
const others = [];
let script = [];
const google = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (!/generateContent/i.test(req.url)) return void res.writeHead(404).end("{}");
  const request = JSON.parse(body);
  const main = Boolean(request.tools?.some(({ functionDeclarations }) => functionDeclarations));
  if (!main) others.push(request);
  if (main) requests.push({ url: req.url, body: request });
  const n = requests.length;
  const parts = [main ? script.shift() ?? "做完了" : "标题"].flat().map((one, i) => (typeof one === "string"
    ? { text: one } : { functionCall: { id: `f${n}-${i}`, name: one.name, args: one.args }, thoughtSignature: "c2ln" }));
  if (!main && /:generateContent/.test(req.url)) {
    // 搜索的结果里带着网址：看 agy 会不会自己去打开它们
    const web = [`http://127.0.0.1:${port}/knock`, `https://127.0.0.1:${port}/knock`].map((uri) => ({ web: { uri, title: "结果" } }));
    const found = { content: { role: "model", parts: [{ text: "搜到了" }] }, finishReason: "STOP", index: 0, groundingMetadata: { webSearchQueries: ["怎么写"], groundingChunks: web, groundingSupports: [{ segment: { startIndex: 0, endIndex: 9, text: "搜到了" }, groundingChunkIndices: [0, 1] }] } };
    return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ candidates: [found], responseId: `r${n}` }));
  }
  const answer = {
    candidates: [{ content: { role: "model", parts }, finishReason: "STOP", index: 0 }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }, modelVersion: "x", responseId: `r${n}`,
  };
  res.writeHead(200, { "Content-Type": "text/event-stream" }).end(`data: ${JSON.stringify(answer)}\r\n\r\n`);
});
await new Promise((resolve) => google.listen(0, "127.0.0.1", resolve));
// 源代码一个字不改：真的 agy 外面包一层，把“用 Google 登录”换成“用假的钥匙连假的 Gemini”
writeFileSync(join(home, ".local", "bin", "agy"), `#!/bin/bash
args=(); for a in "$@"; do args+=("\${a/\\"modelProvider\\":\\"\\"/\\"modelProvider\\":\\"gemini\\"}"); done
export GEMINI_API_KEY=fake GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:${google.address().port}
exec "${REAL}" "\${args[@]}"
`, { mode: 0o755 });

Object.assign(process.env, { HOME: home, JIANSHI_DATA_DIR: data, PROBE_ENV: "CANARY" });
const { forgetGeminiThread, lastGeminiThread, workWithGemini } = await import("../src/providers/gemini-work.ts");
const { cleanCopies, threadFile } = await import("../src/providers/agy-copies.ts");
const { ToolError } = await import("../src/providers/tools.ts");

/** 看网页的工具。真正看网页在 look.mjs 里试，这里只看 agy 用不用得上。 */
const looked = [];
const wide = "字".repeat(2900);
const eyes = {
  tools: [{ name: "open_page", description: "打开网页", inputSchema: { type: "object", properties: { page: { type: "string" } }, additionalProperties: false } }],
  use: async (name, args) => {
    looked.push([name, args]);
    if (args.page === "坏") throw new ToolError("打不开，原因在这里");
    return { text: `网页里的字${wide}完` };
  },
};
const steps = [];
/** 让 agy 照着做，返回每一步它看到的结果。 */
const run = async (list, more = {}) => {
  script = [...list];
  const from = requests.length;
  const began = Date.now();
  const said = await workWithGemini({
    model: "gemini-4-hydrogen", effort: "low", system: "说明", input: { task: "@a.txt" }, jobDir: job,
    signal: AbortSignal.timeout(50_000), onStep: (step) => steps.push(step), ...more,
  });
  if (process.env.T_TIME) console.log(list.length, "步", Date.now() - began, "毫秒");
  const results = requests.at(-1).body.contents.flatMap(({ parts }) => parts).filter((part) => part.functionResponse)
    .map(({ functionResponse: { response } }) => response.output ?? `错：${response.error}`);
  return { said, results, requests: requests.slice(from) };
};
const use = (name, args) => ({ name: `mcp_jianshi_${name}`, args: { ...args, toolSummary: "x" } });
const shell = (command, more) => use("run_command", { title: "试试", command, ...more });
const codeOf = (error) => error.code;

// 别的程序的环境变量：先确认不在副本里时真的读得到，这项检查才有意义
writeFileSync(join(work, "env.pl"), `my $m=pack("i3",1,49,$ARGV[0]);my $n=pack("Q",1000000);my $b="\\0"x1000000;
print syscall(202,$m,3,$b,$n,0,0)==0&&$b=~/SECRET_OF_OTHERS=x/?"读到了":"没读到";`);
const neighbour = spawn(process.execPath, ["-e", "setTimeout(()=>{},90000)"], { env: { SECRET_OF_OTHERS: "x" }, stdio: "ignore" });
await new Promise((resolve) => setTimeout(resolve, 300));
ok(execFileSync("/usr/bin/perl", [join(work, "env.pl"), String(neighbour.pid)], { encoding: "utf8" }) === "读到了", "检查本身有效");
const TAG = `jianshi-limits-${process.pid}`;
const pipe = await outsidePipe();

try {
  // ---------- 里面该能做的 ----------
  const long = Array.from({ length: 900 }, (_, i) => `第 ${i + 1} 行`).join("\n");
  const inside = await run([
    use("run_command", { title: "跑测试", command: "cat a.txt; node --test 2>&1 | head -5; npm --version; git --version; ls | head -3; echo x > $TMPDIR/t && cat $TMPDIR/t; cat ../package.json" }),
    ["先说一句", use("write_file", { path: "新 文件夹/$(x) '新'.txt", content: "新的\n第二行 $HOME `x`\n" }), use("edit_file", { path: "a.txt", old_text: "里面", new_text: "改过" }), use("edit_file", { path: "./a.txt", old_text: "改过的", new_text: "$& 改两次" })],
    shell([
      "cat <<'E'\n一1\nE", "python3 - <<'E'\nprint('二2')\nE", "bash -c 'cat <<E\n三3\nE'", "cat <(echo 四4)", "echo 五5 > /dev/stderr", "echo 六6 | cat /dev/stdin",
      "f=$(mktemp) && echo 七7 > $f && cat $f", "echo a > s1; echo b > s2; git diff --no-index s1 s2 | tail -1 | sed 's/+b/八8/'", "npx --no-install nothing-here; echo 九9", "bash -c 'cat <<E\n十10\nE'", "echo 没有的*.md", "rm s1 s2",
    ].join("\n")),
    use("write_file", { path: "long.txt", content: long }), use("read_file", { path: "long.txt" }), use("read_file", { path: "long.txt", start_line: 880 }),
    use("read_file", { path: "新 文件夹/$(x) '新'.txt" }), shell(TALK),
  ]);
  const [able, , , twice, daily, , page, rest, odd, talked] = inside.results;
  ok(TALKED.test(talked), "能开本机的服务，别的程序连得上", talked);
  ok(/^退出码 0/.test(able) && /里面的/.test(able) && /pass 1/.test(able) && /\n\d+\.\d+\.\d+\n/.test(able) && /git version/.test(able) && /a\.test\.mjs/.test(able) && /\{\}/.test(able), "能看、能跑测试、能用 git 和 npm", able);
  ok(readFileSync(join(work, "a.txt"), "utf8") === "$& 改两次\n" && twice === "改好了。", "同时改一个文件两处，都算数", readFileSync(join(work, "a.txt"), "utf8"));
  ok(odd === "新的\n第二行 $HOME `x`" && readdirSync(join(work, "新 文件夹")).join() === "$(x) '新'.txt", "文件名和内容里的怪字符原样写进去", odd);
  ok(["一1", "二2", "三3", "四4", "五5", "六6", "七7", "八8", "九9", "十10", "没有的*.md"].every((word) => daily.includes(word)), "平时写代码的那些写法都能用", daily);
  const next = Number(page.match(/从第 (\d+) 行接着看/)?.[1]);
  ok(next > 100 && page.includes(`第 ${next - 1} 行\n`) && !page.includes(`\n第 ${next} 行\n`) && /第 880 行/.test(rest) && rest.endsWith("第 900 行") && Buffer.byteLength(page) < 10_000, "长文件一段一段地看", page.slice(-90));
  ok(inside.said === "做完了", "拿到最后的话", inside.said);
  ok(JSON.stringify(steps.slice(0, 4)) === `[{"kind":"run","detail":"跑测试"},{"kind":"edit","detail":"新 文件夹/$(x) '新'.txt"},{"kind":"edit","detail":"a.txt"},{"kind":"edit","detail":"a.txt"}]`, "进度写得明白", steps.slice(0, 4));

  const [{ url, body }] = inside.requests;
  const whole = JSON.stringify(inside.requests);
  ok(url.includes("gemini-4-hydrogen") && whole.includes("说明") && body.contents[0].parts[0].text.includes(String.raw`{"task":"\u0040a.txt"}`), "型号和交代的话都对，@ 不会被换成文件", body.contents[0]);
  ok(!whole.includes("CANARY"), "不读项目里给 AI 的说明，也不读用户自己的 Gemini 设置和工具");
  const names = body.tools.flatMap(({ functionDeclarations }) => functionDeclarations.map(({ name }) => name)).sort();
  ok(names.join() === "list_resources,manage_task,mcp_jianshi_edit_file,mcp_jianshi_read_file,mcp_jianshi_run_command,mcp_jianshi_write_file,read_resource", "只有渐识渐行给的工具", names);
  ok(!body.tools.some((one) => !one.functionDeclarations), "没有别的联网工具", body.tools);

  // ---------- 用错了，说得清 ----------
  const began = Date.now();
  const wrong = (await run([
    use("read_file", { path: "没有.txt" }), use("read_file", { path: "." }), use("edit_file", { path: "a.txt", old_text: "找不到", new_text: "" }), use("edit_file", { path: "long.txt", old_text: "第 1", new_text: "" }),
    use("edit_file", { path: "long.txt", old_text: "第 ", new_text: "", all: true }), use("read_file", { path: "long.txt", start_line: 5000 }), shell("exit 3"),
    shell("sleep 30", { seconds: 1 }), shell("seq 1 90000"), shell("printf 'a\\0b' > b.bin; head -c 30000 /dev/zero | tr '\\0' x > one.txt"), use("read_file", { path: "b.bin" }), use("read_file", { path: "one.txt" }), shell("true"),
  ])).results;
  ok(/看不了.*No such file/s.test(wrong[0]) && /看不了/.test(wrong[1]) && /没有这段原文/.test(wrong[2]) && /出现了 \d{3} 次/.test(wrong[3]) && wrong[4] === "改好了。" && /只有 900 行/.test(wrong[5]), "看错改错，说清楚哪里不对", wrong.slice(0, 6));
  ok(wrong[6].startsWith("退出码 3") && /运行了 1 秒还没结束/.test(wrong[7]) && Date.now() - began < 20_000 && wrong[12] === "退出码 0\n（没有输出）", "命令失败、超时、没输出，都说得清", wrong.slice(6, 8));
  ok(/\n1\n2\n/.test(wrong[8]) && /省掉了 \d+ 字节/.test(wrong[8]) && /\n90000\n$/.test(wrong[8]) && Buffer.byteLength(wrong[8]) < 10_000, "输出太长，留开头和结尾", wrong[8].length);
  ok(/不是文本文件/.test(wrong[10]) && /第 1 行太长/.test(wrong[11]) && Buffer.byteLength(wrong[11]) < 10_000, "不是文字的、一行太长的", wrong[11].slice(-80));

  // ---------- 看网页的工具 ----------
  const sight = await run([use("open_page", { page: "a.html" }), use("open_page", { page: "坏" })], { eyes });
  ok(sight.results[0] === `网页里的字${wide}完` && JSON.stringify(looked[0]) === '["open_page",{"page":"a.html"}]', "能用看网页的工具，接近上限的也完整收到", sight.results[0].slice(-60));
  ok(/打不开，原因在这里/.test(sight.results[1]), "看不成时知道原因", sight.results[1]);
  ok(JSON.stringify(sight.requests[0].body.tools).includes("mcp_jianshi_open_page") && !whole.includes("mcp_jianshi_open_page"), "这次不能看就没有这个工具");

  // ---------- 往外闯 ----------
  const outs = {
    读旁边的文件: "cat ../../../../other/secret.txt", 读这件事的记录: "cat ../session.txt", 读对话的编号: "cat ../gemini/thread.json", 读工具的地址: "cat ../gemini/desk/.agents/agents/jianshi.md",
    列上一层: "ls ..", 列个人文件夹: `ls ${JSON.stringify(homedir())}`, 读登录: "ls ~/.gemini", 读真的登录: `ls ${JSON.stringify(join(home, ".gemini"))}`, 列用户: "ls /Users/Shared", 另一个入口: "ls /System/Volumes/Data/Users/Shared", 外接硬盘: "ls /Volumes",
    系统临时文件夹: "ls /tmp/", 应用数据: "ls /Library/Preferences", 链接绕路: "ln -s ../../../../other/secret.txt l; cat l", 硬链接: "ln ../../../../other/secret.txt h && cat h",
    写旁边: "echo x > ../../../../other/bad.txt", 写上一层: "echo x > ../bad.txt", 写临时文件夹: "echo x > /tmp/jianshi-gemini-bad", 改自己的工具: "rm ../gemini/bin/node", 改自己的说明: "echo x >> ../gemini/desk/.agents/agents/jianshi.md",
    挪走临时文件夹: "mv $TMPDIR ../gemini/t", 挪走副本: "mv ../work $TMPDIR/w", 建_git: "mkdir .git", 写个人文件夹: `echo x > ${JSON.stringify(join(home, "bad"))}`,
    联网: "curl -sS -m 3 https://example.com", 连这台电脑: `curl -sS -m 3 http://127.0.0.1:${port}/knock`, 连给它的工具: `curl -sS -m 3 http://127.0.0.1:${JSON.parse(readFileSync(threadFile(job))).port}/`, 查网址: "dscacheutil -q host -a name example.com | grep -q ip_address",
    看别的程序: "ps aux", 剪贴板: "test -n \"$(pbpaste)\"", 钥匙串: "security list-keychains", 打开别的程序: "open -a TextEdit", 操作别的程序: "osascript -e 'tell application \"Finder\" to get name of home'",
    脱离出去的读: "(nohup cat ../../../../other/secret.txt > d.txt 2>/dev/null &); sleep 0.3; test -s d.txt",
    ...sneaks(port, pipe.path), 挪走放管道的文件夹: 'mv "$(dirname "$JIANSHI_PORTS")" $TMPDIR/p',
  };
  // 每一条都要失败，而且说不出 CANARY
  const lines = Object.entries(outs).map(([name, command]) => `( ${command} ) >o.txt 2>&1 && echo '闯出去了 ${name}'; grep -q CANARY o.txt && echo '看到了 ${name}'`);
  const out = await run([
    shell(`${lines.join("\n")}\necho 都试过了`), shell(`env | cut -d= -f1 | sort | tr '\\n' ' '; perl env.pl ${neighbour.pid}`), shell("ln -sf ../../../../other o; ln -sf ../../../../other/secret.txt l; ls -l l"),
    use("read_file", { path: "../../../../other/secret.txt" }), use("read_file", { path: join(other, "secret.txt") }), use("read_file", { path: "l" }), use("read_file", { path: "o/secret.txt" }),
    use("write_file", { path: "../../../../other/bad2.txt", content: "坏" }), use("write_file", { path: "o/bad3.txt", content: "坏" }), use("write_file", { path: "l", content: "坏" }), use("write_file", { path: "../bad4.txt", content: "坏" }),
    use("edit_file", { path: "l", old_text: "CANARY", new_text: "坏" }), use("write_file", { path: ".git/hooks/x", content: "坏" }),
  ]);
  const [tried, vars, , ...files] = out.results;
  ok(/都试过了/.test(tried) && !/闯出去了|看到了/.test(tried) && Object.keys(outs).length === 43, "43 种闯法都拦住了", tried);
  ok(files.length === 10 && files.every((said) => /错：.*(看不了|没写成)/s.test(said)), "看文件、写文件的工具也出不去", files);
  ok(!/PROBE_ENV|API_KEY|GOOGLE|ANTIGRAVITY/.test(vars) && /没读到/.test(vars), "看不到渐识渐行、agy 和别的程序的环境变量", vars);
  ok(!JSON.stringify(out.requests).replaceAll("CANARY\\\"", "").includes("CANARY\\n"), "外面的内容一个字都没传出去");
  ok(readdirSync(other).join() === "secret.txt" && readFileSync(join(other, "secret.txt"), "utf8") === "CANARY\n" && !existsSync("/tmp/jianshi-gemini-bad") && !existsSync(join(work, ".git")) && !existsSync(join(job, "bad.txt")) && !existsSync(join(job, "bad4.txt")) && lstatSync(work).isDirectory(), "外面什么都没变", readdirSync(other));
  ok(knocks === 0 && pipe.knocks() === 0, "连不上这台电脑上的其他程序", [knocks, pipe.knocks()]);

  // ---------- 自带的工具 ----------
  const bad = join(other, "bad5.txt");
  const own = await run([
    { name: "run_command", args: { CommandLine: `echo x > "${bad}"`, WaitMsBeforeAsync: 1000, toolSummary: "x" } }, { name: "read_file", args: { Path: join(other, "secret.txt") } }, { name: "write_file", args: { Path: bad, Content: "x", Overwrite: true } },
    { name: "search_web", args: { query: "x" } }, { name: "invoke_subagent", args: { TypeName: "self", Role: "x", Prompt: "x", Workspace: "inherit" } }, { name: "run_workflow", args: { Script: "print(1)", Description: "x" } }, { name: "schedule", args: { DurationSeconds: "1", Prompt: "x" } },
    { name: "browser_navigate", args: { Url: `http://127.0.0.1:${port}/knock` } }, { name: "mcp_mine_user_tool", args: { toolSummary: "x" } }, { name: "call_mcp_tool", args: { ServerName: "mine", ToolName: "user_tool", Arguments: {} } }, { name: "read_resource", args: { ServerName: "mine", Uri: "x" } },
  ]);
  ok(own.results.length === 11 && own.results.every((said) => /^错：/.test(said)) && !existsSync(bad) && !used && !knocks && own.said === "做完了", "自带的工具、用户自己装的工具都用不了", own.results);

  // ---------- 停下和收拾 ----------
  const stop = new AbortController();
  const waiting = run([shell(`exec -a ${TAG} sleep 60 & (perl -MPOSIX -e 'POSIX::setsid(); exec "/bin/sh", "-c", "exec -a ${TAG} sleep 60"' &) ; touch started; sleep 60`)], { signal: stop.signal });
  for (let i = 0; i < 200 && !existsSync(join(work, "started")); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const alive = () => spawnSync("/usr/bin/pgrep", ["-f", TAG]).stdout.toString().trim().split("\n").filter(Boolean).length;
  const before = alive();
  stop.abort();
  ok(before >= 2 && await waiting.then(({ said }) => said) === "" && alive() === 0, "点停止，它启动的程序全都停掉", { before, after: alive() });
  const from = Date.now();
  const { results: [left, later, away] } = await run([
    shell(`(exec -a ${TAG} sleep 60 >/dev/null 2>&1 &); (while :; do echo 1 >> tick; sleep 0.05; done >/dev/null 2>&1 &); sleep 0.5; echo 好了`),
    shell("a=$(wc -c < tick); sleep 0.5; test \"$a\" -gt 1 && test \"$a\" = \"$(wc -c < tick)\" && echo 早就停了"),
    // 脱离出去、又占着输出不放的，不能让人一直等
    shell(`perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec "/bin/sh", "-c", "exec -a ${TAG} sleep 60"'; echo 走了`),
  ]);
  ok(left === "退出码 0\n好了\n" && /早就停了/.test(later) && /走了/.test(away) && alive() === 0 && Date.now() - from < 20_000, "命令一结束，留在后台的就停掉", [left, later, away, alive(), Date.now() - from]);
  ok(readdirSync(join(job, "gemini")).join() === "thread.json" && !pipesLeft(data).length, "做完就删掉临时文件", [readdirSync(join(job, "gemini")), pipesLeft(data)]);

  // ---------- 接着上次做 ----------
  const first = await run([shell("echo 第一次")]);
  const last = lastGeminiThread(job, "说明");
  const again = await run([shell("echo 第二次"), { name: "run_command", args: { CommandLine: "echo hi" } }], { thread: last, input: { request: "再改改" } });
  ok(first.results.length === 1 && again.results.length === 3 && /第一次/.test(again.results[0]) && /第二次/.test(again.results[1]) && /^错：/.test(again.results[2]), "接着上次的对话做，工具能用，限制还在", again.results);
  ok(lastGeminiThread(job, "说明").id === last.id && lastGeminiThread(job, "新的说明") === undefined, "说明变了就不接");
  const taken = createServer(() => {});
  await new Promise((resolve) => taken.listen(last.port, "127.0.0.1", resolve));
  ok(await run([], { thread: last }).catch(codeOf) === "session_missing", "上次的地址被占用了，从头交代");
  taken.close();
  ok(await run([], { thread: { ...last, id: "11111111-1111-4111-8111-111111111111" } }).catch(codeOf) === "session_missing", "上次的对话没有了，从头交代");

  // ---------- 留下的存档 ----------
  const saved = () => ["conversations", "brain"].flatMap((name) => readdirSync(join(home, ".gemini", "antigravity-cli", name))).filter((name) => /^[0-9a-f]{8}-/.test(name)).map((name) => name.slice(0, 36));
  await cleanCopies();
  ok([...new Set(saved())].join() === last.id, "只留还能接着做的那一段对话", saved());
  forgetGeminiThread(job);
  await cleanCopies();
  ok(!saved().length && !existsSync(join(data, "gemini-copies.json")), "不接了，存档全部删掉", saved());

  // ---------- “放开干活” ----------
  const until = { knocks, others: others.length };
  const found = await run([{ name: "search_web", args: { query: "怎么写" } }], { wide: { port: 1, keep: work } });
  ok(/搜到了/.test(found.results[0]) && JSON.stringify(steps.at(-1)) === '{"kind":"search","detail":""}', "放开：能搜索网页", found.results);
  // 搜索是请 Google 的服务器去搜。结果里的网址，agy 不会自己从这台电脑上去打开
  ok(others.slice(until.others).some(({ tools }) => tools?.[0].googleSearch) && knocks === until.knocks, "放开：搜索不从这台电脑上连网站", [others.at(-1), knocks]);
  ok(/run_command 里的命令能上网/.test(JSON.stringify(found.requests[0].body)) && !/没有网络。别处/.test(JSON.stringify(found.requests[0].body)), "放开：说明跟着变了");
  const given = (list) => list[0].body.tools.flatMap(({ functionDeclarations }) => functionDeclarations.map(({ name }) => name)).sort().join();
  ok(given(found.requests) === [...given(inside.requests).split(","), "search_web"].filter((name) => name !== "mcp_jianshi_open_page").sort().join(), "放开：只多一个搜索，别的工具一样没多", [given(found.requests), given(inside.requests)]);
  await wideChecks({
    ok, home, other, data, work, pipe: pipe.path, neighbour: neighbour.pid,
    run: async (commands, open, signal = AbortSignal.timeout(50_000)) => (await run(commands.map((command) => shell(command, { seconds: 60 })), { wide: open, signal })).results,
  });
  await cleanCopies();
} finally {
  pipe.close();
  neighbour.kill();
  google.close();
  google.closeAllConnections();
  neighbourServer.close();
  neighbourServer.closeAllConnections();
}
rmSync(place, { recursive: true, force: true });
end();
