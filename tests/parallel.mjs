import {start,checker} from "./lib.mjs";import {mkdirSync as mk,writeFileSync as w,readFileSync as r,existsSync as ex,readdirSync,rmSync,statSync} from "node:fs";
const {ok,end}=checker("同时做几件"),a=await start("par1",4421),M="claude-sonnet-5-6";
const F=a.home+"/项目";mk(F);const L=Array.from({length:20},(_,i)=>"第"+(i+1)+"行"),file=l=>l.join("\r\n");w(F+"/a.txt",file(L));w(F+"/b.txt","b\n");w(a.home+"/pick",F);
const lines=()=>r(F+"/a.txt","utf8").split("\r\n"),snap=()=>JSON.stringify(readdirSync(F,{recursive:true}).filter(f=>statSync(F+"/"+f).isFile()).sort().map(f=>[f,r(F+"/"+f,"hex")])),s0=snap();
const {id}=await a.json("/api/boards",{topic:"T"}),B=`/api/boards/${id}`;const I=[];let s;for(const t of ["改第一行","改最后一行","也改第一行","第四件"]){s=await a.json(B+"/ideas",{text:t});I.push(s.ideas.at(-1).id)}await a.json(B+"/folder");
const go=async(p,b)=>{const x=await a.post(B+p,b);return x.ok?null:await x.json()},W=await a.watch(id),J=i=>W.data.jobs.find(j=>j.idea_id===I[i]),st=(i,...x)=>W.until(d=>x.includes(d.jobs.find(j=>j.idea_id===I[i])?.status));
const line=(n,t)=>`const l=r("a.txt","utf8").split("\\r\\n");l[${n}]="${t}";w("a.txt",l.join("\\r\\n"));`;
ok((await a.get("/api/state")).maxRunning===3,"上限告诉页面");
// 三件同时做，都卡在同一个地方，证明真的是同时
ok(await go("/jobs",{idea:I[0],model:M,text:`脚本:w(H+"/in0","");await until("放行");${line(0,"甲改的")}w("甲.txt","甲\\n")`})===null,"第一件");
ok(await go("/jobs",{idea:I[1],model:M,text:`脚本:w(H+"/in1","");await until("放行");${line(19,"乙改的")}`})===null,"第二件");
ok(await go("/jobs",{idea:I[2],model:M,text:`脚本:w(H+"/in2","");await until("放行");${line(0,"丙改的")}w("b.txt","丙也改了 b\\n")`})===null,"第三件");
ok((await go("/jobs",{idea:I[3],model:M}))?.error==="job_running","第四件要等");await W.until(d=>d.jobs.length===3);ok(W.data.ideas[3].status==="idea","没派成的点子状态不变");
for(let i=0;i<200&&![0,1,2].every(n=>ex(a.home+"/in"+n));i++)await new Promise(r=>setTimeout(r,25));ok([0,1,2].every(n=>ex(a.home+"/in"+n))&&W.data.jobs.every(j=>j.status==="running"),"三件真的同时在做");
// 干活时照样讨论，AI 知道后面在忙什么
s=await a.drive(id,"round",{text:"继续聊",seats:[M]});ok(s.messages.length===2&&!s.failures.length&&s.jobs.every(j=>j.status==="running"),"干活时照样讨论，互不打断",s.failures);
const talk=JSON.parse(a.calls().filter(c=>c.text.includes('"discussion"')).at(-1).text);ok(talk.work.length===3&&talk.work.every(x=>x.state==="正在做")&&talk.work.some(x=>x.task==="改第一行"),"在座的 AI 知道后面在忙什么",talk.work);
w(a.home+"/放行","");for(const i of [0,1,2])await st(i,"ready");ok(snap()===s0,"采用前项目没变");
const asks=a.calls().filter(c=>c.args.includes("--permission-mode")).map(c=>JSON.parse(c.text));ok(asks.some(x=>x.others?.length===2)&&asks.every(x=>!x.others?.includes(x.task)),"互相知道别人在做什么",asks.map(x=>x.others));
// 两件同时点采用，自动合并
let two=await Promise.all([go(`/jobs/${J(0).id}/apply`),go(`/jobs/${J(1).id}/apply`)]);ok(two.every(x=>x===null),"两件同时点采用",two);await st(0,"applied");await st(1,"applied");
let l=lines();ok(l[0]==="甲改的"&&l[19]==="乙改的"&&l.length===20&&r(F+"/甲.txt","utf8")==="甲\n","两件的改动都在，换行符没变",l);ok([J(0),J(1)].filter(j=>j.overlap.join()==="a.txt").length===1,"说明哪个文件是自动合的",[J(0).overlap,J(1).overlap]);
ok(W.data.versions.map(v=>v.kind).join()==="apply,apply,start","各留一个版本",W.data.versions.map(v=>v.kind));ok(W.data.ideas[0].status==="done"&&W.data.ideas[1].status==="done","点子都做完");const s2=snap();
// 撞车：不硬盖
let e=await go(`/jobs/${J(2).id}/apply`);ok(e?.error==="job_conflict"&&e.files.join()==="a.txt","撞车了",e);ok(snap()===s2,"撞车时一个字都没改（b.txt 也没改）");await W.until(()=>J(2).overlap.length);ok(J(2).status==="ready"&&J(2).overlap.join()==="a.txt","记下撞车的文件");
ok(!ex(a.dir+"/jobs/"+J(2).id+"/done"),"没采用成，不留痕迹");
// 没合干净：不能采用
w(a.home+"/merge-mode","bad");ok(await go(`/jobs/${J(2).id}/merge`)===null,"派 AI 去合");await st(2,"running");await st(2,"stopped");ok(J(2).error==="merge_unfinished","标记没删干净会发现",J(2));ok((await go(`/jobs/${J(2).id}/apply`))?.error==="job_changed","没合好不能采用");
w(a.home+"/merge-mode","both");await go(`/jobs/${J(2).id}/continue`,{text:""});await st(2,"running");await st(2,"ready","stopped");ok(J(2).status==="ready","接着合，合好了",J(2));
const m=r(a.home+"/merges.jsonl","utf8").trim().split("\n").map(x=>JSON.parse(x));ok(m.length===2&&m[0].merge[0].how==="text"&&/<<<<<<< 项目现在\r?\n甲改的\r?\n\|\|\|\|\|\|\| 开工时\r?\n第1行\r?\n=======\r?\n丙改的\r?\n>>>>>>> 你的改动/.test(m[0].texts["a.txt"])&&m[1].merge[0].path==="a.txt","给 AI 看清楚两边",m[0]);
ok(snap()===s2,"合的时候项目没变");const d=(await a.json(`${B}/jobs/${J(2).id}/diff`,{path:"a.txt"})).diff;ok(d.includes("+丙改的")&&!d.includes("-甲改的")&&!d.includes("乙"),"对比是和现在的项目比",d);
ok(await go(`/jobs/${J(2).id}/apply`)===null,"合好后能采用");await st(2,"applied");l=lines();ok(l[0]==="甲改的"&&l[1]==="丙改的"&&l.at(-1)==="乙改的"&&r(F+"/b.txt","utf8")==="丙也改了 b\n","三件都在",l);const s3=snap();
// 撤销较早的一件
e=await go(`/jobs/${J(0).id}/undo`);ok(e?.error==="job_conflict"&&e.files.join()==="a.txt"&&snap()===s3&&J(0).status==="applied","后面那件改在同一处，不硬撤",e);
ok(await go(`/jobs/${J(1).id}/undo`)===null,"撤销中间那件");await st(1,"ready");l=lines();ok(l[0]==="甲改的"&&l[1]==="丙改的"&&l.at(-1)==="第20行","只去掉它自己的改动",l);ok(W.data.ideas[1].status==="doing","点子回到在做");
ok(await go(`/jobs/${J(2).id}/undo`)===null&&await go(`/jobs/${J(0).id}/undo`)===null,"再从后往前撤销");await st(0,"ready");ok(snap()===s0,"全撤销后和最初一字不差");
ok(await go(`/jobs/${J(1).id}/apply`)===null&&await go(`/jobs/${J(0).id}/apply`)===null,"撤销过的还能再采用");l=lines();ok(l[0]==="甲改的"&&l[19]==="乙改的","又都在");
ok(await go(`/jobs/${J(1).id}/undo`)===null&&lines()[19]==="第20行"&&lines()[0]==="甲改的"&&ex(F+"/甲.txt"),"撤销较早的一件，后来的留着");
// 你自己也在改
let q=lines();q[9]="我自己改的";w(F+"/a.txt",q.join("\r\n"));ok(await go(`/jobs/${J(0).id}/undo`)===null,"你改过别处也能撤销");l=lines();ok(l[9]==="我自己改的"&&l[0]==="第1行"&&!ex(F+"/甲.txt"),"你的改动还在",l);
// 撞车后又没撞车了：不花额度
await st(2,"ready");q=lines();q[0]="我改了第一行";w(F+"/a.txt",q.join("\r\n"));await st(0,"ready");e=await go(`/jobs/${J(0).id}/apply`);ok(e?.error==="job_conflict","和你自己的改动也会撞",e);q[0]="第1行";w(F+"/a.txt",q.join("\r\n"));const n=a.calls().length;await go(`/jobs/${J(0).id}/merge`);await st(0,"running");await st(0,"ready","stopped");ok(J(0).status==="ready"&&a.calls().length===n&&J(0).turns.length===1&&J(0).turns[0].summary==="做好了。","其实已经不撞了，就不叫 AI",J(0));ok(await go(`/jobs/${J(0).id}/apply`)===null&&lines()[0]==="甲改的"&&lines()[9]==="我自己改的","直接能采用");
ok(!/Error/.test(a.log()),"后台无报错",a.log());await st(0,"applied");for(let i=0;i<3;i++)if(J(i).status==="applied")await go(`/jobs/${J(i).id}/dismiss`);else await go(`/jobs/${J(i).id}/discard`);await W.until(d=>!d.jobs.length);ok(!readdirSync(a.dir+"/jobs").length,"副本全清",readdirSync(a.dir+"/jobs"));W.close();await a.stop();end();
