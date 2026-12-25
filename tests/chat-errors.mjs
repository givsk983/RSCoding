import {start,checker,ALL} from "./lib.mjs";const {ok,end}=checker("出错和中断");
const [a,b,c,d]=await Promise.all([start("quota",4402,{mode:"quota",env:{MOCK_GPT:"limit"}}),start("login",4403,{mode:"login"}),start("model",4404,{mode:"model"}),start("nodelta",4405,{mode:"nodelta"})]);
const one=async(x,topic,seats)=>{const {id}=await x.json("/api/boards",{topic});return[id,await x.drive(id,"round",{text:"来",seats})]};
let [id,s]=await one(a,"t",ALL);ok(s.messages.length===3&&s.failures.length===2,"两家用完，其他人照常",s.failures);ok(s.failures.map(f=>f.code).join()==="chatgpt_limit,gemini_limit","错误代码",s.failures);ok(s.ideas.length>0,"照样记点子");
[,s]=await one(b,"t",[ALL[3]]);ok(s.failures[0]?.code==="gemini_login","没登录",s.failures);ok(s.messages.length===1,"只有用户的话");
[,s]=await one(c,"t",[ALL[3]]);ok(s.failures[0]?.code==="model_unavailable","型号不可用",s.failures);
[,s]=await one(d,"t",[ALL[3]]);ok(s.messages[1]?.content==="只有最后结果","没有流式时用最终结果",s.messages);ok(s.failures[0]?.model===null&&s.failures[0].code==="bad_output","Gemini 记录输出不合格会提示",s.failures);
[id,s]=await one(a,"坏输出",[ALL[0]]);ok(s.failures[0]?.code==="bad_output"&&s.messages.some(m=>!m.recorded),"没记成，留着重试",s.failures);
await a.json(`/api/boards/${id}/edit`,{topic:"好了"});s=await a.drive(id,"record");ok(s.ideas.length>0&&s.messages.every(m=>m.recorded)&&!s.failures.length,"重试记录成功");
// 停止、重复开始、刷新后接上、进行中删除
const {id:x}=await b.json("/api/boards",{topic:"停"});const w1=await b.watch(x),w2=await b.watch(x);await b.post(`/api/boards/${x}/round`,{text:"",seats:[ALL[0],ALL[1]]});
ok((await b.post(`/api/boards/${x}/round`,{seats:[ALL[0]]})).status===409,"不能同时两轮");
for(let e;(e=await w1.next()).type!=="text";);const add=await b.json(`/api/boards/${x}/ideas`,{text:"讨论中加的"});ok(add.run&&add.ideas.length===1,"进行中也能改点子");
await b.post(`/api/boards/${x}/stop`);const d1=await w1.until(d=>!d.run),d2=await w2.until(d=>d.messages.length&&!d.run);w1.close();w2.close();
ok(!d1.run&&!d2.run,"两个页面都收到结束");ok(d1.messages.length===1&&!d1.messages[0].complete,"停下后保留说到一半的，后面的不再说",d1.messages);ok(!b.calls().some(c=>c.model==="claude-haiku-5-5"),"停下后不记录");
const {id:y}=await b.json("/api/boards",{topic:"删"});const w3=await b.watch(y);await b.post(`/api/boards/${y}/round`,{text:"",seats:[ALL[0],ALL[1]]});for(let e;(e=await w3.next()).type!=="text";);await b.post(`/api/boards/${y}/delete`);
const e3=await w3.until(d=>!d.board);ok(e3.board===null&&await w3.next()===null,"进行中删除，页面收到通知，连接断开");await new Promise(r=>setTimeout(r,300));ok(b.p.exitCode===null&&!/Error/.test(b.log()),"后台没崩",b.log());
// 退出时保留半句话
const {id:z}=await b.json("/api/boards",{topic:"退"});const w4=await b.watch(z);await b.post(`/api/boards/${z}/round`,{text:"",seats:[ALL[0]]});for(let e;(e=await w4.next()).type!=="text";);w4.close();await b.stop();
const b2=await start("login",4403,{data:b.dir});const back=await b2.get(`/api/boards/${z}`);ok(back.messages.length===1&&!back.messages[0].complete,"退出后重开，半句话还在",back.messages);
await Promise.all([a.stop(),b2.stop(),c.stop(),d.stop()]);end();
