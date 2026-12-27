// 上网用的转接，动手的 AI（GPT 和 Gemini 默认能上网，见 wide.ts）、预览和打开项目（见 preview.ts）都用它：
// 隔离里只连得上它这一个端口，要上网都得经过这里（规则见 sandbox.ts）。
// 它只肯连公网的 80 和 443。这台电脑上的程序（包括渐识渐行自己的后台）、局域网里的设备，一律不连：
// 命令行程序可以随便伪造 Host 和 Origin，连得上后台，就能读聊天记录、替用户点“采用”。
// 域名由这里自己解析，每个地址都确认是公网的，再连到刚才确认过的那个地址。不能只查名字：一个域名可以前一秒指向公网，后一秒指向本机。
// 改动这里之后要跑 node tests/run.mjs gate preview-online wide codex-limits gemini-limits claude-limits。
import { lookup } from "node:dns/promises";
import { createServer, type IncomingMessage, request, type ServerResponse } from "node:http";
import { type AddressInfo, BlockList, connect, isIP, isIPv6, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import type { Duplex } from "node:stream";
import { connect as connectSafe } from "node:tls";

const CONNECT_MS = 15_000;
const ASK_MS = 4000;
/** 一次动手最多连这么多个不同的网站，正常用不到。有了这个数，名单就能记全，不会被刷到记不下。 */
const MAX_SITES = 2000;
/** 一个域名太多地址时，只试前几个。 */
const MAX_TRIES = 3;

// ---------- 哪些地址能连 ----------

/** 有专门用途的地址，都不是公网上的网站：本机、局域网、运营商内部、链路本地（云主机的密钥就在 169.254.169.254）、组播、写文档用的。 */
const SPECIAL = new BlockList();
for (const range of ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24",
  "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3"]) {
  const [address, prefix] = range.split("/");
  SPECIAL.addSubnet(address, Number(prefix), "ipv4");
}
/** IPv6 里真正的公网只有这一段。里面还有几段是用来包着 IPv4 地址走的，能绕到本机和局域网，也不连。 */
const PUBLIC_SIX = new BlockList();
PUBLIC_SIX.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) SPECIAL.addSubnet(address, prefix, "ipv6");

/** 代理软件（例如 Clash）常把域名先换成这一段的假地址，真地址要另外问。 */
const PRETEND = new BlockList();
PRETEND.addSubnet("198.18.0.0", 15, "ipv4");
PRETEND.addSubnet("fc00::", 18, "ipv6");

/** 这台电脑自己的地址，和它所在的网段。有的网络给每台设备的都是公网地址，光看地址分不出来。 */
function neighbours(): BlockList {
  const near = new BlockList();
  for (const { address, cidr, family } of Object.values(networkInterfaces()).flatMap((list) => list ?? [])) {
    const kind = family === "IPv6" ? "ipv6" : "ipv4";
    near.addAddress(address, kind);
    const prefix = Number(cidr?.split("/")[1]);
    if (prefix >= 8) near.addSubnet(address, prefix, kind);
  }
  return near;
}

const kindOf = (address: string) => (isIPv6(address) ? "ipv6" : "ipv4");
export function isPublic(address: string): boolean {
  if (!isIP(address) || address.includes("%")) return false;
  const kind = kindOf(address);
  return !SPECIAL.check(address, kind) && (kind === "ipv4" || PUBLIC_SIX.check(address, kind)) && !neighbours().check(address, kind);
}

// ---------- 用户自己的代理 ----------

/** 用户自己设了代理的话，照用。由转接去连，隔离里碰不到它：直接给它用，就能借它连本机。 */
function proxyFor(host: string, port: number): URL | undefined {
  const read = (name: string) => process.env[name] || process.env[name.toLowerCase()] || "";
  const skip = read("NO_PROXY").split(",").map((one) => one.trim().replace(/^\*?\./, "")).filter(Boolean);
  if (skip.some((one) => one === "*" || host === one || host.endsWith(`.${one}`))) return undefined;
  const value = read(port === 443 ? "HTTPS_PROXY" : "HTTP_PROXY");
  const url = value && URL.parse(value.includes("://") ? value : `http://${value}`);
  return url && /^https?:$/.test(url.protocol) ? url : undefined;
}

/** 连上一个地址，等它通了才返回。 */
const reach = (host: string, port: number, safe = false) => new Promise<Socket>((resolve, reject) => {
  const socket = safe ? connectSafe({ host, port, ...(!isIP(host) && { servername: host }) }) : connect({ host, port });
  socket.setTimeout(CONNECT_MS, () => socket.destroy(new Error("timeout")));
  socket.once("error", reject);
  socket.once("close", () => reject(new Error("closed")));
  socket.once(safe ? "secureConnect" : "connect", () => { socket.setTimeout(0); resolve(socket); });
});

