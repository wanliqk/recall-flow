# recall-flow

面向单用户的跨端主动回忆与间隔复习 PWA：以 **FSRS 今日到期条目混刷** 为核心复习流，整合多种记忆方式（精确背诵/清单、挖空填空、闪卡、面试题语义问答、费曼口述追问）与 AI 大模型协助（笔记转题、渐进式卡壳提示、语义判定与口述追问）。

## 核心特性（规划）

- **统一复习流**：基于 `ts-fsrs` 的条目级间隔复习，打开即进入今日到期条目混刷。
- **可插拔记忆模式**：精确背诵/清单、挖空填空（Cloze）、闪卡（Flashcard）、面试题语义判定、费曼口述追问。
- **AI 全链路协助**：笔记自动转题（草稿审核入库）、3 级渐进式卡壳提示、语义判定与多轮口述追问；支持多模型路由与优雅降级。
- **跨端轻量部署**：全栈 TypeScript 同源单体（Vue 3 PWA + Hono + SQLite/Drizzle），单用户首次安装向导 + Session/CSRF 防护 + 浏览器原生语音转文字。

## 文档导航

- [AGENTS.md](./AGENTS.md)：AI Agent 执行规范
- [ai-docs/requirements.md](./ai-docs/requirements.md)：业务需求与规则
- [ai-docs/architecture.md](./ai-docs/architecture.md)：系统架构与边界
- [ai-docs/decisions.md](./ai-docs/decisions.md)：关键架构决策（ADR）
- [ai-docs/task.md](./ai-docs/task.md)：里程碑与当前任务清单
