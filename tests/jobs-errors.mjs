import {start,checker} from "./lib.mjs";import {mkdirSync as mk,writeFileSync as w,readFileSync as r,existsSync as ex,readdirSync,rmSync,symlinkSync} from "node:fs";
const {ok,end}=checker("动手：出错和中断"),a=await start("job2",4412),M="claude-opus-5-6",wait=ms=>new Promise(r=>setTimeout(r,ms));
const F=a.home+"/p";mk(F+"/sub/深",{recursive:true});w(F+"/index.html","旧标题");w(F+"/sub/深/说明.txt","说明");mk(a.home+"/outside");w(a.home+"/outside/x.txt","外面");w(a.home+"/pick",F);
const {id}=await a.json("/api/boards",{topic:"t"}),B=`/api/boards/${id}`;for(const text of ["一","二","三","四","五","六"])await a.post(B+"/ideas",{text});let s=await a.json(B+"/folder");const I=s.ideas.map(i=>i.id);
let W=await a.watch(id);const go=async(p,b)=>{const x=await a.post(B+p,b);return x.ok?null:await x.json()},idle=d=>d.jobs.length&&d.jobs.every(j=>j.status!=="running");
await go("/jobs",{idea:I[0],model:M,text:"慢"});await W.until(d=>d.jobs[0]?.steps.length>1);ok((await go("/jobs",{idea:I[0],model:M}))?.error==="job_pending","同一条点子不能派两次");
const t=Date.now();await go(`/jobs/${W.data.jobs[0].id}/stop`);s=await W.until(idle);ok(s.jobs[0].status==="stopped"&&s.jobs[0].error===null&&Date.now()-t<3000,"能停",s.jobs[0]);ok((await go(`/jobs/${s.jobs[0].id}/apply`))?.error==="job_changed","停下的不能采用");
await go(`/jobs/${s.jobs[0].id}/continue`,{text:""});s=await W.until(d=>d.jobs[0].turns.length===2&&idle(d));ok(s.jobs[0].status==="ready"&&s.jobs[0].changes.length>0,"停下后接着做",s.jobs[0]);await go(`/jobs/${s.jobs[0].id}/discard`);s=await W.until(d=>!d.jobs.length);ok(s.ideas[0].status==="todo"&&!readdirSync(a.dir+"/jobs").length,"不要了：点子回到要做，副本删掉");
await go("/jobs",{idea:I[1],model:M,text:"到上限"});s=await W.until(idle);
// 到了一次的上限，自动接着原来那段对话做，用户看到的还是一次
const legs=n=>a.calls().filter(c=>c.args.includes("--permission-mode")).slice(-n),L=legs(2),sid=c=>c.args[c.args.indexOf("--resume")+1],fresh=c=>c.args[c.args.indexOf("--session-id")+1];
ok(s.jobs[0].status==="ready"&&s.jobs[0].turns.length===1&&s.jobs[0].changes.some(c=>c.path==="half.txt"),"到了次数上限，自动接着做完",s.jobs[0]);ok(sid(L[1])===fresh(L[0])&&JSON.parse(L[1].text).interrupted===true&&JSON.parse(L[1].text).request==="","接着原来那段对话",L[1].text);ok(W.all.some(e=>e.type==="step"&&e.steps.some(x=>x.kind==="more")),"进展里说明在接着做");
w(a.home+"/limits","9 往前");await go(`/jobs/${s.jobs[0].id}/continue`,{text:"大事"});s=await W.until(d=>d.jobs[0].turns.length===2&&idle(d));ok(s.jobs[0].error==="job_too_long"&&r(a.home+"/limits","utf8")==="6 往前"&&s.jobs[0].changes.some(c=>c.path==="half.txt"),"一直做不完，最多做三段就停下来等用户，做过的都在",[s.jobs[0],r(a.home+"/limits","utf8")]);
w(a.home+"/limits","9 原地");await go(`/jobs/${s.jobs[0].id}/continue`,{text:"原地打转"});s=await W.until(d=>d.jobs[0].turns.length===3&&idle(d));ok(s.jobs[0].error==="job_too_long"&&r(a.home+"/limits","utf8")==="7 原地","什么都没往前推进，早一点停",r(a.home+"/limits","utf8"));rmSync(a.home+"/limits");
ok((await go("/jobs",{idea:I[1],model:M}))?.error==="job_pending","停下没处理时，同一条不能再派");await go(`/jobs/${s.jobs[0].id}/discard`);await W.until(d=>!d.jobs.length);
await go("/jobs",{idea:I[2],model:M,text:"额度"});s=await W.until(idle);ok(s.jobs[0].error==="claude_limit","额度用完",s.jobs[0]);await go(`/jobs/${s.jobs[0].id}/discard`);await W.until(d=>!d.jobs.length);
await go("/jobs",{idea:I[3],model:M,text:"什么都不改"});s=await W.until(idle);ok(s.jobs[0].status==="ready"&&!s.jobs[0].changes.length,"没有改动",s.jobs[0]);await go(`/jobs/${s.jobs[0].id}/discard`);await W.until(d=>!d.jobs.length);
// AI 造链接想碰外面
await go("/jobs",{idea:I[4],model:M,text:"链接"});s=await W.until(idle);let j=s.jobs[0];ok(j.changes.every(c=>c.kind==="deleted"),"链接不算成果",j.changes);ok(!readdirSync(a.dir+"/jobs/"+j.id+"/result",{recursive:true}).some(f=>f.includes("evil")),"外面的内容没被带进来");
// 真项目里的上级文件夹后来变成链接：不能写到外面去
rmSync(F+"/sub",{recursive:true});mk(a.home+"/outside/深");w(a.home+"/outside/深/说明.txt","说明");symlinkSync(a.home+"/outside",F+"/sub");let e=await go(`/jobs/${j.id}/apply`);ok(e===null&&ex(a.home+"/outside/深/说明.txt"),"不通过链接删到项目外",e);ok(await go(`/jobs/${j.id}/undo`)===null&&ex(a.home+"/outside/深/说明.txt"),"也能撤销");await W.until(d=>d.jobs[0].status==="ready");
rmSync(a.dir+"/jobs/"+j.id,{recursive:true});ok((await go(`/jobs/${j.id}/apply`))?.error==="job_missing","副本没了就不能采用");await go(`/jobs/${j.id}/discard`);await W.until(d=>!d.jobs.length);
// AI 把整个副本挪走，换成指向别处的链接：不能顺着它读到、写到外面去
await go("/jobs",{idea:I[4],model:M,text:'脚本:w("b.txt","1")'});s=await W.until(idle);const seen=()=>readdirSync(a.home+"/outside",{recursive:true}).sort().join(),out0=seen();ok(s.jobs[0].changes.length===1,"先正常做一次",s.jobs[0].changes);
await go(`/jobs/${s.jobs[0].id}/continue`,{text:'脚本:fs.renameSync(cwd,process.env.HOME+"/挪走了");symlinkSync(process.env.HOME+"/outside",cwd)'});s=await W.until(d=>d.jobs[0].turns.length===2&&idle(d));j=s.jobs[0];
ok(j.error==="copy_broken"&&j.status==="stopped"&&!j.changes.length&&!ex(a.dir+"/jobs/"+j.id+"/work")&&!ex(a.dir+"/jobs/"+j.id+"/result"),"副本被换掉了，做过的都不算",j);
await go(`/jobs/${j.id}/continue`,{text:'脚本:w("a.txt","1")'});s=await W.until(d=>d.jobs[0].turns.length===3&&idle(d));j=s.jobs[0];ok(j.status==="ready"&&j.changes.map(c=>c.path).join()==="a.txt"&&seen()===out0&&ex(a.home+"/outside/x.txt"),"重新复制一份，接着做得下去",j);await go(`/jobs/${j.id}/discard`);await W.until(d=>!d.jobs.length);
// 删除整场风暴，正在做的也停掉
await go("/jobs",{idea:I[5],model:M,text:"慢"});await W.until(d=>d.jobs[0]?.steps.length>1);await a.post(B+"/delete");await W.until(d=>!d.board);for(let i=0;i<40&&readdirSync(a.dir+"/jobs").length;i++)await wait(50);ok(!readdirSync(a.dir+"/jobs").length,"删风暴时副本全清",readdirSync(a.dir+"/jobs"));ok(!/Error/.test(a.log()),"后台无报错",a.log());
// 关掉 app 再打开
rmSync(F+"/sub");const {id:k}=await a.json("/api/boards",{topic:"k"});await a.post(`/api/boards/${k}/folder`);s=await a.json(`/api/boards/${k}/ideas`,{text:"空项目"});await a.post(`/api/boards/${k}/jobs`,{idea:s.ideas[0].id,model:M,text:"慢"});W=await a.watch(k);await W.until(d=>d.jobs[0]?.steps.length>1);W.close();
const dup=await start("dup",4412,{data:a.dir});await dup.exited;ok(dup.p.exitCode===0&&/已经在运行/.test(dup.log()),"重复打开的那个自己退出",dup.log());ok((await a.get(`/api/boards/${k}`)).jobs[0].status==="running","重复打开 app 不影响正在做的");
await a.stop();const b=await start("job2",4412,{data:a.dir});s=await b.get(`/api/boards/${k}`);ok(s.jobs[0].status==="stopped"&&s.jobs[0].error==="interrupted","重开后标为中断",s.jobs[0]);
W=await b.watch(k);await b.post(`/api/boards/${k}/jobs/${s.jobs[0].id}/continue`,{text:""});s=await W.until(d=>d.jobs[0].turns.length===2&&idle(d));ok(s.jobs[0].status==="ready","中断后接着做",s.jobs[0]);W.close();await b.stop();end();
