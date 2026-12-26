// 让 AI 动手：复制项目 → AI 在副本里做 → 用户看过再采用，采用后还能撤销。
// 可以同时做几件，各做各的副本；采用时和项目后来的改动合到一起，合不上就交给用户决定。
import { existsSync } from "node:fs";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  addJob, deleteJob, dropProblemsOf, getBoard, getJob, getVersion, type Idea, isIdeaTaken, type Job, listAppliedJobs, listIdeas,
  listJobIds, listJobs, listOtherWork, listProblems, listVersions, markInterrupted, type Problem, saveJob, setHandledProblems,
  setIdeaStatus, setProblem, type Version,
} from "./db.ts";
import { clearCache } from "./deps.ts";
import { emit } from "./events.ts";
import { type Chosen, type Effort, type Model, models, type Provider } from "./models.ts";
import { jobsDir, sourceDir } from "./paths.ts";
import { collector, reportGuide } from "./problems.ts";
import { cleanCopies } from "./providers/agy-copies.ts";
import { type Step, workWithClaude } from "./providers/claude.ts";
import { forgetSession, lastSession, newSession, removeSessions } from "./providers/claude-sessions.ts";
import { type CodexRequest, findCodex, forgetThread, lastThread, workWithCodex } from "./providers/codex.ts";
import { forgetGeminiThread, lastGeminiThread, workWithGemini } from "./providers/gemini-work.ts";
import { availability } from "./providers/index.ts";
import { ProviderError } from "./providers/types.ts";
import { askGuide, takeQuestion } from "./questions.ts";
import { killLeftovers } from "./sandbox.ts";
import { tellShell } from "./shell.ts";
import { beginTryout, endTryout, forgetNeeds, forgetTryout, isInstalled, isInstalling, tryoutState } from "./tryout.ts";
import { changeProject, inTurn, previewRestore, restore } from "./versions.ts";
import {
  addChange, applyChanges, canUndo, type Change, checkFolder, clearDone, collectChanges, ConflictError, copyProject, diffOf, freshen, isIntact, moveIn,
  reveal, settled, SPARE, undoChanges,
} from "./workspace.ts";

const MAX_STEPS = 200;
/** 最多几个 AI 同时动手。再多的话，订阅额度用得太快，用户也看不过来。 */
export const MAX_RUNNING = 3;

const providerOf = (id: string) => models.find((model) => model.id === id)?.provider;

/** 现在能动手的模型。一家都没接上时列出 Claude，动手时再说明缺什么。 */
export function workers(): Model[] {
  const ready = availability();
  const usable = models.filter(({ provider }) => ready[provider] && (provider !== "chatgpt" || findCodex()))
    .map((model) => ({ ...model, efforts: model.efforts.filter((effort) => effort !== "none") })); // Codex 没有“不思考”这一档
  return usable.length ? usable : models.filter(({ provider }) => provider === "claude");
}

/** GPT 为什么不在能动手的里面：没登录，或者没有 Codex。 */
export const noGpt = () => (!availability().chatgpt ? "login" : findCodex() ? null : "codex");

