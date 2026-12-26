#!/usr/bin/env node
const args=process.argv.slice(2),model=args[args.indexOf("--model")+1],sys=args[args.indexOf("--system-prompt")+1];
const fs=await import("node:fs");let raw="";for await(const c of process.stdin)raw+=c;
const text=JSON.parse(raw).message.content.at(-1).text;
fs.appendFileSync(process.env.HOME+"/calls.jsonl",JSON.stringify({tool:"claude",model,sys,text,args,env:Object.keys(process.env)})+"\n");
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
 if(q.includes("脚本:")){const rm=rmSync,mv=fs.renameSync,ex=existsSync,mk=p=>mkdirSync(p,{recursive:true}),until=async f=>{while(!ex(H+"/"+f))await sleep(20)};let last="做好了。";const say2=t=>{last=t};
  await eval("(async()=>{"+q.split("脚本:")[1]+"})()");done(last)}
 if(q.includes("慢")){tool("Bash",{command:"sleep",description:"慢慢做"});await sleep(8000)}
 if(q.includes("到上限")){w("half.txt","半成品");out({type:"result",subtype:"error_max_turns",is_error:true});process.exit(1)}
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
