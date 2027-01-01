import test from 'node:test';
import assert from 'node:assert/strict';
import {DailyVisitors, shanghaiDate, parseLines, visitResponse, companionResponse, readEffectiveVisitors, COMPANION_GENERATION_PROMPT} from '../src/companion.js';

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
    get: async key => values.get(key),
    getAlarm: async()=>alarm, setAlarm:async value=>{alarm=value;}, deleteAll:async()=>values.clear(),
  };
}
const call = (object, visitorId) => object.fetch(new Request('https://counter/',{method:'POST',body:JSON.stringify({date:'2026-12-11',visitorId})})).then(r=>r.json());

test('北京时间午夜切换日期',()=>{
  assert.equal(shanghaiDate(Date.parse('2026-12-11T15:59:59Z')),'2026-12-11');
  assert.equal(shanghaiDate(Date.parse('2026-12-11T16:00:00Z')),'2026-12-12');
});
test('并发有效访客按 ID 去重，同一天只增加一次，次日重新计数',async()=>{
  const today = new DailyVisitors({storage:storage()});
  const results = await Promise.all(['visitor-a','visitor-b','visitor-a','visitor-c'].map(id=>call(today,id)));
  assert.deepEqual(results.map(r=>r.visitors),[1,2,2,3]);
  const tomorrow = new DailyVisitors({storage:storage()});
  assert.equal((await call(tomorrow,'visitor-b')).visitors,1);
});
test('不接受跨站或预览的计数请求，不泄露计数绑定配置',async()=>{
  const request = new Request('https://docs.yychuiyan.com/api/chat/companion/visit',{method:'POST',headers:{Origin:'http://localhost:5173'}});
  assert.equal((await visitResponse(request,{})).status,403);
});
test('有效访客接口可读取、登记当前日期计数并拒绝非法 ID',async()=>{
  const objects = new Map();
  const env = {DAILY_VISITORS:{
    idFromName: date => date,
    get: date => {
      if (!objects.has(date)) objects.set(date, new DailyVisitors({storage:storage()}));
      return objects.get(date);
    },
  }};
  const url = 'https://docs.yychuiyan.com/api/chat/companion/visit';
  const post = visitorId => visitResponse(new Request(url,{
    method:'POST', headers:{Origin:'https://docs.yychuiyan.com'}, body:JSON.stringify({visitorId}),
  }),env);

  assert.equal((await (await post('visitor-a')).json()).visitors,1);
  assert.equal((await (await post('visitor-a')).json()).visitors,1);
  assert.equal((await (await post('visitor-b')).json()).visitors,2);
  const read = await visitResponse(new Request(url),env);
  assert.equal(read.status,200);
  assert.equal((await read.json()).visitors,2);
  assert.equal((await post('bad')).status,400);
  assert.equal(await readEffectiveVisitors(env),2);
});
test('AI 不能生成数字、更新统计或超长气泡',()=>{
  assert.deepEqual(parseLines(JSON.stringify({lines:['来坐坐，一起翻翻书。','今天新增3篇博客','欢迎来到喵喵的技术博客','今天新增三篇博客','你是第十位访客','a'.repeat(25)]})),['来坐坐，一起翻翻书。']);
  assert.match(COMPANION_GENERATION_PROMPT,/欢迎来到炊烟小站/);
  assert.match(COMPANION_GENERATION_PROMPT,/不得称为“技术博客”/);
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
