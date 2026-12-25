// 用户看成果时做的两件事：给副本装依赖、开预览。这里记着每件事现在进行到哪一步，只存在内存里。
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Job } from "./db.ts";
import { installDeps, type Needs, needsOf } from "./deps.ts";
import { jobsDir } from "./paths.ts";
import { runPreview, type Way, wayOf } from "./preview.ts";
import { ProviderError } from "./providers/types.ts";
import { reveal } from "./workspace.ts";

interface Tryout {
  doing: "installing" | "starting" | "on" | null;
  url?: string;
  /** 没装成、没起来的原因：代码对应 strings.zh.js 里的 errors，detail 是程序的原话。 */
  error?: { code: string; detail: string };
  abort: AbortController;
  /** 全部停干净、临时的东西也删掉之后才算完。 */
  over: Promise<void>;
}

const tryouts = new Map<string, Tryout>();
/** 看一遍副本需要什么不便宜，记下来；副本变了就忘掉。 */
const known = new Map<string, { needs: Needs; way: Way | null }>();

const dirOf = (id: string) => join(jobsDir, id);

function look({ id, changes }: Job) {
  let found = known.get(id);
  if (!found) {
    const needs = needsOf(dirOf(id));
    known.set(id, found = { needs, way: wayOf(dirOf(id), changes, needs) });
  }
  return found;
}

/** 页面要显示的。正在做的和已经采用的，不装也不预览。 */
export function tryoutState(job: Job) {
  if (job.status !== "ready" && job.status !== "stopped") return null;
  try {
    const { needs, way } = look(job);
    const { doing = null, url, error } = tryouts.get(job.id) ?? {};
    return { ...needs, way: job.status === "ready" && job.changes.length ? way : null, doing, url, error };
  } catch {
    return null; // 还没复制好就停下了，或者副本被手动删了
  }
}

export const isInstalling = (id: string) => tryouts.get(id)?.doing === "installing";
export const isInstalled = (id: string) => needsOf(dirOf(id)).deps === "done";

/** 副本里的东西变了，下次重新看。 */
export const forgetNeeds = (id: string) => { known.delete(id); };

interface Notify {
  /** 有变化，告诉页面。 */
  changed: () => void;
  /** 装的时候补了锁文件，要算进这次的改动。返回最新的任务。 */
  locked: (path: string) => Promise<Job | undefined>;
}

/** 装依赖、开预览，或者装好了接着开。先答应下来，在后面慢慢做。 */
export function beginTryout(job: Job, { install, preview }: { install: boolean; preview: boolean }, { changed, locked }: Notify): void {
  if (tryouts.get(job.id)?.doing) throw new ProviderError("tryout_busy");
  forgetNeeds(job.id);
  const { needs, way } = look(job);
  const missing = needs.deps === "todo" || needs.deps === "changed";
  // 依赖要用户点了头才装；还不支持的，如实说。
  if (needs.deps === "unsupported" && (install || way === "script")) throw new ProviderError("deps_unsupported");
  if (preview && !way) throw new ProviderError("preview_none");
  if (preview && way === "script" && missing && !install) throw new ProviderError("deps_needed");

  const abort = new AbortController();
  const { signal } = abort;
  const tryout: Tryout = { doing: "starting", abort, over: Promise.resolve() };
  const step = (doing: Tryout["doing"], url?: string) => {
    Object.assign(tryout, { doing, url });
    changed();
  };
  tryouts.set(job.id, tryout);
  tryout.over = (async () => {
    try {
      if (install && missing) {
        step("installing");
        const lock = await installDeps(dirOf(job.id), signal);
        if (lock) job = await locked(lock) ?? job;
        forgetNeeds(job.id);
      }
      if (preview && !signal.aborted) {
        step("starting");
        await runPreview(dirOf(job.id), job.changes, needs, signal, (url) => {
          step("on", url);
          reveal(url).catch(console.error);
        });
      }
    } catch (failure) {
      forgetNeeds(job.id);
      if (!(failure instanceof ProviderError) && !signal.aborted) console.error(failure);
      const { code, message } = failure instanceof ProviderError ? failure : { code: "unknown", message: "" };
      if (!signal.aborted) tryout.error = { code, detail: message.trim().slice(-1500) };
    }
    step(null);
  })();
}

/** 停掉并等它收拾干净。没在装、也没在预览时什么都不做。 */
export async function endTryout(id: string): Promise<void> {
  const tryout = tryouts.get(id);
  tryout?.abort.abort();
  await tryout?.over;
}

/** 退出 app 时调用：全部停掉，等它们收拾干净，最多等 3 秒。 */
export const endTryouts = () => Promise.race([Promise.allSettled([...tryouts.keys()].map(endTryout)), sleep(3000)]);

/** 副本不要了，或者 AI 又要动它：停掉，之前的结果和报错也忘掉。 */
export async function forgetTryout(id: string): Promise<void> {
  await endTryout(id);
  tryouts.delete(id);
  forgetNeeds(id);
}
