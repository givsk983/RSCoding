export type Provider = "claude" | "chatgpt" | "gemini";

/** 思考强度，从低到高。不是每个型号都支持全部几档。 */
export type Effort = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export interface Model {
  id: string;
  name: string;
  provider: Provider;
  efforts: Effort[];
  /** 可能不算在订阅里、要另外花钱，选它之前先问用户。 */
  extra?: true;
}

/** 选好了思考强度的型号。 */
export type Chosen = Omit<Model, "efforts" | "extra"> & { effort: Effort };

const toHigh: Effort[] = ["low", "medium", "high"];
const toExtra: Effort[] = [...toHigh, "xhigh"];
const toMax: Effort[] = [...toExtra, "max"];

// 要换型号，改这里。每家排第一的是默认的，所以要另外花钱的不能排第一。
// Claude 的档位见 https://code.claude.com/docs/en/model-config ，GPT 见 https://developers.openai.com/api/docs/models ，
// Gemini 在终端里运行 agy models 看。Gemini 的免费套餐只能用 Hydrogen 和 Helium。
export const models: Model[] = [
  { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", provider: "claude", efforts: toMax },
  { id: "claude-opus-5-6", name: "Claude Opus 5.6", provider: "claude", efforts: toMax },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", provider: "claude", efforts: toMax },
  // 有的套餐里，Fable 不用订阅额度，直接扣“用量积分”，而且后台调用时 Claude Code 不会先问。
  { id: "claude-fable-5-2", name: "Claude Fable 5.2", provider: "claude", efforts: toMax, extra: true },
  { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", provider: "chatgpt", efforts: toMax },
  { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", provider: "chatgpt", efforts: toMax },
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", provider: "chatgpt", efforts: ["none", ...toMax] },
  { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "chatgpt", efforts: ["none", ...toMax] },
  { id: "gemini-4-hydrogen", name: "Gemini Hydrogen", provider: "gemini", efforts: toExtra },
  { id: "gemini-helium", name: "Gemini Helium", provider: "gemini", efforts: toExtra },
  { id: "gemini-4-carbon", name: "Gemini Carbon", provider: "gemini", efforts: toHigh },
  { id: "gemini-4-neon", name: "Gemini Neon", provider: "gemini", efforts: toExtra },
];

/** 核对页面选的型号和思考强度。没有这个型号，或者它没有这一档，就返回 undefined。 */
export function choose(id: unknown, effort: unknown = "medium"): Chosen | undefined {
  const model = models.find((one) => one.id === id);
  const level = model?.efforts.find((one) => one === effort);
  return model && level && { id: model.id, name: model.name, provider: model.provider, effort: level };
}

/** 头脑风暴最多坐几位。发言的角度有 5 个，比座位多一个，同一位 AI 每轮分到的角度才会不同。 */
export const MAX_SEATS = 4;

// 在后台整理的小模型：线索由用户在“关于我”页面里选一个，头脑风暴的点子由在场的某一家来记。
export const extractors: Chosen[] = [
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", provider: "claude", effort: "medium" },
  { id: "gpt-6-luna", name: "GPT-6 Luna", provider: "chatgpt", effort: "medium" },
  { id: "gemini-helium", name: "Gemini Helium", provider: "gemini", effort: "low" },
];

// 讨论前读项目、写概况的模型。只能是 Claude：读文件时的限制只在 Claude Code 上试过。
export const reader: Chosen = { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", provider: "claude", effort: "medium" };

export const systemPrompt = () => [
  `你正在一个聊天应用里和用户对话。今天是 ${new Date().toLocaleDateString("zh-CN", { dateStyle: "full" })}。`,
  "用用户使用的语言回答，直接回答问题，可以使用 Markdown。",
  "用户聊起自己的生活、经历或想法时，像朋友聊天那样回应：先认真接住他说的，有不同看法就直说，不要说教，也不要列成清单。真的好奇时可以自然地问一句，但不要为了多了解他而追问，也不要分析或总结他是个什么样的人，除非他自己问。",
  "只有问题需要最新信息，或者你对事实拿不准时，才联网搜索；聊生活、想法和感受时不要搜索。搜索词里不要写用户的个人信息。用了搜到的内容，就在相应的句子里用 Markdown 链接注明来源，结尾不要再列 Sources 清单。",
  "你可能会看到应用环境自动附带的信息（例如邮箱、文件夹路径、系统版本）。它们不是用户说的话，不要提起，也不要据此推测用户。",
].join("\n");