/** 连到一个已经确认过的地址。经过用户的代理时，交给代理的也是这个地址，不是域名：代理自己再解析一遍，结果可能就不一样了。 */
async function dial(address: string, port: number, proxy: URL | undefined): Promise<Socket> {
  if (!proxy) return reach(address, port);
  const safe = proxy.protocol === "https:";
  const socket = await reach(proxy.hostname.replace(/^\[|\]$/g, ""), Number(proxy.port || (safe ? 443 : 80)), safe);
  const place = `${isIPv6(address) ? `[${address}]` : address}:${port}`;
  const secret = proxy.username && `Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString("base64")}`;
  return new Promise((resolve, reject) => {
    const asking = request({
      method: "CONNECT", path: place, headers: { Host: place, ...(secret && { "Proxy-Authorization": secret }) }, createConnection: () => socket, timeout: CONNECT_MS,
    });
    const fail = (error: Error) => { socket.destroy(); reject(error); };
    asking.on("connect", ({ statusCode }, tunnel, head) => {
      if (statusCode !== 200) return fail(new Error(`proxy ${statusCode}`));
      if (head.length) tunnel.unshift(head);
      resolve(tunnel as Socket);
    });
    asking.on("response", ({ statusCode }) => fail(new Error(`proxy ${statusCode}`)));
    asking.on("timeout", () => fail(new Error("timeout")));
    asking.on("error", fail);
    asking.end();
  });
}

// ---------- 域名的真地址 ----------

/** 公共的域名服务。只告诉它们域名，不带别的。 */
const BOOKS = [["1.1.1.1", "/dns-query"], ["8.8.8.8", "/resolve"], ["223.5.5.5", "/resolve"]];

async function askBook(book: string, path: string, host: string): Promise<string[]> {
  const socket = await dial(book, 443, proxyFor(book, 443));
  try {
    return await new Promise((resolve, reject) => {
      const safe = connectSafe({ socket, host: book, ALPNProtocols: ["http/1.1"] });
      safe.once("error", reject);
      const asking = request({
        path: `${path}?name=${encodeURIComponent(host)}&type=A`, headers: { Host: book, Accept: "application/dns-json" }, createConnection: () => safe, timeout: ASK_MS,
      }, async (response) => {
        try {
          let text = "";
          for await (const chunk of response) text += chunk;
          const { Status: status, Answer: answers = [] } = JSON.parse(text);
          if (status !== 0 && status !== 3) throw new Error(`dns ${status}`); // 3 是没有这个域名
          resolve(answers.filter(({ type }: { type: number }) => type === 1).map(({ data }: { data: string }) => String(data)));
        } catch (error) {
          reject(error);
        }
      });
      asking.on("timeout", () => asking.destroy(new Error("timeout")));
      asking.on("error", reject);
      asking.end();
    });
  } finally {
    socket.destroy();
  }
}

