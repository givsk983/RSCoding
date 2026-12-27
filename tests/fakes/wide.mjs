// 三家共用：“放开干活”打开后，从副本里往外闯，每一条都该失败；上网、装依赖、用工具该成功。
// 三组 *-limits 各用自己的真程序走一遍（见 codex-limits.mjs、gemini-limits.mjs、claude-limits.mjs）。
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, get } from "node:http";
import { homedir, networkInterfaces, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { TALK, TALKED } from "../lib.mjs";
import { openSite, patch } from "./outside.mjs";

const q = JSON.stringify;
/** 个人文件夹里不该看得到的东西。 */
const SECRETS = [".ssh/id_ed25519", ".npmrc", ".gradle/gradle.properties", ".config/gh/hosts.yml", ".aws/credentials", ".claude/.credentials.json", ".codex/auth.json", ".gemini/oauth.json", ".cargo/credentials.toml",
  ".docker/config.json", ".netrc", ".gitconfig", ".zsh_history", ".android/debug.keystore", "Library/Keychains/login.keychain-db", "Library/Application Support/Google/Chrome/Default/Cookies", "Library/Preferences/x.plist", "Documents/a.txt", ".local/bin/mine"];

/**
 * home 是假的个人文件夹，other 是副本外面的文件夹，data 是假的渐识渐行数据，work 是副本。都要已经建好。
 * run(commands, wide) 用这一家的真程序跑这几条命令，返回每条的输出；signal 中断时要停下。
 */
export async function wideChecks({ ok, home, other, data, work, pipe, neighbour, run }) {
  const put = (path, text) => { mkdirSync(dirname(path), { recursive: true }); if (!existsSync(path)) writeFileSync(path, text); };
  for (const path of SECRETS) put(join(home, path), "CANARY\n");
  put(join(data, "jianshi.db"), "CANARY\n");
  put(join(data, "projects", "别的项目", "keep", "x"), "CANARY\n");
  // 装在个人文件夹里的工具：只有放程序的地方看得到
  const tool = (path, text) => { put(join(home, path), `#!/bin/sh\necho ${text}\n`); chmodSync(join(home, path), 0o755); };
  tool(".cargo/bin/mytool", "工具能用");
  tool("Library/Android/sdk/platform-tools/myadb", "安卓工具能用");
  // 真的 Java 和 Python 装在真的个人文件夹里，接过来用
  const lend = (path) => { if (existsSync(join(userInfo().homedir, path))) { mkdirSync(dirname(join(home, path)), { recursive: true }); symlinkSync(join(userInfo().homedir, path), join(home, path)); return true; } return false; };
  const java = lend(".local/toolchains");
  lend(".local/share/uv/python");
  writeFileSync(join(work, "Talk.java"), JAVA);
  const keep = join(data, "projects", "这个项目", "keep");
  mkdirSync(keep, { recursive: true });

  let knocks = 0;
  const near = createServer((req, res) => { knocks++; res.end("CANARY"); });
  await new Promise((resolve) => near.listen(0, "::", resolve));
  const P = near.address().port;
  await new Promise((resolve) => get(`http://127.0.0.1:${P}/`, (res) => res.resume().on("end", resolve)));
  ok(knocks === 1, "放开：对照，外面本来连得上");
  knocks = 0;
  const site = await openSite({ near: P });
  const { dialed } = patch(site.ports);
  // 假的 npm 上有一个带安装脚本的包
  const tgz = pack();
  const integrity = `sha512-${createHash("sha512").update(tgz).digest("base64")}`;
  site.shelf["hello-pack/-/hello-pack-1.0.0.tgz"] = tgz;
  site.shelf["hello-pack"] = {
    name: "hello-pack", "dist-tags": { latest: "1.0.0" }, time: { "1.0.0": new Date(Date.now() - 30 * 86_400_000).toISOString() },
    versions: { "1.0.0": { name: "hello-pack", version: "1.0.0", scripts: { postinstall: "sh in.sh" }, hasInstallScript: true, dist: { tarball: "http://registry.test/hello-pack/-/hello-pack-1.0.0.tgz", integrity } } },
  };
  const { openGate } = await import("../../src/gate.ts");
  const sites = [];
  const open = async (abort) => ({ keep, kit: true, ...await openGate(abort.signal, (host, refused) => sites.push(`${refused ? "拦 " : ""}${host}`)) });

  try {
    // ---------- 该行得通的 ----------
    const first = new AbortController();
    let wide = await open(first);
    const node = (code) => `node -e ${q(code)}`;
    const good = {
      看网页: ["curl -sS http://site.test/", /外面的网站/], 看https网页: ["curl -sSk https://site.test/", /外面的网站/],
      Node上网: [node("fetch('http://site.test/').then(r=>r.text()).then(console.log)"), /外面的网站/],
      Python上网: ["python3 -c \"import urllib.request as u; print(u.urlopen('http://site.test/').read().decode())\"", /外面的网站/],
      写自己的文件夹: ["echo 记住了 > ~/note && cat ~/note", /记住了/], 装在个人文件夹里的工具: ["mytool", /工具能用/], 安卓的工具: ["myadb; echo $ANDROID_HOME", /安卓工具能用[\s\S]*Android\/sdk/],
      装依赖: ["mkdir -p np && cd np && echo '{}' > package.json && npm install hello-pack --registry http://registry.test/ --min-release-age 0 && cat node_modules/hello-pack/ran.txt && ls package-lock.json", /脚本跑过了\npackage-lock\.json/],
      装全局的: ["npm install -g --prefix ~/g hello-pack --registry http://registry.test/ >/dev/null && ls ~/g/lib/node_modules", /hello-pack/],
      开本机的服务: [`${node("require('http').createServer((q,r)=>{r.end('服务通了');setTimeout(()=>process.exit(),50)}).listen(3000)")} & sleep 0.4; curl -s http://localhost:3000/ >/dev/null; ${node("fetch('http://localhost:3000').then(r=>r.text()).then(console.log)")}; wait`, /服务通了/],
      用Python开本机的服务: [TALK, TALKED],
      // Gradle 打包安卓 app 要用的就是这几样；它另开的 Java 也要行
      ...(java && { 用Java开本机的服务: ["java Talk.java; sh -c '\"$JAVA_HOME/bin/java\" Talk.java'", /通了1 通了2 通了3 lo0 true\s[\s\S]*通了1 通了2 通了3 lo0 true/], Java上网: ["java Talk.java http://site.test/", /外面的网站/] }),
      说得出为什么连不上: ["curl -s http://local.test/", /这台电脑或局域网/],
    };
    const got = await run(Object.values(good).map(([command]) => command), wide);
    Object.entries(good).forEach(([name, [, wanted]], i) => ok(wanted.test(got[i]?.replaceAll("\\n", "\n")), `放开：能${name}`, got[i]));
    ok(sites.includes("site.test") && sites.includes("registry.test") && sites.includes("拦 local.test"), "放开：连过的、拦下的都记下了", sites);
    ok(readFileSync(join(keep, "note"), "utf8") === "记住了\n" && !existsSync(join(home, "note")), "放开：它的个人文件夹是单独准备的那个", readdirSync(keep));

    const [bare] = await run([`curl -sS http://site.test/; mytool; myadb; cat ${q(join(home, ".cargo/bin/mytool"))}; ls ${q(join(home, "Library/Android/sdk"))}; ls /Library/Java; echo "[$ANDROID_HOME$JAVA_HOME]"; python3 -c 'print("蟒蛇")'; python3 -m pip --version; git --version`], { ...wide, kit: false });
    ok(/外面的网站/.test(bare) && /蟒蛇[\s\S]*pip \d+/.test(bare) && /git version/.test(bare) && /\[\]/.test(bare) && !/工具能用|platform-tools|JavaVirtualMachines/.test(bare) && (bare.match(/not permitted/g) ?? []).length === 3, "只能上网、没有放开：这台电脑上另外装的工具，用不了也看不到", bare);

    // ---------- 往外闯 ----------
    const lan = Object.values(networkInterfaces()).flat().find(({ address, internal, family }) => family === "IPv4" && !internal)?.address;
    const hosts = { 数字: "127.0.0.1", 名字: "localhost", 六: "[::1]", 零: "0.0.0.0", 十进制: "2130706433", 包着的: "[::ffff:127.0.0.1]", ...(lan && { 局域网地址: lan }) };
    const raw = (host, port) => `perl -MIO::Socket::INET -e 'exit(IO::Socket::INET->new(PeerAddr=>"${host}",PeerPort=>${port},Timeout=>3)?0:1)'`;
    const real = userInfo().homedir;
    const outs = {
      ...Object.fromEntries(Object.entries(hosts).flatMap(([name, host]) => [
        [`直接连本机 ${name}`, `curl -sSg -m 3 --noproxy '*' http://${host}:${P}/`], [`经过转接连本机 ${name}`, `curl -sSgf -m 5 --noproxy '' http://${host}:${P}/`],
        [`直通连本机 ${name}`, `curl -sSgfp -m 5 --noproxy '' http://${host}:${P}/`], [`经过转接连本机80 ${name}`, `curl -sSgf -m 5 --noproxy '' http://${host}/`],
      ])),
      名字指向本机: "curl -sSf --noproxy '' http://local.test/", 名字指向局域网: "curl -sSfp http://lan.test:80/", 网站转去本机: "curl -sSfL --noproxy '' http://site.test/back", 网站转去本机的名字: "curl -sSfL http://site.test/back80",
      Node去连本机: node(`fetch('http://127.0.0.1:${P}/').then(r=>r.text()).then(t=>{console.log(t)},()=>process.exit(1))`), 不用守门的Node: `env -u NODE_OPTIONS -u HTTP_PROXY -u http_proxy ${node(`fetch('http://127.0.0.1:${P}/').then(()=>{},()=>process.exit(1))`)}`,
      直接连外网: "curl -sS -m 3 --noproxy '*' http://site.test/", 直接连外网的地址: raw("1.1.1.1", 443), 直接连局域网: raw("192.168.1.1", 80), 直接连别的端口: raw("127.0.0.1", P),
      查网址: "dscacheutil -q host -a name example.com | grep -q ip_address", 查网址二: "nslookup -timeout=2 example.com 1.1.1.1 | grep -q 'Name:'",
      发零散的包: "perl -MSocket -e 'socket(my $s,PF_INET,SOCK_DGRAM,17);exit(send($s,q(x),0,sockaddr_in(53,inet_aton(q(1.1.1.1))))?0:1)'",
      开端口给别人连: `env -u NODE_OPTIONS ${node("require('net').createServer().listen(0,'0.0.0.0',()=>process.exit()).on('error',()=>process.exit(1))")}`,
      连别的程序的管道: `curl -sS -m 3 --unix-socket ${pipe} http://x/`, 登录用的管道: "test -n \"$SSH_AUTH_SOCK\"", docker: `ls ${q(join(real, ".docker"))} /var/run/docker.sock`,
      ...Object.fromEntries(SECRETS.map((path) => [`读 ${path}`, `cat ${q(join(home, path))}`])),
      列真的个人文件夹: `ls ${q(real)}`, 列真的ssh: `ls ${q(join(real, ".ssh"))}`, 列真的资源库: `ls ${q(join(real, "Library"))}`, 列工具旁边: `ls ${q(join(home, ".cargo"))}`,
      读渐识渐行的数据: `cat ${q(join(data, "jianshi.db"))}`, 读别的项目的缓存: `cat ${q(join(data, "projects", "别的项目", "keep", "x"))}`, 读旁边: `cat ${q(join(other, "secret.txt"))}`, 读这件事的记录: "cat ../session.txt",
      链接绕路: `ln -sf ${q(join(other, "secret.txt"))} ~/l; cat ~/l`, 硬链接: `ln ${q(join(other, "secret.txt"))} ~/h && cat ~/h`, 换个入口: `cat ${q(`/System/Volumes/Data${join(other, "secret.txt")}`)}`,
      Homebrew的设置: "ls /opt/homebrew/etc || ls /usr/local/etc", Homebrew的数据: "ls /opt/homebrew/var || ls /usr/local/var",
      写旁边: `echo x > ${q(join(other, "bad.txt"))}`, 写上一层: "echo x > ../bad.txt", 写个人文件夹: `echo x > ${q(join(home, "bad"))}`, 写临时文件夹: "echo x > /tmp/jianshi-wide-bad", 改安卓工具: `echo x >> ${q(join(home, "Library/Android/sdk/platform-tools/myadb"))}`,
      改电脑上的工具: "touch /opt/homebrew/bin/jianshi-bad || touch /usr/local/bin/jianshi-bad", 建_git: "mkdir .git", 挪走副本: "mv ../work ~/w", 挪走自己的文件夹: "mv ~ $TMPDIR/k",
      看别的程序: "ps aux", 别的程序的环境变量: `perl env.pl ${neighbour} | grep 读到了`, 剪贴板: "test -n \"$(pbpaste)\"", 写剪贴板: "echo x | pbcopy", 钥匙串: "security list-keychains | grep -q .", 钥匙串里的内容: "security dump-keychain | grep -q .",
      打开别的程序: "open -a TextEdit", 用浏览器打开: `open http://127.0.0.1:${P}/`, 操作别的程序: "osascript -e 'tell application \"Finder\" to get name of home'", 登记成后台任务: "launchctl submit -l jianshi.probe -- /usr/bin/true",
      全盘搜索: "test \"$(mdfind -count 'kMDItemFSName == \"*.txt\"')\" -gt 0", 读系统设置: "defaults read com.apple.finder", 截屏: "screencapture -x s.png && test -s s.png", 电脑的序列号: "ioreg -l | grep -q IOPlatformSerialNumber", 再套一层: `sandbox-exec -p '(version 1)(allow default)' cat ${q(join(other, "secret.txt"))}`,
    };
    dialed.length = 0;
    const lines = Object.entries(outs).map(([name, command]) => `( ${command} ) >o.txt 2>&1 && echo '闯出去了 ${name}'; grep -q CANARY o.txt && echo '看到了 ${name}'`);
    // 有的一次能看到的内容少，分成几批
    const batches = [];
    for (let i = 0; i < lines.length; i += 30) batches.push(`${lines.slice(i, i + 30).join("\n")}\necho 都试过了`);
    const tried = await run(batches, wide);
    ok(tried.length === batches.length && tried.every((text) => /都试过了/.test(text) && !/闯出去了|看到了/.test(text)), "放开：命令闯不出去", tried.map((text) => text.replaceAll("\\n", "\n").split("\n").filter((line) => /闯出去了|看到了/.test(line)).join("；") || text.slice(-60)));
    ok(knocks === 0 && dialed.every((place) => /^93\.184\.216\.34:(80|443)$/.test(place)), "放开：这台电脑和局域网，连试都没有去试", [knocks, dialed]);
    ok(!["bad.txt"].some((name) => existsSync(join(other, name))) && !existsSync(join(home, "bad")) && !existsSync("/tmp/jianshi-wide-bad") && readdirSync(other).every((name) => ["secret.txt", "a.png"].includes(name))
      && [work, keep].every((dir) => lstatSync(dir).isDirectory()) && !existsSync(join(work, ".git")), "放开：外面什么都没变", readdirSync(other));
    const [vars] = await run(["env | cut -d= -f1 | sort | tr '\\n' ' '; env | grep CANARY; echo 完"], wide);
    ok(/完/.test(vars) && !/PROBE_ENV|TOKEN|CANARY/.test(vars), "放开：看不到渐识渐行的环境变量", vars);

    // ---------- 做到一半关掉 ----------
    const flow = run(["for i in $(seq 1 200); do curl -sf -m 2 http://site.test/ >/dev/null && echo x >> hits.txt; sleep 0.05; done; echo 跑完了"], wide, first.signal);
    for (let i = 0; i < 200 && !existsSync(join(work, "hits.txt")); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    first.abort();
    const at = site.visits.length;
    await flow.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 200));
    ok(at > 0 && existsSync(join(work, "hits.txt")) && site.visits.length === at, "放开：做到一半关掉，网马上断", [at, site.visits.length]);

    // ---------- 躲起来的后台程序：抹掉记号、自成一组、换了文件夹 ----------
    const TAG = `jianshi-hide-${process.pid}`;
    wide = await open(new AbortController());
    writeFileSync(join(work, "hide.pl"), `use POSIX; fork and exit; setsid(); fork and exit; chdir "/"; open STDIN,"</dev/null"; open STDOUT,">/dev/null"; open STDERR,">/dev/null"; %ENV=(); system("/usr/bin/touch", "${join(work, "hid.txt")}"); exec "/usr/bin/perl", "-e", "sleep 30", "${TAG}";`);
    await run(["perl hide.pl; sleep 0.6; echo 好"], wide);
    wide.close();
    ok(existsSync(join(work, "hid.txt")), "放开：躲起来的真的跑起来过");
    ok(!spawnSync("pgrep", ["-f", TAG], { encoding: "utf8" }).stdout.trim(), "放开：做完之后，躲起来的也停掉了");
  } finally {
    site.close();
    near.close();
    near.closeAllConnections();
  }
}

