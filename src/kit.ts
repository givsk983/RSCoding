// “放开干活”时，电脑上的哪些工具能用。只列放程序的地方，都只许看、不许改；个人文件夹里别的地方照旧锁着。
// 例如 ~/.cargo 里只放开 bin，因为旁边的 credentials.toml 是用户的登录。加新的之前，先看看那个文件夹里有没有这类东西。
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** 给所有用户装的。Homebrew 只放开程序：它的 var 里有数据库的数据，etc 里的设置可能写着密码。 */
const SHARED = [
  ...["/opt/homebrew", "/usr/local"].flatMap((dir) => ["bin", "sbin", "include", "share", "lib", "Cellar", "opt", "Caskroom", "Frameworks"].map((name) => join(dir, name))),
  "/opt/homebrew/etc/openssl@3", "/opt/homebrew/etc/ca-certificates",
  "/Library/Developer/CommandLineTools", "/Library/Developer/PrivateFrameworks", "/Library/Developer/Toolchains",
  "/Library/Java/JavaVirtualMachines", "/Applications/Xcode.app", "/Applications/Android Studio.app",
];
/** 装在个人文件夹里的。 */
const OWN = ["Library/Android/sdk", "Library/Java/JavaVirtualMachines", ".local/toolchains", ".local/share/uv/python", ".rustup", ".cargo/bin"];
/** 混在别的东西里、只放开这一个文件的。 */
const SINGLE = [".local/bin/uv", ".local/bin/uvx"];

const SDK = "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk";

const inside = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((name) => !name.startsWith(".")).sort().map((name) => join(dir, name)) : []);
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return undefined; // 没有装，或者是断了的链接
  }
};

/** 能上网就要的：装依赖时，有的包要在这台电脑上现编译。 */
const BASIC = {
  // 平时由 xcrun 去找，它要用的系统服务没有放开。
  ...(existsSync(SDK) && { SDKROOT: SDK }),
};
/** 只能上网、没有打开“放开干活”时用的：不多放开任何一个文件夹。 */
export const noKit = { read: [] as string[], links: [] as string[], bins: [] as string[], env: BASIC as Record<string, string> };

/** keep 是渐识渐行为这个项目准备的文件夹，工具要存的东西都放在那里。 */
export function findKit(keep: string): typeof noKit {
  const home = homedir();
  const own = (path: string) => join(home, path);
  const folders = [...SHARED, ...OWN.map(own)].filter(existsSync);
  const files = SINGLE.map(own).filter(existsSync);
  const sdk = own("Library/Android/sdk");
  const javas = [
    ...["/Library/Java/JavaVirtualMachines", own("Library/Java/JavaVirtualMachines"), own(".local/toolchains")].flatMap(inside).map((dir) => join(dir, "Contents", "Home")),
    "/Applications/Android Studio.app/Contents/jbr/Contents/Home",
  ].filter((dir) => existsSync(join(dir, "bin", "java")));
  const bins = [
    ...["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"], own(".cargo/bin"),
    ...javas.slice(0, 1).map((dir) => join(dir, "bin")), ...inside(own(".local/toolchains")).map((dir) => join(dir, "bin")), ...inside(own(".local/share/uv/python")).map((dir) => join(dir, "bin")),
    ...["platform-tools", "cmdline-tools/latest/bin"].map((name) => join(sdk, name)),
  ].filter(existsSync);
  return {
    /** 能看的文件夹和单个的文件，都是真实的位置。 */
    read: [...new Set([...folders, ...files].flatMap((path) => [path, real(path) ?? path]))].filter((path) => !`${home}/`.startsWith(`${path}/`)), // 万一是指向整个个人文件夹的链接，不放开
    /** 要放进 bin 文件夹的单个程序。 */
    links: files,
    bins,
    env: {
      ...(javas[0] && { JAVA_HOME: javas[0] }),
      ...(existsSync(sdk) && { ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk }),
      ...(existsSync(own(".rustup")) && { RUSTUP_HOME: own(".rustup") }),
      ANDROID_USER_HOME: join(keep, ".android"),
      // Gradle 打包完就退出，不留在后台占内存，也不会占着缓存不让同一个项目的另一件事用；同时只做两样，免得把电脑拖慢。
      GRADLE_OPTS: "-Dorg.gradle.daemon=false -Dorg.gradle.workers.max=2 -Dorg.gradle.vfs.watch=false",
      ...BASIC,
    },
  };
}
