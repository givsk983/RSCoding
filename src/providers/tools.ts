// 渐识渐行自己做的工具，开给动手的 AI 用。三家都认 MCP 这种接法，走这台电脑里的网址。
// Gemini 的看文件、改文件、跑命令在 gemini-work.ts；三家共用的“看网页”在 look.ts。
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** 在 AI 那边看到的名字是 mcp__jianshi__open_page 这样的，前面这一段用它。 */
export const SERVER = "jianshi";

export interface Tool {
  name: string;
  description: string;
  inputSchema: object;
}

/** 工具给回去的话。picture 是 JPEG 的 base64。 */
export interface Said {
  text: string;
  picture?: string;
}

export interface Toolbox {
  tools: Tool[];
  use: (name: string, args: Record<string, unknown>) => Promise<string | Said>;
}

/** 用错了工具，把原因告诉它，让它换个做法。 */
export class ToolError extends Error {}

export const text = (description: string) => ({ type: "string", description });
export const number = (description: string) => ({ type: "integer", description });
export const tool = (name: string, description: string, properties: object, required: string[] = []): Tool =>
  ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } });

/**
 * 回答 AI 发来的请求。一次只做一件：同时改一个文件会互相盖掉，网页也只有一个。
 * 1.6.4 的 agy 自己会排队，但官方没有保证。
 */
export function answerTools({ tools, use }: Toolbox) {
  let listed = false;
  let queue: Promise<unknown> = Promise.resolve();
  const reply = async (method: string, params: any): Promise<object | undefined> => {
    if (method === "initialize") return { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: SERVER, version: "1" } };
    if (method === "ping") return {};
    if (method === "tools/list") {
      listed = true;
      return { tools };
    }
    if (method !== "tools/call") return undefined;
    const done = queue.then(() => use(String(params?.name), params?.arguments ?? {}));
    queue = done.catch(() => {});
    return done.then(
      (said) => {
        const { text, picture } = typeof said === "string" ? { text: said } as Said : said;
        return { content: [{ type: "text", text }, ...(picture ? [{ type: "image", data: picture, mimeType: "image/jpeg" }] : [])] };
      },
      (error) => {
        if (!(error instanceof ToolError)) console.error(error);
        return { content: [{ type: "text", text: error instanceof ToolError ? error.message : "出错了，没做成。" }], isError: true };
      },
    );
  };
  return {
    /** 有没有来取过工具。没取过，就是没接上。 */
    connected: () => listed,
    answer: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== "POST") return void res.writeHead(405).end();
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (id === undefined) return void res.writeHead(202).end(); // 只是通知一声
      const result = await reply(method, params);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, ...(result ? { result } : { error: { code: -32601, message: "Method not found" } }) }));
    },
  };
}

/** 开一个只给工具用的网址。里面带一段随机的字，这台电脑上别的程序猜不到，用不了。 */
export async function openTools(box: Toolbox, { port = 0, path = `/${randomUUID()}` } = {}) {
  const { answer, connected } = answerTools(box);
  const server = createServer((req, res) => {
    if (req.url !== path) return void res.writeHead(404).end();
    answer(req, res).catch(() => res.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const own = (server.address() as AddressInfo).port;
  return { port: own, path, url: `http://127.0.0.1:${own}${path}`, connected, close: () => { server.close(); server.closeAllConnections(); } };
}
