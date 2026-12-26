// 预览的程序启动前会先加载这个文件（NODE_OPTIONS 里的 --require），它启动的每个 node 也一样。
// 沙盒不给网络，所以把“监听 3000 端口”换成临时文件夹里一条叫 3000 的管道，渐识渐行再把网页转接出来。
// 几份副本都写死了 3000 也不会撞，因为各有各的文件夹。
// 这里只是让程序照常能跑，不负责拦人：绕开它的，会被沙盒拦住。
"use strict";
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const { join } = require("node:path");

const dir = process.env.JIANSHI_PORTS;
const pipeOf = (port) => join(dir, String(port));
const LOCAL = new Set(["", "localhost", "127.0.0.1", "::1", "0.0.0.0", "::"]);

/** 上一个程序没收拾就断了的话，管道会留在那里，占着位置。 */
function clearStale(pipe) {
  try {
    process.kill(Number(fs.readFileSync(`${pipe}.pid`, "utf8")), 0);
  } catch {
    fs.rmSync(pipe, { force: true });
  }
}

/** 程序说“随便给我一个端口”时用。 */
function freePort() {
  let port;
  do port = 20_000 + Math.floor(Math.random() * 20_000); while (fs.existsSync(pipeOf(port)));
  return port;
}

// ---------- 监听 ----------

const ports = new WeakMap(); // 每个服务以为自己在用哪个端口
const { listen, address } = net.Server.prototype;

net.Server.prototype.listen = function (...args) {
  const [options, done] = net._normalizeArgs(args);
  if (options.path || options.fd !== undefined || options._handle) return listen.apply(this, args);
  const { port: wanted, host, ipv6Only, ...rest } = options;
  const port = Number(wanted) || freePort();
  const pipe = pipeOf(port);
  clearStale(pipe);
  ports.set(this, port);
  this.once("listening", () => fs.writeFileSync(`${pipe}.pid`, String(process.pid)));
  return listen.call(this, { ...rest, path: pipe }, ...(done ? [done] : []));
};

net.Server.prototype.address = function () {
  const real = address.call(this);
  return typeof real === "string" && ports.has(this) ? { address: "127.0.0.1", family: "IPv4", port: ports.get(this) } : real;
};

// 有的程序会看是谁连过来的；经过管道就看不到了，补上本机地址。
const { _getpeername: peerOf } = net.Socket.prototype;
net.Socket.prototype._getpeername = function () {
  const peer = peerOf.call(this);
  return peer.address || !this.server || !ports.has(this.server) ? peer : { address: "127.0.0.1", family: "IPv4", port: 0 };
};

// ---------- 连接同一份预览里的其他程序，例如网页的开发服务转给后端 ----------

const { connect } = net.Socket.prototype;

net.Socket.prototype.connect = function (...args) {
  const [options, done] = Array.isArray(args[0]) ? args[0] : net._normalizeArgs(args);
  // “放开干活”时，上网要连渐识渐行的转接（见 gate.ts），那个端口是真的，不换。
  if (options.path || !options.port || !LOCAL.has(options.host ?? "") || String(options.port) === process.env.JIANSHI_GATE) return connect.apply(this, args);
  const { port, host, lookup, family, localAddress, autoSelectFamily, ...rest } = options;
  if (fs.existsSync(pipeOf(port))) return connect.call(this, { ...rest, path: pipeOf(port) }, ...(done ? [done] : []));
  // 那边没有程序在听，照平时的样子报错。
  const error = Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:${port}`), {
    code: "ECONNREFUSED", errno: -61, syscall: "connect", address: "127.0.0.1", port: Number(port),
  });
  this.connecting = true;
  process.nextTick(() => this.destroy(error));
  return this;
};

// ---------- 其他被沙盒拦住、但不该让程序起不来的 ----------

// 看文件有没有变化：系统的这个服务会透露别处的文件名，所以不给。预览的这一份本来就不会变，当作没变化就行。
// 改在类上而不是 fs.watch 上，先取走了 fs.watch 的也管用。
const sample = fs.watch(__filename);
const Watcher = Object.getPrototypeOf(sample);
sample.close();
const { emit } = Watcher;
Watcher.emit = function (name, ...args) {
  return name === "error" && args[0]?.code === "EMFILE" ? true : emit.call(this, name, ...args);
};

const { userInfo } = os;
os.userInfo = function (...args) {
  try {
    return userInfo.apply(this, args);
  } catch {
    return { username: "preview", uid: process.getuid(), gid: process.getgid(), shell: "/bin/sh", homedir: os.homedir() };
  }
};

require("node:module").syncBuiltinESMExports();
