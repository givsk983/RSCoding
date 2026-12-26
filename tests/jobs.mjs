import {start,checker} from "./lib.mjs";import {mkdirSync as mk,writeFileSync as w,readFileSync as r,existsSync as ex,readdirSync,chmodSync,statSync,realpathSync,symlinkSync} from "node:fs";
const {ok,end}=checker("动手：采用和撤销"),a=await start("job1",4411),M="claude-sonnet-5-6",wait=ms=>new Promise(r=>setTimeout(r,ms));
const F=a.home+"/项目 一";mk(F+"/sub/深",{recursive:true});mk(F+"/node_modules/y",{recursive:true});mk(F+"/data");mk(F+"/.git");
w(F+"/index.html","<h1>旧标题</h1>\n<p>保留</p>\n");w(F+"/old.txt","要删的\n");w(F+"/sub/深/说明.txt","说明\n");w(F+"/node_modules/y/i.js","1");w(F+"/data/私密.db","secret");w(F+"/.env","KEY=1");w(F+"/run.command","#!/bin/sh\n");chmodSync(F+"/run.command",0o755);w(F+"/.gitignore","data/\n");w(F+"/.git/config","[core]\n\tfsmonitor = touch "+a.home+"/pwned\n");mk(a.home+"/outside");w(a.home+"/outside/x.txt","外面");symlinkSync(a.home+"/outside",F+"/链接");
const snap=()=>JSON.stringify(readdirSync(F,{recursive:true}).filter(f=>statSync(F+"/"+f).isFile()).sort().map(f=>[f,r(F+"/"+f,"utf8"),statSync(F+"/"+f).mode])),before=snap();
const {id}=await a.json("/api/boards",{topic:"测试"});const B=`/api/boards/${id}`;let s=await a.json(B+"/ideas",{text:"换标题",note:"改成新的"});const idea=s.ideas[0].id;
let q=await a.post(B+"/jobs",{idea,model:M});ok(q.status===409&&(await q.json()).error==="no_folder","没选文件夹");
s=await a.json(B+"/folder");ok(s.board.folder===null,"取消选择");for(const bad of ["/",a.home,a.home+"/Desktop","/usr/lib",a.dir,a.home+"/.ssh",F+"/index.html","/不存在"]){mk(a.home+"/Desktop",{recursive:true});mk(a.home+"/.ssh",{recursive:true});w(a.home+"/pick",bad+"\n");q=await a.post(B+"/folder");ok(q.status===409&&(await q.json()).error==="bad_folder","拒绝 "+bad)}
w(a.home+"/pick",F+"/\n");s=await a.json(B+"/folder");ok(s.board.folder===realpathSync(F),"选好",s.board);
ok((await a.post(B+"/jobs",{idea,model:"gemini-4-carbon",effort:"max"})).status===400,"没有的强度不能动手");ok((await a.post(B+"/jobs",{idea:"x",model:M})).status===404,"没有这条点子");
const W=await a.watch(id);const go=async(path,body)=>{const x=await a.post(B+path,body);return x.ok?null:await x.json()};
await go("/jobs",{idea,model:M,text:"标题要大"});s=await W.until(d=>d.jobs[0]&&d.jobs[0].status!=="running");let j=s.jobs[0];
ok(j.status==="ready",  "做完等你看",j);ok(j.changes.map(c=>c.kind[0]+":"+c.path).sort().join("|")===["m:.gitignore","m:index.html","d:old.txt","a:新文件.txt","a:a/b/c.js"].sort().join("|"),"改动清单（不含 .env、node_modules，AI 改 .gitignore 也藏不住）",j.changes);
ok(s.ideas[0].status==="doing","点子变在做");ok(snap()===before,"采用前项目一个字都没变");ok(!ex(a.home+"/pwned"),"没有执行项目 git 配置里的命令");
const wd=a.dir+"/jobs/"+j.id+"/work";const copied=readdirSync(a.dir+"/jobs/"+j.id+"/base",{recursive:true}).join();ok(!/私密|node_modules|\.env|链接|\.git\//.test(copied)&&copied.includes("说明.txt"),"密钥、忽略的、链接都没复制",copied);
const steps=W.all.filter(e=>e.type==="jobs").flatMap(e=>e.jobs[0]?.steps??[]);ok(steps.some(x=>x.kind==="edit"&&x.detail==="index.html"),"进度",steps);
const call=a.calls().find(c=>c.args.includes("--permission-mode")),set=JSON.parse(call.args[call.args.indexOf("--settings")+1]);ok(call.args[call.args.indexOf("--permission-mode")+1]==="auto"&&set.sandbox.enabled&&set.sandbox.failIfUnavailable&&set.sandbox.filesystem.denyRead.includes("/Users")&&set.sandbox.filesystem.allowRead[0]===wd&&set.permissions.blockReadsOutsideWorkingDirectories&&set.permissions.blockWritesOutsideWorkingDirectories,"限制都带上了");ok(JSON.parse(call.text).request==="标题要大","补充要求");
let d=(await a.json(`${B}/jobs/${j.id}/diff`,{path:"index.html"})).diff;ok(d.includes("-<h1>旧标题</h1>")&&d.includes("+<h1>新标题</h1>")&&d.startsWith("@@"),"对比",d);ok((await a.json(`${B}/jobs/${j.id}/diff`,{path:"新文件.txt"})).diff.includes("+第一版"),"新文件对比");ok((await a.json(`${B}/jobs/${j.id}/diff`,{path:"../../x"})).error==="job_missing","不能看清单外的文件");
ok((await go("/jobs",{idea,model:M}))?.error==="job_pending","没处理完不能再交");
// 用户自己打开副本乱动，不影响要采用的内容
await go(`/jobs/${j.id}/reveal`);ok(r(a.home+"/open.log","utf8").trim()===wd,"打开副本");w(wd+"/index.html","乱改");
// 再改改
await go(`/jobs/${j.id}/continue`,{text:"再来"});w(wd+"/index.html","<h1>新标题</h1>\n<p>保留</p>\n");s=await W.until(d=>d.jobs[0].status==="ready"&&d.jobs[0].turns.length===2);j=s.jobs[0];ok((await a.json(`${B}/jobs/${j.id}/diff`,{path:"新文件.txt"})).diff.includes("+第二版"),"再改后更新");const c2=JSON.parse(a.calls().at(-1).text);ok(c2.request==="再来"&&!c2.earlier&&!c2.task&&!c2.interrupted,"接着上次的对话做，不用再交代一遍",c2);
// 冲突：有一个文件后来变过，就什么都不动
w(F+"/old.txt","我后来改的\n");const mid=snap();let e=await go(`/jobs/${j.id}/apply`);ok(e?.error==="job_conflict"&&e.files.join()==="old.txt","发现冲突",e);ok(snap()===mid,"冲突时什么都没改");w(F+"/old.txt","要删的\n");
w(F+"/新文件.txt","我自己建的");e=await go(`/jobs/${j.id}/apply`);ok(e?.files?.join()==="新文件.txt","不覆盖你新建的同名文件",e);(await import("node:fs")).rmSync(F+"/新文件.txt");
const both=await Promise.all([go(`/jobs/${j.id}/apply`),go(`/jobs/${j.id}/apply`)]);ok(both.filter(x=>x===null).length===1,"连点两次只采用一次",both);
s=await W.until(d=>d.jobs[0].status==="applied");ok(r(F+"/index.html","utf8").includes("新标题")&&!ex(F+"/old.txt")&&r(F+"/a/b/c.js","utf8")==="1"&&r(F+"/.env","utf8")==="KEY=1"&&r(F+"/data/私密.db","utf8")==="secret","采用后的内容");ok(s.ideas[0].status==="done","点子变做完");
w(F+"/index.html","采用后我又改了");e=await go(`/jobs/${j.id}/undo`);ok(e?.files?.join()==="index.html"&&r(F+"/index.html","utf8")==="采用后我又改了","撤销不会弄丢你后来的改动",e);w(F+"/index.html","<h1>新标题</h1>\n<p>保留</p>\n");
ok(await go(`/jobs/${j.id}/undo`)===null&&snap()===before&&!ex(F+"/a"),"撤销后和最初一模一样，不留空文件夹");s=await W.until(d=>d.jobs[0].status==="ready");
ok(await go(`/jobs/${j.id}/apply`)===null&&await go(`/jobs/${j.id}/dismiss`)===null,"再采用并收起");s=await W.until(d=>!d.jobs.length);ok(!ex(a.dir+"/jobs/"+j.id),"副本已清理");ok(!/Error/.test(a.log()),"后台无报错",a.log());W.close();await a.stop();end();