/** 用着代理时，这台电脑自己解析出来的可能是假地址，也可能不对，所以经过代理去问公共的域名服务。 */
async function askBooks(host: string): Promise<string[]> {
  let failure: unknown;
  for (const [book, path] of BOOKS) {
    try {
      return await askBook(book, path, host);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/** 这个域名的全部地址。 */
async function addressesOf(host: string, port: number): Promise<string[]> {
  if (isIP(host)) return [host];
  if (proxyFor(host, port)) return askBooks(host);
  const found = (await lookup(host, { all: true })).map(({ address }) => address);
  return found.some((address) => PRETEND.check(address, kindOf(address))) ? askBooks(host) : found;
}

// ---------- 转接 ----------

/** 不肯连的地方。说给里面的程序听，AI 看得到。 */
class Refused extends Error {}
const WHY = {
  local: "渐识渐行没有让它连：这是这台电脑或局域网里的地址。只能连公网上的网站。",
  port: "渐识渐行没有让它连：只能连 80 和 443 端口。",
  many: "渐识渐行没有让它连：这一次连过的网站太多了。",
};

export interface Gate {
  /** 隔离里只放开这个端口。 */
  port: number;
  /** 马上断网，但端口还占着。里面的程序还在运行时用它：端口让出来，被这台电脑上别的程序用上，隔离里就连得上那个程序了。 */
  cut: () => void;
  /** 马上断开全部连接，端口也让出来。要等里面的程序都停了。 */
  close: () => void;
}

/** 开一个转接。连过的、拦下的网站，每个告诉 onSite 一次。signal 中断时马上断开。 */
export async function openGate(signal: AbortSignal, onSite: (host: string, refused: boolean) => void): Promise<Gate> {
  const sockets = new Set<Duplex>();
  let closed = false;
  const seen = new Set<string>();
  const note = (host: string, refused: boolean) => {
    const key = `${refused}${host}`;
    if (seen.has(key) || (refused && seen.size >= MAX_SITES)) return;
    seen.add(key);
    onSite(host.slice(0, 260), refused);
  };
  const keep = <T extends Duplex>(socket: T): T => {
    if (closed) socket.destroy();
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    return socket;
  };

  /** 确认过、连好了的一条线。 */
  const open = async ({ hostname, port: given, protocol }: URL): Promise<Socket> => {
    const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    const port = Number(given || (protocol === "https:" ? 443 : 80));
    const refuse = (why: string): never => {
      note(port === 80 || port === 443 ? host : `${host}:${port}`, true);
      throw new Refused(why);
    };
    // 是本机地址的，说清楚是因为这个，而不是端口。
    if (isIP(host) && !isPublic(host)) refuse(WHY.local);
    if (port !== 80 && port !== 443) refuse(WHY.port);
    if (seen.size >= MAX_SITES && !seen.has(`false${host}`)) refuse(WHY.many);
    const addresses = await addressesOf(host, port).catch(() => []);
    // 有一个不是公网的，整个域名都不连。
    if (!addresses.every(isPublic)) refuse(WHY.local);
    // 没有这个网站、没连成的也记：光是去查一个域名，就能把话藏在名字里带出去。
    note(host, false);
    if (!addresses.length) throw new Error("no address");
    let failure: unknown;
    for (const address of addresses.sort((a, b) => Number(isIPv6(a)) - Number(isIPv6(b))).slice(0, MAX_TRIES)) {
      if (closed) break;
      try {
        const socket = keep(await dial(address, port, proxyFor(host, port)));
        if (closed) break;
        return socket;
      } catch (error) {
        failure = error;
      }
    }
    throw failure ?? new Error("closed");
  };

  /**
   * 整个网址交过来的。网页让它转去别处的，里面的程序会重新来连，那时再查一遍。
   * https 的本来该要一条直通的线，但有的程序（例如 axios）也这样整个交过来，就由这里去连，证书照样核对。
   */
  const pass = async (req: IncomingMessage, res: ServerResponse) => {
    const url = URL.parse(req.url ?? "");
    if (url?.protocol !== "http:" && url?.protocol !== "https:") return void res.writeHead(400).end();
    const line = await open(url);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const socket = url.protocol === "http:" ? line : keep(connectSafe({ socket: line, host, ALPNProtocols: ["http/1.1"], ...(!isIP(host) && { servername: host }) }));
    const { "proxy-connection": _, "proxy-authorization": __, connection: ___, ...headers } = req.headers;
    const going = request({ method: req.method, path: url.pathname + url.search, headers: { ...headers, host: url.host, connection: "close" }, createConnection: () => socket });
    going.on("response", (answer) => {
      const { connection: _, "keep-alive": __, ...rest } = answer.headers;
      res.writeHead(answer.statusCode!, rest);
      answer.pipe(res);
    });
    going.on("error", () => (res.headersSent ? res.destroy() : res.writeHead(502, PLAIN).end("连不上这个网站。\n")));
    res.on("close", () => socket.destroy());
    req.pipe(going);
  };
  const PLAIN = { "Content-Type": "text/plain; charset=utf-8", Connection: "close" };
  const failed = (error: unknown): [number, string] => (error instanceof Refused ? [403, error.message] : [502, "连不上这个网站。"]);

  const server = createServer((req, res) => {
    pass(req, res).catch((error) => {
      const [status, text] = failed(error);
      if (res.headersSent) res.destroy();
      else res.writeHead(status, PLAIN).end(`${text}\n`);
    });
  });
  server.on("connection", keep);
  server.on("connect", (req: IncomingMessage, client: Duplex, head: Buffer) => {
    keep(client);
    const url = URL.parse(`http://${req.url}`);
    // 只认“域名:端口”，别的写法不猜。
    const plain = url && url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password && /:\d+$/.test(req.url ?? "");
    (plain ? open(url) : Promise.reject(new Error("bad request"))).then((socket) => {
      client.write("HTTP/1.1 200 OK\r\n\r\n");
      if (head.length) socket.write(head);
      socket.pipe(client).pipe(socket);
      client.on("close", () => socket.destroy());
      socket.on("close", () => client.destroy());
    }).catch((error) => {
      const [status, text] = failed(error);
      client.end(`HTTP/1.1 ${status} ${status === 403 ? "Forbidden" : "Bad Gateway"}\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n${text}\n`);
    });
  });
  const cut = () => {
    closed = true;
    for (const socket of sockets) socket.destroy();
  };
  const close = () => {
    signal.removeEventListener("abort", close);
    server.close();
    server.closeAllConnections();
    cut();
  };
  signal.addEventListener("abort", close, { once: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  if (signal.aborted) close();
  return { port: (server.address() as AddressInfo | null)?.port ?? 0, cut, close };
}
