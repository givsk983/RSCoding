// Python 项目：用这台电脑上的哪个 Python、要装什么、怎么打开它的网页。装在副本的 .venv 里，装和运行都在隔离里（见 deps.ts、preview.ts）。
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";

export interface Python {
  /** 程序本身，真实的位置。 */
  file: string;
  /** 它自己的文件夹，运行时要读。只有程序，没有用户的东西。 */
  home: string;
  /** python3、pip3 这些命令在哪个文件夹。 */
  bin: string;
  /** 3.12 就是 12。 */
  minor: number;
  /** 自带的 pip 是哪一版，例如 26.3。 */
  pip: number;
}

const TOOLS = "/Library/Developer/CommandLineTools";
const list = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort().map((name) => join(dir, name)) : []);

function describe(link: string): Python | undefined {
  try {
    const file = realpathSync(link);
    const minor = Number(basename(file).match(/^python3\.(\d+)$/)?.[1]);
    const root = dirname(dirname(file));
    const [wheel = ""] = readdirSync(join(root, "lib", `python3.${minor}`, "ensurepip", "_bundled")).filter((name) => name.startsWith("pip-"));
    const pip = Number(wheel.match(/^pip-(\d+\.\d+)/)?.[1]);
    return minor && pip ? { file, home: file.startsWith(TOOLS) ? TOOLS : root, bin: dirname(file), minor, pip } : undefined;
  } catch {
    return undefined; // 没有装，或者装得不全
  }
}

/** 这台电脑上最新的 Python：uv 装的、Homebrew 装的、官网下载的；都没有就用 Apple 命令行工具里的，那个比较旧。 */
export function findPython(): Python | undefined {
  const found = [
    ...list(join(homedir(), ".local", "share", "uv", "python")).filter((dir) => /cpython-3\.\d+\.\d+-/.test(dir)).map((dir) => join(dir, "bin", "python3")), // 只要正式版，不要 3.15.0a1 这样的
    ...["/opt/homebrew/opt", "/usr/local/opt"].flatMap(list).filter((dir) => /\/python@3\.\d+$/.test(dir)).map((dir) => join(dir, "bin", `python${dir.split("@")[1]}`)),
    ...list("/Library/Frameworks/Python.framework/Versions").filter((dir) => /\/3\.\d+$/.test(dir)).map((dir) => join(dir, "bin", "python3")),
    ...list(join(TOOLS, "Library", "Frameworks", "Python3.framework", "Versions")).filter((dir) => /\/3\.\d+$/.test(dir)).map((dir) => join(dir, "bin", "python3")),
  ].map(describe).filter((one) => one !== undefined);
  return found.sort((a, b) => b.minor - a.minor)[0];
}

/** 新选版本时，只挑这个时间之前发布的。旧的 pip 不会，就按平时那样选。 */
const before = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().replace(/\.\d+Z$/, "Z");
/** pip 的设置，写成环境变量。days 是只挑发布满几天的版本。 */
export const pipEnv = ({ pip }: Python, days: number): Record<string, string> => ({
  PIP_DISABLE_PIP_VERSION_CHECK: "1", PIP_NO_INPUT: "1",
  // pip 默认请系统帮忙核对网站的证书，那个服务没有放开（见 sandbox.ts）。让它用自己带的那一份。旧的 pip 本来就是这样，也不认这个设置。
  ...(pip >= 24.2 && { PIP_USE_DEPRECATED: "legacy-certs" }),
  ...(pip >= 26 && { PIP_UPLOADED_PRIOR_TO: before(days) }),
});

// ---------- 要装什么 ----------

/** 读副本里的一个文件。AI 能在副本里放链接，所以只认普通文件。 */
const read = (path: string) => (lstatSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path, "utf8") : undefined);

/** 只写了名字和版本的，例如 flask>=3,<4、uvicorn[standard]==0.30 ; python_version > "3.8"，后面可以跟着 --hash。写了网址、文件、git 的都不算。 */
const PLAIN = /^[a-z0-9][\w.-]*\s*(\[[\w\s,.-]*\])?\s*(\(?(\s*(===|[<>=!~]=|[<>])\s*[\w.*+!-]+\s*,?)*\s*\)?)?\s*(;[^;]*?)?(\s+--hash=\w+:[0-9a-f]+)*$/i;
/** 一个依赖的名字，写成统一的样子：大小写、点、下划线都当作一样。 */
export const nameOf = (line: string) => line.match(/^[\w.-]+/)![0].toLowerCase().replace(/[-_.]+/g, "-");

/** 一份 requirements.txt 里的每一条，连同它引用的别的几份。写法不平常的，返回 undefined。 */
function linesOf(work: string, file: string, seen = new Set<string>()): string[] | undefined {
  const path = join(work, file);
  if (!path.startsWith(work + sep) || seen.size > 20) return undefined;
  if (seen.has(path)) return [];
  seen.add(path);
  const text = read(path);
  if (text === undefined || !realpathSync(path).startsWith(realpathSync(work) + sep)) return undefined; // 经过链接跑到了外面的，不看
  const all: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, "").replace(/\\\r?\n/g, " ").split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const [, other] = line.match(/^(?:-r|--requirement)[\s=]*(.+)$/) ?? [];
    const more = other ? linesOf(work, join(dirname(file), other), seen) : PLAIN.test(line) ? [line] : undefined;
    if (!more) return undefined;
    all.push(...more);
  }
  return all;
}

