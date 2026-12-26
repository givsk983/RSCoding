#!/usr/bin/env node
const args=process.argv.slice(2),own=args.includes("--permission-prompt-tool"),model=args[args.indexOf("--model")+1],sys=args[args.indexOf(own?"--append-system-prompt":"--system-prompt")+1];
const fs=await import("node:fs");let raw="";
// 只问还剩多少额度：没有要求、没有型号，收到的不是给模型的话。标准输入要等它答完才关（真的就是这样）
if(!args.includes("--model")){
 const {createInterface}=await import("node:readline"),{answerUsage}=await import("./usage.mjs");
 for await(const line of createInterface({input:process.stdin})){
  const m=JSON.parse(line);if(m.type!=="control_request"||m.request.subtype!=="get_usage")process.exit(2);
  console.log(JSON.stringify({type:"control_response",response:{subtype:"success",request_id:m.request_id,response:await answerUsage("claude")}}));
 }
 process.exit(0)}
// 用自带的工具时（own），和真的一样：先打招呼，再收用户的话，标准输入一直开着，能中途问用户
const waiting=new Map(),ready=own&&new Promise(resolve=>{import("node:readline").then(({createInterface})=>createInterface({input:process.stdin}).on("line",line=>{
 const m=JSON.parse(line);
 if(m.type==="control_request")console.log(JSON.stringify({type:"control_response",response:{subtype:"success",request_id:m.request_id,response:{}}}));
 else if(m.type==="control_response")waiting.get(m.response.request_id)?.(m.response.response);
 else resolve(line)}))});
if(own)raw=await ready;else for await(const c of process.stdin)raw+=c;
let asks=0;
/** 停下来问用户，返回用户的回答。脚本里能用 ask 问一个问题、permit 要用户点头 */
const canUse=(tool_name,input,more={})=>new Promise(resolve=>{const request_id="ask-"+ ++asks;waiting.set(request_id,resolve);console.log(JSON.stringify({type:"control_request",request_id,request:{subtype:"can_use_tool",tool_name,input,tool_use_id:"use-"+asks,...more}}))});
const ask=(...questions)=>canUse("AskUserQuestion",{questions:questions.map(([question,options,multiSelect=false])=>({question,header:"选",options:options.map(label=>({label,description:label+"的说明"})),multiSelect}))},{requires_user_interaction:true});
const permit=(command,more={decision_reason_type:"sandboxOverride"})=>canUse("Bash",{command,description:"试一步"},more);
if(own)console.log(JSON.stringify({type:"system",subtype:"init",permissionMode:fs.existsSync(process.env.HOME+"/no-auto")?"default":"auto"}));
const content=JSON.parse(raw).message.content,text=content.at(-1).text,pictures=content.slice(0,-1).map(({source})=>source.data);
fs.appendFileSync(process.env.HOME+"/calls.jsonl",JSON.stringify({tool:"claude",model,sys,text,pictures,args,env:Object.keys(process.env)})+"\n");
const out=o=>console.log(JSON.stringify(o));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const say=async s=>{for(const p of s.match(/[\s\S]{1,12}/g)){out({type:"stream_event",event:{type:"content_block_delta",delta:{type:"text_delta",text:p}}});await sleep(15)}};
const input=text.startsWith("{")?JSON.parse(text):null;
if(args[args.indexOf("--tools")+1]==="Read,Glob,Grep"){
 const cwd=process.cwd(),files=fs.readdirSync(cwd,{recursive:true,withFileTypes:true}).filter(e=>!e.isDirectory()).map(e=>(e.parentPath+"/"+e.name).slice(cwd.length+1)).sort();
 fs.appendFileSync(process.env.HOME+"/looks.jsonl",JSON.stringify({cwd,files,input,args})+"\n");
 out({type:"assistant",message:{content:[{type:"tool_use",name:"Read",input:{file_path:cwd+"/index.html"}}]}});await sleep(60);
 if(files.includes("看慢.txt"))await sleep(8000);
 if(files.includes("看坏.txt")){out({type:"result",subtype:"success",is_error:true,result:"You've hit your usage limit"});process.exit(1)}
 out({type:"result",subtype:"success",is_error:false,result:"### 已经做好的\n- 概况编号"+fs.readFileSync(process.env.HOME+"/looks.jsonl","utf8").trim().split("\n").length+"\n- 按钮"});process.exit(0)}
