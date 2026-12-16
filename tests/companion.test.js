import test from 'node:test';
import assert from 'node:assert/strict';
import {DailyVisitors, shanghaiDate, parseLines, visitResponse, companionResponse} from '../src/companion.js';

function storage() {
  const values = new Map();
  let queue = Promise.resolve();
  let alarm;
  const txn = {
    get: async key => values.get(key),
    put: async entries => { for (const [k,v] of Object.entries(entries)) values.set(k,v); },
  };
  return {
    transaction: fn => { const task = queue.then(()=>fn(txn)); queue = task.catch(()=>{}); return task; },
    getAlarm: async()=>alarm, setAlarm:async value=>{alarm=value;}, deleteAll:async()=>values.clear(),
  };
}
const call = (object, visitorId) => object.fetch(new Request('https://counter/',{method:'POST',body:JSON.stringify({date:'2026-12-11',visitorId})})).then(r=>r.json());

test('北京时间午夜切换日期',()=>{
  assert.equal(shanghaiDate(Date.parse('2026-12-11T15:59:59Z')),'2026-12-11');
  assert.equal(shanghaiDate(Date.parse('2026-12-11T16:00:00Z')),'2026-12-12');
});
test('并发访客得到不同序号，同一访客刷新保持原序号，次日重新计数',async()=>{
  const today = new DailyVisitors({storage:storage()});
  const results = await Promise.all(['a','b','a','c'].map(id=>call(today,id)));
  assert.deepEqual(results.map(r=>r.rank),[1,2,1,3]);
  const tomorrow = new DailyVisitors({storage:storage()});
  assert.equal((await call(tomorrow,'b')).rank,1);
});
test('不接受跨站或预览的计数请求，不泄露计数绑定配置',async()=>{
  const request = new Request('https://docs.yychuiyan.com/api/chat/companion/visit',{method:'POST',headers:{Origin:'http://localhost:5173'}});
  assert.equal((await visitResponse(request,{})).status,403);
});
test('旧访客计数接口退役，不再读取或增加独立计数',async()=>{
  const request = new Request('https://docs.yychuiyan.com/api/chat/companion/visit', {
    method:'POST', headers:{Origin:'https://docs.yychuiyan.com'},
    body:JSON.stringify({visitorId:'00000000-0000-4000-8000-000000000001'}),
  });
  const env = {get DAILY_VISITORS(){throw new Error('Retired counter must not be accessed');}};
  const response = await visitResponse(request,env);
  assert.equal(response.status,410);
  assert.deepEqual(await response.json(),{error:'counter_retired'});
});
test('AI 不能生成数字、更新统计或超长气泡',()=>{
  assert.deepEqual(parseLines(JSON.stringify({lines:['来坐坐，一起翻翻书。','今天新增3篇博客','今天新增三篇博客','你是第十位访客','a'.repeat(25)]})),['来坐坐，一起翻翻书。']);
});
test('统计不可用时返回未知，不伪造全部为零',async t=>{
  const saved = globalThis.fetch;
  t.after(()=>{globalThis.fetch=saved;});
  globalThis.fetch = async()=>new Response('',{status:503});
  const r = await companionResponse(new Request('https://docs.yychuiyan.com/api/chat/companion'),{},{});
  assert.equal((await r.json()).updates,null);
});

test('并发气泡请求共用一次 AI 生成，后续请求复用缓存',async t=>{
  const savedFetch=globalThis.fetch;
  const savedCaches=globalThis.caches;
  t.after(()=>{globalThis.fetch=savedFetch;globalThis.caches=savedCaches;});
  const cached=new Map();
  globalThis.caches={default:{match:async key=>cached.get(key)?.clone(),put:async(key,response)=>{cached.set(key,response.clone());}}};
  let calls=0;
  globalThis.fetch=async url=>{
    if(String(url).endsWith('site-stats.json')) return Response.json({dailyContent:{}});
    calls++;
    await new Promise(resolve=>setTimeout(resolve,20));
    return Response.json({choices:[{message:{content:JSON.stringify({lines:['来坐坐，一起翻翻书。']})}}]});
  };
  const request=()=>companionResponse(new Request('https://docs.yychuiyan.com/api/chat/companion'),{DEEPSEEK_API_KEY:'test-placeholder'},{});
  const responses=await Promise.all([request(),request(),request()]);
  for(const r of responses) assert.equal((await r.json()).lines.length,1);
  await request();
  assert.equal(calls,1);
});
