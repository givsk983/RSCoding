// 让 Java 的程序在没有网络的隔离里也跑得起来，主要是为了用 Gradle 打包安卓 app。
// Gradle 一启动就在本机开端口，几个 Java 程序互相说话。隔离没有为它放开什么，而是和 Node 的程序一样，把端口换成副本专用的管道（见 java-guard.c）。
// 换的办法是让 Java 启动时先加载一个小程序。它要在这台电脑上编译，用 Apple 命令行工具里的 clang，编译一次一直用。没装就照旧跑不了 Gradle。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./paths.ts";

const TOOLS = "/Library/Developer/CommandLineTools";
const CLANG = join(TOOLS, "usr", "bin", "clang");
const HOME = "jdk"; // 摆在 bin 里的那一份叫这个名字

/** 编译好的那个文件。放在渐识渐行的数据里，AI 碰不到；源代码变了就重新编译。编译不了是 undefined。 */
function build(): string | undefined {
  const code = readFileSync(join(import.meta.dirname, "java-guard.c")); // 装成 app 后，源代码打包在一个文件里，clang 读不到，所以读出来再给它
  const dir = join(dataDir, "tools");
  const name = `java-guard-${createHash("sha256").update(code).digest("hex").slice(0, 12)}.dylib`;
  const file = join(dir, name);
  if (existsSync(file)) return file;
  if (!existsSync(CLANG)) return undefined;
  mkdirSync(dir, { recursive: true });
  const temp = mkdtempSync(join(dir, "build-"));
  try {
    execFileSync(CLANG, ["-dynamiclib", "-O2", "-isysroot", join(TOOLS, "SDKs", "MacOSX.sdk"), "-x", "c", "-", "-o", join(temp, name)], {
      input: code, env: { PATH: "/usr/bin:/bin", TMPDIR: temp }, stdio: ["pipe", "ignore", "pipe"], timeout: 60_000,
    });
    for (const old of readdirSync(dir)) if (old.startsWith("java-guard-")) rmSync(join(dir, old), { force: true });
    renameSync(join(temp, name), file);
    return file;
  } catch (error) {
    console.error(error); // 没有它，别的照常，只是 Gradle 跑不了
    return undefined;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/**
 * 在 bin 里摆一份 JAVA_HOME：除了 java 那一个，都是指向 real 的链接；java 先加载换管道的小程序，再启动真的。bin 要是 AI 写不了的文件夹。
 * 返回它的位置。没装 Java、或者编译不了时，返回 real。
 */
export function layJava(bin: string, real: string | undefined): string | undefined {
  const guard = real && build();
  if (!guard) return real;
  const home = join(bin, HOME);
  mkdirSync(join(home, "bin"), { recursive: true });
  for (const name of readdirSync(real)) if (name !== "bin") symlinkSync(join(real, name), join(home, name));
  for (const name of readdirSync(join(real, "bin"))) if (name !== "java") symlinkSync(join(real, "bin", name), join(home, "bin", name));
  copyFileSync(guard, join(home, "guard.dylib"));
  const quote = (path: string) => `'${path.replaceAll("'", "'\\''")}'`;
  // 这个环境变量经过系统自带的程序（例如 sh）就会被系统去掉，所以要在启动 java 之前才设。
  writeFileSync(join(home, "bin", "java"), `#!/bin/sh\nexec /usr/bin/env DYLD_INSERT_LIBRARIES=${quote(join(home, "guard.dylib"))} ${quote(join(real, "bin", "java"))} "$@"\n`, { mode: 0o755 });
  symlinkSync(join(home, "bin", "java"), join(bin, "java"));
  return home;
}

/** 让 Java 上网走转接，它不看平时那几个环境变量。who 是转接要的名字和口令。这几样也可以是命令行里的变量，例如 $PORT。 */
export const javaProxy = (host: string, port: string, who?: { name: string; word: string }): string[] => [
  ...["http", "https"].flatMap((kind) => [
    `-D${kind}.proxyHost=${host}`, `-D${kind}.proxyPort=${port}`, ...(who ? [`-D${kind}.proxyUser=${who.name}`, `-D${kind}.proxyPassword=${who.word}`] : []),
  ]),
  ...(who ? ["-Djdk.http.auth.tunneling.disabledSchemes="] : []), // 默认不肯把口令交给代理
  "-Dhttp.nonProxyHosts=localhost|127.*|[::1]",
];
/** 个人文件夹和临时文件夹：Java 也不认 HOME 和 TMPDIR。 */
export const javaPlaces = (home: string, temp: string): string[] => [`"-Duser.home=${home}"`, `"-Djava.io.tmpdir=${temp}"`];
