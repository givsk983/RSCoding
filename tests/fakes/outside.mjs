// 检查“放开干活”时用的假外网：几个编出来的网站，其实开在这台电脑上，谁都不真的联网。
// 只在检查用的程序里换掉 Node 的 dns 和 net（正式的代码里没有为检查留口子）。两种用法：
// - 在同一个程序里：await pretend()。
// - 后台另外启动的：env 里带上 outside.env，它一启动就照着换。
import dns from "node:dns/promises";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createSafe } from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { join } from "node:path";

/** 编出来的网站都在这个地址，是一个真的公网地址（写在规则里的都不行）。 */
export const FAR = "93.184.216.34";
/** 名字指向哪里。turns 是每问一次换一个答案。 */
const NAMES = {
  "site.test": [FAR], "other.test": [FAR], "registry.test": [FAR],
  "local.test": ["127.0.0.1"], "local6.test": ["::1"], "lan.test": ["192.168.1.1"], "mixed.test": [FAR, "127.0.0.1"], "cloud.test": ["169.254.169.254"], "clash.test": ["198.18.0.9"],
};
const TURNS = { "swap.test": [[FAR], ["127.0.0.1"]] };

/** 换掉解析和连接。ports 是假网站的 80 和 443 实际开在哪里；dialed 记下连过哪里。 */
export function patch(ports) {
  const dialed = [];
  const asked = {};
  dns.lookup = async (host) => {
    const count = asked[host] = (asked[host] ?? 0) + 1;
    const found = TURNS[host]?.[Math.min(count, TURNS[host].length) - 1] ?? NAMES[host];
    if (!found) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    return found.map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }));
  };
  const real = net.connect;
  net.connect = (options, ...rest) => {
    const { host, port } = typeof options === "object" ? options : {};
    if (host && !["127.0.0.1", "localhost"].includes(host)) {
      dialed.push(`${host}:${port}`);
      return real({ ...options, host: "127.0.0.1", port: host === FAR ? ports[port] : 1 }, ...rest); // 别的地方都当作连不上
    }
    if (host) dialed.push(`${host}:${port}`);
    return real(options, ...rest);
  };
  syncBuiltinESMExports();
  return { dialed, asked };
}
if (process.env.CHECK_OUTSIDE) patch(JSON.parse(process.env.CHECK_OUTSIDE));

/** 做一张自己签的证书。names 是给哪些名字用。 */
export function certify(names) {
  const dir = mkdtempSync("/private/tmp/jianshi-cert-");
  try {
    execFileSync("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=site.test", "-keyout", join(dir, "k"), "-out", join(dir, "c"),
      "-addext", `subjectAltName=${names.join(",")}`], { stdio: "ignore" });
    return { key: readFileSync(join(dir, "k")), cert: readFileSync(join(dir, "c")) };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/** 开着的假网站。visits 是收到过什么；shelf 是另外要给的内容（网址里的路径 → 内容）。 */
export async function openSite({ near = 0 } = {}) {
  const visits = [];
  const shelf = {};
  const answer = (req, res) => {
    const url = req.url.replace(/^http:\/\/[^/]+/, "");
    visits.push({ host: req.headers.host, url, headers: req.headers });
    if (url === "/back") return void res.writeHead(302, { location: `http://127.0.0.1:${near}/` }).end();
    if (url === "/back80") return void res.writeHead(302, { location: "http://local.test/" }).end();
    if (url === "/slow") return void res.write("开头"); // 一直不完
    const found = shelf[decodeURIComponent(url).slice(1)];
    if (found) return void res.end(Buffer.isBuffer(found) ? found : JSON.stringify(found));
    res.end("外面的网站");
  };
  const paper = certify(["DNS:site.test"]);
  const servers = [createServer(answer), createSafe(paper, answer)];
  for (const server of servers) await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const [plain, safe] = servers.map((server) => server.address().port);
  const ports = { 80: plain, 443: safe };
  return {
    visits, shelf, ports, cert: String(paper.cert), env: { CHECK_OUTSIDE: JSON.stringify(ports), NODE_OPTIONS: `--import=${encodeURI(`file://${import.meta.filename}`)}` },
    close: () => { for (const server of servers) { server.close(); server.closeAllConnections(); } },
  };
}
