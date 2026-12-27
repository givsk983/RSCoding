import { chmodSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** 正在运行的这份渐识渐行所在的文件夹。装成 app 后，它在 app 里面。 */
const root = join(import.meta.dirname, "..");
/** 渐识渐行的源代码所在的文件夹。装成 app 后，由外壳告诉我们。 */
export const sourceDir = process.env.JIANSHI_SOURCE ?? root;

export const publicDir = join(root, "public");
/** Mac 上放在系统给 app 存数据的地方，用 app 打开和用“启动.command”打开是同一份。 */
export const dataDir = process.env.JIANSHI_DATA_DIR
  ?? (process.platform === "darwin" ? join(homedir(), "Library", "Application Support", "jianshi", "data") : join(root, "data"));
/** 空文件夹：调用 Claude Code 时从这里启动，避免它看到项目里的文件。 */
export const emptyDir = join(dataDir, "empty");

/** 让 AI 动手时，每个任务的副本放在这里。 */
export const jobsDir = join(dataDir, "jobs");
/** 每个项目的历史版本，放在渐识渐行自己的 git 仓库里。 */
export const projectsDir = join(dataDir, "projects");
/** 聊天数据的自动备份。 */
export const backupsDir = join(dataDir, "backups");
/** 给副本装依赖时，npm 下载过的包。 */
export const npmCacheDir = join(dataDir, "npm-cache");
/** 给副本装 Python 的依赖时，pip 下载过的包。 */
export const pipCacheDir = join(dataDir, "pip-cache");
/** 讨论前给 AI 看的临时副本，看完就删。 */
export const looksDir = join(dataDir, "looks");

mkdirSync(emptyDir, { recursive: true });
// 聊天记录和登录凭证只允许当前用户读取。
chmodSync(dataDir, 0o700);
