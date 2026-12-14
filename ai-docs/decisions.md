# Decisions

## ADR-001 采用全栈 TypeScript pnpm Monorepo 与同源单体

- **状态**：Accepted
- **原因**：无历史 Python 运行时包袱，前后端共享 Zod Schema 与类型契约可消除接口漂移；单用户低并发场景下，Hono + Vue 3 同源单体部署最轻，且 Node 原生对 SSE 流式 AI 输出与 TypeScript 生态（`ts-fsrs`、Drizzle、Vercel AI SDK）支持更好。

## ADR-002 以 SQLite + Drizzle + `ts-fsrs` 实现条目级复习调度

- **状态**：Accepted
- **原因**：主复习入口定为“今日到期条目混刷”，需要条目级调度状态。SQLite 足够承载单用户高频读写，Drizzle 提供类型安全查询与迁移，`ts-fsrs` 提供成熟开源的间隔重复算法，避免手写启发式排期。

## ADR-003 记忆方式采用可插拔 Mode Registry

- **状态**：Accepted
- **原因**：首批即包含 5 种记忆方式（精确背诵、挖空、闪卡、面试题语义判定、费曼口述追问），未来仍可能继续扩展。通过统一条目表 + 按 `mode` 区分的 Zod JSON Payload，新增记忆方式无需反复改主表和调度主干。

## ADR-004 AI 接入层与具体模型厂商解耦

- **状态**：Accepted
- **原因**：不同任务对模型能力与成本要求不同（如笔记拆题/提示偏快，语义判定/费曼追问偏推理），通过统一 AI 网关按场景路由模型，并保证非 AI 模式在无模型配置时完全可用。

## ADR-005 语音输入沿用浏览器原生 Web Speech API

- **状态**：Accepted
- **原因**：零额外音频成本、无需服务端存储音频文件；识别结果仅填充为可编辑文本，任何不支持、拒绝或失败均无损回退键盘且不记错。

## ADR-006 PWA 联网优先且仅缓存静态外壳

- **状态**：Accepted
- **原因**：首版不承担离线业务数据同步与冲突合并，服务端 SQLite 是唯一数据源，业务 API 保持 `NetworkOnly`。
