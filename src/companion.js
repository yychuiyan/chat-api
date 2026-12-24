const SITE = 'https://docs.yychuiyan.com';
const pending = new Map();
let contentCache;

export function shanghaiDate(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0,10);
}
const json = (data, status = 200) => Response.json(data, {status, headers:{'Cache-Control':'no-store'}});

export async function visitResponse(request) {
  if (request.method !== 'POST') return json({error:'method'},405);
  // 旧版页面不再增加独立序号，新版欢迎语改读 Umami 今日 UV。
  if (request.headers.get('Origin') !== SITE) return json({error:'origin'},403);
  return json({error:'counter_retired'},410);
}

/** 仅保留旧对象兼容和到期清理；公开接口已停用，不再分配新序号。 */
export class DailyVisitors {
  constructor(state) { this.state = state; }
  async fetch(request) {
    const {date,visitorId} = await request.json();
    const rank = await this.state.storage.transaction(async txn => {
      const key = `visitor:${visitorId}`;
      const existing = await txn.get(key);
      if (existing) return existing;
      const next = (await txn.get('total') || 0) + 1;
      await txn.put({[key]:next,total:next});
      return next;
    });
    if (!await this.state.storage.getAlarm()) await this.state.storage.setAlarm(Date.now()+3*86400000);
    return json({date,rank});
  }
  async alarm() { await this.state.storage.deleteAll(); }
}

async function updates(date) {
  if (!contentCache || Date.now()-contentCache.at > 60000) {
    const res = await fetch(`${SITE}/site-stats.json`,{signal:AbortSignal.timeout(8000)});
    if (!res.ok) throw new Error('content unavailable');
    const data = await res.json();
    if (!data.dailyContent || typeof data.dailyContent !== 'object') throw new Error('content not published');
    contentCache = {at:Date.now(),dates:data.dailyContent};
  }
  const raw = contentCache.dates[date] || {blog:0,life:0,reading:0};
  const result = {};
  for (const key of ['blog','life','reading']) {
    if (!Number.isSafeInteger(raw[key]) || raw[key] < 0) throw new Error('invalid count');
    result[key] = raw[key];
  }
  return result;
}

export function parseLines(content) {
  try {
    const data = JSON.parse(String(content).replace(/^```(?:json)?\s*|\s*```$/g,''));
    if (!Array.isArray(data.lines)) return [];
    return [...new Set(data.lines.filter(s => typeof s === 'string' && s.length >= 4 && s.length <= 24 && !/[\d\n<>]|访客|更新|新增|发布|第.+位/.test(s)))].slice(0,6);
  } catch { return []; }
}

async function generateLines(env, ctx) {
  if (!env.DEEPSEEK_API_KEY) return [];
  // 固定任务、无用户输入；按小时跨请求缓存，气泡跳动不触发模型调用。
  const hour = new Date().toISOString().slice(0,13);
  const key = `${SITE}/_companion-lines/${hour}`;
  const cache = globalThis.caches?.default;
  const cached = await cache?.match(key);
  if (cached) return (await cached.json()).lines;
  if (pending.has(key)) return pending.get(key);
  const save = async lines => {
    try {
      if (cache) await cache.put(key,Response.json({lines},{headers:{'Cache-Control':`public, max-age=${lines.length ? 3600 : 300}`}}));
    } catch { /* 缓存故障不影响气泡降级。 */ }
    return lines;
  };
  const task = (async () => {
    try {
      const res = await fetch('https://api.deepseek.com/chat/completions', {
        method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${env.DEEPSEEK_API_KEY}`},
        body:JSON.stringify({model:env.DS_MODEL || 'deepseek-v4-flash',stream:false,thinking:{type:'disabled'},max_tokens:180,
          messages:[{role:'system',content:'为技术博客里的小猫喵喵写6条自然、温暖、不过度卖萌的气泡短句。每条8到20字，可以邀请阅读、提问或休息。不要声称聊天陪玩等未提供的功能；不得包含任何数字、日期、访客统计或声称网站更新。仅输出JSON对象，格式为 {"lines":["短句"]}。'}]}),
        signal:AbortSignal.timeout(12000),
      });
      if (!res.ok) return await save([]);
      const data = await res.json();
      const lines = parseLines(data.choices?.[0]?.message?.content);
      return await save(lines);
    } catch { return await save([]); }
    finally { pending.delete(key); }
  })();
  pending.set(key, task);
  return task;
}

export async function companionResponse(request, env, ctx) {
  if (request.method !== 'GET') return json({error:'method'},405);
  const date = shanghaiDate();
  const [facts, lines] = await Promise.allSettled([updates(date),generateLines(env,ctx)]);
  // 生成跨过午夜时不把昨天的统计带入新的一天。
  if (date !== shanghaiDate()) return json({error:'day_changed'},503);
  return json({date,lines:lines.status === 'fulfilled' ? lines.value : [],
    updates:facts.status === 'fulfilled' ? facts.value : null});
}