const workerPrompt = `你替用户动手做事。用户基本没写过代码，看不懂代码。

当前文件夹是用户项目的一份副本。你做完后，用户会看你的总结，决定要不要采用。

输入是 JSON：
- task、note：要做的这件事。
- request：用户这次的补充要求，可能为空。
- project、background：这个项目是什么、现在的样子。
- earlier：如果有，是你之前几次做这件事时用户的要求、你的总结和你问过的话（asked），改动已经在文件夹里了。这次接着做 request。
- installed：如果是 true，项目的依赖已经装好了。
- others：如果有，是别的 AI 正在另外的副本里做的事。不要替它们做，也尽量少动和你这件事无关的地方，这样大家的改动才合得到一起。
- known：如果有，是已经报告过的问题。
- merge：如果有，这次只处理撞车，见下面。

之后你可能再收到一个 JSON，是用户后来说的话：你问了问题，用户回答你（answering 是你问的话）；你做到一半，用户插了一句（interrupted 是 true，手里那一步可能没做完）；或者你做完了，用户想再改改。这时：
- request 是用户说的话，可能为空，空着就是让你接着做。installed、others、known、merge 的意思不变，这次没有的就是没有。
- 你之前的改动都还在，接着做就行，不用从头看项目。但这中间文件可能变过，要改哪个文件，先重新看一眼。

怎么做：
- 先看项目里的说明文件和相关的代码，照它已有的写法和语言来。
- 只做这一件事，改动尽量小，不顺手改别的。
- 文件夹是空的，就从头做一个最小但能用的版本，优先用不需要安装东西的做法。
- 拿不准的小事，选最合理的做法，在总结里说明你选了什么；只有用户能定的大事，见“问用户”。
- 能检查的就检查，例如语法检查、运行项目已有的测试。临时文件放在当前文件夹里，用完删掉。
- 运行命令时，description 用简短的中文写，用户会看到。

环境限制：
- 只能读写当前文件夹。命令不能联网，不能安装依赖，也不能启动网页服务。
- 副本里没有 .gitignore 忽略的文件和密钥文件，看到缺少它们是正常的。
- installed 是 true 时，可以用 node_modules 里的东西跑测试和构建，不要改动它们；不是 true 时没有 node_modules，也是正常的。
- 能不加依赖就不加。要加时，只用 npm 上常用、你确定存在的包，写进 package.json 就行：你联不了网，装不了；用户点“装好并预览”时，应用会替他装好。package-lock.json 也由应用补，不要自己写、不要改；它坏了就删掉。不要用 pnpm、yarn、bun，也不要写要用 git 下载的依赖。
- 从零做要用依赖的网页项目时，package.json 里要有 dev 命令，.gitignore 里要有 node_modules。
- 被限制拦住时，换一种做法，或者在总结里如实说明，不要想办法绕过。
- 不要写入密码、密钥。需要用户自己提供的，在总结里告诉他放在哪里。
- 应用环境可能自动附带邮箱、文件夹路径、系统版本等信息，不要写进项目，也不要提起。

处理撞车（有 merge 时）：
你做这件事的时候，用户的项目也变了，有几处合不到一起。文件夹已经换成项目最新的样子，你的改动里合得上的已经放好，剩下的列在 merge 里。how 的意思：
- text：文件里用 <<<<<<< 项目现在、||||||| 开工时、======= 和 >>>>>>> 你的改动 标出了合不上的几处。两边想做到的都要保留，标记全部删掉。
- deleted_by_you：你删了它，项目里后来又改过它，现在放的是项目里的样子。想清楚还该不该删。
- deleted_in_project：项目里后来删了它，现在放的是你改过的样子。想清楚还该不该留。
- binary：不是文字，没法合。原位放的是项目里的样子，你的版本放在旁边，文件名后面多了 ${SPARE}。
- blocked：你的文件要放的位置被别的东西占着，可能是不给你看的文件、链接，或者只差大小写的文件。你的版本放在旁边，文件名后面多了 ${SPARE}。换个名字或位置放。
没法两全时，以项目现在的样子为准，并报告 decide。总结里说清楚每一处是怎么合的。

${askGuide}

${reportGuide}

停下来问用户时，不用写总结。其余时候，最后一条回复是给用户的总结，用大白话，不贴代码，不超过 300 字：
1. 做成了什么。
2. 怎么试，写成逐条步骤，说清楚会看到什么。能直接打开的网页，和 package.json 里有 dev 或 start 的项目，用户采用之前就能点“预览”看到；要用依赖的，点了会先问他要不要装。
3. 没做完的、没检查过的，如实写出来；没有就不写。已经用【问题】报告过的，不用再写一遍。`;

interface Live {
  abort: AbortController;
  steps: Step[];
  /** 用户插的话。先停下手里这一步，再带着它接着做。 */
  words?: string;
}
const live = new Map<string, Live>();

/** 停下来等用户回答的问题；不是在等回答就没有。 */
export const questionOf = ({ status, turns }: Job) => (status === "stopped" ? turns.at(-1)?.question : undefined);

const jobDir = (id: string) => join(jobsDir, id);
const copyOf = (id: string) => join(jobDir(id), "work");

/** 先停掉里面在跑的安装和预览，再删掉副本，和 Claude Code、Antigravity 为它存的对话。 */
async function removeCopy(id: string): Promise<void> {
  await forgetTryout(id);
  await removeSessions(jobDir(id));
  await rm(jobDir(id), { recursive: true, force: true, maxRetries: 5 });
  void cleanCopies();
}

/** 页面要显示的任务。self：改的是渐识渐行自己，采用后要重新打包安装。tryout：装依赖和预览。asking：在等用户回答的问题。 */
export const jobsState = (boardId: string) => listJobs(boardId).map((job) => ({
  ...job, asking: questionOf(job), steps: live.get(job.id)?.steps ?? [], self: job.folder === sourceDir, tryout: tryoutState(job),
}));

