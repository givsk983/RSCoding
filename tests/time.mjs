// 做完的事用了多久：只算 AI 在干活的时间，停下来等用户的不算；关掉再打开还在。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, openProject, start } from "./lib.mjs";

const { ok, end } = checker("用时");
let app = await start("time", 4510);
const folder = join(app.home, "项目");
mkdirSync(folder);
writeFileSync(join(folder, "a.txt"), "一\n");
const { work, B } = await openProject(app, folder);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const busy = (ms) => `await sleep(${ms});`;
const saved = async (id) => (await app.get(B)).jobs.find((job) => job.id === id).spent;

const one = await work(`${busy(1500)}say2('【要问你】{"question":"要哪种？","options":[]}')`);
const asked = one.job().spent;
ok(one.job().asking && asked >= 1500, "停下来问之前干的时间记上了", asked);
await wait(4000);
ok(await saved(one.id) === asked, "等回答的时候不走", await saved(one.id));
const began = Date.now();
await one.act("continue", { text: `脚本:${busy(1000)}` });
await one.until(({ status, turns }) => status === "ready" && turns.length === 2);
const took = Date.now() - began;
const total = one.job().spent;
ok(total >= asked + 1000 && total <= asked + took + 100, "接着做的加在一起，中间等的不算", { asked, took, total });

// 做到一半关掉程序
const two = await work(busy(15000), undefined, {}, false);
await wait(1500);
await app.stop();
app = await start("time", 4510, { data: app.dir });
ok(await saved(one.id) === total, "关掉再打开还看得到", await saved(one.id));
ok(await saved(two.id) >= 1400, "做到一半关掉的，之前干的也记着", await saved(two.id));
ok(!/Error/.test(app.log()), "后台无报错", app.log());
await app.stop();
end();
