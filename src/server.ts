import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { chatgptStatus, finishSignIn, signOut, startSignIn } from "./chatgpt-auth.ts";
import {
  boardChanged, boardState, isRunning, MAX_NOTE, MAX_TEXT, removeBoard, startRound, stopBoard, stopBoards,
} from "./boards.ts";
import { cluesState, deleteClue, extractNow, setExtractor, startAutoExtraction, stopExtraction } from "./clues.ts";
import {
  addBoardMessage, addIdea, addImage, addMessage, createBoard, createConversation, deleteConversation, deleteIdea, deleteOverview, folderInUse,
  getBoard, getConversation, getImage, getJob, getJobImage, type IdeaStatus, ideaStatuses, type IdeaWait, ideaWaits, listConversations, listIdeas, listImages, listMessages,
  listProblems, setBoardFolder, setBoardLook, startBackups, updateBoard, updateIdea,
} from "./db.ts";
import { undoEdit } from "./corrections.ts";
import { watch } from "./events.ts";
import { actOnJob, boardItems, claudeOwn, goBack, handleProblem, jobDiff, jobLog, markProblem, MAX_RUNNING, noGpt, onlineState, openFolder, recoverJobs, setClaudeOwn, setOnline, setWide, startJob, startTask, stopJobs, workers } from "./jobs.ts";
import { lockData } from "./lock.ts";
import { closeEyes } from "./look.ts";
import { choose, type Chosen, extractors, MAX_SEATS, models, systemPrompt } from "./models.ts";
import { closeProject, dropCopy } from "./opened.ts";
import { cleanLooks } from "./overview.ts";
import { dataDir, publicDir } from "./paths.ts";
import { chat } from "./providers/index.ts";
import { type ChatMessage, ProviderError } from "./providers/types.ts";
import { closePorts } from "./sandbox.ts";
import { inApp, onQuit, tellShell } from "./shell.ts";
import { endTryouts, previewOnline, setPreviewOnline } from "./tryout.ts";
import { availability, checkUsage, forgetUsage, stopUsage, usageState } from "./usage.ts";
import { finishChanges } from "./versions.ts";
import { checkFolder, ConflictError, pickFolder, reveal } from "./workspace.ts";

const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT ?? 4317);
const ORIGIN = `http://${HOST}:${PORT}`;
const MAX_BODY_BYTES = 20_000_000;
const MAX_IMAGES = 5;
/** 每次提问最多带上最近的这么多张图，再早的不重发，省额度。 */
const MAX_IMAGES_SENT = 10;
const MAX_TOPIC = 200;
const MAX_BACKGROUND = 30_000;
const MAX_SPEECH = 10_000;

/** 正在生成的回答。刷新页面不会打断它，页面可以重新接上。 */
interface Running {
  model: string;
  text: string;
  searching: boolean;
  abort: AbortController;
  listeners: Set<(event: object) => void>;
}
const running = new Map<string, Running>();

class HttpError extends Error {
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
  }
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "too_long");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new HttpError(400, "bad_request");
  }
}

function chatHistory(conversationId: string): ChatMessage[] {
  const images = Map.groupBy(listImages(conversationId).slice(-MAX_IMAGES_SENT), ({ message_id }) => message_id);
  return listMessages(conversationId).map(({ id, role, content }) => ({
    role,
    content: content || (images.has(id) ? "" : "（一张较早的图片，已省略）"),
    images: images.get(id)?.map((image) => getImage(image.id)!.toString("base64")),
  }));
}

