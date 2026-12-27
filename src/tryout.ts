// 用户看成果时做的两件事：给副本装依赖、开预览。这里记着每一份现在进行到哪一步，只存在内存里。
// 一份可以是一件事的成果，也可以是项目现在的样子（见 opened.ts）。
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { getSetting, type Job, setSetting } from "./db.ts";
import { installDeps, type Needs, needsOf } from "./deps.ts";
import { jobsDir } from "./paths.ts";
import { cutLines, runPreview, type Way, wayOf } from "./preview.ts";
import { ProviderError } from "./providers/types.ts";
import { type Change, finished, reveal } from "./workspace.ts";

/** 要看的是哪一份。port 是想用的端口，不写就由系统挑。 */
export interface Spot {
  id: string;
  dir: string;
  changes: Change[];
  port?: number;
}

interface Tryout {
  way: Way | null;
  doing: "installing" | "starting" | "on" | null;
  url?: string;
  /** 想用的端口被占着，换了一个。 */
  moved?: boolean;
  /** 里面的程序能上网。 */
  online: boolean;
  /** 有变化，告诉页面。 */
  changed: () => void;
  /** 这个网页不许别的页面把它放进去，只能在浏览器里打开。 */
  alone?: boolean;
  /** 没装成、没起来的原因：代码对应 strings.zh.js 里的 errors，detail 是程序的原话。 */
  error?: { code: string; detail: string };
  abort: AbortController;
  /** 全部停干净、临时的东西也删掉之后才算完。 */
  over: Promise<void>;
}

const tryouts = new Map<string, Tryout>();

/** 预览和打开项目时，里面的程序能不能上网。默认能，2026-12-26 用户同意的，只通公网上的网站（见 gate.ts）；在“设置”里能关。 */
export const previewOnline = () => getSetting("preview_online") !== "off";
/** 关掉时，开着的马上断网；打开的，从下一次打开开始算。 */
export function setPreviewOnline(on: boolean): void {
  setSetting("preview_online", on ? "on" : "off");
  if (on) return;
  cutLines();
  for (const tryout of tryouts.values()) {
    if (!tryout.doing || !tryout.online) continue;
    tryout.online = false;
    tryout.changed();
  }
}

/** 看一遍副本需要什么不便宜，记下来；副本变了就忘掉。 */
const known = new Map<string, { needs: Needs; way: Way | null }>();

/** 每件事上次预览用的端口。下次还用它，网页存在浏览器里的内容就还在。 */
const ports = new Map<string, number>();

const dirOf = (id: string) => join(jobsDir, id);
export const spotOf = ({ id, changes }: Job): Spot => ({ id, dir: dirOf(id), changes, port: ports.get(id) });

/** 这一份需要什么、能怎么打开。 */
export function look({ id, dir, changes }: Spot) {
  let found = known.get(id);
  if (!found) {
    const needs = needsOf(dir);
    known.set(id, found = { needs, way: wayOf(finished(dir, changes).keys(), needs) });
  }
  return found;
}

/** 现在进行到哪一步。 */
export function progressOf(id: string): Pick<Tryout, "doing" | "way" | "url" | "moved" | "alone" | "error" | "online"> {
  const { doing = null, way = null, url, moved, alone, error, online } = tryouts.get(id) ?? {};
  return { doing, way, url, moved, alone, error, online: doing ? online! : previewOnline() };
}

/** 页面要显示的。正在做的和已经采用的，不装也不预览。 */
export function tryoutState(job: Job) {
  if (job.status !== "ready" && job.status !== "stopped") return null;
  try {
    const { needs, way } = look(spotOf(job));
    const { doing, url, alone, error, online } = progressOf(job.id);
    return { ...needs, way: job.status === "ready" && job.changes.length ? way : null, doing, url, alone, error, online };
  } catch {
    return null; // 还没复制好就停下了，或者副本被手动删了
  }
}

export const isInstalling = (id: string) => tryouts.get(id)?.doing === "installing";
export const isInstalled = (id: string) => needsOf(dirOf(id)).deps === "done";

/** 副本里的东西变了，下次重新看。 */
export const forgetNeeds = (id: string) => { known.delete(id); };

/** 网页许不许别的页面把它放进去。只问这个网址自己，不跟着它去别的网站。问不出来就当作许。 */
async function standsAlone(url: string): Promise<boolean> {
  const { origin } = new URL(url);
  const signal = AbortSignal.timeout(3000);
  try {
    for (let i = 0; i < 5; i++) {
      const { headers } = await fetch(url, { redirect: "manual", signal, headers: { Accept: "text/html" } });
      const next = headers.has("location") && URL.parse(headers.get("location")!, url);
      if (next && next.origin === origin) {
        url = next.href;
        continue;
      }
      // frame-ancestors 写了谁可以放，里面不会有渐识渐行，所以只有 * 才行；写了它，就不看 X-Frame-Options。
      const rules = [...(headers.get("content-security-policy") ?? "").matchAll(/frame-ancestors([^;,]*)/gi)].map(([, who]) => who.trim().split(/\s+/));
      return rules.length ? !rules.every((who) => who.includes("*")) : headers.has("x-frame-options");
    }
  } catch { /* 回得太慢，或者断开了 */ }
  return false;
}