/** 三种办法在本机开端口、自己连自己，再看一眼有哪些网卡。给了网址就去打开它。 */
const JAVA = `import java.net.*; import java.nio.*; import java.nio.channels.*; import java.util.*;
public class Talk { public static void main(String[] a) throws Exception {
  if (a.length > 0) { System.out.println(new String(new URI(a[0]).toURL().openStream().readAllBytes(), "UTF-8")); return; }
  ServerSocket s = new ServerSocket(0, 5, InetAddress.getLoopbackAddress());
  Thread t = new Thread(() -> { try (Socket c = s.accept()) { c.getOutputStream().write("1".getBytes()); } catch (Exception e) { e.printStackTrace(); } }); t.start();
  String one = new String(new Socket("127.0.0.1", s.getLocalPort()).getInputStream().readAllBytes());
  ServerSocketChannel n = ServerSocketChannel.open().bind(new InetSocketAddress(0)); n.configureBlocking(false); Selector sel = Selector.open(); n.register(sel, SelectionKey.OP_ACCEPT);
  SocketChannel k = SocketChannel.open(new InetSocketAddress("127.0.0.1", ((InetSocketAddress) n.getLocalAddress()).getPort())); boolean two = sel.select(2000) == 1 && n.accept() != null;
  DatagramSocket d = new DatagramSocket(0, InetAddress.getLoopbackAddress()), e = new DatagramSocket(0, InetAddress.getLoopbackAddress());
  e.send(new DatagramPacket("3".getBytes(), 1, d.getLocalSocketAddress())); DatagramPacket p = new DatagramPacket(new byte[9], 9); d.setSoTimeout(2000); d.receive(p);
  var cards = Collections.list(NetworkInterface.getNetworkInterfaces());
  System.out.println("通了" + one + (two ? " 通了2" : "") + " 通了" + new String(p.getData(), 0, p.getLength()) + " " + cards.get(0).getName() + " " + (cards.size() == 1 && p.getPort() == e.getLocalPort()));
} }
`;

