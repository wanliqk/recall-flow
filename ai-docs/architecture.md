# Architecture

## 1. Architecture Overview

`recall-flow` 采用 **全栈 TypeScript 同源模块化单体（pnpm Monorepo）** 架构：

- `packages/shared`：前后端共享的 Zod Schema、题型 Payload 定义、API DTO 与纯领域规则（如精确比较、挖空解析）。
- `apps/server`：Hono + Node 22 服务端，负责认证/CSRF、API 与 SSE 流式接口、FSRS 排期引擎、AI 能力网关以及 SQLite/Drizzle 持久化，同时在生产环境托管前端静态资源。
- `apps/web`：Vue 3 + TypeScript + Vite PWA 前端，负责触屏/键盘交互、今日到期混刷队列 UI、多模式作答组件、原生语音转文字与流式 AI 展示。

## 2. Core Abstractions

### 2.1 可插拔记忆模式（Mode Registry）

所有记忆方式共享同一套卡组、FSRS 调度、训练历史和统计底座；新增模式只需注册：

1. **Schema 定义**（`packages/shared`）：该模式的 `content_json` 校验结构。
2. **判定/评分策略**（`apps/server`）：规则判定、自评映射或 AI 判定逻辑，统一产出标准化的复习结果（如 FSRS Rating 与薄弱点标签）。
3. **作答视图组件**（`apps/web`）：该模式的前端交互与提示渲染。

### 2.2 统一 AI 能力网关（AI Gateway）

- 底层通过统一 SDK（Vercel AI SDK / OpenAI 兼容接口）接入 DeepSeek、Gemini、OpenAI、Claude 或本地 Ollama。
- 支持按场景（`note_to_cards` / `hint` / `semantic_judge` / `feynman`）配置不同模型与超时参数。
- 统一处理结构化输出校验、SSE 流式输出、超时取消与优雅降级。

## 3. Dependency Rules

- `packages/shared` 不依赖 UI 框架、Web 框架或数据库驱动。
- 服务端是业务规则、答案判定与 FSRS 状态更新的唯一权威；前端只负责交互展示并消费服务端结果。
- 复习记录写入与 `card_schedules`（FSRS 状态）更新必须在同一 SQLite 事务中完成。
- PWA 仅缓存静态应用外壳，业务 API 一律 `NetworkOnly`。

## 4. Security & Operations

- 单用户 Session Cookie + 写请求 CSRF 防护 + 首次运行一次性安装页。
- 生产部署采用单容器 + Caddy 自动 HTTPS + SQLite 定时/增量备份，敏感数据挂载至独立数据卷且不进版本控制。