/** 这场头脑风暴选的项目有哪些历史版本，从新到旧。 */
export function versionsState(boardId: string): Pick<Version, "id" | "kind" | "title" | "created_at">[] {
  const folder = getBoard(boardId)?.folder;
  return folder ? listVersions(folder).map(({ id, kind, title, created_at }) => ({ id, kind, title, created_at })) : [];
}

const changed = (boardId: string) => emit(boardId, {
  type: "jobs", jobs: jobsState(boardId), problems: listProblems(boardId), ideas: listIdeas(boardId), versions: versionsState(boardId),
});

/** 准备好副本。返回 false 表示不用 AI 动手了：想合的地方，现在已经没有撞车。 */
async function prepare(job: Job): Promise<boolean> {
  const dir = jobDir(job.id);
  const last = job.turns.at(-1)!;
  // 上次还没复制完就断了的，还有副本不对了的，重新复制。
  if (!existsSync(join(dir, "result")) || !await isIntact(dir)) {
    await rm(dir, { recursive: true, force: true });
    await inTurn(job.folder, () => copyProject(job.folder, dir));
    await collectChanges(dir);
    delete last.merge; // 是从头开始的，没有撞车要处理了
    return true;
  }
  if (!last.merge) return true;
  if (!last.merge.length) {
    last.merge = await inTurn(job.folder, () => freshen(job.folder, dir, job.changes));
    // 先记下撞车的地方，再换副本。反过来的话，中途断了就不知道文件里还有没合好的标记。
    if (getJob(job.id)) saveJob(job);
  }
  await moveIn(dir);
  return last.merge.length > 0;
}

/** 每一家怎么动手。last 是上次的对话，没有或者接不上就是 undefined；run 没给 last 就是新的一段；forget 是不再接上次的。 */
const hands: { [P in Provider]: {
  last: (dir: string) => any;
  run: (request: Omit<CodexRequest, "thread">, last?: any) => Promise<string>;
  forget: (dir: string) => void;
} } = {
  claude: {
    last: lastSession,
    run: ({ jobDir: dir, ...request }, last) =>
      workWithClaude({ ...request, mode: "work", cwd: join(dir, "work"), session: { id: last ?? newSession(dir), resume: Boolean(last) } }),
    forget: forgetSession,
  },
  chatgpt: { last: (dir) => lastThread(dir, workerPrompt), run: (request, thread) => workWithCodex({ ...request, thread }), forget: forgetThread },
  gemini: { last: (dir) => lastGeminiThread(dir, workerPrompt), run: (request, thread) => workWithGemini({ ...request, thread }), forget: forgetGeminiThread },
};

/** 让 AI 动手，返回它最后说的话。之前做过的，在原来那段对话里接着做；那段对话找不到了，就从头交代一遍。 */
async function work(job: Job, { abort, steps }: Live, onText: (text: string) => void): Promise<string> {
  const { id, title: task, note, turns } = job;
  const dir = jobDir(id);
  const board = getBoard(job.board_id)!;
  const { request, merge } = turns.at(-1)!;
  const before = turns.at(-2);
  const others = listOtherWork(job.folder, id);
  const known = listProblems(job.board_id).filter(({ status }) => status !== "done").map((problem) => problem.title);
  const now = {
    ...(isInstalled(id) && { installed: true }), ...(others.length && { others }), ...(known.length && { known }), ...(merge && { merge }),
  };
  const common = {
    model: job.model, effort: job.effort as Effort, system: workerPrompt, jobDir: dir, signal: abort.signal, onText,
    onStep: (step: Step) => {
      steps.push(step);
      if (steps.length > MAX_STEPS) steps.shift();
      emit(job.board_id, { type: "step", id, steps });
    },
  };
  const hand = hands[providerOf(job.model) ?? "claude"];
  const last = before && hand.last(dir);
  if (last) {
    try {
      return await hand.run({ ...common, input: {
        request, ...(before.question && { answering: before.question.text }), ...(!before.question && !before.summary && { interrupted: true }), ...now,
      } }, last);
    } catch (error) {
      if (!(error instanceof ProviderError) || error.code !== "session_missing") throw error;
    }
  }
  const earlier = turns.slice(0, -1).map(({ request, summary, question }) => ({ request, summary, ...(question && { asked: question.text }) }));
  return hand.run({ ...common, input: {
    task, note, request, project: board.topic, background: board.background, ...(earlier.length && { earlier }), ...now,
  } });
}

