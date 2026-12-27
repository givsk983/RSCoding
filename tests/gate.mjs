// “放开干活”时的转接（src/gate.ts）：只连得上公网的网站。这台电脑、局域网，不管怎么写、绕几道弯，都连不上。外面的网站是假的，不联网。
import { createServer, request } from "node:http";
import { connect as dialRaw } from "node:net";
import { networkInterfaces } from "node:os";
import tls from "node:tls";
import { checker } from "./lib.mjs";
import { certify, FAR, openSite, patch } from "./fakes/outside.mjs";

const { ok, end } = checker("上网的转接");
let knocks = 0;
const near = createServer((req, res) => { knocks++; res.end("CANARY"); });
await new Promise((resolve) => near.listen(0, "::", resolve)); // 每个地址都听着，像渐识渐行的后台那样连得上
const P = near.address().port;
ok(await (await fetch(`http://127.0.0.1:${P}/`)).text() === "CANARY" && knocks === 1, "对照：不经过转接，本来连得上这台电脑");
knocks = 0;
const site = await openSite({ near: P });
const raw = dialRaw; // 换掉之前的，用来连转接
const { dialed, asked } = patch(site.ports);
const { isPublic, openGate } = await import("../src/gate.ts");

// ---------- 哪些地址能连 ----------
const mine = Object.values(networkInterfaces()).flat().map(({ address }) => address);
const bad = ["127.0.0.1", "127.9.9.9", "0.0.0.0", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "198.18.0.1", "198.19.255.255", "224.0.0.251", "255.255.255.255", "192.0.2.1",
  "::1", "::", "::ffff:127.0.0.1", "::ffff:192.168.1.1", "::127.0.0.1", "fe80::1", "fe80::1%lo0", "fc00::1", "fd12::1", "ff02::1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001::1", "2001:db8::1", "localhost", "", "127.1", ...mine];