/** pyproject.toml 里 [project] 的 dependencies。只认平常的写法；没有写是空的，看不懂是 undefined。 */
function projectLines(text: string): string[] | undefined {
  const part = text.replace(/\r/g, "").match(/^\[project\][^\n]*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m)?.[1] ?? "";
  const start = part.match(/^dependencies\s*=\s*\[/m);
  if (!start) return [];
  const all: string[] = [];
  let rest = part.slice(start.index! + start[0].length);
  for (;;) {
    rest = rest.replace(/^(\s|,|#[^\n]*)+/, "");
    if (rest.startsWith("]")) return all;
    const [whole, , line] = rest.match(/^(["'])((?:(?!\1)[^\\\n])*)\1/) ?? [];
    if (whole === undefined || !PLAIN.test(line.trim())) return undefined;
    all.push(line.trim());
    rest = rest.slice(whole.length);
  }
}

export interface PythonWants {
  /** 要装的每一条。 */
  lines: string[];
  /** 还不支持的：别的工具的名字，或者 spec，是有的写法不平常。 */
  why?: string;
}

/** 这个文件夹要装哪些 Python 依赖。不是 Python 项目就是 undefined。 */
function wantsOf(work: string): PythonWants | undefined {
  if (read(join(work, "requirements.txt")) !== undefined) {
    const lines = linesOf(work, "requirements.txt");
    return lines ? { lines } : { lines: [], why: "spec" };
  }
  const project = read(join(work, "pyproject.toml"));
  if (project !== undefined && /^\[project\]/m.test(project)) {
    const lines = projectLines(project);
    return lines ? { lines } : { lines: [], why: "spec" };
  }
  if (project !== undefined && /^\[tool\.poetry\.dependencies\]/m.test(project)) return { lines: [], why: "Poetry" };
  if (read(join(work, "Pipfile")) !== undefined) return { lines: [], why: "Pipenv" };
  return project === undefined ? undefined : { lines: [] };
}

// ---------- 怎么打开 ----------

/** 常见的入口，先看哪个。 */
const ENTRIES = ["app.py", "main.py", "server.py", "streamlit_app.py", "web.py", "run.py", "wsgi.py", "asgi.py", "index.py"];
/** 代码里用了这些，就是一个网页程序。 */
const WEB = /^\s*(?:from|import)\s+(flask|quart|fastapi|starlette|litestar|sanic|bottle|tornado|aiohttp|dash|gradio|nicegui|cherrypy|falcon|uvicorn|waitress|http\.server|socketserver|wsgiref|streamlit)\b/m;

/** 开网页的那条命令，交给 /bin/sh 运行，$PORT 是端口。认不出来就是 null。 */
function startOf(work: string): string | null {
  const said = read(join(work, "Procfile"))?.match(/^web:\s*(\S.*)$/m)?.[1].trim();
  if (said) return said;
  // 数据库的文件多半没有放进项目，先照代码建一个空的，只在这份副本里。
  if (/django/.test(read(join(work, "manage.py")) ?? "")) return "python3 manage.py migrate --noinput && python3 manage.py runserver --noreload $PORT";
  for (const file of ENTRIES) {
    const code = read(join(work, file));
    const kind = code?.match(WEB)?.[1];
    if (!kind) continue;
    if (/^\s*(from|import)\s+streamlit\b/m.test(code!)) return `python3 -m streamlit run ${file}`;
    const module = file.slice(0, -3);
    const [, app] = code!.match(/^(\w+)\s*(?::[^=\n]+)?=\s*(?:\w+\.)?(?:FastAPI|Starlette|Flask|Quart|Litestar)\(/m) ?? [];
    // 自己会开起来的，照它写的来；只写了一个 app 的，替它开。
    if (!app || /^if\s+__name__\s*==/m.test(code!) || /^\s*(uvicorn|app)\.run\(/m.test(code!)) return `python3 ${file}`;
    return kind === "flask" ? `python3 -m flask --app ${module}:${app} run --port $PORT` : `python3 -m uvicorn ${module}:${app} --port $PORT`;
  }
  return null;
}

/** 看这个文件夹是不是 Python 项目：要装什么，用哪条命令开网页。不是就返回 undefined。listed 是有没有写依赖的清单。 */
export function lookAtPython(work: string): (PythonWants & { start: string | null; listed: boolean }) | undefined {
  const wants = wantsOf(work);
  const start = startOf(work);
  return wants || start ? { ...(wants ?? { lines: [] }), start, listed: Boolean(wants) } : undefined;
}

/** .venv 里装着哪些包：名字和版本。只看文件夹的名字，不运行里面的东西。 */
export function installedIn(venv: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const dir of list(join(venv, "lib")).filter((one) => /\/python3\.\d+$/.test(one))) {
    for (const path of list(join(dir, "site-packages"))) {
      const [, name, version] = basename(path).match(/^(.+?)-([^-]+)\.dist-info$/) ?? [];
      if (name) found.set(nameOf(name), version);
    }
  }
  return found;
}
