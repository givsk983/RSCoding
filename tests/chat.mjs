import {start,checker,ALL} from "./lib.mjs";const {ok,end}=checker("完整流程"),a=await start("flow",4401);
const st=await a.get("/api/state");ok(st.models.length===12&&st.models.every(s=>s.available),"三家的型号都可用",st.models);ok(st.maxSeats===4,"最多四位");
const {id}=await a.json("/api/boards",{topic:" 渐识渐行 ",background:"已有聊天"});
let s=await a.drive(id,"round",{text:"",seats:ALL}),ev=s.events;
ok(s.run===null,"结束状态");ok(s.messages.length===4,"四条发言",s.messages.length);ok(new Set(s.messages.map(m=>m.angle)).size===4,"角度各不相同");
ok(s.messages[3].content.includes("时间线")&&s.messages[2].content.includes("拍板"),"GPT、Gemini 内容");ok(s.failures.length===0,"无失败",s.failures);
ok(ev.some(e=>e.type==="text"),"流式");ok(ev.some(e=>e.run?.stage==="recording"),"有记录阶段");
const by=t=>s.ideas.find(i=>i.text===t);ok(s.ideas.length===6,"6 条点子",s.ideas.map(i=>i.text));
ok(by("合并前让用户看一眼").parent_id===by("自动合并重复点子").id,"三层结构");ok(by("上级不存在").parent_id===null&&by("上级不存在").message_id===null,"坏的上级/来源降级");
ok(by("点子记录").status==="idea","AI 说的不算拍板");ok(s.messages.every(m=>m.recorded),"已标记");
const c=a.calls();const agy=c.find(x=>x.tool==="agy"),set=JSON.parse(agy.args[agy.args.indexOf("--settings")+1]);
ok(["read_file","write_file","command","unsandboxed","read_url","execute_url","download_url","mcp"].every(x=>set.permissions.deny.includes(x+"(*)"))&&!set.permissions.allow&&set.toolPermission==="strict"&&set.useG1Credits===false&&set.agentMode==="","agy 权限关闭");ok(c.every(x=>!x.env.some(e=>/API_KEY/.test(e))),"密钥不传给程序");
const sp=c.find(x=>x.model==="claude-opus-5-6"),inp=JSON.parse(sp.text);ok(inp.discussion.length===1&&inp.discussion[0].speaker==="Claude Sonnet 5.6","后面的人看得到前面的发言",inp.discussion);
ok(c.find(x=>x.model==="claude-haiku-5-5"),"Haiku 记录");
// 第二轮：用户拍板
s=await a.drive(id,"round",{text:"这个先做 @/etc/passwd /help",seats:["claude-sonnet-5-6"]});
ok(s.messages.length===6&&s.messages[4].model===null,"用户消息");ok(s.messages[5].angle==="real","角度轮换",s.messages[5].angle);
const nw=s.ideas.find(i=>i.text.startsWith("语音速记"));ok(nw?.status==="todo","用户拍板生效",nw);ok(s.ideas.filter(i=>i.text==="点子记录").length===1,"重复不再记");
ok(s.ideas.find(i=>i.text.startsWith("挂在重复项")).parent_id===by("点子记录").id,"重复项的下级挂到原来那条");ok(!a.calls().some(x=>x.text?.includes("@/etc")),"@ 已转义");
// 手动改动
const I=`/api/boards/${id}/ideas`;s=await a.json(I,{text:"我加的",note:"n",parent:nw.id});const mine=s.ideas.find(i=>i.text==="我加的");ok(mine.parent_id===nw.id,"手动加");
s=await a.json(`${I}/${mine.id}`,{status:"doing"});ok(s.ideas.find(i=>i.id===mine.id).status==="doing"&&s.ideas.find(i=>i.id===mine.id).note==="n","只改状态");
ok((await a.post(`${I}/${mine.id}`,{status:"xx"})).status===400,"坏状态");ok((await a.post(I,{text:"x".repeat(61)})).status===413,"太长");ok((await a.post(I,{text:" "})).status===400,"空名字");
const other=(await a.json("/api/boards",{topic:"另一场"})).id;ok((await a.post(`/api/boards/${other}/ideas/${mine.id}`,{text:"改别人的"})).status===404,"不能跨场改");
ok((await a.post(`/api/boards/${other}/ideas`,{text:"q",parent:mine.id})).status===404,"不能跨场挂");
s=await a.json(`${I}/${nw.id}/delete`);ok(!s.ideas.some(i=>i.id===mine.id||i.id===nw.id),"连下级一起删");
s=await a.json(`/api/boards/${id}/edit`,{topic:"新名字",background:"b"});ok(s.board.topic==="新名字"&&s.board.background==="b","改说明");
ok((await a.post("/api/boards",{topic:""})).status===400,"空主题");ok((await a.post(`/api/boards/${id}/round`,{seats:["nope"]})).status===400,"无座位");
ok((await a.post(`/api/boards/${id}/delete`,{},"http://evil.test")).status===403,"别的网站不能操作");
// 风暴内容不进线索
const cl=await a.get("/api/clues");ok(cl.waiting===0,"风暴里的话不拿去整理线索",cl.waiting);ok(cl.options.some(o=>o.provider==="gemini"&&o.available),"线索可选 Gemini");
// 普通聊天没坏
const ch=await a.events(await a.post("/api/chat",{model:"claude-sonnet-5-6",text:"你好"}));ok(ch.at(-1).type==="done"&&ch.filter(e=>e.text).map(e=>e.text).join("")==="这是普通聊天的回答。","普通聊天",ch.at(-1));
const cg=await a.events(await a.post("/api/chat",{model:"gpt-6.2-sol",text:"你好"}));ok(cg.at(-1).type==="done","GPT 聊天");
await a.post(`/api/boards/${id}/delete`);ok((await a.get("/api/state")).boards.length===1,"删除");ok((await fetch(a.O+`/api/boards/${id}`)).status===404,"删后 404");
ok(!/Error|error/.test(a.log()),"后台无报错",a.log());await a.stop();end();
