// Gemini：启动 Google 官方的 Antigravity 命令行程序（agy），用它自己的登录和套餐额度。
// 只能原样启动官方程序，不能取出它的登录凭证自己去调用，否则违反 Google 的条款。
// 格式见 https://antigravity.google/docs/cli/headless/
import { cleanCopies, noteCopy } from "./agy-copies.ts";
import { escapeMentions, findTool, runCli } from "./cli.ts";
import { type ChatRequest, ProviderError, type TextRequest } from "./types.ts";

// 只对这一次运行有效，不会改动用户自己的 Antigravity 设置。
const settings = JSON.stringify({
  // 默认的自动模式会不经询问读取其他文件夹，这里关掉，并禁止碰文件、跑命令和打开网址，它派的子代理也一样。
  // 搜索网页禁不掉（官方的名单里没有这一项），所以不许搜索时，见下面 onEvent 里的处理。
  agentMode: "",
  toolPermission: "strict",
  allowNonWorkspaceAccess: false,
  permissions: {
    deny: ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "download_url(*)", "mcp(*)"],
  },
  // 套餐额度用完就停，不花付费积分，也不改用 API 密钥。
  useG1Credits: false,
  modelProvider: "",
});

function errorCode(text: string): string {
  if (/invalid model selection|not recognized as a known model/i.test(text)) return "model_unavailable";
  if (/authentication required|(not|isn't) (signed|logged) in|agy login/i.test(text)) return "gemini_login";
  if (/quota|resource_exhausted|rate.?limit|\b429\b/i.test(text)) return "gemini_limit";
  if (/overloaded|unavailable|\b503\b/i.test(text)) return "provider_busy";
  return "gemini_failed";
}

/** 一对一聊天。agy 没有单独的系统提示词参数，也只收文字，不收图片。 */
export async function chatWithGemini({ system, messages, ...request }: ChatRequest): Promise<void> {
  if (messages.at(-1)?.images?.length) throw new ProviderError("gemini_image");
  const json = JSON.stringify(messages.map(({ role, content, images = [] }) => ({ role, content, ...(images.length && { images: images.length }) })));
  await runGemini({
    ...request,
    prompt: [
      system,
      "",
      "下面是到目前为止的对话记录（JSON 格式，assistant 是之前的回答）。",
      "请直接回复最后一条 user 消息，只输出回复正文，不要提到 JSON 或对话记录的格式。",
      "images 是那条消息附带的图片张数。你看不到这些图片，需要时直接说看不到。",
      "除了搜索网页，不要使用任何工具。",
      "",
      escapeMentions(json),
    ].join("\n"),
  });
}

/** 用户点停止时，最多等这么久，让它报出对话的编号。 */
const ID_WAIT_MS = 2000;

/** 没传 onSearch 时，一发现它动用工具就停下。 */
export async function runGemini({ model, effort, prompt, signal, onText, onSearch }: TextRequest): Promise<void> {
  const file = findTool("agy");
  if (!file) throw new ProviderError("gemini_missing");
  if (signal.aborted) return;

  // 它一启动就会另存一份对话，过一会儿才报出编号。不等编号就停，那一份就没人知道，删不掉了。
  const stop = new AbortController();
  const stopNow = () => stop.abort();
  let waiting: NodeJS.Timeout | undefined;
  const onAbort = () => {
    if (copy !== undefined) return stopNow();
    waiting = setTimeout(stopNow, ID_WAIT_MS);
    process.once("exit", stopNow); // 正好在这时退出 app，也不能让它自己在后面跑
  };
  signal.addEventListener("abort", onAbort, { once: true });

  const misuse = new AbortController();
  let copy: unknown;
  let step: number | undefined;
  let result: { status?: string; response?: string; error?: string } | undefined;
  const stderr = await runCli({
    file,
    args: [
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--model", `${model}-${effort}`,
      "--settings", settings,
      "--disable-slash-commands",
    ],
    signal: AbortSignal.any([stop.signal, misuse.signal]),
    input: { event: "user", message: { content: prompt } },
    failCode: "gemini_failed",
    onEvent: ({ event, conversation_id: id, step_update: update, result: end }) => {
      if (misuse.signal.aborted) return;
      if (event === "init") {
        copy = id;
        noteCopy(id);
        if (signal.aborted) stopNow();
      } else if (update?.tool_name || update?.step_type === "tool" || update?.step_type === "subagent") {
        if (!onSearch) misuse.abort();
        else if (update.tool_name === "search_web" && update.state === "ACTIVE") onSearch();
      } else if (event === "step_update" && update?.step_type === "agent_response" && update.text_delta) {
        if (step !== undefined && step !== update.step_index) onText("\n\n");
        step = update.step_index;
        onText(update.text_delta);
      } else if (event === "result") {
        result = end;
      }
    },
  }).finally(() => {
    clearTimeout(waiting);
    signal.removeEventListener("abort", onAbort);
    process.removeListener("exit", stopNow);
    void cleanCopies(copy);
  });

  if (signal.aborted) return;
  if (misuse.signal.aborted) throw new ProviderError("gemini_tool");
  if (result?.status !== "SUCCESS") {
    const text = result?.error || stderr;
    throw new ProviderError(errorCode(text), text);
  }
  if (step === undefined && result.response) onText(result.response);
}
