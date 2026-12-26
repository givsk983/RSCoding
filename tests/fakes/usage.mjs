// 三个假程序怎么回答“还剩多少额度”，格式照 2026-12-26 真的查到的写。个人文件夹里的 usage.json 能改数字，usage-calls.jsonl 记着问过几次。
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const HOME = process.env.HOME;
const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
const usual = {
  claude: { rate_limits_available: true, rate_limits: { limits: [
    { kind: "session", group: "session", percent: 36, severity: "normal", resets_at: inDays(0.1), scope: null, is_active: false },
    { kind: "weekly_all", group: "weekly", percent: 44, severity: "normal", resets_at: inDays(2), scope: null, is_active: true },
  ] } },
  gemini: { status: "SUCCESS", response: "", num_turns: 0, command: { name: "usage", data: { groups: [
    { name: "Gemini Models", buckets: [
      { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.4046, reset_time: inDays(3) },
      { id: "gemini-5h", window: "5h", remaining_fraction: 0.7661, reset_time: inDays(0.1) },
    ] },
    { name: "Claude and GPT models", buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 0.01 }, { id: "3p-5h", window: "5h", remaining_fraction: 0.01 }] },
  ] } } },
  chatgpt: { account: { type: "chatgpt", email: "Test@example.com", planType: "plus" }, rateLimits: {
    primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: Date.parse(inDays(0.1)) / 1000 },
    secondary: { usedPercent: 49, windowDurationMins: 10080, resetsAt: Date.parse(inDays(6)) / 1000 },
  } },
};

/** 返回这一家要回答的内容；写着 "hang" 就一直不回答，写着 "fail" 就报错退出。 */
export async function answerUsage(provider) {
  appendFileSync(`${HOME}/usage-calls.jsonl`, `${JSON.stringify({ provider, args: process.argv.slice(2), env: Object.keys(process.env), cwd: process.cwd() })}\n`);
  const changed = existsSync(`${HOME}/usage.json`) ? JSON.parse(readFileSync(`${HOME}/usage.json`, "utf8")) : {};
  const answer = changed[provider] ?? usual[provider];
  if (answer === "hang") await new Promise((resolve) => setTimeout(resolve, 60_000));
  if (answer === "fail") { console.error("not logged in"); process.exit(1); }
  return answer;
}