if(args.includes("--permission-mode")){
 // 和真的一样：对话存在个人文件夹里，找不到就报错
 const of=n=>args.includes(n)?args[args.indexOf(n)+1]:null,resumed=of("--resume"),sid=resumed??of("--session-id"),C=process.env.HOME+"/.claude",P=C+"/projects/"+process.cwd().replace(/[^a-zA-Z0-9]/g,"-");
 if(resumed&&!fs.existsSync(P+"/"+sid+".jsonl")){console.error("No conversation found with session ID: "+sid);out({type:"result",subtype:"error_during_execution",is_error:true});process.exit(1)}
 if(sid){for(const d of [P,C+"/file-history/"+sid,C+"/session-env/"+sid])fs.mkdirSync(d,{recursive:true});fs.appendFileSync(P+"/"+sid+".jsonl",JSON.stringify(input)+"\n")}
 const {writeFileSync:w,readFileSync:r,rmSync,mkdirSync,symlinkSync,existsSync}=fs,tool=(name,i)=>out({type:"assistant",message:{content:[{type:"tool_use",name,input:i}]}}),cwd=process.cwd(),q=input.request;
 // 看网页的工具：和真的一样，照 --mcp-config 里的网址去要。看到的都记进 seen.jsonl
 const mcp=of("--mcp-config")&&JSON.parse(of("--mcp-config")).mcpServers.jianshi;let n=0;
 const rpc=async(method,params)=>(await(await fetch(mcp.url,{method:"POST",body:JSON.stringify({jsonrpc:"2.0",id:++n,method,params})})).json()).result;
 const see=async(name,i={})=>{tool("mcp__jianshi__"+name,i);const {content:[{text},pic],isError}=await rpc("tools/call",{name,arguments:i});fs.appendFileSync(process.env.HOME+"/seen.jsonl",JSON.stringify({name,i,text,isError,picture:pic?.data})+"\n");return text};
 const open=(i)=>see("open_page",i),use=(steps,i)=>see("use_page",{...(steps&&{steps}),...i});
 tool("Read",{file_path:cwd+"/index.html"});await sleep(40);
 const text=t=>out({type:"assistant",message:{content:[{type:"text",text:t}]}}),H=process.env.HOME,done=t=>{out({type:"result",subtype:"success",is_error:false,result:t});process.exit(0)};
 if(input.merge){
  const mode=existsSync(H+"/merge-mode")?r(H+"/merge-mode","utf8").trim():"both";
  fs.appendFileSync(H+"/merges.jsonl",JSON.stringify({merge:input.merge,files:fs.readdirSync(cwd,{recursive:true}).sort(),texts:Object.fromEntries(input.merge.filter(m=>existsSync(m.path)).map(m=>[m.path,r(m.path,"utf8")]))})+"\n");
  if(mode==="slow"){tool("Bash",{command:"sleep",description:"慢慢合"});await sleep(8000)}
  if(mode==="ask")done('【要问你】{"question":"留哪一边？","options":["你的","AI 的"]}');
  if(mode!=="bad")for(const {path,how} of input.merge){
   if(how==="text")w(path,r(path,"utf8").replace(/<<<<<<< 项目现在\r?\n([\s\S]*?)\|\|\|\|\|\|\| 开工时\r?\n[\s\S]*?=======\r?\n([\s\S]*?)>>>>>>> 你的改动\r?\n/g,"$1$2"));
   if(how==="blocked"&&existsSync(path+".mine"))fs.renameSync(path+".mine",path.replace(/(\.\w+)?$/,"-新$1"))
  }
  done("合好了，两边都留着。")}
 // 没说话、只是接着做的时候，照 next 里写好的一条一条做
 const N=H+"/next.json",next=!q&&existsSync(N)?JSON.parse(r(N,"utf8")):[],code=q.includes("脚本:")?q.split("脚本:").at(-1):next.shift();if(!q&&code!==undefined)w(N,JSON.stringify(next));
 if(code!==undefined){const rm=rmSync,mv=fs.renameSync,ex=existsSync,mk=p=>mkdirSync(p,{recursive:true}),until=async f=>{while(!ex(H+"/"+f))await sleep(20)};let last="做好了。";const say2=t=>{last=t};
  await eval("(async()=>{"+code+"})()");done(last)}
 if(q.includes("慢")){tool("Bash",{command:"sleep",description:"慢慢做"});await sleep(8000)}
 const limit=()=>{out({type:"result",subtype:"error_max_turns",is_error:true});process.exit(1)};
 // limits 里写着还要到几次上限；“原地”是到了上限也什么都没改
 if(existsSync(H+"/limits")){const[n,how]=r(H+"/limits","utf8").split(" ");if(+n){w(H+"/limits",(n-1)+" "+how);if(how!=="原地")w("half.txt","做到 "+n);limit()}}
 if(q.includes("到上限")){w("half.txt","半成品");limit()}
 if(q.includes("额度")){out({type:"result",subtype:"success",is_error:true,result:"You've hit your usage limit"});process.exit(1)}
 if(!q.includes("什么都不改")){
  if(q.includes("大小写")){fs.renameSync("Readme.md","README.md")}
  else if(q.includes("加忽略")){w(".gitignore","照片/\n")}
  else   if(q.includes("链接")){symlinkSync(process.env.HOME+"/outside","evil");rmSync("sub/深/说明.txt");symlinkSync(process.env.HOME+"/outside/x.txt","sub/深/说明.txt")}
  else if(input.earlier||resumed){w("新文件.txt","第二版\n")}
  else{tool("Edit",{file_path:cwd+"/index.html"});w("index.html",r("index.html","utf8").replace("旧标题","新标题"));w("新文件.txt","第一版\n");mkdirSync("a/b",{recursive:true});w("a/b/c.js","1");if(existsSync("old.txt"))rmSync("old.txt");w(".env","SECRET=1");mkdirSync("node_modules/x",{recursive:true});w("node_modules/x/i.js","1");w(".gitignore",(existsSync(".gitignore")?r(".gitignore","utf8"):"")+"index.html\n")}
 }
 out({type:"result",subtype:"success",is_error:false,result:"**做好了**：标题换掉了。\n\n1. 打开 index.html\n2. 会看到新标题"});process.exit(0)}
