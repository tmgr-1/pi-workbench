# 开发与测试

[English](development.md) | 简体中文 · [文档目录](README.zh-CN.md)

本文介绍开发环境、检查命令、隔离测试和架构入口。提交问题与 Pull Request 的约定见[贡献指南](../CONTRIBUTING.zh-CN.md)。

[返回 README](../README.zh-CN.md) · [安装与卸载](installation.zh-CN.md) · [变更记录](../CHANGELOG.zh-CN.md)

## 支持工具链

开发与发布基线记录在[能力探针结果](pi-capabilities.json)：Node 24、npm lockfile、Pi `0.85.1`、bubblewrap、`prlimit` 与可选 Chrome。运行时没有 npm dependencies；Pi 与 TypeBox 是可选 peer dependencies，由目标 Pi 环境提供。

## 初始化

```bash
npm ci --ignore-scripts --no-audit --no-fund
```

不要在开发中把真实 HOME、Pi profile 或生产工作区放进测试配置。fixture 和 E2E 都应使用临时绝对路径。

## 检查命令

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run package:check
npm run sbom
```

完整本地门禁：

```bash
npm run check
```

测试使用 Node 内置 test runner。若在另一个强沙箱中运行、Node 无法为每个 test file 再派生 runner，可仅用于诊断地执行：

```bash
node --test --test-isolation=none test/unit/*.test.js
node --test --test-isolation=none test/integration/*.test.js
```

发布判定仍以正常 `npm run check` 和真实主机 E2E 为准。

## 真实 E2E

```bash
npm run test:e2e
```

测试锁定当前探针发现的 Pi executable，并创建隔离的：

- `HOME`；
- `PI_CODING_AGENT_DIR`；
- npm prefix；
- config/data/state/cache/workspace；
- Controller port 与 Chrome profile。

覆盖 PATH/npm Pi 自动探测、安装器、普通 Pi 不受影响、继承 Pi 默认模型、真实 Pi RPC/Extension、多轮 Goal Design → 手动定稿 → Plan → Worker → Handoff → Review、唯一 Agent slot、真实 bubblewrap 挂载与子进程清理、Managed Process 日志/停止、DNS 固定 web fetch、Chrome/CDP/egress proxy、Approval、同一安装包双 Controller 未授权卸载拒绝/授权后安全停止、旧版替换、`pi-work uninstall` 和连续重装后的逐字节 profile 复原。测试开始与结束都核验实际 `~/.pi/agent` hash，且 `finally` 中执行清理。

E2E 会派生真实进程、打开 loopback 端口并启动 Chrome，应在受控开发主机运行。不要设置测试路径为真实配置目录。

## Chrome MCP 前端验收

前端改动还需要浏览器实际操作和截图，不能只测 API。使用固定测试端口 43118 的[隔离前端夹具与检查清单](../test/manual/README.zh-CN.md)，它提供 Goal、审批、进程历史和真实本地进程输出，不调用模型。不要复用用户正在运行的 Controller 或实际目标数据。浏览器回归表达式覆盖分区导航、异步竞态、未保存输入、目标独立事件流、目标内审批、系统计数和主题；手工步骤覆盖新建/编辑、审批、打断、删除、停止进程、系统主题变化、偏好记忆及响应式布局。

## 构建和包内容

`npm run build` 清空并重建 `dist/`，复制 Web UI 与运行时 OpenAPI，并写入 `dist/build-info.json`。`npm pack --dry-run` 用于审查发布文件；测试、临时目录、浏览器 profile、Session 和凭据不在 package `files` 中。

发布包必须包含 `LICENSE` 和 `THIRD_PARTY_NOTICES.md`；`package.json`、`package-lock.json`、`npm-shrinkwrap.json` 的项目许可声明须保持为 `MIT`。外部组件的许可证不因此改变。

当前英文与简体中文文档应同步维护。默认 `.md` 文件为英文，对应的 `.zh-CN.md` 为中文；命令、配置键、API 字段与协议标识在两种语言中必须一致。

`design/` 是输入基线，不是运行时契约。修改设计文档后必须重新生成并核验 `design/MANIFEST.sha256`；实现变化应更新根目录 `openapi/`、`docs/`、示例和测试。

## 架构入口

| 模块 | 责任 |
|---|---|
| `src/app.js` | 组件装配、服务锁与生命周期 |
| `src/store/state-store.js` | 实体、原子状态、事件、revision 与恢复 |
| `src/scheduler/scheduler.js` | 唯一 Agent Run 与 Supervisor/Worker 串行闭环 |
| `src/pi/` | 精确 Pi RPC/Session adapter |
| `extensions/index.ts` | 角色工具、system prompt 与 context hook |
| `src/context/` | 常驻投影、对象化、分块和 pin |
| `src/permissions/` | 路径、命令、网络与 Approval 决策 |
| `src/sandbox/` | bubblewrap、resource limit 与进程组 |
| `src/browser/` | Chrome CDP、隔离 profile 和 egress proxy |
| `src/process/` | 唯一长期 Process Slot |
| `src/controller/` | loopback HTTP、SSE、认证与静态 UI |
| `src/web/` | 原生 JavaScript UI、hash 路由、目标内分区与审批、按目标分组的进程、翻译及浅色/深色/跟随系统主题 |
| `src/tools/` | 受控文件/Shell/Web/Browser/Process 工具 |

## 设计不变量

代码变更不得放宽以下常量：

- `maxActiveAgentRuns = 1`、`maxActiveWorkers = 1`；
- Supervisor 每 Cycle 最多一个 Work Item；
- Worker 不得派生 agent；
- Core Goal 只由用户保存/激活；
- `sandbox.failOpen = false`；
- 原始 Shell/Managed Process 不获得不受控网络；
- Approval 不重放原操作；
- Managed Process Slot 只有一个；
- purge 只针对有 ownership marker 的精确非广泛路径。

任何涉及权限、安装、卸载、PID、路径或网络的改动，都应补充负向测试和真实 E2E 证据。

## Git 工作流

使用小而可复核的提交：设计基线、功能、加固、文档/发布分别提交。不要提交 `dist/`、测试临时状态、真实 token 或用户 profile。提交前：

```bash
git status --short
npm run check
npm run package:check
git diff --check
```
