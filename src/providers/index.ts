import type { Chosen } from "../models.ts";
import { counted } from "../usage.ts";
import { chatWithChatGPT } from "./chatgpt.ts";
import { chatWithClaude, runClaude } from "./claude.ts";
import { escapeMentions } from "./cli.ts";
import { chatWithGemini, runGemini } from "./gemini.ts";
import type { ChatRequest } from "./types.ts";

const chatWith = { claude: chatWithClaude, chatgpt: chatWithChatGPT, gemini: chatWithGemini };

/** 聊天：一边生成一边通过 onText 交出文字。 */
export function chat({ id, provider, effort }: Chosen, request: Omit<ChatRequest, "model" | "effort">): Promise<void> {
  return counted(provider, request.signal, chatWith[provider]({ ...request, model: id, effort }));
}

/** 交一份数据，等模型把完整结果返回来。传了 onText 就能边生成边看。 */
export async function ask(
  model: Chosen, system: string, input: unknown, signal: AbortSignal, onText?: (text: string) => void,
): Promise<string> {
  const json = JSON.stringify(input);
  let output = "";
  const request = {
    model: model.id,
    effort: model.effort,
    signal,
    onText: (text: string) => {
      output += text;
      onText?.(text);
    },
  };
  const run = {
    claude: () => runClaude({ ...request, system, prompt: [{ type: "text", text: escapeMentions(json) }] }),
    // agy 没有单独的系统提示词参数，要求和数据写在一起。
    gemini: () => runGemini({ ...request, prompt: `${system}\n\n不要使用任何工具，直接输出结果。\n\n输入：\n${escapeMentions(json)}` }),
    chatgpt: () => chatWithChatGPT({ ...request, system, messages: [{ role: "user", content: json }] }),
  }[model.provider];
  await counted(model.provider, signal, run());
  return output;
}