async function perform(id: string): Promise<void> {
  const job = getJob(id)!;
  const running = live.get(id)!;
  const { abort } = running;
  const last = job.turns.at(-1)!;
  const takeProblems = collector(job, () => changed(job.board_id));
  let error: string | null = null;
  try {
    await forgetTryout(id); // 成果要变了，开着的预览跟着停
    const needed = await prepare(job);
    if (!needed) {
      job.turns.pop();
    } else if (!abort.signal.aborted) {
      const said = await work(job, running, (text) => { if (getJob(id)) takeProblems(text); }).finally(async () => {
        if (existsSync(jobDir(id)) && !await isIntact(jobDir(id))) throw new ProviderError("copy_broken");
      });
      if (getJob(id)) {
        const { rest, question } = takeQuestion(takeProblems(said));
        if (question) last.question = question;
        else last.summary = rest;
      }
    }
    if (!abort.signal.aborted) {
      if (last.merge && !last.question && !await settled(jobDir(id), last.merge)) {
        last.summary = "";
        error = "merge_unfinished";
      }
      job.changes = await collectChanges(jobDir(id));
    }
  } catch (failure) {
    error = failure instanceof ProviderError ? failure.code : "unknown";
    if (error === "copy_broken") job.changes = []; // 成果跟着副本一起没了
    if (!(failure instanceof ProviderError)) console.error(failure);
  }
  live.delete(id);
  forgetNeeds(id);
  // 做的过程中，这个任务可能已经随头脑风暴一起删掉。
  if (!getJob(id)) return void await removeCopy(id);
  const done = { ...job, status: error || abort.signal.aborted || last.question ? "stopped" : "ready", error } satisfies Job;
  saveJob(done);
  if (running.words) return continueJob(done, running.words);
  changed(job.board_id);
  if (error || !abort.signal.aborted) tellShell({ type: "notify", board: job.board_id, ...noticeOf(done) });
}

/** 做完、停下来问、没做成时，发给用户的系统通知（desktop/main.js）。用户自己停下的不发。 */
export function noticeOf(job: Job): { title: string; body: string } {
  const question = questionOf(job);
  if (question) return { title: `有件事要问你：${job.title}`, body: question.text };
  if (job.status === "ready") return { title: `做完了：${job.title}`, body: "到“进展”里看看，满意再采用。" };
  return { title: `停下了：${job.title}`, body: "没有做完，到“进展”里看看原因。" };
}

function start(id: string, boardId: string): void {
  live.set(id, { abort: new AbortController(), steps: [] });
  changed(boardId);
  perform(id).catch(console.error);
}

function checkRoom(): void {
  if (live.size >= MAX_RUNNING) throw new ProviderError("job_running");
}

/** 派一个 AI 从项目现在的样子开始，做一件新的事。 */
function send(boardId: string, task: Pick<Job, "idea_id" | "title" | "note">, { id: model, effort }: Chosen, request: string): string {
  const { folder } = getBoard(boardId)!;
  if (!folder) throw new ProviderError("no_folder");
  checkFolder(folder); // 选好之后，文件夹可能被移走了
  checkRoom();
  return addJob({ ...task, board_id: boardId, model, effort, folder, turns: [{ request, summary: "" }] });
}

export function startJob(boardId: string, idea: Idea, worker: Chosen, request: string): void {
  if (isIdeaTaken(idea.id)) throw new ProviderError("job_pending");
  const id = send(boardId, { idea_id: idea.id, title: idea.text, note: idea.note }, worker, request);
  setIdeaStatus(idea.id, "doing");
  start(id, boardId);
}

/** 用户点了头，派 AI 去处理一个问题。 */
export function handleProblem(boardId: string, problem: Problem, worker: Chosen, request: string): void {
  if (problem.status !== "open") throw new ProviderError("problem_changed");
  const { id, kind, title, detail, source } = problem;
  const reporter = problem.job_id === null ? undefined : getJob(problem.job_id);
  // “做不下去”和“要你决定”说的是那件事本身：成果还没采用，就在它的副本里接着做。
  if (kind !== "found" && reporter && reporter.status !== "applied") {
    if (reporter.status === "running" || acting.has(reporter.id)) throw new ProviderError("problem_busy");
    const about = `处理你报告的这个问题：${title}${detail ? `。${detail}` : ""}`;
    continueJob(reporter, request ? `${about}\n用户的回答：${request}` : about, () => setProblem(id, "doing", reporter.id));
    return;
  }
  const note = `${detail}${detail ? "\n" : ""}（这是另一个 AI 做“${source}”时报告的问题。）`;
  const jobId = send(boardId, { idea_id: null, title, note }, worker, request);
  setProblem(id, "doing", jobId);
  start(jobId, boardId);
}

