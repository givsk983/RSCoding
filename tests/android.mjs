// 安卓安装包：AI 打包好的，找得出来、交得到用户手里。打包本身不在这里试（要下载很多东西），Java 能不能开端口见 fakes/wide.mjs。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, openProject, start } from "./lib.mjs";

const { ok, end } = checker("安卓安装包");
const app = await start("android", 4572);
const folder = join(app.home, "记账");
mkdirSync(folder);
writeFileSync(join(folder, ".gitignore"), "build/\n");
writeFileSync(join(folder, "Main.java"), "一");
writeFileSync(join(app.home, "secret.apk"), "CANARY");
const { work } = await openProject(app, folder);
const DEBUG = "app/build/outputs/apk/debug";
/** 打包出一个安装包。at 是比现在早多少秒；不写就用文件真的时间，不要自己设，不然和刚写的代码落在同一毫秒里，分不出先后。 */
const build = (path, text, at = 0) => `{const p=cwd+"/${path}";fs.mkdirSync(p.replace(/[^/]*$/,""),{recursive:true});w("${path}","${text}");${at ? `const t=Date.now()/1000-(${at});fs.utimesSync(p,t,t)` : ""}}`;
const apk = (job) => job.job().turns.at(-1).apk;
const kept = (job) => join(job.dir, "out", "记账.apk");
const again = async (job, code) => { const n = job.job().turns.length; await job.act("continue", { text: `脚本:${code}` }); await job.until(({ status, turns }) => turns.length > n && status === "ready"); };

const one = await work(`w("Main.java","二");${build(`${DEBUG}/app-debug.apk`, "新的")}${build(`${DEBUG}/old.apk`, "旧的旧的", 60)}${build("app/build/outputs/apk/androidTest/debug/t.apk", "检查用的", -5)}${build("app/build/intermediates/apk/x.apk", "半成品", -5)}`);
ok(apk(one)?.size === 6 && apk(one).stale === false && readFileSync(kept(one), "utf8") === "新的", "找得到最新的那一个，名字换成项目的", [apk(one), one.job().status, one.job().error, one.job().turns.at(-1).summary]);
ok(one.job().changes.map(({ path }) => path).join() === "Main.java", "不算进改动", one.job().changes);
ok(await one.act("apk") === null && readFileSync(join(app.home, "open.log"), "utf8").trim() === `-R ${kept(one)}`, "在访达里选中它");
await again(one, 'w("README.md","说明")');
ok(apk(one)?.stale === false, "只改了说明，不算旧");
await again(one, 'w("Main.java","三")');
ok(apk(one)?.stale === true, "打包之后又改了代码，说得出来");
ok(await one.act("apply") === null && !existsSync(join(folder, "app")), "采用时不会带进项目");
await one.until(({ status }) => status === "applied");
ok(await one.act("apk") === null, "采用之后还拿得到");
await again(one, 'w("a.txt","1")');
ok(!apk(one) && (await one.act("apk"))?.error === "job_missing", "换了新的副本、没有再打包，就没有");

// 链接不跟着走，不然就把外面的文件交出去了
const two = await work(`fs.mkdirSync(cwd+"/${DEBUG}",{recursive:true});fs.symlinkSync(${JSON.stringify(join(app.home, "secret.apk"))},cwd+"/${DEBUG}/app.apk");fs.mkdirSync(cwd+"/b/build",{recursive:true});fs.symlinkSync(${JSON.stringify(app.home)},cwd+"/b/build/l")`);
ok(!apk(two) && !existsSync(join(two.dir, "out")), "是链接的不要", apk(two));
// 项目里本来就放着的，不是这次打包的
const three = await work('fs.mkdirSync(cwd+"/libs");w("libs/a.apk","x")');
ok(!apk(three), "不在 build 里的不算");
ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
end();