function startAnswer(conversationId: string, model: Chosen): Running {
  const run: Running = { model: model.id, text: "", searching: false, abort: new AbortController(), listeners: new Set() };
  running.set(conversationId, run);
  const emit = (event: object) => run.listeners.forEach((listener) => listener(event));
  const messages = chatHistory(conversationId);

  void (async () => {
    let failure: { code: string; detail: string } | undefined;
    try {
      await chat(model, {
        system: systemPrompt(),
        messages,
        signal: run.abort.signal,
        onText: (text) => {
          run.text += text;
          run.searching = false;
          emit({ type: "text", text });
        },
        onSearch: () => {
          run.searching = true;
          emit({ type: "search" });
        },
      });
      if (!run.text && !run.abort.signal.aborted) failure = { code: "empty", detail: "" };
    } catch (error) {
      failure = error instanceof ProviderError
        ? { code: error.code, detail: error.message.slice(0, 300) }
        : { code: "unknown", detail: "" };
      if (!(error instanceof ProviderError)) console.error(error);
    }
    const complete = !failure && !run.abort.signal.aborted;
    // 回答期间，这段对话可能已经被用户删掉。
    if (run.text && getConversation(conversationId)) {
      addMessage(conversationId, "assistant", run.text, model.id, complete);
    }
    running.delete(conversationId);
    emit(failure ? { type: "error", ...failure } : { type: "done", complete });
  })();
  return run;
}

/** 把生成过程一行一个 JSON 地推给页面。页面断开不影响生成。 */
function streamTo(res: ServerResponse, conversationId: string, run: Running): void {
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
  const write = (event: object) => {
    res.write(JSON.stringify(event) + "\n");
    if ("type" in event && (event.type === "done" || event.type === "error")) {
      run.listeners.delete(write);
      res.end();
    }
  };
  res.write(JSON.stringify({ type: "start", conversationId, model: run.model }) + "\n");
  if (run.text) res.write(JSON.stringify({ type: "text", text: run.text }) + "\n");
  if (run.searching) res.write(JSON.stringify({ type: "search" }) + "\n");
  run.listeners.add(write);
  res.on("close", () => run.listeners.delete(write));
}

/** 页面会先把图片统一压缩成 JPEG，这里只收 JPEG。 */
function readImages(value: unknown): Buffer[] {
  if (!Array.isArray(value) || value.length > MAX_IMAGES) throw new HttpError(400, "bad_request");
  return value.map((item) => {
    const image = Buffer.from(typeof item === "string" ? item : "", "base64");
    if (image.length < 100 || image.readUIntBE(0, 3) !== 0xffd8ff) throw new HttpError(400, "bad_image");
    return image;
  });
}

async function handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { conversationId, model: modelId, effort, text, images: rawImages = [], retry } = await readJson(req);
  const model = choose(modelId, effort);
  if (!model) throw new HttpError(400, "bad_request");
  if (conversationId && !getConversation(conversationId)) throw new HttpError(404, "not_found");
  if (conversationId && running.has(conversationId)) throw new HttpError(409, "already_answering");

  let id = conversationId;
  if (retry) {
    // 重试：上一条用户消息还没有得到回答，不重复保存它。
    if (!id || listMessages(id).at(-1)?.role !== "user") throw new HttpError(400, "bad_request");
  } else {
    const images = readImages(rawImages);
    if (typeof text !== "string" || (!text.trim() && !images.length)) throw new HttpError(400, "bad_request");
    id ??= createConversation(text.trim() ? text : "图片").id;
    const messageId = addMessage(id, "user", text.trim() ? text : "");
    images.forEach((image) => addImage(messageId, image));
  }
  streamTo(res, id, startAnswer(id, model));
}

/** 取一段必填或选填的文字，太长时报错，不悄悄截断。 */
function readText(value: unknown, max: number, required = true): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (required && !text) throw new HttpError(400, "bad_request");
  if (text.length > max) throw new HttpError(413, "too_long");
  return text;
}

/** 把这场头脑风暴的变化一行一个 JSON 地推给页面，直到页面关掉或风暴被删除。 */
function streamBoard(res: ServerResponse, id: string): void {
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
  const write = (event: any) => {
    res.write(JSON.stringify(event) + "\n");
    if (event.type === "state" && !event.board) {
      unwatch();
      res.end();
    }
  };
  const unwatch = watch(id, write);
  res.on("close", unwatch);
  write(boardState(id));
}

let picking = false;

/** 让用户在系统窗口里选项目文件夹。页面只能请求弹窗，不能直接指定位置。 */
async function chooseFolder(id: string): Promise<void> {
  if (picking) throw new HttpError(409, "already_picking");
  picking = true;
  try {
    const folder = await pickFolder(`选择“${getBoard(id)!.topic}”的项目文件夹`);
    const old = getBoard(id)?.folder;
    if (folder && getBoard(id)) setBoardFolder(id, checkFolder(folder));
    // 换了文件夹，原来那个就看不到了，开着的话要停掉。
    if (old && !folderInUse(old)) {
      setWide(old, false); // 以后再选回来，要重新打开
      await dropCopy(old);
    }
  } finally {
    picking = false;
  }
}

