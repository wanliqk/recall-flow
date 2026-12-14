# AI Agent Guidelines

本文件是项目内所有 AI Agent 的统一执行规范。文档保存无法从代码可靠推导的意图；代码、配置、测试和版本控制保存当前真实实现。

## 启动流程

执行开发任务前，按需加载上下文：

1. 阅读根目录 `AGENTS.md`。
2. 阅读 `ai-docs/README.md` 和 `ai-docs/task.md`。
3. 在 `ai-docs/requirements.md` 中定位当前任务相关需求。
4. 按需读取 `ai-docs/architecture.md` 和 `ai-docs/decisions.md`。
5. 搜索相关源码、测试、配置、Schema 和 Git 信息。
6. 确认现有实现及影响范围后再修改。

简单任务不必全量读取所有文档。禁止仅凭 Markdown 猜测当前实现。

## 信息可信度

业务意图优先参考：

1. 当前用户任务
2. `ai-docs/requirements.md`
3. `ai-docs/decisions.md`
4. `ai-docs/architecture.md`

当前实现状态优先参考：源码、测试、配置、Schema/Migration、依赖文件和 Git。

## 修改原则

- 修改前搜索并复用现有实现，避免重复能力。
- 保持最小影响范围，不借机做无关重构。
- 共享契约（Schema/类型）统一放在共享包中，不在前后端重复定义。
- 不提交运行数据、SQLite 数据库、备份、密钥或个人学习内容。

## 环境与命令

- 执行命令前确认当前是 Windows 还是 WSL；Windows 使用 PowerShell，WSL 使用 Bash。
- 优先使用相对路径，不硬编码机器相关路径。
- 本项目使用 Node 22 + pnpm。

## 验证与 Git 提交

- 修改后优先运行与影响范围相关的类型检查、单元测试与构建。
- 每个任务完成并通过验证后，立即创建一个只包含该任务变更的 Git commit。
- 仅在对应事实变化时更新 `ai-docs/` 文档，不在文档中复制目录树或 API 清单副本。
