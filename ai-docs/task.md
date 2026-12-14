# Tasks

## Roadmap

### M1 全栈工程底座与认证数据层

状态：DONE

- 初始化 pnpm monorepo：`packages/shared`、`apps/server`（Hono + Drizzle + SQLite + `ts-fsrs`）、`apps/web`（Vue 3 + TypeScript + Vite + Pinia + Vue Router + Element Plus）。
- 实现数据库 Schema（`decks`、`cards`、`card_schedules`、`review_logs`、`auth`）与迁移。
- 实现单用户首次安装页、Session 认证、CSRF 防护、健康检查与统一错误处理。
- 验收：前后端 typecheck、单测、构建通过；首次安装与登录闭环可用。

### M2 卡组管理、基础记忆模式与今日到期混刷

状态：DONE

- 实现卡组与条目 CRUD，支持 `exact`（精确背诵/清单）、`cloze`（挖空填空）、`flashcard`（闪卡自评）三种无 AI 依赖模式。
- 实现服务端精确判定、挖空解析、FSRS 调度事务更新与 **今日到期条目混刷** 主复习流。
- 接入浏览器原生 Web Speech API（可编辑填充 + 键盘回退）。
- 验收：三种基础模式在电脑与手机上完成“建卡 → 混刷 → 排期推进”闭环。

### M3 AI 能力网关与三大 AI 协助场景

状态：DONE

- 搭建统一 AI 网关（支持多模型配置与按场景路由、SSE 流式输出、超时降级）。
- 实现 **自动笔记转题**（流式生成草稿 → 用户勾选编辑 → 批量入库）。
- 实现 **3 级渐进式卡壳提示**（跨模式复用，并与评分状态联动）。
- 实现 **面试题语义判定**（精确命中短路 + 四态判定）与 **费曼口述追问**（上限 3 轮 + 盲区总结）。
- 验收：AI 失败/超时不记错；离线于 AI 时 M2 模式不受影响；固定回归集通过。

### M4 PWA、旧数据迁移与生产部署

状态：TODO

- 配置 PWA manifest、静态外壳缓存、业务 API `NetworkOnly` 与更新提示。
- 编写 `memory-tool` SQLite 一次性无损导入脚本（原库只读保留）。
- 提供 `Dockerfile`、`compose.yaml`（含 Caddy 自动 HTTPS 模板与 SQLite 备份方案）。
- 验收：Docker 一键启动、HTTPS 下 PWA 安装与麦克风正常、备份可恢复。