async function handleJobs(res: ServerResponse, boardId: string, jobId: string | undefined, action: string | undefined, body: any): Promise<void> {
  const request = readText(body.text, MAX_SPEECH, false);
  if (!jobId) {
    if (body.idea === undefined) {
      const images = readImages(body.images ?? []);
      if (!request && !images.length) throw new HttpError(400, "bad_request");
      return sendJson(res, 200, { id: startTask(boardId, readWorker(body), request, images, body.install === true) });
    }
    const idea = listIdeas(boardId).find(({ id }) => id === body.idea);
    if (!idea) throw new HttpError(404, "idea_not_found");
    return sendJson(res, 200, { id: startJob(boardId, idea, readWorker(body), request, body.install === true) });
  }
  const job = getJob(jobId);
  if (job?.board_id !== boardId) throw new HttpError(404, "job_changed");
  if (action === "diff") return sendJson(res, 200, { diff: await jobDiff(job, String(body.path)) });
  if (action === "log") return sendJson(res, 200, { turns: jobLog(job) });
  await actOnJob(job, action ?? "", request, {
    agreed: typeof body.install === "boolean" ? body.install : undefined,
    worker: body.model === undefined ? undefined : readWorker(body),
    images: readImages(body.images ?? []),
    answer: body.answer,
  });
  sendJson(res, 200, {});
}

function readWorker({ model, effort }: any): Chosen {
  const worker = choose(model, effort);
  if (!worker || !workers().find(({ id }) => id === model)?.efforts.includes(worker.effort)) throw new HttpError(400, "bad_request");
  return worker;
}

/** 谁坐在桌边，按用户排的顺序发言。同一个型号只坐一位。 */
function readSeats(value: unknown): Chosen[] {
  const available = availability();
  const seats = new Map<string, Chosen>();
  for (const { id, effort } of Array.isArray(value) ? value : []) {
    const seat = choose(id, effort);
    if (seat && available[seat.provider]) seats.set(seat.id, seat);
  }
  if (!seats.size) throw new HttpError(400, "no_seats");
  if (seats.size > MAX_SEATS) throw new HttpError(400, "bad_request");
  return [...seats.values()];
}

/** 谁来总结。没写就是不总结。 */
function readSummarizer(value: any): Chosen | undefined {
  if (!value) return undefined;
  const summarizer = choose(value.id, value.effort);
  if (!summarizer || !availability()[summarizer.provider]) throw new HttpError(400, "bad_request");
  return summarizer;
}

function handleProblems(boardId: string, problemId: string | undefined, action: string | undefined, body: any): void {
  const problem = listProblems(boardId).find(({ id }) => id === problemId);
  if (!problem) throw new HttpError(404, "problem_changed");
  if (action === "send") handleProblem(boardId, problem, readWorker(body), readText(body.text, MAX_SPEECH, false), body.install === true);
  else if (action === "drop") markProblem(problem, "dropped");
  else if (action === "reopen") markProblem(problem, "open");
  else throw new HttpError(404, "not_found");
}

