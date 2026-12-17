# recall-flow

面向单用户的跨端主动回忆与间隔复习 PWA：以 **FSRS 今日到期条目混刷** 为核心复习流，整合 6 种记忆方式（精确背诵/清单、挖空填空、闪卡、面试题语义问答、费曼口述追问、口述讲稿）与 AI 大模型协助（笔记转题、一键拆解讲稿、一键挖空、渐进式卡壳提示、语义判定与口述追问）。

## 核心特性

- **统一复习流**：基于 `ts-fsrs` 的条目级间隔复习，支持今日到期混刷、卡组专项复习以及单条直达复习（未到期默认仅练习，可随时切换是否更新 FSRS）。
- **可插拔 6 种记忆模式**：
  - **精确背诵/清单**：支持直接/分组滚雪球/限时回忆、字符级差异高亮、中文与阿拉伯数字等价、关键词骨架提示；
  - **挖空填空**：`{{词条}}` 逐空/整段回忆，支持原文零篡改的「AI 一键挖空」；
  - **闪卡**：正面主动回忆草稿 + 翻面 4 档自评；
  - **面试题语义问答**：精确短路命中 + AI 四态语义判定；
  - **费曼口述追问**：多轮 AI 追问（上限 3 轮）+ 盲区总结；
  - **口述讲稿**：AI 一键划分语义模块与短句、模块内滚雪球、掌握状态地图、历史薄弱段定向强化、抽象结构提词器与脱稿 FSRS 硬隔离。
- **AI 全链路协助**：笔记自动转题（SSE 流式草稿 → 勾选编辑 → 事务批量入库）、3 级渐进式卡壳提示（与 FSRS 评级联动）、语义判定、口述追问、讲稿结构化与一键挖空；支持按场景路由多模型，AI 离线/超时不记错且不影响基础模式。
- **跨端 PWA 与轻部署**：Vue 3 PWA（静态外壳缓存 + 业务 API 严格 `NetworkOnly` + 更新提示）+ Hono + SQLite/Drizzle 同源单体 + 单用户一次性安装页与 Session/CSRF 防护 + 浏览器原生语音转文字。

## 快速开始（本地开发）

前置要求：Node 22 + pnpm。

```bash
cp .env.example .env
pnpm install
pnpm dev
```

- 前端：`http://0.0.0.0:5173`（本机访问 `http://localhost:5173` 或局域网 IP）
- 后端：`http://0.0.0.0:3001`
- 首次访问将自动进入 `/setup` 一次性安装页设置登录密码。

## 常用命令

```bash
pnpm typecheck          # 全量类型检查
pnpm test               # 全量单元测试与 M3 回归集
pnpm build              # 构建 shared / server / web
pnpm db:migrate         # 应用 SQLite 迁移
pnpm db:backup          # 在线热备当前 SQLite 数据库（默认保留 14 天）
pnpm import:memory-tool <path/to/memory-tool.sqlite> --dry-run  # 预览旧库导入
pnpm import:memory-tool <path/to/memory-tool.sqlite>            # 只读无损导入旧库
```

## 生产部署（Docker + Caddy 自动 HTTPS）

1. 复制 `.env.example` 为 `.env`，按需填写 `DOMAIN=你的域名`（公网 HTTPS 下 PWA 安装与麦克风语音输入均可正常工作）及可选的 AI 环境变量。
2. 一键启动：

```bash
docker compose up -d --build
```

3. 定时在线热备（可加入宿主机 `crontab`，例如每日凌晨 3 点）：

```bash
docker compose exec -T recall-flow node apps/server/dist/scripts/backup-sqlite.js /data/backups
```

4. 恢复备份：停止容器后将目标备份文件覆盖挂载卷中的 `/data/recall-flow.sqlite` 并重启即可。

## 文档导航

- [AGENTS.md](./AGENTS.md)：AI Agent 执行规范
- [ai-docs/requirements.md](./ai-docs/requirements.md)：业务需求与规则
- [ai-docs/architecture.md](./ai-docs/architecture.md)：系统架构与边界
- [ai-docs/decisions.md](./ai-docs/decisions.md)：关键架构决策（ADR）
- [ai-docs/task.md](./ai-docs/task.md)：里程碑与当前任务清单
