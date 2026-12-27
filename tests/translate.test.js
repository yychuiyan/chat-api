import test from 'node:test';
import assert from 'node:assert/strict';
import { translateResponse } from '../src/translate.js';

const env = {
  DEEPSEEK_API_KEY: 'deepseek-test-key',
  TRANSLATION_TOKEN: 'translation-test-token',
  DS_MODEL: 'deepseek-v4-flash',
};

function request(body, token = env.TRANSLATION_TOKEN) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return new Request('https://docs.yychuiyan.com/api/chat/internal/translate', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

test('内部翻译接口要求独立 Bearer Token', async () => {
  const response = await translateResponse(
    request(
      {
        sourceLanguage: 'zh-CN',
        targetLanguage: 'en-US',
        blocks: [{ id: 'title', text: '安装与配置' }],
      },
      'wrong-token',
    ),
    env,
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, 'unauthorized');
});

test('内部翻译接口复用现有 DeepSeek 模型并校验 block ID', async () => {
  let upstreamPayload = null;
  const response = await translateResponse(
    request({
      sourceLanguage: 'zh-CN',
      targetLanguage: 'en-US',
      glossary: ['fixture', 'mock'],
      blocks: [
        { id: 'title', text: '安装与配置' },
        { id: 'p1', text: '首先安装依赖。' },
      ],
    }),
    env,
    async (_url, init) => {
      upstreamPayload = JSON.parse(init.body);
      return Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                blocks: [
                  { id: 'title', translation: 'Installation and Configuration' },
                  { id: 'p1', translation: 'First, install the dependencies.' },
                ],
              }),
            },
          },
        ],
      });
    },
  );
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.model, 'deepseek-v4-flash');
  assert.deepEqual(data.blocks, [
    { id: 'title', translation: 'Installation and Configuration' },
    { id: 'p1', translation: 'First, install the dependencies.' },
  ]);
  assert.equal(upstreamPayload.model, 'deepseek-v4-flash');
  assert.equal(upstreamPayload.response_format.type, 'json_object');
  const systemPrompt = upstreamPayload.messages[0].content;
  assert.match(systemPrompt, /⟦KEEP_n⟧/);
  assert.match(systemPrompt, /不要额外添加 #/);
  assert.match(systemPrompt, /反斜杠转义引号/);
});

test('模型输出多余的转义引号会被还原为正常英文引号', async () => {
  const response = await translateResponse(
    request({
      sourceLanguage: 'zh-CN',
      targetLanguage: 'en-US',
      blocks: [{ id: 'title', text: 'ASPICE：汽车软件研发的过程体检' }],
    }),
    env,
    async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                blocks: [
                  {
                    id: 'title',
                    translation:
                      'ASPICE Getting Started: \\"Process Physical Examination\\"',
                  },
                ],
              }),
            },
          },
        ],
      }),
  );
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.blocks, [
    {
      id: 'title',
      translation:
        'ASPICE Getting Started: "Process Physical Examination"',
    },
  ]);
});

test('模型遗漏段落时拒绝不完整翻译', async () => {
  const response = await translateResponse(
    request({
      sourceLanguage: 'zh-CN',
      targetLanguage: 'en-US',
      blocks: [
        { id: 'title', text: '安装' },
        { id: 'p1', text: '第二段' },
      ],
    }),
    env,
    async () =>
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                blocks: [{ id: 'title', translation: 'Installation' }],
              }),
            },
          },
        ],
      }),
  );
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, 'model_incomplete');
});

test('模型因输出上限被截断时返回明确错误', async () => {
  const response = await translateResponse(
    request({
      sourceLanguage: 'zh-CN',
      targetLanguage: 'en-US',
      blocks: [{ id: 'p1', text: '很长的段落' }],
    }),
    env,
    async () =>
      Response.json({
        choices: [
          {
            finish_reason: 'length',
            message: { content: '{"blocks":[' },
          },
        ],
      }),
  );
  assert.equal(response.status, 502);
  assert.equal((await response.json()).error.code, 'model_truncated');
});
