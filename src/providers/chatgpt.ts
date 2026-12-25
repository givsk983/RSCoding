import { getAccessToken } from "../chatgpt-auth.ts";
import { type ChatMessage, type ChatRequest, ProviderError } from "./types.ts";

const RESPONSES_URL = "https://api.openai.com/v1/responses";
const IDLE_TIMEOUT_MS = 180_000;

function errorCode(status: number, code: string): string {
  if (code === "subscription_sharing_usage_limit_exceeded" || status === 429) return "chatgpt_limit";
  if (code === "subscription_sharing_user_not_eligible") return "chatgpt_not_eligible";
  if (code === "model_not_found") return "model_unavailable";
  if (status === 401) return "chatgpt_login";
  if (status >= 500) return "provider_busy";
  return "chatgpt_failed";
}

const toInput = ({ role, content, images = [] }: ChatMessage) => ({
  role,
  content: images.length === 0 ? content : [
    ...images.map((image) => ({ type: "input_image", image_url: `data:image/jpeg;base64,${image}` })),
    ...(content ? [{ type: "input_text", text: content }] : []),
  ],
});

export async function chatWithChatGPT({ model, effort, system, messages, signal, onText, onSearch }: ChatRequest): Promise<void> {
  const token = await getAccessToken();
  const idle = new AbortController();
  const startTimer = () => setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
  let timer = startTimer();

  try {
    const response = await fetch(RESPONSES_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        reasoning: { effort },
        instructions: system,
        input: messages.map(toInput),
        ...(onSearch && { tools: [{ type: "web_search" }] }),
        store: false,
        stream: true,
      }),
      signal: AbortSignal.any([signal, idle.signal]),
    });
    if (!response.ok || !response.body) {
      const body: any = await response.json().catch(() => ({}));
      const detail = body.error?.message ?? body.detail ?? `HTTP ${response.status}`;
      throw new ProviderError(errorCode(response.status, body.error?.code ?? ""), String(detail));
    }

    let buffer = "";
    let wrote = false;
    let gap = false;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      clearTimeout(timer);
      timer = startTimer();
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        const event = JSON.parse(data);
        if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") {
          // 搜索前后的两段话是分开给的，中间补个空行。
          if (gap) onText("\n\n");
          gap = false;
          wrote = true;
          onText(event.delta);
        } else if (event.type === "response.output_item.added") {
          gap = wrote;
        } else if (event.type === "response.web_search_call.in_progress") {
          onSearch?.();
        } else if (event.type === "response.completed") {
          return;
        } else if (event.type === "response.failed" || event.type === "error") {
          const error = event.response?.error ?? event.error ?? event;
          throw new ProviderError(errorCode(0, error.code ?? ""), error.message ?? "");
        } else if (event.type === "response.incomplete") {
          throw new ProviderError("incomplete", event.response?.incomplete_details?.reason ?? "");
        }
      }
    }
    throw new ProviderError("incomplete");
  } catch (error) {
    if (signal.aborted) return;
    if (idle.signal.aborted) throw new ProviderError("timeout");
    if (error instanceof ProviderError) throw error;
    throw new ProviderError("network", error instanceof Error ? error.message : "");
  } finally {
    clearTimeout(timer);
  }
}
