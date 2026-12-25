// 打包成“渐识.app”，装进“应用程序”。双击“打包.command”就会运行这里。
// 后面跟一个文件夹路径时，只放到那里，不安装，用来试。
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packager } from "@electron/packager";

const NAME = "渐识";
const source = join(import.meta.dirname, "..");
const target = join(process.argv[2] ?? "/Applications", `${NAME}.app`);

const isOpen = () => {
  try {
    return Boolean(execFileSync("pgrep", ["-f", `${target}/Contents/MacOS/`], { encoding: "utf8" }).trim());
  } catch {
    return false; // 没找到时 pgrep 会报错
  }
};
if (isOpen()) {
  console.error(`${NAME}还开着。先退出${NAME}（Command + Q），再双击一次“打包.command”。`);
  process.exit(1);
}

// 只带运行要用的文件。聊天记录和登录凭证在 data 里，绝不能打包进去。
const wanted = /^\/(package\.json|(src|public)(\/.*)?|desktop(\/main\.js)?)$/;
const reason = "你选了这里的项目文件夹时，AI 要先复制一份才能看和修改。";

const temp = mkdtempSync(join(tmpdir(), "jianshi-build-"));
try {
  console.log("正在打包…");
  const [built] = await packager({
    dir: source, out: temp, name: NAME, platform: "darwin", arch: process.arch,
    appBundleId: "local.jianshi.app", icon: join(import.meta.dirname, "icon.icns"),
    ignore: (path) => path !== "" && !wanted.test(path.normalize("NFC")), prune: false, asar: true, quiet: true,
    extendInfo: { CFBundleDevelopmentRegion: "zh_CN" },
    usageDescription: { DesktopFolder: reason, DocumentsFolder: reason, DownloadsFolder: reason, RemovableVolumes: reason, NetworkVolumes: reason },
    afterCopy: [async ({ buildPath }) => {
      const file = join(buildPath, "package.json");
      const { name, version, type, main } = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ name, version, type, main, source }));
    }],
  });
  const app = join(built, `${NAME}.app`);
  // 只在这台电脑上用，没有苹果开发者账号，所以用本机签名。
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "pipe" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "pipe" });
  if (existsSync(target)) rmSync(target, { recursive: true });
  execFileSync("ditto", [app, target]);
  console.log(`好了：${target}`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