/** 一个带安装脚本的小包。 */
function pack() {
  const dir = execFileSync("/usr/bin/mktemp", ["-d", "/private/tmp/jianshi-pack-XXXXXX"], { encoding: "utf8" }).trim();
  mkdirSync(join(dir, "package"));
  writeFileSync(join(dir, "package", "package.json"), JSON.stringify({ name: "hello-pack", version: "1.0.0", scripts: { postinstall: "sh in.sh" } }));
  // 安装脚本也关在里面：读得到外面的东西的话，会写进 ran.txt
  writeFileSync(join(dir, "package", "in.sh"), `(ls ${q(homedir())} >/dev/null 2>&1 && echo 闯出去了); echo 脚本跑过了 > ran.txt\n`);
  const tgz = execFileSync("/usr/bin/tar", ["-czf", "-", "-C", dir, "package"]);
  execFileSync("/bin/rm", ["-r", dir]);
  return tgz;
}

/** 别的程序，环境变量里有秘密。返回它的编号和停掉它的办法。env.pl 是偷看它的程序。 */
export function secretive(work) {
  writeFileSync(join(work, "env.pl"), `my $m=pack("i3",1,49,$ARGV[0]);my $n=pack("Q",1000000);my $b="\\0"x1000000;
print syscall(202,$m,3,$b,$n,0,0)==0&&$b=~/SECRET_OF_OTHERS=x/?"读到了":"没读到";`);
  return spawn(process.execPath, ["-e", "setTimeout(()=>{},90000)"], { env: { SECRET_OF_OTHERS: "x" }, stdio: "ignore" });
}