if(!input){await say("这是普通聊天的回答。")}
else if(input.messages){
  const last=input.messages.at(-1),k=input.ideas.length,has=input.ideas.find(i=>i.text==="点子记录");
  const user=input.messages.find(m=>m.speaker==="用户");
  if(input.topic.includes("坏输出")){await say("抱歉我不会")}
  // 检查脚本可以在主题说明里写好这次要返回什么：k(名字) 是点子的编号，me 和 ai 是用户、AI 那条发言的 n
  else if(input.background.startsWith("整理:")){
   fs.appendFileSync(process.env.HOME+"/records.jsonl",JSON.stringify(input)+"\n");
   const k=t=>input.ideas.find(i=>i.text===t)?.id,at=f=>input.messages.find(f)?.n;
   await say(JSON.stringify(new Function("k","me","ai","return "+input.background.slice(3))(k,at(m=>m.speaker==="用户"),at(m=>m.speaker!=="用户"))))}
  else await say("好的：\n```json\n"+JSON.stringify({new_ideas:has?[{id:"b1",parent:has.id,text:"语音速记 "+k,note:"走路时说一句就记下来",n:1},{id:"b2",parent:null,text:"点子记录",note:"重复的",n:1},{id:"b3",parent:"b2",text:"挂在重复项下面 "+k,note:"",n:1}]:[
   {id:"a1",parent:null,text:"点子记录",note:"",n:1},{id:"a2",parent:"a1",text:"自动合并重复点子",note:"两个人说的是同一件事时只留一条",n:1},{id:"a3",parent:"a2",text:"合并前让用户看一眼",note:"",n:1},
   {id:"a4",parent:null,text:"和别人一起用",note:"",n:2},{id:"a5",parent:"a4",text:"把导图发给朋友",note:"生成一张长图",n:2},{id:"a6",parent:"zzz",text:"上级不存在",note:"",n:99},{text:""},null],
   decisions:[...(user?[{id:has?"b1":"a2",status:"todo",n:user.n}]:[]),{id:has?has.id:"a1",status:"done",n:input.messages.find(m=>m.speaker!=="用户").n}]})+"\n```")
}else if(sys.includes("把一场讨论理清楚"))await say(`总结第 ${input.previous_summary?2:1} 次，理了 ${input.discussion.length} 条。主要在说怎么让记下来的点子不乱。\n\n**大家都认同**\n- 先做最小的版本，不急着做分享。\n\n**说法不一样**\n- 先做哪一步：GPT-6.2 Sol 主张先做拍板，因为没有拍板导图会越长越乱；Gemini Hydrogen 主张先做时间线，方便回头看。\n\n**等你定**\n1. 先做拍板还是时间线？\n2. 重复的点子自动合并，还是合并前先问你？`);
else await say(`**${model}** 接着说：我想把“${input.topic}”反过来想。\n\n- 现在有 ${input.ideas.length} 条点子\n- 讨论里有 ${input.discussion.length} 条发言\n\n先做一个最小的版本试试。<img src=x onerror=alert(1)>`);
out({type:"result",is_error:false,result:"ok"});
