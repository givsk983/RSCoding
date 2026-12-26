// 三家的额度还剩多少：问电脑上的官方程序，只要数字，不发消息给模型，所以不花额度。
// 都是用户在页面上时才问，最多 5 分钟一次；问到的记在 usage.json 里，重新打开 app 时先用着。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chatgptStatus } from "./chatgpt-auth.ts";
import type { Provider } from "./models.ts";
import { dataDir } from "./paths.ts";
import { ISOLATED, NO_RECORD, SAFE } from "./providers/claude.ts";
import { findTool, runCli } from "./providers/cli.ts";
import { findCodex } from "./providers/codex.ts";
import { ProviderError } from "./providers/types.ts";

/** 每一家现在能不能用。Claude 和 Gemini 只看装没装，登录过期要等调用时才知道。 */
export function availability(): Record<Provider, boolean> {
  const { signedIn, planEnabled } = chatgptStatus();
  return {
    claude: Boolean(findTool("claude")),
    chatgpt: signedIn && planEnabled,
    gemini: Boolean(findTool("agy")),
  };
}

/** 一份额度：每 minutes 分钟算一次，还剩百分之 left，resetsAt 恢复。only 是只管这一个型号的。 */
interface Span { minutes: number; left: number; resetsAt: number | null; only?: string }

interface Usage {
  spans: Span[];
  checkedAt: number;
  /** 查不到：failed 是没问成，account 是 Codex 里登录的不是同一个 ChatGPT 账号。 */
  trouble?: "failed" | "account";
  /** 真的用的时候，它说没额度了。数字对不上时（例如给这个 app 单独设了上限）听它的，until 之后不再算数。 */
  refused?: { at: number; until?: number };
  /** 查过之后又用过。 */
  used?: true;
  /** 不等 5 分钟，下次就查。 */
  due?: true;
}

const HOUR = 3_600_000;
const FIVE_HOURS = 300;
const WEEK = 10_080;
const FRESH_MS = 5 * 60_000;
/** 官方程序多久没回答就不等了。 */
const WAIT_MS = 30_000;

const span = (minutes: number, used: unknown, resetsAt: unknown, only?: string): Span[] => {
  if (typeof used !== "number" || !Number.isFinite(used)) return [];
  const at = typeof resetsAt === "number" ? resetsAt * 1000 : Date.parse(String(resetsAt));
  // 不到 1% 也还有，不能写成 0。
  const left = used >= 100 ? 0 : Math.min(100, Math.max(1, Math.round(100 - used)));
  return [{ minutes, left, resetsAt: at || null, ...(only && { only }) }];
};

// ---------- 三家各怎么问 ----------

/** Claude Code 的 get_usage。这里没有一句给模型的话，旧版本不认识它也只会报错，不会去回答。 */
async function askClaude(signal: AbortSignal): Promise<Span[]> {
  let spans: Span[] = [];
  await runCli({
    file: findTool("claude")!, args: ["-p", ...NO_RECORD, "--tools", "", SAFE, ...ISOLATED],
    signal, idleMs: WAIT_MS, failCode: "usage_failed", open: true,
    input: { type: "control_request", request_id: "usage", request: { subtype: "get_usage" } },
    onEvent: (event, line) => {
      if (event.type !== "control_response") return;
      const rows: any[] = event.response?.response?.rate_limits?.limits ?? [];
      const minutes: Record<string, number> = { session: FIVE_HOURS, weekly: WEEK };
      // 只管某个入口（例如网页版）的，和这里没有关系。
      spans = rows.filter(({ group, scope }) => minutes[group] && !scope?.surface)
        .flatMap(({ group, percent, resets_at, scope }) => span(minutes[group], percent, resets_at, scope?.model?.display_name));
      line.finish();
    },
  });
  return spans;
}

/** Antigravity 的 agy usage。它把 Gemini 和别家的型号分开算，这里只用 Gemini。 */
async function askGemini(signal: AbortSignal): Promise<Span[]> {
  let spans: Span[] = [];
  await runCli({
    file: findTool("agy")!, args: ["usage", "--json"], signal, idleMs: WAIT_MS, failCode: "usage_failed",
    onEvent: (event) => {
      const buckets: any[] = (event.command?.data?.groups ?? []).flatMap((group: any) => group.buckets ?? []);
      const minutes: Record<string, number> = { "5h": FIVE_HOURS, weekly: WEEK };
      spans = buckets.filter(({ id, window }) => String(id).startsWith("gemini") && minutes[window])
        .flatMap(({ window, remaining_fraction, reset_time }) => span(minutes[window], 100 - remaining_fraction * 100, reset_time));
    },
  });
  return spans;
}

/**
 * 渐识渐行用的“用 ChatGPT 登录”没有查剩余的办法，所以问 ChatGPT 的 app 自带的 Codex，它用自己的登录。
 * 各个 app 用的是同一份总额度（https://help.openai.com/en/articles/20001542 ），但要先看是不是同一个账号。
 */