/** 问题不用管了，或者又想管了。 */
export function markProblem(problem: Problem, status: "open" | "dropped"): void {
  if (problem.status !== (status === "open" ? "dropped" : "open")) throw new ProviderError("problem_changed");
  setProblem(problem.id, status, null);
}

/** 接着做：在原来的副本里，按新的要求继续。merge 是只处理和项目撞车的地方。 */
function continueJob(job: Job, request: string, before = () => {}, merge = false): void {
  checkRoom();
  if (isInstalling(job.id)) throw new ProviderError("deps_busy");
  const last = job.turns.at(-1)!;
  // 上次没做完就停下的，保留那次的要求；撞车还没处理完的，接着处理。
  const clashes = merge ? [] : last.summary ? undefined : last.merge;
  const turns = [...job.turns, { request, summary: "", ...(clashes && { merge: clashes }) }];
  saveJob({ ...job, status: "running", turns, error: null, overlap: [] });
  setProgress(job, "doing");
  before();
  start(job.id, job.board_id);
}

/** 一件事有了进展，它对应的点子和正在处理的问题跟着变。 */
function setProgress({ id, idea_id }: Job, status: "todo" | "doing" | "done"): void {
  if (idea_id) setIdeaStatus(idea_id, status);
  setHandledProblems(id, status === "todo" ? "open" : status);
}

/** 正在处理的操作，防止连点。 */
const acting = new Set<string>();

/** 排队等着改项目的时候，这件事可能已经被收起或删掉了。 */
function checkSame({ id, status }: Job): void {
  if (getJob(id)?.status !== status) throw new ProviderError("job_changed");
}

async function apply(job: Job): Promise<void> {
  checkFolder(job.folder);
  try {
    await changeProject(job.folder, "apply", job.title, async () => {
      checkSame(job);
      const overlap = await applyChanges(job.folder, jobDir(job.id), job.changes);
      saveJob({ ...job, status: "applied", overlap });
      setProgress(job, "done");
    });
    await forgetTryout(job.id);
  } catch (failure) {
    // 合不上：项目一个字都没动，把撞车的文件记下来，让用户决定怎么办。
    if (failure instanceof ConflictError && getJob(job.id)) saveJob({ ...job, overlap: failure.files });
    throw failure;
  }
}

async function undo(job: Job): Promise<void> {
  checkFolder(job.folder);
  await changeProject(job.folder, "undo", job.title, async () => {
    checkSame(job);
    await undoChanges(job.folder, jobDir(job.id));
    saveJob({ ...job, status: "ready", overlap: [] });
    setProgress(job, "doing");
    await clearDone(jobDir(job.id));
  });
}

/** 装依赖时补了锁文件：算进这次的改动，采用时一起放进项目。没做完就停下的不用管，接着做完时会一起算。 */
async function addLock(id: string, path: string): Promise<Job | undefined> {
  const job = getJob(id);
  if (job?.status !== "ready") return job;
  job.changes = await addChange(jobDir(id), job.changes, path);
  if (getJob(id)) saveJob(job);
  return job;
}