async function handleBoards(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const body = req.method === "POST" ? await readJson(req) : {};
  if (req.method === "POST" && !path) {
    return sendJson(res, 200, { id: createBoard(readText(body.topic, MAX_TOPIC), readText(body.background, MAX_BACKGROUND, false)) });
  }
  const [, id, action = "", ideaId, ideaAction] = path.match(/^\/([\w-]{36})(?:\/(\w+)(?:\/([\w-]{36})(?:\/(\w+))?)?)?$/) ?? [];
  if (!id || !getBoard(id)) throw new HttpError(404, "not_found");

  if (req.method === "GET") {
    if (action === "stream") return streamBoard(res, id);
    if (!action) return sendJson(res, 200, boardState(id));
    throw new HttpError(404, "not_found");
  }
  if (action === "round") {
    const speakers = readSeats(body.seats);
    const summarizer = readSummarizer(body.summary);
    const text = readText(body.text, MAX_SPEECH, false);
    if (isRunning(id)) throw new HttpError(409, "already_answering");
    if (text) addBoardMessage(id, text);
    startRound(id, speakers, summarizer);
    return sendJson(res, 200, {});
  }
  if (action === "summary") {
    const summarizer = readSummarizer(body);
    if (isRunning(id)) throw new HttpError(409, "already_answering");
    startRound(id, [], summarizer);
    return sendJson(res, 200, {});
  }
  if (action === "record") {
    if (isRunning(id)) throw new HttpError(409, "already_answering");
    startRound(id, []);
    return sendJson(res, 200, {});
  }
  if (action === "delete") {
    removeBoard(id);
    return sendJson(res, 200, {});
  }
  if (action === "stop") {
    stopBoard(id);
    return sendJson(res, 200, {});
  }

  if (action === "jobs") return handleJobs(res, id, ideaId, ideaAction, body);
  if (action === "versions" && ideaId && (ideaAction === "preview" || ideaAction === "restore")) {
    return sendJson(res, 200, { changes: await goBack(id, ideaId, ideaAction === "preview") });
  }

  if (action === "open") return sendJson(res, 200, { needs: await openFolder(id, body.install === true) });
  if (action === "close") {
    const { folder } = getBoard(id)!;
    if (folder) await closeProject(folder);
    return sendJson(res, 200, {});
  }

  // 下面这些改动，改完都把最新的内容还给页面。
  if (action === "edit") {
    updateBoard(id, readText(body.topic, MAX_TOPIC), readText(body.background, MAX_BACKGROUND, false));
  } else if (action === "folder") {
    await chooseFolder(id);
  } else if (action === "look") {
    setBoardLook(id, body.on === true);
  } else if (action === "wide") {
    const { folder } = getBoard(id)!;
    if (!folder) throw new ProviderError("no_folder");
    setWide(folder, body.on === true);
  } else if (action === "relook") {
    // 忘掉现在的概况，下一轮开始前就会重新看。
    const { folder } = getBoard(id)!;
    if (folder) deleteOverview(folder);
  } else if (action === "problems") {
    handleProblems(id, ideaId, ideaAction, body);
  } else if (action === "edits" && ideaId && ideaAction === "undo") {
    undoEdit(id, ideaId);
  } else if (action === "ideas") {
    const ideas = listIdeas(id);
    if (ideaId && !ideas.some((idea) => idea.id === ideaId)) throw new HttpError(404, "idea_not_found");
    if (ideaId && ideaAction === "delete") {
      deleteIdea(id, ideaId);
    } else if (ideaId && !ideaAction) {
      const old = ideas.find((idea) => idea.id === ideaId)!;
      const status: IdeaStatus = body.status ?? old.status;
      const wait: IdeaWait = status === "later" ? body.wait ?? old.wait : ""; // 不再是“以后做”，原因也就不算了
      if (!ideaStatuses.includes(status) || !ideaWaits.includes(wait)) throw new HttpError(400, "bad_request");
      updateIdea(id, {
        id: ideaId,
        text: readText(body.text ?? old.text, MAX_TEXT),
        note: readText(body.note ?? old.note, MAX_NOTE, false),
        status,
        wait,
      });
    } else if (!ideaId) {
      const parent = body.parent ?? null;
      if (parent !== null && !ideas.some((idea) => idea.id === parent)) throw new HttpError(404, "idea_not_found");
      addIdea(id, {
        parent_id: parent, text: readText(body.text, MAX_TEXT), note: readText(body.note, MAX_NOTE, false), seen: 1, message_id: null,
      });
    } else {
      throw new HttpError(404, "not_found");
    }
  } else {
    throw new HttpError(404, "not_found");
  }
  boardChanged(id);
  sendJson(res, 200, boardState(id));
}

