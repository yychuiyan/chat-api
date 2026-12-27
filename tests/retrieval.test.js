import test from 'node:test';
import assert from 'node:assert/strict';

const chunks = [{title:'fixture 详解：从生命周期到测试工程',path:'/blog/fixture-guide/',section:'作用域',text:'fixture 为测试提供准备和清理逻辑，通过 scope 控制资源的生命周期。',tags:['pytest']}];

async function runCase(t, fetchIndex) {
  const savedFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = savedFetch; });
  let modelCalls = 0;
  globalThis.fetch = async url => {
    if (url === 'https://example.test/index.json') return fetchIndex();
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    modelCalls++;
    return new Response('data: [DONE]\n\n');
  };
  const { default: worker } = await import(`../src/index.js?case=${t.name}`);
  const response = await worker.fetch(new Request('https://example.test/api/chat', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({messages:[{role:'user',content:'fixture'}]}),
  }), {DEEPSEEK_API_KEY:'test-placeholder',INDEX_URL:'https://example.test/index.json'}, {waitUntil(){}});
  return {response, modelCalls};
}

test('冷启动索引超过 400ms，仍能命中文章并调用模型', async t => {
  const {response,modelCalls} = await runCase(t, async () => {
    await new Promise(resolve => setTimeout(resolve,600));
    return Response.json({chunks});
  });
  assert.equal(response.status,200);
  assert.equal(modelCalls,1);
  assert.match(await response.text(),/fixture 详解/);
});

test('索引下载失败返回可重试错误，不冒充无匹配', async t => {
  const {response,modelCalls} = await runCase(t, () => new Response('',{status:503}));
  assert.equal(response.status,503);
  assert.equal((await response.json()).error.code,'index_unavailable');
  assert.equal(modelCalls,0);
});

test('索引成功加载但没有相关内容，才返回无匹配', async t => {
  const {response,modelCalls} = await runCase(t, () => Response.json({chunks:[]}));
  assert.equal(response.status,200);
  assert.match((await response.json()).reply,/没夹到相关/);
  assert.equal(modelCalls,0);
});

test('英文聊天请求使用英文系统提示和英文参考格式', async t => {
  const savedFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = savedFetch; });
  let upstreamPayload = null;
  globalThis.fetch = async (url, options = {}) => {
    if (url === 'https://example.test/index.json') {
      return Response.json({ chunks });
    }
    assert.equal(url, 'https://api.deepseek.com/chat/completions');
    upstreamPayload = JSON.parse(options.body);
    return new Response('data: [DONE]\n\n');
  };
  const { default: worker } = await import(
    `../src/index.js?case=${t.name}`
  );
  const response = await worker.fetch(
    new Request('https://example.test/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'en',
        messages: [{ role: 'user', content: 'Summarize fixture' }],
      }),
    }),
    {
      DEEPSEEK_API_KEY: 'test-placeholder',
      INDEX_URL: 'https://example.test/index.json',
    },
    { waitUntil() {} },
  );
  assert.equal(response.status, 200);
  const system = upstreamPayload.messages[0].content;
  assert.match(system, /Respond in concise, natural English/);
  assert.match(system, /Reference: 《Title》 \/path/);
  assert.doesNotMatch(system, /参考文章：《标题》/);

  const empty = await worker.fetch(
    new Request('https://example.test/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'en',
        messages: [{ role: 'user', content: '' }],
      }),
    }),
    {
      DEEPSEEK_API_KEY: 'test-placeholder',
      INDEX_URL: 'https://example.test/index.json',
    },
    { waitUntil() {} },
  );
  assert.match((await empty.json()).reply, /pot is empty/i);
});