interface Notify {
  /** 有变化，告诉页面。 */
  changed: () => void;
  /** 装的时候补了锁文件，要算进这次的改动。返回最新的任务。 */
  locked?: (path: string) => Promise<Spot | undefined>;
}

/** 装依赖、开预览，或者装好了接着开。先答应下来，在后面慢慢做。outside 是开好后用平时的浏览器打开；不写就放在“成品”里看。 */
export function beginTryout(
  spot: Spot, { install, preview, outside = false }: { install: boolean; preview: boolean; outside?: boolean }, { changed, locked }: Notify,
): void {
  const { id, dir, port } = spot;
  if (tryouts.get(id)?.doing) throw new ProviderError("tryout_busy");
  forgetNeeds(id);
  const { needs, way } = look(spot);
  const missing = needs.deps === "todo" || needs.deps === "changed";
  // 依赖要用户点了头才装；还不支持的，如实说。
  if (needs.deps === "unsupported" && (install || way === "script")) throw new ProviderError("deps_unsupported");
  if (preview && !way) throw new ProviderError("preview_none");
  if (preview && way === "script" && missing && !install) throw new ProviderError("deps_needed");

  const abort = new AbortController();
  const { signal } = abort;
  const tryout: Tryout = { way, doing: "starting", online: previewOnline(), changed, abort, over: Promise.resolve() };
  const step = (doing: Tryout["doing"], url?: string) => {
    Object.assign(tryout, { doing, url });
    changed();
  };
  tryouts.set(id, tryout);
  let ended = false;
  const show = async (url: string) => {
    if (!outside) tryout.alone = await standsAlone(url);
    if (ended || signal.aborted) return; // 问的时候它自己停了，或者用户停掉了
    if (!outside) ports.set(id, Number(new URL(url).port));
    step("on", url);
    if (outside) await reveal(url);
  };
  tryout.over = (async () => {
    try {
      if (install && missing) {
        step("installing");
        const lock = await installDeps(dir, signal);
        if (lock) spot = await locked?.(lock) ?? spot;
        forgetNeeds(id);
      }
      if (preview && !signal.aborted) {
        tryout.online = previewOnline(); // 装依赖的时候，用户可能动过开关
        step("starting");
        await runPreview(dir, { files: finished(dir, spot.changes), deps: join(dir, "work") }, needs, {
          port, online: () => tryout.online, signal,
          onReady: (url) => {
            tryout.moved = Boolean(port) && new URL(url).port !== String(port);
            show(url).catch(console.error);
          },
        });
      }
    } catch (failure) {
      forgetNeeds(id);
      if (!(failure instanceof ProviderError) && !signal.aborted) console.error(failure);
      const { code, message } = failure instanceof ProviderError ? failure : { code: "unknown", message: "" };
      if (!signal.aborted) tryout.error = { code, detail: message.trim().slice(-1500) };
    }
    ended = true;
    step(null);
  })();
}

/** 停掉并等它收拾干净。没在装、也没在预览时什么都不做。 */
export async function endTryout(id: string): Promise<void> {
  const tryout = tryouts.get(id);
  tryout?.abort.abort();
  await tryout?.over;
}

/** AI 动手的中途装依赖，等它装完。没装成就报错；用户让它停下时，停干净了再回来。 */
export async function installNow(spot: Spot, signal: AbortSignal): Promise<void> {
  beginTryout(spot, { install: true, preview: false }, { changed: () => {} });
  const stop = () => void endTryout(spot.id);
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  await tryouts.get(spot.id)!.over;
  signal.removeEventListener("abort", stop);
  if (signal.aborted) return;
  const { error } = progressOf(spot.id);
  if (error) throw new ProviderError(error.code, error.detail);
  if (!isInstalled(spot.id)) throw new ProviderError("interrupted"); // 用户没让停，是 app 正在退出
}

/** 退出 app 时调用：全部停掉，等它们收拾干净，最多等 3 秒。 */
export const endTryouts = () => Promise.race([Promise.allSettled([...tryouts.keys()].map(endTryout)), sleep(3000)]);

/** 副本不要了，或者 AI 又要动它：停掉，之前的结果和报错也忘掉。 */
export async function forgetTryout(id: string): Promise<void> {
  await endTryout(id);
  tryouts.delete(id);
  forgetNeeds(id);
}
