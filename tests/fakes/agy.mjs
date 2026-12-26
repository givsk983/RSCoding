#!/usr/bin/env node
// 模拟 Antigravity：每次对话留一份存档；官方的删除命令只删 conversations，漏掉 brain（真的就是这样）。带 --agent 是动手，见 work
import fs from "node:fs";import {randomUUID} from "node:crypto";
const args=process.argv.slice(2),H=process.env.HOME,A=H+"/.gemini/antigravity-cli",sleep=ms=>new Promise(r=>setTimeout(r,ms));
/** 动手：照要求里“脚本:”后面写的做，工具要从渐识渐行那里拿。接着做时，说明和工具的地址用当时那一份（真的就是这样）。 */
async function work(){
 let raw="";for await(const c of process.stdin)raw+=c;
 const input=JSON.parse(JSON.parse(raw).message.content),old=args.includes("--conversation")?args[args.indexOf("--conversation")+1]:"";
 const id=old||randomUUID(),out=o=>console.log(JSON.stringify({conversation_id:id,...o}));
 const agent=fs.readFileSync(process.cwd()+"/.agents/agents/jianshi.md","utf8").match(/^---\n(.*)\n---\n([\s\S]*)$/);
 const end=(status,o={})=>{out({event:"result",result:{status,response:"",...o}});process.exit(status==="SUCCESS"?0:1)};
 log({tool:"agy-work",at:Date.now(),args,input,config:JSON.parse(agent[1]),system:agent[2],cwd:process.cwd(),env:Object.keys(process.env)});
 if(mode==="login"){console.error("Error: authentication required");process.exit(1)}
 if(old&&!fs.existsSync(file(old))){console.error(`error: conversation "${old}" not found`);end("ERROR",{error:`conversation "${old}" not found`})}
 const kept=old?JSON.parse(fs.readFileSync(file(old),"utf8")):{subs:[],url:JSON.parse(agent[1]).mcpServers[0].serverUrl};
 for(const [dir,name] of [["conversations",file(id)],["brain/"+id,`${A}/brain/${id}/transcript.jsonl`]]){fs.mkdirSync(`${A}/${dir}`,{recursive:true});fs.writeFileSync(name,JSON.stringify(kept))}
 out({event:"init",init:{cwd:process.cwd(),tools:["run_command"],permission_mode:"request-review"}});
 let n=0,i=0;
 const rpc=async(method,params,more={})=>{const r=await fetch(kept.url,{method:"POST",body:JSON.stringify({jsonrpc:"2.0",...(!more.quiet&&{id:++n}),method,params})});return r.status===200?r.json():undefined};
 const update=o=>out({event:"step_update",step_update:{conversation_id:id,step_index:++i,...o}});
 if(mode!=="alone"){await rpc("server/discover",{});await rpc("initialize",{protocolVersion:"2025-11-25"});await rpc("notifications/initialized",{},{quiet:true});await rpc("tools/list",{})}
 const tool=async(name,args)=>{update({state:"ACTIVE",step_type:"tool",tool_name:"mcp_jianshi_"+name});const {result}=await rpc("tools/call",{name,arguments:args});update({state:result.isError?"ERROR":"DONE",step_type:"tool",tool_name:"mcp_jianshi_"+name});return result.content[0].text};
 const sh=(command,title="跑一下")=>tool("run_command",{title,command}),w=(path,content)=>tool("write_file",{path,content}),r=path=>tool("read_file",{path}),e=(path,old_text,new_text)=>tool("edit_file",{path,old_text,new_text});
 const say=t=>{update({state:"ACTIVE",step_type:"agent_response",text_delta:t.slice(0,2)});i--;update({state:"DONE",step_type:"agent_response",text_delta:t.slice(2)+"\n"})};
 const own=(name,state="DONE",step_type="tool")=>update({state,step_type,tool_name:name}),fail=error=>end("ERROR",{error});
 let last="Gemini 做好了。";
 if(input.request?.includes("脚本:"))await eval(`(async()=>{${input.request.split("脚本:").at(-1)}})()`);else await w("gemini.txt",`${input.request}\n`);
 if(last)say(last);
 end("SUCCESS",{response:"前面说的也都连在一起："+last});
}
const file=id=>`${A}/conversations/${id}.json`,log=o=>fs.appendFileSync(H+"/calls.jsonl",JSON.stringify(o)+"\n");
const mode=fs.existsSync(H+"/agy-mode")?fs.readFileSync(H+"/agy-mode","utf8").trim():"ok";
if(args[0]==="usage"){const {answerUsage}=await import("./usage.mjs");console.log(JSON.stringify(await answerUsage("gemini")));process.exit(0)}
if(args[0]==="conversations"){
 const id=args.at(-1);log({tool:"agy-clean",text:"",args,env:Object.keys(process.env)});
 if(mode==="busy"){console.error("Error: conversation is open in another session");process.exit(1)}
 if(!fs.existsSync(file(id))){console.error(`Error: conversation "${id}" not found`);process.exit(1)}
 const subs=JSON.parse(fs.readFileSync(file(id),"utf8")).subs;
 console.log(`Matched 1 main conversation(s) and ${subs.length} subagent(s) to delete (1.2 MB on disk):\n  ID                                       SIZE      MODIFIED    ROLE      TITLE\n  ${id}     672.0 KB  2026-12-25  main      标题里有别人的编号 11111111-1111-4111-8111-111111111111  1.0 KB`);
 for(const s of subs)console.log(`  └─ ${s}  512.0 KB  2026-12-25  subagent  (untitled)`);
 fs.rmSync(file(id));console.log(`Deleted ${1+subs.length} conversation(s), reclaimed 1.2 MB.`);process.exit(0)}
if(args.includes("--agent"))await work();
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
