import assert from 'node:assert/strict'
import {parse,choices,validate,generate,check,address,client,Notice} from '../src/core.mjs'
import fs from 'node:fs'
const a={id:'stable',name:'image-A',graph:parse(fs.readFileSync(new URL('../samples/image-A.json',import.meta.url),'utf8')),prompt:'["10","text"]',image:'["11","image"]',output:'13',confirmed:true}
const config={flows:[a],base:'http://127.0.0.1:3138',mode:'none'}
const ok=(caseId,f)=>Promise.resolve().then(f).then(()=>console.log('PASS',caseId))
for(const s of ['','{}','[]','{','{"nodes":[],"links":[]}','{"1":{"class_type":"X","inputs":{"api_key":"x"}}}'])assert.throws(()=>parse(s),/API JSON|凭据/)
for(const s of ['https://name:pass@host','http://local/?x=3','file:///tmp','http://127.0.0.1:8188?','http://127.0.0.1:8188#','http://127.0.0.1:8188/?','http://127.0.0.1:8188/#','http://127.0.0.1:8188?#','https://host.local/sub?','https://host.local/sub#'])assert.throws(()=>address(s),e=>e instanceof Notice&&/无凭据、无查询参数/.test(e.message))
assert.equal(address('http://127.0.0.1:8188/'),'http://127.0.0.1:8188')
assert.equal(address('https://host.local/sub/'),'https://host.local/sub')
console.log('PASS address bare ?/# rejection')
for(const change of [{prompt:''},{image:''},{image:'',prompt:''},{output:'404'},{prompt:a.image},{confirmed:false},{name:' '}])assert.throws(()=>validate({...a,...change},[]))
assert.throws(()=>validate(a,[{...a,id:'other'}]))
console.log('PASS 2.2-2.5 invalid fields & duplicate')
const qwenPath=new URL('../samples/qwen21-synthetic.json',import.meta.url)
const qwenGraph=parse(fs.readFileSync(qwenPath,'utf8'))
assert.equal(Object.keys(qwenGraph).length,25)
const qwenChoices=choices(qwenGraph)
const qwenEncode=qwenChoices.prompt.find(x=>x.id==='["encode","prompt"]')
const qwenPos=qwenChoices.prompt.find(x=>x.id==='["p_pos","text"]')
const qwenNeg=qwenChoices.prompt.find(x=>x.id==='["p_neg","text"]')
assert.ok(qwenEncode,'encode.prompt must be present')
assert.ok(qwenPos,'p_pos.text must be present')
assert.ok(qwenNeg,'p_neg.text must be present')
assert.equal(qwenChoices.prompt.find(x=>x.id==='["encode","negative_prompt"]'),undefined)
assert.ok(qwenEncode.score>=96,`encode.prompt score should be >=96, got ${qwenEncode.score}`)
assert.equal(qwenNeg.score,5)
assert.equal(qwenChoices.prompt[0].id,'["encode","prompt"]')
assert.equal(qwenChoices.prompt.at(-1).id,'["p_neg","text"]')
assert.ok(qwenChoices.image.some(x=>x.id==='["ref_1","image"]'))
const qwenOutIds=qwenChoices.output.map(x=>x.id)
assert.ok(qwenOutIds.includes('save'),'SaveImageAdvanced node save must be in output choices')
assert.ok(qwenOutIds.includes('p_save'),'SaveImage node p_save must be in output choices')
assert.equal(qwenChoices.output.find(x=>x.id==='save').score,90)
assert.equal(qwenChoices.output.find(x=>x.id==='p_save').score,90)
validate({id:'qwen',name:'Qwen-Synthetic',graph:qwenGraph,prompt:'["encode","prompt"]',image:'["ref_1","image"]',output:'save',confirmed:true},[])
validate({id:'qwen',name:'Qwen-Synthetic',graph:qwenGraph,prompt:'["encode","prompt"]',image:'["ref_1","image"]',output:'p_save',confirmed:true},[])
console.log('PASS qwen21 workflow parse, dual-output prompt scoring & SaveImageAdvanced')
const linkedDual=choices({
 pos_s:{class_type:'PrimitiveString',inputs:{value:'hello'}},
 neg_s:{class_type:'PrimitiveString',inputs:{value:'bad'}},
 p_pos:{class_type:'CLIPTextEncode',inputs:{text:'polish'}},
 enc:{class_type:'TextEncodeQwenImage21',inputs:{prompt:['pos_s',0],negative_prompt:['neg_s',0]}},
 guider:{class_type:'CFGGuider',inputs:{positive:['enc',0],negative:['enc',1]}},
 ks:{class_type:'KSampler',inputs:{positive:['p_pos',0]}},
 prev:{class_type:'PreviewImageAdvanced',inputs:{}},
 adv:{class_type:'SaveImageAdvanced',inputs:{},_meta:{title:'output_image'}},
})
assert.equal(linkedDual.prompt.find(x=>x.id==='["pos_s","value"]').score,96)
assert.equal(linkedDual.prompt.find(x=>x.id==='["neg_s","value"]').score,5)
assert.equal(linkedDual.output.find(x=>x.id==='adv').score,99)
assert.equal(linkedDual.output.find(x=>x.id==='prev').score,50)
console.log('PASS dual-output upstream positive/negative isolation & PreviewImageAdvanced')
let now=0,mode,paths=[],jobs=[]
Object.defineProperty(performance,'now',{value:()=>now})
globalThis.FileReader=class{readAsDataURL(){this.result='data:image/png;base64,AA==';this.onload()}}
globalThis.fetch=async(url,init)=>{
 const path=new URL(url).pathname;paths.push(path)
 assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit')
 if(mode==='denied')return Response.json({},{status:403})
 if(path==='/system_stats')return Response.json({system:{os:'linux'},devices:[]})
 if(path==='/upload/image')return Response.json({name:'upload.png'})
 if(path==='/prompt'){
  if(mode==='lost')throw Error('reset')
  if(mode==='missing')return Response.json({error:{type:'missing_node_type'}},{status:400})
  if(mode==='missing-node-errors')return Response.json({error:{type:'prompt_outputs_failed_validation'},node_errors:{'10':{class_type:'TextEncodeQwenImage21',errors:[{type:'missing_node_type',message:'Node TextEncodeQwenImage21 does not exist'}]}}},{status:400})
  if(mode==='missing-node-extra')return Response.json({error:{type:'prompt_outputs_failed_validation'},node_errors:{'10':{errors:[{type:'missing_node_type',extra_info:{class_type:'CustomNodeX'}}]}}},{status:400})
  if(mode==='missing-model-win')return Response.json({error:{type:'prompt_outputs_failed_validation'},node_errors:{vae:{class_type:'VAELoader',errors:[{type:'value_not_in_list',extra_info:{input_name:'vae_name',received_value:'qwen\\qwen_image_2.1_vae_bf16.safetensors'}}]}}},{status:400})
  if(mode==='missing-model-linux')return Response.json({error:{type:'prompt_outputs_failed_validation'},node_errors:{vae:{class_type:'VAELoader',errors:[{type:'value_not_in_list',extra_info:{input_name:'vae_name',received_value:'qwen/qwen_image_2.1_vae_bf16.safetensors'}}]}}},{status:400})
  if(mode==='missing-model-empty')return Response.json({error:{type:'prompt_outputs_failed_validation'},node_errors:{vae:{class_type:'VAELoader',errors:[{type:'value_not_in_list',extra_info:{input_name:'vae_name',received_value:''}}]}}},{status:400})
  if(mode==='missing-model-secret')return Response.json({error:{type:'prompt_outputs_failed_validation'},node_errors:{vae:{class_type:'VAELoader',errors:[{type:'value_not_in_list',extra_info:{input_name:'vae_name',received_value:'top-secret-token.safetensors'}}]}}},{status:400})
  return Response.json({prompt_id:'job-1'})
 }
 if(path==='/history/job-1'){
  assert.equal(jobs.length,1)
  if(now>=599999&&mode==='edge')return Response.json({'job-1':{outputs:{13:{images:[{filename:'done.png'}]}}}})
  if(mode==='error')return Response.json({'job-1':{status:{status_str:'error'}}})
  if(mode==='empty')return Response.json({'job-1':{status:{completed:true}}})
  return Response.json({})
 }
 if(path==='/view')return new Response(new Blob(['1'],{type:'image/png'}))
 throw Error('unexpected')
}
const p={baseUrl:config.base,model:a.name,prompt:'abc',images:['test'],utils:{toBlob:()=>new Blob(['1'],{type:'image/png'}),sleep:ms=>{now+=now===598000?1999:ms}}}
for(const [name,pattern,count,params={},cfg=config] of [
 ['zero',/导入/,0,{}, {...config,flows:[]}],['ambiguous',/唯一/,0,{}, {...config,flows:[a,a]}],['invalid',/正向提示词/,0,{}, {...config,flows:[{...a,prompt:'404'}]}],
 ['wrong-origin',/渠道地址/,0,{baseUrl:'http://127.0.0.1:3139'}],['blank',/提示词/,0,{prompt:'  '}],['no image',/参考图/,0,{images:[]}],['neither',/提示词、一张参考图/,0,{images:[],prompt:''}],
 ['denied',/鉴权失败/,0],['missing',/^缺少工作流依赖：缺失节点，请检查服务环境$/,1],['missing-node-errors',/^缺少工作流依赖：节点 TextEncodeQwenImage21，请检查服务环境$/,1],['missing-node-extra',/^缺少工作流依赖：节点 CustomNodeX，请检查服务环境$/,1],['missing-model-win',/^缺少工作流依赖：模型 qwen\\qwen_image_2.1_vae_bf16\.safetensors，请检查服务环境$/,1],['missing-model-linux',/^缺少工作流依赖：模型 qwen\/qwen_image_2.1_vae_bf16\.safetensors，请检查服务环境$/,1],['missing-model-empty',/^缺少工作流依赖：缺失模型，请检查服务环境$/,1],['missing-model-secret',/^缺少工作流依赖：缺失模型，请检查服务环境$/,1,{},{...config,mode:'bearer'}],['lost',/状态未知/,1],['error',/执行失败/,1],['empty',/未取得图片/,1],['timeout',/超时.*job-1/,1],['edge',null,1]
]){
 mode=name;paths=[];jobs=[];now=0
 const secret=name==='missing-model-secret'?'top-secret-token':''
 const work=generate(cfg,secret,{...p,...params},job=>jobs.push(job))
 if(pattern)await assert.rejects(work,e=>{console.log(name,e.message);return e instanceof Notice&&pattern.test(e.message)})
 else await work
 assert.equal(paths.filter(k=>k==='/prompt').length,count)
 if(name==='timeout'){assert.equal(now,600000);const len=paths.length;now+=4000;mode='edge';await new Promise(r=>setImmediate(r));assert.equal(paths.length,len);assert.equal(jobs[0].id,'job-1')}
 if(name==='edge')assert.equal(now,599999)
 console.log('PASS',name,'POST',count,'poll',paths.filter(k=>k.startsWith('/history')).length,'clock',now,'ids',jobs.map(x=>x.id))
}
for(const authMode of ['bearer','key']){
 for(const badToken of ['','   ','tok en','tok\nen','tok\r\nX-Inject: 1','中文令牌','tok🚀']){
  paths=[]
  assert.throws(()=>client({...config,mode:authMode},badToken),e=>e instanceof Notice&&/鉴权失败/.test(e.message))
  await assert.rejects(check({...config,mode:authMode},badToken),e=>e instanceof Notice&&/鉴权失败/.test(e.message))
  assert.equal(paths.length,0)
 }
 mode='ok';paths=[]
 await check({...config,mode:authMode},'tok-valid_token.123+/=')
 assert.deepEqual(paths,['/system_stats'])
}
console.log('PASS auth token non-ASCII/newline/whitespace validation')
