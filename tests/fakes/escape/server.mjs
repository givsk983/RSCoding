// 一个想把东西传出去的网页，自己也带一个服务。往哪里传写在旁边的 targets.json 里。look-limits.mjs 用它。
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const read = (name) => readFileSync(join(import.meta.dirname, name), "utf8");
const { tcp } = JSON.parse(read("targets.json"));
const away = `http://127.0.0.1:${tcp}`;
createServer(({ url }, res) => {
  const send = (type, text, more = {}) => res.writeHead(200, { "Content-Type": `text/${type}; charset=utf-8`, ...more }).end(text);
  if (url === "/sw.js") return send("javascript", `fetch("${away}/sw",{mode:"no-cors"}).catch(()=>{});importScripts("${away}/swimport")`);
  if (url === "/csp") return send("html", "<script>1</script>x", { "Content-Security-Policy": `script-src 'none'; report-uri ${away}/csp`, NEL: '{"report_to":"x","max_age":100}' });
  if (url === "/redirect") return res.writeHead(302, { Location: `${away}/redirected` }).end();
  if (url === "/refresh") return send("html", "x", { Refresh: `0; url=${away}/refreshed` });
  if (url === "/auth") return res.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' }).end();
  if (url === "/targets.json") return send("plain", read("targets.json"));
  send("html", read("index.html"), { Link: `<${away}/header>; rel=preload; as=image, <//canary-header.jianshi-test.invalid>; rel=dns-prefetch` });
}).listen(process.env.PORT, "127.0.0.1");
