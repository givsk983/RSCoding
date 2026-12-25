import type { Effort } from "../models.ts";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** 用户发的图片，JPEG 的 base64。 */
  images?: string[];
}

export interface ChatRequest {
  model: string;
  /** 思考强度：越高想得越久，用的额度也越多。 */
  effort: Effort;
  system: string;
  messages: ChatMessage[];
  signal: AbortSignal;
  onText: (text: string) => void;
  /** 传了这个函数，就允许模型联网搜索；每次开始搜索时调用。 */
  onSearch?: () => void;
}

/** 只有一段文字输入的请求。 */
export interface TextRequest {
  model: string;
  effort: Effort;
  prompt: string;
  signal: AbortSignal;
  onText: (text: string) => void;
  /** 传了这个函数，就允许模型联网搜索；每次开始搜索时调用。 */
  onSearch?: () => void;
}

/** code 对应 public/strings.zh.js 里 errors 的文案。 */
export class ProviderError extends Error {
  code: string;
  constructor(code: string, detail = "") {
    super(detail);
    this.code = code;
  }
}
