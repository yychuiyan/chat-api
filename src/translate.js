const DS_ENDPOINT = 'https://api.deepseek.com/chat/completions';
const MAX_BLOCKS = 40;
const MAX_BLOCK_CHARS = 12000;
const MAX_TOTAL_CHARS = 80000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function bearerToken(request) {
  const header = request.headers.get('Authorization') || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function cleanTranslation(raw) {
  const text = String(raw || '').trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const source = fenced ? fenced[1] : text;
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('translation_response_not_json');
  return JSON.parse(source.slice(start, end + 1));
}

function normalizeTranslation(source, raw) {
  let value = String(raw || '').trim();
  if (!String(source || '').includes('\\"')) {
    value = value.replace(/\\"/g, '"');
  }
  return value;
}

export async function translateResponse(request, env, fetcher = fetch) {
  if (request.method !== 'POST') {
    return json({ error: { code: 'method', message: '仅支持 POST' } }, 405);
  }
  const token = String(env.TRANSLATION_TOKEN || '');
  if (token.length < 16 || bearerToken(request) !== token) {
    return json({ error: { code: 'unauthorized', message: '翻译接口认证失败' } }, 401);
  }
  const apiKey = String(env.DEEPSEEK_API_KEY || '');
  if (!apiKey) {
    return json({ error: { code: 'not_configured', message: '模型尚未配置' } }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: { code: 'bad_request', message: '请求不是合法 JSON' } }, 400);
  }
  const sourceLanguage = String(body.sourceLanguage || 'zh-CN');
  const targetLanguage = String(body.targetLanguage || 'en-US');
  if (sourceLanguage !== 'zh-CN' || targetLanguage !== 'en-US') {
    return json({ error: { code: 'unsupported_language', message: '仅支持中文翻译为英文' } }, 400);
  }
  const blocks = Array.isArray(body.blocks)
    ? body.blocks.map((item) => ({
        id: String(item?.id || '').slice(0, 80),
        text: String(item?.text || ''),
      }))
    : [];
  if (!blocks.length || blocks.length > MAX_BLOCKS) {
    return json({ error: { code: 'invalid_blocks', message: '翻译段落数量不正确' } }, 400);
  }
  let total = 0;
  for (const block of blocks) {
    if (!/^[a-z0-9_-]{1,80}$/i.test(block.id) || !block.text.trim()) {
      return json({ error: { code: 'invalid_blocks', message: '翻译段落格式不正确' } }, 400);
    }
    if (block.text.length > MAX_BLOCK_CHARS) {
      return json({ error: { code: 'block_too_large', message: '单个翻译段落过长' } }, 413);
    }
    total += block.text.length;
  }
  if (total > MAX_TOTAL_CHARS) {
    return json({ error: { code: 'payload_too_large', message: '单次翻译内容过长' } }, 413);
  }
  const glossary = Array.isArray(body.glossary)
    ? body.glossary
        .map((item) => String(item || '').trim().slice(0, 100))
        .filter(Boolean)
        .slice(0, 80)
    : [];

  const system = [
    '你是炊烟小站的专业技术文档翻译器。',
    '将给定中文段落翻译成自然、准确、简洁、符合英文技术文档习惯的英语，不要逐字硬译。',
    '保持技术含义、语气、步骤顺序和 Markdown 格式，不扩写、不删减、不添加解释。',
    '标题、列表、编号、引用、表格列数、换行和段落顺序必须与原文一致；不要额外添加 #、列表符号或其他 Markdown 前缀。',
    '形如 ⟦KEEP_n⟧ 的占位符代表代码、链接、URL、HTML 或 Markdown 结构标记，必须原样保留且各出现一次，不要翻译、删除、合并或移动。',
    '代码、命令、变量名、URL、文件路径和产品名保持原样。',
    '术语必须优先遵循 glossary。',
    '普通英文文本使用正常引号，不要输出不必要的反斜杠转义引号。',
    '只返回 JSON：{"blocks":[{"id":"原 id","translation":"英文"}]}。',
    'blocks 必须与输入数量和 id 完全一致，不得遗漏、合并、增加段落。',
  ].join('\n');

  let upstream;
  try {
    upstream = await fetcher(DS_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: env.DS_MODEL || 'deepseek-v4-flash',
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content: JSON.stringify({
              sourceLanguage,
              targetLanguage,
              glossary,
              blocks,
            }),
          },
        ],
        thinking: { type: 'disabled' },
        response_format: { type: 'json_object' },
        temperature: 0.15,
        max_tokens: Math.min(8192, Math.max(1200, Math.ceil(total * 1.8))),
        stream: false,
      }),
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    return json({ error: { code: 'model_timeout', message: '模型请求超时' } }, 504);
  }
  if (!upstream.ok) {
    return json(
      { error: { code: 'model_failed', message: `模型请求失败（HTTP ${upstream.status}）` } },
      502,
    );
  }

  let data;
  try {
    data = await upstream.json();
  } catch {
    return json({ error: { code: 'model_invalid', message: '模型响应格式异常' } }, 502);
  }
  const raw = data?.choices?.[0]?.message?.content;
  const finishReason = data?.choices?.[0]?.finish_reason;
  if (finishReason === 'length') {
    return json(
      { error: { code: 'model_truncated', message: '模型输出达到长度上限' } },
      502,
    );
  }
  let parsed;
  try {
    parsed = cleanTranslation(raw);
  } catch {
    return json({ error: { code: 'model_invalid', message: '模型未返回有效 JSON' } }, 502);
  }
  const output = Array.isArray(parsed?.blocks) ? parsed.blocks : [];
  const byId = new Map(
    output
      .filter((item) => item && typeof item.id === 'string')
      .map((item) => [item.id, String(item.translation || '')]),
  );
  const translated = blocks.map((block) => ({
    id: block.id,
    translation: normalizeTranslation(block.text, byId.get(block.id)),
  }));
  if (translated.some((item) => !item.translation.trim())) {
    return json({ error: { code: 'model_incomplete', message: '模型翻译结果不完整' } }, 502);
  }
  return json({
    model: env.DS_MODEL || 'deepseek-v4-flash',
    sourceLanguage,
    targetLanguage,
    blocks: translated,
  });
}

