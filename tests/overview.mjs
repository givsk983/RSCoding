import {start,checker} from "./lib.mjs";import {mkdirSync as mk,writeFileSync as w,readFileSync as r,existsSync as ex,readdirSync,rmSync,symlinkSync,renameSync} from "node:fs";
const {ok,end}=checker("讨论时看项目"),a=await start("proj1",4413),S="claude-sonnet-5-6",O="claude-opus-5-6",wait=ms=>new Promise(r=>setTimeout(r,ms));
const F=a.home+"/项目";mk(F+"/data",{recursive:true});w(F+"/index.html","<h1>机密代码ABC</h1>");w(F+"/.env","KEY=1");w(F+"/data/私密.db","s");w(F+"/.gitignore","data/\n");mk(a.home+"/outside");w(a.home+"/outside/x.txt","外");symlinkSync(a.home+"/outside",F+"/链接");w(a.home+"/pick",F);
const looks=()=>ex(a.home+"/looks.jsonl")?r(a.home+"/looks.jsonl","utf8").trim().split("\n").map(l=>JSON.parse(l)):[];
const speeches=()=>a.calls().filter(c=>c.text.startsWith('{')&&c.text.includes('"discussion"')).map(c=>JSON.parse(c.text)),records=()=>a.calls().filter(c=>c.text.startsWith('{')&&c.text.includes('"messages":[{"n"')).map(c=>JSON.parse(c.text));
const {id}=await a.json("/api/boards",{topic:"T",background:"BG"}),B=`/api/boards/${id}`;
let s=await a.drive(id,"round",{text:"",seats:[S]});ok(!looks().length&&!("project" in speeches().at(-1)),"没选文件夹就不看");ok(!s.failures.length,"没报错",s.failures);
s=await a.json(B+"/folder");ok(s.board.look===1&&s.overview===null,"选好后默认打开");
s=await a.drive(id,"round",{text:"来",seats:[S,O]});let L=looks();
ok(L.length===1&&L[0].files.join()===".gitignore,index.html","只看到该看的文件（没有密钥、数据、链接）",L[0]?.files);
ok(L[0].cwd.includes("/data/looks/")&&!readdirSync(a.dir+"/looks").length,"看的是临时副本，看完删掉");ok(L[0].input.topic==="T"&&L[0].input.background==="BG"&&!L[0].input.previous,"第一次看",L[0].input);
ok(L[0].args.includes("claude-haiku-5-5")&&L[0].args[L[0].args.indexOf("--permission-mode")+1]==="default","用 Haiku，只读");
const st=s.events.filter(e=>e.type==="state"&&e.run?.stage==="reading");ok(st.some(e=>e.run.reading==="index.html")&&st[0].run.queue.length===2,"能看到进度",st.map(e=>e.run));
let sp=speeches().slice(-2);ok(sp.every(x=>x.project?.includes("概况编号1")),"两位都拿到概况",sp.map(x=>x.project));ok(!JSON.stringify(sp).includes("机密代码"),"没有把代码发出去");ok(records().at(-1).project?.includes("概况编号1"),"记录时也知道已经做了什么");ok(s.overview?.text.includes("概况编号1"),"页面能看到概况");
s=await a.drive(id,"round",{text:"",seats:[S,"gpt-6.2-sol","gemini-4-hydrogen"]});ok(looks().length===1,"项目没变就不重看");ok(s.messages.filter(m=>m.model).length===6&&!s.failures.length,"三家都说上话",s.failures);
w(F+"/index.html","<h1>改过</h1>");w(F+"/新.txt","1");await a.drive(id,"round",{seats:[S]});L=looks();ok(L.length===2&&L[1].input.previous.includes("概况编号1")&&JSON.stringify(L[1].input.changed)===JSON.stringify([{path:"index.html",kind:"modified"},{path:"新.txt",kind:"added"}]),"变了才重看，只告诉它变了什么",L[1].input);ok(speeches().at(-1).project.includes("概况编号2"),"用新概况");
w(F+"/data/私密.db","变了");w(F+"/.env","KEY=2");await a.drive(id,"round",{seats:[S]});ok(looks().length===2,"被忽略的文件变了不算");
s=await a.json(B+"/look",{on:false});ok(s.board.look===0,"能关掉");w(F+"/新.txt","2");await a.drive(id,"round",{seats:[S]});ok(looks().length===2&&!("project" in speeches().at(-1))&&!("project" in records().at(-1)),"关掉后既不看，也不发概况");
await a.json(B+"/look",{on:true});s=await a.json(B+"/relook");ok(s.overview===null,"要求重看");await a.drive(id,"round",{seats:[S]});ok(looks().length===3&&!looks()[2].input.previous,"从头看");
w(F+"/看坏.txt","");s=await a.drive(id,"round",{seats:[S]});ok(s.failures.length===1&&s.failures[0].stage==="reading"&&s.failures[0].code==="claude_limit","看不成会说明",s.failures);ok(speeches().at(-1).project.includes("概况编号3")&&s.messages.at(-1).model===S,"先用旧概况，照样聊");rmSync(F+"/看坏.txt");
w(F+"/私人笔记.txt","x");await a.drive(id,"round",{seats:[S]});let had=looks().at(-1).files.includes("私人笔记.txt");w(F+"/.gitignore","data/\n私人笔记.txt\n");await a.drive(id,"round",{seats:[S]});ok(had&&!looks().at(-1).files.includes("私人笔记.txt"),"后来才忽略的文件，不再给 AI 看",looks().at(-1).files);await a.json(B+"/relook");rmSync(F+"/私人笔记.txt");w(F+"/看坏.txt","");await a.drive(id,"round",{seats:[S]});rmSync(F+"/看坏.txt");s=await a.drive(id,"round",{seats:[S]});ok(!s.failures.length&&s.overview,"恢复正常");const last=s.overview.text;
// 停下
w(F+"/看慢.txt","");let n=s.messages.length,W=await a.watch(id);await a.post(B+"/round",{text:"",seats:[S]});await W.until(d=>d.run?.reading);let t=Date.now();await a.post(B+"/stop");s=await W.until(d=>!d.run);ok(s.messages.length===n&&!s.failures.length&&Date.now()-t<2000,"看的时候能停，后面的也不说了",s.failures);W.close();for(let i=0;i<40&&readdirSync(a.dir+"/looks").length;i++)await wait(50);ok(!readdirSync(a.dir+"/looks").length,"停下后也清理副本");rmSync(F+"/看慢.txt");
// 文件夹没了、空文件夹
renameSync(F,F+"2");s=await a.drive(id,"round",{seats:[S]});ok(s.failures[0]?.code==="bad_folder"&&s.messages.at(-1).model===S,"文件夹被移走，也照样聊",s.failures);renameSync(F+"2",F);
mk(a.home+"/空的");w(a.home+"/pick",a.home+"/空的");const {id:e}=await a.json("/api/boards",{topic:"E"});await a.json(`/api/boards/${e}/folder`);n=looks().length;s=await a.drive(e,"round",{seats:[S]});ok(looks().length===n&&speeches().at(-1).project.includes("空的")&&!s.failures.length,"空文件夹不花额度",s.failures);
// 正在看的时候删掉
w(a.home+"/pick",F);const {id:d}=await a.json("/api/boards",{topic:"D"});await a.json(`/api/boards/${d}/folder`);w(F+"/看慢.txt","");W=await a.watch(d);await a.post(`/api/boards/${d}/round`,{seats:[S]});await W.until(x=>x.run?.reading);await a.post(`/api/boards/${d}/delete`);await W.until(x=>!x.board);await wait(300);
s=await a.get(B);ok(s.overview?.text===last,"别的风暴还在用，概况留着",s.overview);await a.post(B+"/delete");await a.post(`/api/boards/${e}/delete`);await wait(300);ok(!readdirSync(a.dir+"/projects").length,"没人用了，概况和版本全删",readdirSync(a.dir+"/projects"));
ok(!/Error|error/.test(a.log())&&a.p.exitCode===null,"后台无报错",a.log());
// 看到一半退出，重开后清理
const {id:q}=await a.json("/api/boards",{topic:"Q"});await a.json(`/api/boards/${q}/folder`);W=await a.watch(q);await a.post(`/api/boards/${q}/round`,{seats:[S]});await W.until(x=>x.run?.reading);W.close();await a.stop();ok(readdirSync(a.dir+"/looks").length===1,"（退出时留下了副本）");const b=await start("proj1",4413,{data:a.dir});await wait(300);ok(!ex(a.dir+"/looks")||!readdirSync(a.dir+"/looks").length,"重开后清理");await b.stop();end();