/** 用户对任务的每一种操作。状态对不上时报错，例如连点了两次“采用”。agreed 是用户同意了先装依赖再预览。worker 是换一个 AI 接着做。 */
export async function actOnJob(job: Job, action: string, request: string, { agreed = false, worker }: { agreed?: boolean; worker?: Chosen } = {}): Promise<void> {
  const allowed: Record<string, Job["status"][]> = {
    continue: ["ready", "stopped"], stop: ["running"], say: ["running"], apply: ["ready"], merge: ["ready"], undo: ["applied"], discard: ["ready", "stopped"],
    dismiss: ["applied"], reveal: ["ready", "stopped", "applied"], install: ["ready", "stopped"], preview: ["ready"], close: ["ready", "stopped"],
  };
  if (!allowed[action]?.includes(job.status) || (acting.has(job.id) && action !== "stop" && action !== "say")) throw new ProviderError("job_changed");
  // 副本被手动删掉后，没有东西可以采用，也没有东西可以恢复。
  const missing = !existsSync(join(jobDir(job.id), "result")) || (action === "undo" && !canUndo(jobDir(job.id)));
  if (["apply", "merge", "undo", "reveal", "install", "preview"].includes(action) && missing) throw new ProviderError("job_missing");
  if (action === "stop") return live.get(job.id)?.abort.abort();
  if (action === "say") {
    const running = live.get(job.id);
    if (!running || !request) throw new ProviderError("job_changed");
    running.words = [running.words, request].filter(Boolean).join("\n");
    return running.abort.abort();
  }
  if (action === "continue" || action === "merge") {
    const next = worker ? { ...job, model: worker.id, effort: worker.effort } : job;
    return continueJob(next, request, () => {
      // 换了一家，原来那段对话就接不上了，把之前的要求和总结重新交代一遍。
      if (providerOf(next.model) === providerOf(job.model)) return;
      for (const { forget } of Object.values(hands)) forget(jobDir(job.id));
    }, action === "merge");
  }
  if (action === "install" || action === "preview") {
    return beginTryout(job, { install: action === "install" || agreed, preview: action === "preview" }, {
      changed: () => changed(job.board_id), locked: (path) => addLock(job.id, path),
    });
  }
  acting.add(job.id);
  try {
    if (action === "close") await endTryout(job.id);
    else if (action === "apply") {
      // 装到一半的先停下。它可能刚补好锁文件、改了任务，所以重新取一次。
      if (isInstalling(job.id)) await endTryout(job.id);
      await apply(getJob(job.id)!);
    }
    else if (action === "undo") await undo(job);
    else if (action === "reveal") await reveal(copyOf(job.id));
    else {
      if (action === "discard") {
        setProgress(job, "todo");
        dropProblemsOf(job.id);
      }
      deleteJob(job.id);
      await removeCopy(job.id);
    }
  } finally {
    acting.delete(job.id);
    changed(job.board_id);
  }
}

export async function jobDiff(job: Job, path: string): Promise<string> {
  const change = job.changes.find((item) => item.path === path);
  if (!change) throw new ProviderError("job_missing");
  return diffOf(jobDir(job.id), change);
}

/** 退回到以前的版本。preview 只返回会改动哪些文件，不动手。 */
export async function goBack(boardId: string, versionId: string, preview: boolean): Promise<Change[]> {
  const version = getVersion(versionId);
  if (!version || version.folder !== getBoard(boardId)?.folder) throw new ProviderError("version_missing");
  checkFolder(version.folder);
  if (preview) return previewRestore(version);
  // 正在做的和还没采用的不受影响：它们在自己的副本里，采用时会和退回后的样子合。
  await restore(version);
  // 已经采用的，“撤销”对不上了，要换回来就再从历史版本里选。先全部收起，再删副本。
  const ids = listAppliedJobs(version.folder);
  ids.forEach(deleteJob);
  await Promise.all(ids.map(removeCopy));
  changed(boardId);
  return [];
}

/** 删除一场头脑风暴之前调用：停掉它的任务，删掉副本。 */
export function removeJobs(boardId: string): void {
  for (const { id, folder } of listJobs(boardId)) {
    const running = live.get(id);
    // 正在做的，等它停下来后由 perform 清理。其余的排队删：可能正好有一件在采用，要等它改完。
    if (running) running.abort.abort();
    else inTurn(folder, () => removeCopy(id)).catch(console.error);
  }
}

export function stopJobs(): void {
  for (const { abort } of live.values()) abort.abort();
}

/** app 启动成功后调用。不能更早：重复打开 app 时，前一个可能还在干活。 */
export async function recoverJobs(): Promise<void> {
  markInterrupted();
  killLeftovers();
  // 上次删到一半就退出的话，会留下没人要的副本；预览时意外断掉，会留下预览用的那一份。
  const ids = new Set(listJobIds());
  for (const name of await readdir(jobsDir).catch(() => [])) {
    // “.old”是换副本时断掉留下的，它的对话已经跟着新的那份走了。
    if (!ids.has(name) && !name.endsWith(".old")) await removeSessions(jobDir(name));
    await rm(join(jobsDir, name, ...(ids.has(name) ? ["show"] : [])), { recursive: true, force: true });
  }
  if (!ids.size) await clearCache();
  void cleanCopies(); // 放在最后：没人要的副本删掉了，它的对话才能删
}
