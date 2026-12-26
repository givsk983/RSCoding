import {start,checker,APP} from "./lib.mjs";import {mkdirSync as mk,writeFileSync as w,readFileSync as r,existsSync as ex} from "node:fs";
const {ok,end}=checker("问题和派人"),a=await start("prob1",4423),M="claude-sonnet-5-6",O="claude-opus-5-6";
process.env.JIANSHI_DATA_DIR=a.dir+"-unit";mk(a.dir+"-unit",{recursive:true});const {splitProblems:sp}=await import(APP+"/src/problems.ts");
let p=sp('做好了。\n\n【问题】{"kind":"decide","title":"用哪种颜色","detail":"红或蓝 {两种}"}\n\n1. 打开看看');ok(p.rest==="做好了。\n\n1. 打开看看"&&p.reports.length===1&&p.reports[0].kind==="decide"&&p.reports[0].detail.includes("{两种}"),"挑出来，总结里不留",p);
p=sp('- 【问题】{\n "kind":"found",\n "title":"按钮点不动"\n}\n> `【问题】{"kind":"xx","title":"种类写错"}`\n【问题】没按格式写的一句话\n结尾');ok(p.reports.map(x=>x.kind+x.title+x.detail).join("|")==="found按钮点不动|found种类写错|found没按格式写的一句话"&&p.rest==="结尾","写得不规矩也不丢",p);
ok(sp("我用【问题】报告过了").reports.length===0&&sp("我用【问题】报告过了").rest==="我用【问题】报告过了","句子里提到不算");p=sp('【问题】{"title":"密码是 abc123456"}');ok(!JSON.stringify(p).includes("abc123456"),"遮住密码",p);ok(sp("【问题】").reports.length===0,"空的不算");
const F=a.home+"/项目";mk(F);w(F+"/a.txt","一\n");w(a.home+"/pick",F);const {id}=await a.json("/api/boards",{topic:"T"}),B=`/api/boards/${id}`;await a.json(B+"/folder");
const W=await a.watch(id),go=async(x,b)=>{const y=await a.post(B+x,b);return y.ok?null:await y.json()},I=[];for(const t of ["加按钮","乙","丙","丁"]){const s=await a.json(B+"/ideas",{text:t});I.push(s.ideas.at(-1).id)}
const J=i=>W.data.jobs.find(j=>j.idea_id===I[i]),st=(i,x)=>W.until(d=>d.jobs.find(j=>j.idea_id===I[i])?.status===x),P=t=>W.data.problems.find(p=>p.title.startsWith(t)),q=(k,t,d="")=>`text('【问题】${JSON.stringify({kind:k,title:t,detail:d})}');`;
// 边做边报，讨论里马上能看到
await go("/jobs",{idea:I[0],model:M,text:`脚本:${q("found","首页的日期写错了","显示成去年")}await until("放行");${q("found","首页的日期写错了")}w("a.txt","甲\\n");say2('按钮加好了。\\n【问题】{"kind":"decide","title":"按钮放左边还是右边","detail":"暂时放右边"}')`});
await W.until(d=>d.problems.length===1);ok(J(0).status==="running"&&P("首页").status==="open"&&P("首页").source==="加按钮","还在做就报上来了",W.data.problems);
let s=await a.drive(id,"round",{text:"怎么看",seats:[M,"gpt-6.2-sol"]});const talk=()=>JSON.parse(a.calls().filter(c=>c.text.startsWith("{")&&c.text.includes('"discussion"')).at(-1).text),d0=talk().discussion;ok(d0[0].speaker==="动手的 AI"&&d0[0].text.includes("首页的日期写错了。显示成去年")&&d0[0].text.includes("还没处理")&&d0[1].speaker==="用户","在座的 AI 看得到，按时间排",d0);
const rec=JSON.parse(a.calls().filter(c=>c.text.startsWith("{")&&c.text.includes('"messages":[{"n"')).at(-1).text);ok(rec.problems?.join()==="首页的日期写错了","记点子时知道已经单独列出来了",rec.problems);ok(s.problems.length===1&&s.jobs[0].status==="running","讨论没打断干活");
w(a.home+"/放行","");await st(0,"ready");ok(W.data.problems.length===2&&P("按钮").kind==="decide","同样的话只记一次",W.data.problems);ok(J(0).turns[0].summary==="按钮加好了。","总结里不重复",J(0).turns);
// 派人处理发现的毛病：新的一份副本
ok(await go(`/problems/${P("首页").id}/send`,{model:O,text:'脚本:w("日期.txt","修好了")'})===null,"派人");await W.until(d=>d.jobs.length===2&&d.jobs.every(j=>j.status!=="running"));const h=W.data.jobs.find(j=>!j.idea_id);ok(h.title==="首页的日期写错了"&&h.note.includes("显示成去年")&&h.note.includes("加按钮")&&h.model===O&&P("首页").status==="doing"&&P("首页").handler_id===h.id,"新派的 AI 知道来龙去脉",[h,P("首页")]);
const w0=JSON.parse(a.calls().filter(c=>c.args.includes("--permission-mode")).at(-1).text);ok(w0.task==="首页的日期写错了"&&w0.known?.length===2&&w0.others?.join()==="加按钮","也知道别人在做什么、报过什么",w0);ok((await go(`/problems/${P("首页").id}/send`,{model:O}))?.error==="problem_changed","不能派两次");
// 要用户决定的：在原来那份副本里接着做
ok(await go(`/problems/${P("按钮").id}/send`,{model:M,text:'左边。脚本:w("a.txt","甲左\\n")'})===null,"回答它");await W.until(()=>J(0).turns.length===2&&J(0).status==="ready");ok(W.data.jobs.length===2&&J(0).turns[1].request.includes("按钮放左边还是右边")&&J(0).turns[1].request.includes("用户的回答：左边")&&P("按钮").handler_id===J(0).id&&P("按钮").status==="doing","接着原来的做",J(0).turns);
// 状态跟着走
await go(`/jobs/${h.id}/apply`);await go(`/jobs/${J(0).id}/apply`);await W.until(d=>d.jobs.every(j=>j.status==="applied"));ok(P("首页").status==="done"&&P("按钮").status==="done"&&r(F+"/日期.txt","utf8")==="修好了"&&r(F+"/a.txt","utf8")==="甲左\n","采用了就算处理好");
await go(`/jobs/${h.id}/undo`);await W.until(()=>P("首页").status==="doing");ok(true,"撤销后变回处理中");await go(`/jobs/${h.id}/discard`);await W.until(()=>P("首页").status==="open");ok(P("首页").handler_id===null,"不要了，问题还在");await go(`/jobs/${J(0).id}/dismiss`);await W.until(d=>!d.jobs.length);ok(P("按钮").status==="done"&&P("按钮").source==="加按钮","收起后还记得",P("按钮"));
// 不用管 / 又想管
await go(`/problems/${P("首页").id}/drop`);await W.until(()=>P("首页").status==="dropped");ok((await go(`/problems/${P("首页").id}/drop`))?.error==="problem_changed"&&(await go(`/problems/${P("首页").id}/send`,{model:M}))?.error==="problem_changed","不用管的不能派");await a.drive(id,"round",{seats:[M]});ok(talk().discussion.some(x=>x.text.includes("用户说不用管")),"在座的 AI 知道不用管了");
await go(`/problems/${P("首页").id}/reopen`);await W.until(()=>P("首页").status==="open");ok((await go(`/problems/${id}/drop`))?.error==="problem_changed"&&(await a.post(`${B}/problems/${P("首页").id}/xx`)).status===404&&(await a.post(`${B}/problems/${P("首页").id}/send`,{model:"gemini-4-carbon",effort:"max"})).status===400,"不对的请求都拒绝");
// 还在做的时候，它提的问题要等一等
w(a.home+"/x","");await go("/jobs",{idea:I[1],model:M,text:`脚本:${q("decide","乙要不要存档")}await until("放行2")`});await W.until(()=>P("乙要"));ok((await go(`/problems/${P("乙要").id}/send`,{model:M,text:"要"}))?.error==="problem_busy","它还在做，等它停下来");
// 做不下去、最多 5 条、重做时不重复
await go("/jobs",{idea:I[2],model:M,text:`脚本:${[1,2,3,4,5,6,7].map(n=>q(n===1?"stuck":"found","丙的问题"+n)).join("")}`});await st(2,"ready");ok(W.data.problems.filter(p=>p.title.startsWith("丙的")).length===5,"一次最多 5 条");
w(a.home+"/放行2","");await st(1,"ready");await go(`/jobs/${J(1).id}/apply`);await st(1,"applied");ok(await go(`/problems/${P("乙要").id}/send`,{model:M,text:"脚本:w('存.txt','1')"})===null,"已经采用的，另派一个");await W.until(d=>d.jobs.some(j=>j.title==="乙要不要存档"&&j.status==="ready"));
await go(`/jobs/${J(2).id}/discard`);await W.until(()=>!J(2));ok(P("丙的问题1").status==="dropped"&&P("丙的问题2").status==="open","成果不要了：做不下去的不用管，发现的毛病还在");
ok(!/Error/.test(a.log()),"后台无报错",a.log());await a.post(B+"/delete");await W.until(d=>!d.board);const {DatabaseSync}=await import("node:sqlite");const db=new DatabaseSync(a.dir+"/jianshi.db",{readOnly:true});ok(db.prepare("select count(*) n from problems").get().n===0,"删风暴时一起删");db.close();await a.stop();end();