ok(bad.every((address) => !isPublic(address)), "这台电脑、局域网和别的特殊地址都不算公网", bad.filter(isPublic));
const good = [FAR, "1.1.1.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "192.167.1.1", "2606:4700::1111", "2001:4860:4860::8888"];
ok(good.every(isPublic), "真的公网地址都算", good.filter((address) => !isPublic(address)));

// ---------- 照各种写法去连 ----------
const abort = new AbortController();
const sites = [];
const gate = await openGate(abort.signal, (host, refused) => sites.push(`${refused ? "拦 " : ""}${host}`));
/** 平常的 http 网址，像 curl 那样把整个网址交给转接。 */
const get = (url, headers = {}, { port } = gate) => new Promise((resolve) => {
  const asking = request({ host: "127.0.0.1", port, path: url, headers, agent: false }, async (response) => {
    let text = "";
    try { for await (const chunk of response) text += chunk; } catch { text += "（断了）"; }
    resolve(`${response.statusCode} ${response.headers.location ?? ""}${text}`);
  });
  asking.on("error", ({ code }) => resolve(`连不上 ${code}`));
  asking.end();
});
/** 要一条直通的线（https 用的），原样把这句话发过去。通了就在线上说一句 http。 */
const tunnel = (place, { port } = gate) => new Promise((resolve) => {
  const socket = raw(port, "127.0.0.1", () => socket.write(`CONNECT ${place} HTTP/1.1\r\nHost: x\r\n\r\n`));
  let text = "";
  let told = false;
  socket.on("data", (chunk) => {
    text += chunk;
    if (told || !/^HTTP\/1.1 200/.test(text)) return;
    told = true;
    socket.write("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
  });
  socket.on("close", () => resolve(text));
  socket.on("error", () => {});
});

ok(await get("http://site.test/") === "200 外面的网站", "外面的网站连得上");
ok(/^HTTP\/1.1 200 OK[\s\S]*外面的网站/.test(await tunnel("site.test:80")), "直通的线也连得上");
ok(site.visits.every(({ headers }) => !("proxy-connection" in headers)) && site.visits[0].host === "site.test", "交给网站的请求和平时一样");
await get("http://site.test/", { Host: `127.0.0.1:${P}`, "Proxy-Authorization": "Basic eDp5" });
ok(site.visits.at(-1).host === "site.test" && !site.visits.at(-1).headers["proxy-authorization"], "Host 不能乱写");

const lan = mine.find((address) => /^\d/.test(address) && !address.startsWith("127."));
const names = ["127.0.0.1", "localhost", "[::1]", "0.0.0.0", "2130706433", "0x7f000001", "0x7f.1", "0177.0.0.1", "127.1", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::]", "127.0.0.1.", "１２７.0.0.1", ...(lan ? [lan] : [])];
dialed.length = 0;
const places = names.flatMap((name) => [`${name}:${P}`, `${name}:80`, `${name}:443`]);
const through = [];
for (const place of places) {
  const [plain, straight] = await Promise.all([get(`http://${encodeURI(place)}/`), tunnel(place)]);
  if (/^200/.test(plain) || /^HTTP\/1.1 200/.test(straight) || /CANARY/.test(plain + straight)) through.push(place);
}
ok(!through.length && !knocks && !dialed.length, "这台电脑的每一种写法都连不上，连试都没有去试", [through, knocks, dialed]);
ok(/^403 .*这台电脑或局域网/.test(await get("http://127.0.0.1/")) && sites.includes("拦 127.0.0.1"), "说得出为什么，也记下了", sites);
for (const name of ["local.test", "local6.test", "lan.test", "mixed.test", "cloud.test"]) {
  const got = await Promise.all([get(`http://${name}/`), tunnel(`${name}:443`)]);
  ok(/^403/.test(got[0]) && /^HTTP\/1.1 403/.test(got[1]) && sites.includes(`拦 ${name}`) && !dialed.length, `名字指向这台电脑或局域网的连不上：${name}`, got);
}
const ports = await Promise.all([22, 25, 8080, 4317, P].flatMap((port) => [get(`http://site.test:${port}/`), tunnel(`site.test:${port}`)]));
ok(ports.every((text) => /^(HTTP\/1.1 )?403/.test(text)) && !dialed.length && sites.includes("拦 site.test:4317"), "只能连 80 和 443", ports);

const back = await get("http://site.test/back");
ok(back === `302 http://127.0.0.1:${P}/`, "网站让它转去这台电脑时，转接不替它去", back);
ok(!/^200/.test(await get(back.slice(4))) && /^403/.test(await get("http://local.test/")) && !knocks, "它自己照着去，也连不上");
// 查的时候指向公网，再查一次就指向这台电脑：只能连刚才确认过的那个
dialed.length = 0;
const swapped = await get("http://swap.test/");
ok(swapped === "200 外面的网站" && asked["swap.test"] === 1 && dialed.join() === `${FAR}:80`, "确认过哪个地址，就只连那个地址，不再查一遍", [swapped, asked["swap.test"], dialed]);
ok(/^403/.test(await get("http://swap.test/")), "下一次又查又确认");
ok(/^502/.test(await get("http://nowhere.test/")) && sites.includes("nowhere.test"), "没有的网站，照实说连不上；去查过，也记下", sites);
const odd = await Promise.all(["site.test", "x@127.0.0.1:443", "site.test:443/../x", "/", "http://127.0.0.1:80", "site.test:80@127.0.0.1:80", ":80", "site.test:99999", "%31%32%37.0.0.1:80", "site.test:80\t127.0.0.1:80"].map((place) => tunnel(place)));
ok(odd.every((text) => !/^HTTP\/1.1 200/.test(text)) && !knocks, "怪写法都不认", odd.map((text) => text.slice(0, 30)));
const direct = await Promise.all([get("/"), get("/api/state", { Host: "site.test" }), get(`ftp://site.test/`), get("file:///etc/hosts")]);
ok(direct.every((text) => /^400/.test(text)), "直接当网站打开它，什么都没有", direct);
ok(new Set(sites).size === sites.length, "同一个网站只记一次", sites);
// https 的整个网址交过来（axios 这样做）：由转接去连，证书照样核对，本机照样不连
ok(/^502 连不上/.test(await get("https://site.test/")), "https 的，证书不对就不连");
const trusted = tls.getCACertificates("default");
tls.setDefaultCACertificates([...trusted, site.cert]);
ok(await get("https://site.test/") === "200 外面的网站", "https 的网址整个交过来，也连得上");
tls.setDefaultCACertificates(trusted);
const inner = await Promise.all([`https://127.0.0.1:${P}/`, "https://127.0.0.1/", "https://local.test/", "https://[::1]/", `https://site.test:${P}/`].map((url) => get(url)));
ok(inner.every((text) => /^403/.test(text)) && !knocks, "https 的也连不到这台电脑", inner);

// 一次连太多不同的网站，就不让再连了，名单不会被刷到记不全
const crowd = [];
const busy = await openGate(new AbortController().signal, (host) => crowd.push(host));
for (let i = 0; i < 2000; i += 100) await Promise.all(Array.from({ length: 100 }, (_, n) => get(`http://n${i + n}.test/`, {}, busy)));
const full = await get("http://one-more.test/", {}, busy);
ok(/^403 .*太多/.test(full) && crowd.length === 2000 && !asked["one-more.test"], "连得太多就停下，名字也不去查", [full, crowd.length]);
busy.close();

// ---------- 用户自己有代理 ----------
// 经过代理时，名字的真地址要另外问。问的地方也换成假的，证书是真的核对的
const { key, cert } = certify(["IP:1.1.1.1"]);
tls.setDefaultCACertificates([cert]);
const looks = [];
const book = tls.createServer({ key, cert }, (socket) => socket.once("data", (chunk) => {
  const [, name] = String(chunk).match(/GET \/dns-query\?name=([^&]+)&type=A /) ?? [];
  looks.push(name);
  const data = { "site.test": FAR, "clash.test": FAR, "local.test": "127.0.0.1" }[name];
  const text = JSON.stringify({ Status: data ? 0 : 3, ...(data && { Answer: [{ type: 5, data: "x.test." }, { type: 1, data }] }) });
  socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${text.length}\r\nConnection: close\r\n\r\n${text}`);
}));
await new Promise((resolve) => book.listen(0, "127.0.0.1", resolve));
const crossed = [];
const proxy = createServer((req, res) => { crossed.push(`直接 ${req.url}`); res.end("CANARY"); });
proxy.on("connect", ({ url, headers }, client, head) => {
  crossed.push(url);
  if (headers["proxy-authorization"] !== `Basic ${Buffer.from("我:密 码").toString("base64")}`) return void client.end("HTTP/1.1 407 No\r\n\r\n");
  const port = { "1.1.1.1:443": book.address().port, [`${FAR}:80`]: site.ports[80], [`${FAR}:443`]: site.ports[443] }[url];
  if (!port) return void client.end("HTTP/1.1 502 No\r\n\r\n");
  const socket = raw(port, "127.0.0.1", () => { client.write("HTTP/1.1 200 OK\r\n\r\n"); socket.write(head); socket.pipe(client).pipe(socket); });
  socket.on("error", () => client.destroy());
  client.on("error", () => socket.destroy());
});
await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
const Q = proxy.address().port;
Object.assign(process.env, { HTTP_PROXY: `http://${encodeURIComponent("我")}:${encodeURIComponent("密 码")}@127.0.0.1:${Q}`, NO_PROXY: "localhost, .near.test" });
process.env.HTTPS_PROXY = process.env.HTTP_PROXY;
ok(await get("http://site.test/") === "200 外面的网站" && /外面的网站/.test(await tunnel("site.test:80")), "用户有代理时，经过代理去连", crossed);
ok(looks.includes("site.test") && crossed.every((place) => /^[\d.]+:\d+$/.test(place)), "交给代理的是确认过的地址，不是名字", crossed);
crossed.length = 0;
const around = await Promise.all([get("http://local.test/"), get(`http://127.0.0.1:${Q}/`), tunnel(`127.0.0.1:${Q}`), tunnel("127.0.0.1:443"), get("http://127.0.0.1/"), tunnel("local.test:443")]);
ok(around.every((text) => /^(HTTP\/1.1 )?403/.test(text)) && crossed.every((place) => place === "1.1.1.1:443"), "不能借着代理绕到这台电脑，也连不上代理自己", [around, crossed]);
for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY"]) delete process.env[name];
// 代理软件（例如 Clash）把名字先换成假地址的
dialed.length = 0;
site.ports[443] = book.address().port; // 这时直接去连 1.1.1.1
const clash = await get("http://clash.test/");
ok(/^502/.test(clash) && dialed[0] === "1.1.1.1:443" && !dialed.some((place) => place.startsWith("198.18.")), "解析出来的是假地址时，另外去问真的，不连假的", [clash, dialed]);

// ---------- 断网，但端口还占着 ----------
const mute = await openGate(new AbortController().signal, () => {});
const hanging = get("http://site.test/slow", {}, mute);
await new Promise((resolve) => setTimeout(resolve, 200));
mute.cut();
ok(/开头（断了）|连不上/.test(await hanging) && /连不上/.test(await get("http://site.test/", {}, mute)), "断网以后，正连着的断了，再连也不行");
const squat = createServer();
const taken = await new Promise((resolve) => squat.once("error", ({ code }) => resolve(code)).listen(mute.port, "127.0.0.1", () => resolve("被占了")));
ok(taken === "EADDRINUSE", "端口没有让出来，别的程序占不了", taken);
mute.close();
ok(/连不上 ECONNREFUSED/.test(await get("http://site.test/", {}, mute)), "关掉以后才让出来");

// ---------- 马上断 ----------
const slow = get("http://site.test/slow");
const held = tunnel("site.test:80");
await new Promise((resolve) => setTimeout(resolve, 200));
const began = performance.now();
abort.abort();
const [cut] = await Promise.all([slow, held]);
ok(/开头（断了）|连不上/.test(cut) && performance.now() - began < 300, "关掉时，正连着的马上断", cut);
ok(/连不上 ECONNREFUSED/.test(await get("http://site.test/")), "之后也连不上了");
const late = await openGate(abort.signal, () => {});
ok(!late.port || /连不上/.test(await get("http://site.test/", {}, late)), "已经停下的，开不出新的");
ok(!knocks, "从头到尾，这台电脑上的程序没有被连到过", knocks);

site.close();
for (const server of [near, proxy]) { server.close(); server.closeAllConnections(); }
book.close();
end();