async function askGpt(signal: AbortSignal): Promise<Span[]> {
  const file = findCodex();
  if (!file) throw new ProviderError("usage_failed");
  const mine = chatgptStatus().email?.toLowerCase();
  let spans: Span[] = [];
  let same: boolean | undefined;
  await runCli({
    file, args: ["app-server"], signal, idleMs: WAIT_MS, failCode: "usage_failed", open: true,
    input: { id: 1, method: "initialize", params: { clientInfo: { name: "jianshi", title: "渐识渐行", version: "1" } } },
    onEvent: ({ id, result }, line) => {
      if (id === 1) {
        line.send({ method: "initialized" });
        line.send({ id: 2, method: "account/read", params: {} });
      } else if (id === 2 && result) {
        same = Boolean(mine) && result?.account?.type === "chatgpt" && result.account.email?.toLowerCase() === mine;
        if (same) line.send({ id: 3, method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } });
        else line.finish();
      } else if (id === 2) {
        line.finish();
      } else if (id === 3) {
        spans = [result?.rateLimits?.primary, result?.rateLimits?.secondary].filter((one) => one?.windowDurationMins)
          .flatMap(({ windowDurationMins, usedPercent, resetsAt }) => span(windowDurationMins, usedPercent, resetsAt));
        line.finish();
      }
    },
  });
  if (same === false) throw new ProviderError("usage_account");
  return spans;
}

const askers = { claude: askClaude, chatgpt: askGpt, gemini: askGemini };
const providers = Object.keys(askers) as Provider[];

// ---------- 记住，按时更新 ----------

const file = join(dataDir, "usage.json");
const known: Partial<Record<Provider, Usage>> = (() => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch {
    return {}; // 还没查过
  }
})();
const save = () => writeFileSync(file, JSON.stringify(known));

/** 剩得最少的那一份。 */
const tightest = (spans: Span[]): Span | undefined => spans.toSorted((a, b) => a.left - b.left)[0];

const checking = new Map<Provider, Promise<void>>();
const quitting = new AbortController();
/** 退出 app 时，还没答完的不等了。 */
export const stopUsage = () => quitting.abort();

/** 不用等人来看，哪一刻起就该再查：刚报过没额度的现在就查，用过的 5 分钟之后，到了恢复的时间也查。 */
function nextAt({ spans, checkedAt, refused, used, due }: Usage): number {
  if (due) return 0;
  const resets = [...spans.map(({ resetsAt }) => resetsAt), refused?.until].map((at) => at ?? 0).filter((at) => at > checkedAt);
  return Math.min(...resets, used ? checkedAt + FRESH_MS : Infinity);
}

function isDue(provider: Provider): boolean {
  const usage = known[provider];
  return !usage || Date.now() >= Math.min(usage.checkedAt + FRESH_MS, nextAt(usage));
}

/** 报过没额度，现在还算不算数。 */
const stillRefused = ({ refused }: Usage) => refused && !(refused.until && refused.until <= Date.now());

async function check(provider: Provider): Promise<void> {
  if (known[provider]) delete known[provider].due; // 查的时候又报没额度的，还要再查
  let spans: Span[] = [];
  let trouble: Usage["trouble"];
  try {
    spans = await askers[provider](quitting.signal);
    if (!spans.length) trouble = "failed";
  } catch (error) {
    trouble = error instanceof ProviderError && error.code === "usage_account" ? "account" : "failed";
  }
  if (quitting.signal.aborted) return;
  const now: Usage = { spans, checkedAt: Date.now(), ...(trouble && { trouble }) };
  const { refused, due } = known[provider] ?? {};
  // 数字也说用完了，就看数字，什么时候恢复它最清楚。
  if (refused && stillRefused({ ...now, refused }) && !spans.some(({ left }) => !left)) {
    now.refused = { at: refused.at, until: refused.until ?? tightest(spans)?.resetsAt ?? refused.at + 5 * HOUR };
  }
  if (due) now.due = due;
  known[provider] = now;
  save();
}

/** 该查的都去查，有一家查到了就返回。now 是用户点了“再查一次”。 */
export async function checkUsage(now = false): Promise<void> {
  const can = availability();
  for (const provider of providers) {
    if (!can[provider] || checking.has(provider) || !(now || isDue(provider))) continue;
    checking.set(provider, check(provider).catch(console.error).finally(() => checking.delete(provider)));
  }
  if (checking.size) await Promise.race(checking.values());
}

/** 给页面看的。没接上的那家不列；again 是最早什么时候该再查一次。 */
export function usageState() {
  const can = availability();
  const shown = providers.filter((provider) => can[provider]);
  const makers = shown.map((provider) => {
    const usage = known[provider] ?? { spans: [], checkedAt: 0 };
    return {
      provider, spans: usage.spans, checkedAt: usage.checkedAt || null, trouble: usage.trouble ?? null,
      refusedAt: stillRefused(usage) ? usage.refused!.at : null,
    };
  });
  const again = Math.min(...shown.map((provider) => (known[provider] ? nextAt(known[provider]) : Infinity)));
  return { makers, checking: checking.size > 0, again: Number.isFinite(again) ? again : null };
}

/** 换了账号，之前查到的不算数了。 */
export function forgetUsage(provider: Provider): void {
  delete known[provider];
  save();
}

/** 每次用 AI 都包一层，好知道用过了、有没有报没额度。 */
export async function counted<T>(provider: Provider, signal: AbortSignal, run: Promise<T>): Promise<T> {
  let refused = false;
  let failed = false;
  try {
    return await run;
  } catch (error) {
    failed = true;
    refused = error instanceof ProviderError && error.code === `${provider}_limit`;
    throw error;
  } finally {
    const usage = (known[provider] ??= { spans: [], checkedAt: 0 });
    usage.used = true;
    if (refused) Object.assign(usage, { refused: { at: Date.now() }, due: true });
    else if (!failed && !signal.aborted) delete usage.refused; // 又能用了
    save();
  }
}
