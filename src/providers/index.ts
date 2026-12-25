import { chatgptStatus } from "../chatgpt-auth.ts";
import type { Chosen, Provider } from "../models.ts";
import { chatWithChatGPT } from "./chatgpt.ts";
import { chatWithClaude, runClaude } from "./claude.ts";
import { escapeMentions, findTool } from "./cli.ts";
import { chatWithGemini, runGemini } from "./gemini.ts";
import type { ChatRequest } from "./types.ts";

/** 每一家现在能不能用。Claude 和 Gemini 只看装没装，登录过期要等调用时才知道。 */
export function availability(): Record<Provider, boolean> {
  const { signedIn, planEnabled } = chatgptStatus();
  return {
    claude: Boolean(findTool("claude")),
    chatgpt: signedIn && planEnabled,
    gemini: Boolean(findTool("agy")),
  };
}

const chatWith = { claude: chatWithClaude, chatgpt: chatWithChatGPT, gemini: chatWithGemini };

/** 聊天：一边生成一边通过 onText 交出文字。 */
export function chat({ id, provider, effort }: Chosen, request: Omit<ChatRequest, "model" | "effort">): Promise<void> {
  return chatWith[provider]({ ...request, model: id, effort });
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
  if (model.provider === "claude") {
    await runClaude({ ...request, system, prompt: [{ type: "text", text: escapeMentions(json) }] });
  } else if (model.provider === "gemini") {
    // agy 没有单独的系统提示词参数，要求和数据写在一起。
    await runGemini({ ...request, prompt: `${system}\n\n不要使用任何工具，直接输出结果。\n\n输入：\n${escapeMentions(json)}` });
  } else {
    await chatWithChatGPT({ ...request, system, messages: [{ role: "user", content: json }] });
  }
  return output;
}