async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const route = `${req.method} ${url.pathname}`;
  const [, conversationId, action] = url.pathname.match(/^\/api\/conversations\/([\w-]+)(?:\/(\w+))?$/) ?? [];

  if (route === "GET /api/state") {
    const available = availability();
    return sendJson(res, 200, {
      app: "jianshi",
      models: models.map((model) => ({ ...model, available: available[model.provider] })),
      maxSeats: MAX_SEATS,
      /** 每家的小模型，没选过谁来总结时用。 */
      light: extractors.map(({ id }) => id),
      workers: workers(),
      noGpt: noGpt(),
      maxRunning: MAX_RUNNING,
      claudeOwn: claudeOwn(),
      online: onlineState(),
      previewOnline: previewOnline(),
      usage: usageState(),
      chatgpt: chatgptStatus(),
      conversations: listConversations(),
      boards: boardItems(),
      dataDir,
    });
  }
  if (/^\/api\/boards(\/|$)/.test(url.pathname)) return handleBoards(req, res, url.pathname.slice("/api/boards".length));
  if (route === "POST /api/chat") return handleChat(req, res);
  if (route === "POST /api/chatgpt/signin") {
    return sendJson(res, 200, { url: startSignIn(`${ORIGIN}/auth/callback`) });
  }
  if (route === "POST /api/chatgpt/signout") {
    await signOut();
    forgetUsage("chatgpt");
    return sendJson(res, 200, {});
  }
  // 等到有一家查到了就回答，checking 是还有没查完的，页面再来要一次。
  if (route === "POST /api/usage") {
    await checkUsage((await readJson(req)).now === true);
    return sendJson(res, 200, usageState());
  }
  if (route === "POST /api/data/open") {
    await reveal(dataDir);
    return sendJson(res, 200, {});
  }
  if (route === "POST /api/claude/hands") {
    setClaudeOwn((await readJson(req)).own === true);
    return sendJson(res, 200, {});
  }
  if (route === "POST /api/online") {
    const { provider, on } = await readJson(req);
    if (provider !== "chatgpt" && provider !== "gemini") throw new HttpError(400, "bad_request");
    setOnline(provider, on === true);
    return sendJson(res, 200, {});
  }
  if (route === "POST /api/preview/online") {
    setPreviewOnline((await readJson(req)).on === true);
    return sendJson(res, 200, {});
  }
  if (route === "GET /api/clues") return sendJson(res, 200, cluesState());
  if (route === "POST /api/clues/extract") {
    await extractNow();
    return sendJson(res, 200, cluesState());
  }
  if (route === "POST /api/clues/settings") {
    if (!setExtractor((await readJson(req)).extractor ?? null)) throw new HttpError(400, "bad_request");
    return sendJson(res, 200, cluesState());
  }
  const [, clueId] = route.match(/^POST \/api\/clues\/([\w-]{36})\/delete$/) ?? [];
  if (clueId) {
    deleteClue(clueId);
    return sendJson(res, 200, cluesState());
  }
  const [, imageId] = route.match(/^GET \/api\/images\/([\w-]{36})$/) ?? [];
  const image = imageId && (getImage(imageId) ?? getJobImage(imageId));
  if (image) {
    res.writeHead(200, {
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    });
    return void res.end(image);
  }
  if (conversationId && getConversation(conversationId)) {
    const run = running.get(conversationId);
    if (req.method === "GET" && !action) {
      const images = Map.groupBy(listImages(conversationId), ({ message_id }) => message_id);
      const messages = listMessages(conversationId).map((message) => ({
        ...message, images: (images.get(message.id) ?? []).map(({ id }) => `/api/images/${id}`),
      }));
      return sendJson(res, 200, { messages, answering: run?.model ?? null });
    }
    if (req.method === "GET" && action === "stream") {
      if (!run) throw new HttpError(404, "not_found");
      return streamTo(res, conversationId, run);
    }
    if (req.method === "POST" && action === "delete") {
      run?.abort.abort();
      deleteConversation(conversationId);
      return sendJson(res, 200, {});
    }
    if (req.method === "POST" && action === "stop") {
      run?.abort.abort();
      return sendJson(res, 200, {});
    }
  }
  throw new HttpError(404, "not_found");
}

const contentTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

