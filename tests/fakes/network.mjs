// 拦住所有外网请求，GPT 用假数据
const real=globalThis.fetch;
globalThis.fetch=async(url,init)=>{const u=String(url);
 if(/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u))return real(url,init);
 if(u==="https://api.openai.com/v1/responses"){
  const b=JSON.parse(init.body);(await import("node:fs")).appendFileSync(process.env.HOME+"/gpt.jsonl",init.body+"\n");if(process.env.MOCK_GPT==="limit")return Response.json({error:{code:"rate",message:"limit"}},{status:429});
  const t="GPT 不同意上一位：先别急着做导图，缺的是**拍板**这一步。";
  return new Response([...t].map(c=>`data: ${JSON.stringify({type:"response.output_text.delta",delta:c})}\n\n`).join("")+`data: {"type":"response.completed"}\n\n`)}
 throw new Error("测试中不允许访问 "+u)};
