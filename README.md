# 炊烟小站 · 站内问答 API

Cloudflare Worker，给 [炊烟小站](https://docs.yychuiyan.com/) 右下角那只猫（站内问答入口）用。只根据站内 `ai-index.json` 里的文章切片回答，不把 Key 写进前端或本仓库。

线上入口：`https://docs.yychuiyan.com/api/chat`

## 它做什么

1. 问候、闲聊、导出 md、越狱等固定短句直接回，不调模型。
2. 按问题检索站内切片（文章页优先本篇；「这篇 / 本文 / 总结」锁定当前页）。
3. 检索分太低则口语提示换问法，不调模型。
4. 命中后再调 DeepSeek（`deepseek-v4-flash`，关闭思考），SSE 流式返回。

前端组件在站点仓库 `docs/.vitepress/theme/components/ChatWidget.vue`。索引由站点构建时 `scripts/ai-index.mjs` 生成，线上地址：`https://docs.yychuiyan.com/ai-index.json`。

## 仓库结构

```
chat-api/
├── src/index.js      # Worker 入口
├── wrangler.toml     # 名称、模型、索引地址（不含密钥）
├── package.json
└── README.md
```

## 环境变量

| 名称 | 放哪 | 说明 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | **Secret** | DeepSeek Key，必填。不要写进 `wrangler.toml`、`.env` 或前端 `VITE_*` |
| `DS_MODEL` | `[vars]` | 默认 `deepseek-v4-flash` |
| `INDEX_URL` | `[vars]` | 默认 `https://docs.yychuiyan.com/ai-index.json` |
| `ALLOWED_ORIGINS` | 可选 vars | 额外允许的 CORS 源，逗号分隔。默认已含站点域名和本地 `5173` / `4173` |

写入密钥：

```bash
npx wrangler secret put DEEPSEEK_API_KEY
```

本地调试可建 `.dev.vars`（已 gitignore），一行一个 `KEY=value`，不要提交。

## 本地

```bash
npm install
npm run dev
```

`wrangler dev` 会起本地 Worker。站点开发服默认仍打线上 `https://docs.yychuiyan.com/api/chat`，改 Worker 逻辑后必须再部署，本地前端才会看到新行为。

## 部署

```bash
npm install
npx wrangler secret put DEEPSEEK_API_KEY   # 每个账号做一次即可
npx wrangler deploy
```

部署后在 Cloudflare Dashboard → Workers → `docs-chat-api` → Settings → Domains & Routes 加上：

```
docs.yychuiyan.com/api/chat*
```

改了 `src/index.js` 或 `wrangler.toml` 都要再 `npx wrangler deploy`，git push 不会自动发布 Worker。

索引变更要等 **docs 站点重新构建上线** 后，`ai-index.json` 才会更新。

## 请求约定

`POST`，`Content-Type: application/json`。

```json
{
  "messages": [{ "role": "user", "content": "这篇讲了什么" }],
  "summary": "已聊：pytest 登录",
  "lastHits": [],
  "pagePath": "/blog/automation-testing/pytest-login-from-zero/",
  "pageTitle": "pytest 如何从 0 到 1 实现登录"
}
```

- 拒答 / 问候等：`200` + `{ "reply": "..." }`
- 模型回答：`text/event-stream`。首条是 `{ "hits": [...] }`，后面是 DeepSeek 的 SSE chunk
- 错误：`{ "error": { "code": "...", "message": "..." } }`

`lastHits` 用于同题追问复用切片，少打一次索引。路径必须是站内相对路径。

## 注意

- Key 只放 Worker Secret。构建后的站点 JS 是公开的，前端不能带 Key。
- 本仓库已从 Vercel 迁走，`api/chat.js` / `vercel.json` 不再使用。
- `.wrangler/`、`.dev.vars`、`.env*` 不要提交。

## 小猫 AI 气泡与每日数据

- `GET /api/chat/companion` 返回北京时间日期、AI 短句和当日发布数量；只执行固定生成任务，不接收用户提示词。AI 文案按小时缓存，数字由程序填入；统计失败返回 `null`，不伪装成 0。
- 小猫欢迎语与站点面板共用 Umami 统计代理，查询北京时间当天 00:00 至当前的 `visitors`，最多每五分钟刷新一次；不再创建浏览器匿名 ID 或分配访客序号。今日 UV 是统计平台的识别结果，不代表已经验证的真人数。
- `POST /api/chat/companion/visit` 已退役，对正式站点返回 HTTP 410，不再增加旧计数。`DAILY_VISITORS` 类和绑定仅保留旧对象兼容及原有三天到期清理，不执行删除类的迁移。
- 今日数量来自站点构建生成的 `site-stats.json.dailyContent`：博客对应「个人博客」，树洞对应「乐观生活」，读书笔记对应「读书感悟」。仅按 frontmatter `date` 统计新发布内容，排除目录页；编辑旧文章不算新发布。
- 前端每五分钟刷新数据，过期日期不展示；禁用动效时不会自动弹气泡。AI 或 Umami 不可用时使用通用邀请语，不展示过期数字或伪造零值。

本次上线：先发布站点以改用 Umami，再部署 Worker 停用旧计数接口。继续使用已有 `DEEPSEEK_API_KEY` Secret，不向浏览器下发密钥。

验证：`npm test`；`wrangler deploy --dry-run` 只检查打包与绑定，不会发布。
