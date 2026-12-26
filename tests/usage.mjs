// 三家还剩多少额度：问得对、不花额度、不老是问；用的时候报过没额度的也记着。三家的程序都是假的，数字在 usage.json 里改。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, prepare, start } from "./lib.mjs";

const { ok, end } = checker("剩余额度");
const M = { claude: "claude-sonnet-5-6", chatgpt: "gpt-6.2-sol", gemini: "gemini-4-hydrogen" };
const [app, limited, plain] = await Promise.all([start("usage", 4578), start("usage-limit", 4579, { env: { MOCK_GPT: "limit" } }), start("usage-plain", 4580)]);

const asked = (one = app) => (existsSync(join(one.home, "usage-calls.jsonl")) ? readFileSync(join(one.home, "usage-calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const set = (values, one = app) => writeFileSync(join(one.home, "usage.json"), JSON.stringify(values));
/** 像页面一样，一直要到三家都查完。 */
const check = async (body = {}, one = app) => {
  for (;;) {
    const got = await one.json("/api/usage", body);
    if (!got.checking) return got;
    body = {};
  }
};
const of = ({ makers }, provider) => makers.find((maker) => maker.provider === provider);
const lefts = (usage, provider) => of(usage, provider)?.spans.map(({ minutes, left }) => `${minutes}:${left}`).join();
const chat = async (provider, one = app) => one.events(await one.post("/api/chat", { text: "你好", model: M[provider] }));
const day = 86_400_000;

try {
  // ---------- 问得对，不花额度 ----------
  const before = (await app.get("/api/state")).usage;
  ok(before.makers.length === 3 && before.makers.every(({ spans, checkedAt }) => !spans.length && checkedAt === null) && !asked().length, "没人在看页面时，不自己去问", before);
  const first = await check();
  ok(lefts(first, "claude") === "300:64,10080:56", "Claude：5 小时和每周各剩多少", first);
  ok(lefts(first, "gemini") === "10080:40,300:77", "Gemini：只算 Gemini 自己的，不算那里面别家的型号", first);
  ok(lefts(first, "chatgpt") === "300:60,10080:51", "GPT：问 ChatGPT 自带的 Codex", first);
  ok(first.makers.every(({ spans }) => spans.every(({ resetsAt }) => resetsAt > Date.now() && resetsAt < Date.now() + 7 * day)), "都知道什么时候恢复", first);
  ok(asked().length === 3 && !app.calls().length && !existsSync(join(app.home, "gpt.jsonl")), "三家各问一次，没有给模型发过一句话", asked());
  ok(asked().every(({ env }) => !env.some((name) => /API_KEY/.test(name))), "不把 API 密钥给它们，不会改成按量扣费");
  ok(!/@/.test(readFileSync(join(app.dir, "usage.json"), "utf8")), "记下来的只有数字，没有邮箱");

  // ---------- 不老是问 ----------
  await check();
  ok(asked().length === 3, "刚查过的，5 分钟内不再问");
  ok(first.again > Date.now() && first.again < Date.now() + 0.2 * day, "没用过的，到了恢复的时间再查", first.again);
  set({ claude: { rate_limits: { limits: [{ group: "session", percent: 99.6, resets_at: null }, { group: "weekly", percent: 100, resets_at: new Date(Date.now() + day).toISOString() }, { group: "weekly", percent: 100, resets_at: null, scope: { model: { display_name: "Opus" } } }, { group: "weekly", percent: 70, scope: { surface: { display_name: "网页版" } } }, { group: "别的", percent: 1 }] } } });
  const again = await check({ now: true });
  ok(asked().length === 6 && lefts(again, "claude") === "300:1,10080:0,10080:0", "点“再查一次”就马上查；不到 1% 也写 1，用完了才是 0", again);
  ok(of(again, "claude").spans[2].only === "Opus" && !of(again, "claude").spans[0].only, "只管一个型号的，写明是哪个", again);

  await chat("claude");
  const used = (await app.get("/api/state")).usage;
  const at = of(used, "claude").checkedAt;
  ok(used.again === at + 5 * 60_000, "用过之后，满 5 分钟再查一次", used);

  // ---------- 到了恢复的时间 ----------
  set({ claude: { rate_limits: { limits: [{ group: "session", percent: 100, resets_at: new Date(Date.now() + 2500).toISOString() }] } } });
  const soon = await check({ now: true });
  const count = asked().length;
  set({});
  await check();
  const early = asked().length;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, soon.again - Date.now()) + 50));
  const back = await check();
  ok(lefts(soon, "claude") === "300:0" && early === count && asked().length === count + 1 && lefts(back, "claude") === "300:64,10080:56", "恢复的时间一到就再查，不用等 5 分钟", { early, count, now: asked().length, back });

  // ---------- 用的时候报没额度 ----------
  const refused = await chat("chatgpt", limited);
  const told = (await limited.get("/api/state")).usage;
  ok(refused.at(-1).code === "chatgpt_limit" && of(told, "chatgpt").refusedAt > Date.now() - 60_000 && told.again === 0, "GPT 报没额度，马上记下来", told);
  const still = await check({}, limited);
  ok(lefts(still, "chatgpt") === "300:60,10080:51" && of(still, "chatgpt").refusedAt, "数字还有剩也照样算没额度：可能单独给这个 app 设了上限", still);
  ok(still.again > Date.now(), "查过就不再一直问", still);
  writeFileSync(join(plain.home, "agy-mode"), "quota");
  await check({}, plain);
  await chat("gemini", plain);
  const gone = of((await plain.get("/api/state")).usage, "gemini").refusedAt;
  writeFileSync(join(plain.home, "agy-mode"), "ok");
  await chat("gemini", plain);
  ok(gone && !of((await plain.get("/api/state")).usage, "gemini").refusedAt, "又能用了，就不再写没额度");
  writeFileSync(join(plain.home, "agy-mode"), "quota");
  await chat("gemini", plain);
  set({ gemini: { command: { data: { groups: [{ buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0, reset_time: new Date(Date.now() + day / 10).toISOString() }] }] } } } }, plain);
  const empty = of(await check({}, plain), "gemini");
  ok(empty.spans[0].left === 0 && !empty.refusedAt, "数字也说用完了，就按数字写什么时候恢复", empty);

  // ---------- 查不到 ----------
  set({ claude: "fail", gemini: { status: "SUCCESS", response: "换了样子" }, chatgpt: { account: { type: "chatgpt", email: "other@example.com" }, rateLimits: { primary: { usedPercent: 1, windowDurationMins: 300 } } } }, plain);
  const lost = await check({ now: true }, plain);
  ok(of(lost, "claude").trouble === "failed" && of(lost, "gemini").trouble === "failed", "没登录、或者格式变了，就说查不到", lost);
  ok(of(lost, "chatgpt").trouble === "account" && !of(lost, "chatgpt").spans.length, "Codex 里是另一个 ChatGPT 账号，不拿它的数字来充数", lost);
  await plain.post("/api/chatgpt/signout");
  ok(!of((await plain.get("/api/state")).usage, "chatgpt") && !JSON.parse(readFileSync(join(plain.dir, "usage.json"), "utf8")).chatgpt, "退出 ChatGPT 后，不再列 GPT");
  const outside = await fetch(`${plain.O}/api/usage`, { method: "POST", headers: { Origin: "https://example.com" }, body: "{}" });
  ok(outside.status === 403, "别的网站不能来问", outside.status);

  // ---------- 重新打开，和正查着时退出 ----------
  await app.stop();
  const later = await start("usage", 4578, { data: app.dir });
  ok(lefts((await later.get("/api/state")).usage, "chatgpt") === "300:60,10080:51", "重新打开时，先写着上次查到的");
  set({ claude: "hang", gemini: "hang", chatgpt: "hang" }, later);
  later.json("/api/usage", { now: true }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 600));
  const quitAt = Date.now();
  await later.stop();
  ok(Date.now() - quitAt < 3000, "正查着时退出，不用等它", Date.now() - quitAt);
} finally {
  await Promise.all([app.stop(), limited.stop(), plain.stop()]);
}
end();