async function serveFile(res: ServerResponse, pathname: string): Promise<void> {
  const name = pathname === "/" ? "index.html" : pathname.slice(1);
  if (!/^[\w.-]+\.(html|js|css)$/.test(name)) throw new HttpError(404, "not_found");
  const body = await readFile(join(publicDir, name)).catch(() => { throw new HttpError(404, "not_found"); });
  res.writeHead(200, {
    "Content-Type": contentTypes[extname(name)],
    "Cache-Control": "no-cache",
    // frame-src 只放行这台电脑上的网址，看成品要用。
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-src http://127.0.0.1:* http://localhost:*; frame-ancestors 'none'; base-uri 'none'",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  try {
    // 只接受从本机这个网址来的请求，防止其他网站偷偷读取聊天记录。
    if (req.headers.host !== `${HOST}:${PORT}`) throw new HttpError(403, "forbidden");
    if (req.method === "POST" && req.headers.origin !== ORIGIN) throw new HttpError(403, "forbidden");

    const url = new URL(req.url ?? "/", ORIGIN);
    if (url.pathname === "/auth/callback") {
      const outcome = await finishSignIn(url.searchParams).then(
        (ok) => {
          if (ok) forgetUsage("chatgpt"); // 可能换了账号
          return ok ? "ok" : "cancelled";
        },
        (error) => {
          console.error("ChatGPT 登录失败：", error instanceof Error ? error.message : error);
          return "failed";
        },
      );
      // app 里登录是在平时用的浏览器里做的：结果交给 app 的窗口，浏览器里只留一句话。
      tellShell({ type: "signin", outcome });
      res.writeHead(302, { Location: inApp ? "/signed-in.html" : `/?signin=${outcome}`, "Referrer-Policy": "no-referrer" }).end();
    } else if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
    } else {
      await serveFile(res, url.pathname);
    }
  } catch (error) {
    if (error instanceof ProviderError) error = new HttpError(409, error.code);
    const known = error instanceof HttpError || error instanceof ConflictError;
    if (!known) console.error(error);
    if (res.headersSent) return void res.end();
    sendJson(res, error instanceof HttpError ? error.status : known ? 409 : 500, {
      error: known ? (error as Error).message : "unknown",
      ...(error instanceof ConflictError && { files: error.files }),
    });
  }
});

function openBrowser(): void {
  if (inApp || process.env.JIANSHI_NO_OPEN) return;
  if (process.platform === "darwin") execFile("open", [ORIGIN]);
  else if (process.platform === "win32") execFile("explorer", [ORIGIN]);
}

server.on("error", async (error: NodeJS.ErrnoException) => {
  if (error.code !== "EADDRINUSE") throw error;
  const state: any = await fetch(`${ORIGIN}/api/state`).then((r) => r.json()).catch(() => undefined);
  if (inApp) {
    tellShell({ type: "port-busy", byJianshi: state?.app === "jianshi" });
  } else if (state?.app === "jianshi") {
    console.log(`app 已经在运行了，直接打开 ${ORIGIN}`);
    openBrowser();
  } else {
    console.error(`端口 ${PORT} 被别的程序占用了，app 没有启动。`);
    process.exitCode = 1;
  }
});

server.listen(PORT, HOST, () => {
  if (!lockData()) {
    console.error("渐识渐行已经在别的地方开着了，这一份没有启动。");
    tellShell({ type: "in-use" });
    // 有外壳时，由外壳说明原因再关掉；没有时直接退出。
    if (!inApp) process.exit(1);
    return;
  }
  console.log(`app 已启动：${ORIGIN}`);
  if (!inApp) console.log("用的时候不要关这个窗口。想退出，直接关掉窗口就行。");
  tellShell({ type: "ready" });
  openBrowser();
  startBackups();
  startAutoExtraction();
  recoverJobs().catch(console.error);
  void cleanLooks();
});

// 退出时先等正在改的项目改完、停掉预览和安装、关掉 AI 在看的网页，把写到一半的回答存下来，再停掉还在运行的 Claude Code。
let quitting = false;
async function quit(): Promise<void> {
  if (quitting) return;
  quitting = true;
  await Promise.all([finishChanges(), endTryouts(), closeEyes()]);
  for (const [conversationId, run] of running) {
    if (run.text) addMessage(conversationId, "assistant", run.text, run.model, false);
    run.abort.abort();
  }
  stopBoards();
  stopJobs();
  closePorts();
  stopExtraction();
  stopUsage();
  process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, quit);
onQuit(quit);
