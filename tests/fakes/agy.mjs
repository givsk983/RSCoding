#!/usr/bin/env node
// 模拟 Antigravity：每次对话留一份存档；官方的删除命令只删 conversations，漏掉 brain（真的就是这样）
import fs from "node:fs";import {randomUUID} from "node:crypto";
const args=process.argv.slice(2),H=process.env.HOME,A=H+"/.gemini/antigravity-cli",sleep=ms=>new Promise(r=>setTimeout(r,ms));
const file=id=>`${A}/conversations/${id}.json`,log=o=>fs.appendFileSync(H+"/calls.jsonl",JSON.stringify(o)+"\n");
const mode=fs.existsSync(H+"/agy-mode")?fs.readFileSync(H+"/agy-mode","utf8").trim():"ok";
if(args[0]==="conversations"){
 const id=args.at(-1);log({tool:"agy-clean",text:"",args,env:Object.keys(process.env)});
 if(mode==="busy"){console.error("Error: conversation is open in another session");process.exit(1)}
 if(!fs.existsSync(file(id))){console.error(`Error: conversation "${id}" not found`);process.exit(1)}
 const subs=JSON.parse(fs.readFileSync(file(id),"utf8")).subs;
 console.log(`Matched 1 main conversation(s) and ${subs.length} subagent(s) to delete (1.2 MB on disk):\n  ID                                       SIZE      MODIFIED    ROLE      TITLE\n  ${id}     672.0 KB  2026-12-25  main      标题里有别人的编号 11111111-1111-4111-8111-111111111111  1.0 KB`);
 for(const s of subs)console.log(`  └─ ${s}  512.0 KB  2026-12-25  subagent  (untitled)`);
 fs.rmSync(file(id));console.log(`Deleted ${1+subs.length} conversation(s), reclaimed 1.2 MB.`);process.exit(0)}
let raw="";for await(const c of process.stdin)raw+=c;
const m=JSON.parse(raw);log({tool:"agy",args,text:m.message.content,env:Object.keys(process.env)});
const out=o=>console.log(JSON.stringify({conversation_id:id,...o})),id=randomUUID(),subs=[];
const keep=x=>{fs.mkdirSync(`${A}/brain/${x}/.system_generated`,{recursive:true});fs.writeFileSync(`${A}/brain/${x}/.system_generated/transcript.jsonl`,m.message.content)};
const save=()=>{fs.mkdirSync(A+"/conversations",{recursive:true});fs.writeFileSync(file(id),JSON.stringify({subs}))};
if(mode==="login"){console.error("Error: authentication required");process.exit(1)}
if(mode==="model"){console.error("invalid model selection (--model x): model x is not recognized as a known model\nAvailable models: a, b (quota)");process.exit(1)}
save();keep(id);if(mode==="early"){fs.writeFileSync(H+"/early-"+process.pid,"");await sleep(500)}out({event:"init",init:{cwd:process.cwd(),tools:["search_web"],permission_mode:"strict"}});
if(mode==="quota"){out({event:"result",result:{status:"ERROR",response:"",error:"RESOURCE_EXHAUSTED: quota exceeded"}});process.exit(1)}
if(mode==="nodelta"){out({event:"result",result:{status:"SUCCESS",response:"只有最后结果"}});process.exit(0)}
const step=(i,state,t)=>out({event:"step_update",step_update:{step_index:i,state,step_type:"agent_response",...(t&&{text_delta:t})}});
const tool=(i,state,name,type="tool")=>out({event:"step_update",step_update:{step_index:i,state,step_type:type,tool_name:name}});
out({event:"step_update",step_update:{step_index:0,state:"DONE",step_type:"user_input"}});
if(mode==="slow"||mode==="early"){step(1,"ACTIVE","说到一半");await sleep(8000)}
if(mode==="tool"||m.message.content.includes("查一下天气")){step(1,"DONE","我先查查。");tool(2,"ACTIVE","search_web");await sleep(mode==="tool"?8000:80);tool(2,"DONE","search_web")}
if(mode==="sub"){const s=randomUUID();subs.push(s);save();keep(s);tool(2,"DONE","invoke_subagent","subagent");await sleep(8000)}
step(3,"ACTIVE","Gemini 觉得");step(3,"ACTIVE","可以把导图做成**时间线**，");step(3,"DONE","看点子怎么长出来。\n");
out({event:"result",result:{status:"SUCCESS",response:"x"}});
