# Pi 集成依据与版本适配

设计文档版本：0.3  
资料核对日期：2026-09-08  
资料范围：`earendil-works/pi` 官方仓库 `main` 分支  
用途：解释本设计为什么可以优先建立在 Pi 原生能力上，以及编码前必须再次验证什么。

## 1. 重要声明

官方 `main` 分支会变化，本文件不是版本锁。真正开发时必须对用户提供的干净 Pi 目录执行能力探针，并把以下信息写入发布清单：

- Pi 包名和精确版本；
- Git commit（如果可获得）；
- Node/npm 版本；
- Extension、RPC、Session 与 compaction 契约测试结果；
- 沙箱实现和系统能力；
- 浏览器适配器版本。

如果用户安装的是旧组织名或旧包名，不应通过修改 Pi 核心来“凑兼容”，而应在 `pi-adapter` 中做一次性识别，或者明确要求升级到本项目支持的版本。

## 2. 已确认的 Pi 能力

### 2.1 Pi Package

Pi Package 可以打包 Extension、Skill、Prompt 和 Theme，并支持从本地路径、npm 或 Git 来源安装。这符合“在外部开发，通过安装加入干净 Pi”的要求。

设计用途：

- 把本系统 Extension 和资源作为包安装；
- 使用 `pi install <local-path>` 完成开发版安装；
- 由 Pi 管理包资源加载，不复制进 Pi 核心源码树。

官方资料：

- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md

### 2.2 Extension

Pi Extension 能注册工具、命令和 UI，监听会话/Agent/工具生命周期，并能够参与模型上下文构建。这是受控工具、事件桥接和自定义上下文投影的主要挂载点。

设计用途：

- 注册 `context_*` 工具；
- 注册 Supervisor 专用 `core_goal_read` 与 Process 管理工具；
- 统一文件、Shell 与浏览器工具入口；
- 在 `context` 事件里返回修改后的模型消息视图；
- 监听工具和 Session 事件形成持久审计。

官方资料：

- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md

### 2.3 Session

Pi Session 以 JSONL 保存，并支持继续、浏览、分支以及指定 Session。它可以作为完整原始对话和工具协议记录。

设计用途：

- 一个 Goal 一个长期 Supervisor Session；
- 每个 Work Item 默认一个独立 Worker Session；
- Approval 决定后创建新的 Work Item，不向旧 Worker Session 投递；
- 自定义上下文只变换发给模型的副本，不破坏原始 Session；
- 后台 RPC 和原生 TUI 对同一 Session 实施单写者交接。

官方资料：

- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sessions.md
- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md

### 2.4 RPC

Pi RPC 模式使用 stdin/stdout JSONL，提供 headless Agent 操作、状态、follow-up、abort 等命令和事件流。官方说明也指出 Node/TypeScript 同进程集成可优先考虑 `AgentSession` SDK，而 RPC 适合进程隔离和语言无关客户端。

本系统控制服务也是 Node/TypeScript，但 V1 仍优先选择 RPC，属于明确的工程取舍：Worker 崩溃隔离、进程组终止、Session 写锁和 TUI 交接比同进程类型便利更重要。能力探针后如果 RPC 缺少关键公开事件，再评估 SDK，不同时维护两套执行内核。

官方资料：

- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md
- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md

### 2.5 Compaction 与配置

Pi 有自动 compaction 与相关设置。用户要求完全由本系统管理模型上下文，因此目标版本必须能关闭自动 compaction，并由 Extension 的 context hook 建立自定义投影。

设计用途：

- 原始 Session 保留；
- 禁止 Pi 在本系统未知的时间自动替换上下文；
- 本系统根据 token 预算引用化、展开和恢复。

官方资料：

- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/compaction.md
- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md

### 2.6 内置工具

Pi 提供文件、搜索、Shell 等编码工具和对应工厂。复用工具语义可以减少自建代码，但安全版本必须确认能在每个入口前后插入策略和审计；无法保证时，禁用原入口并注册受控实现。

官方资料：

- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sdk.md
- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md

### 2.7 Sandbox 示例

Pi 官方仓库包含基于 `@anthropic-ai/sandbox-runtime` 的 Extension 示例，用来限制文件系统和网络。该示例证明复用方向可行，但示例不是本项目安全验收的替代品。

设计用途：

- 复用官方展示的集成模式；
- 在 Linux 上结合 bubblewrap 做实际强制；
- 为当前 Work Item 权限快照生成精确挂载和网络策略；
- 为 Managed Process 创建独立于 Worker 的沙箱和进程组；
- 沙箱不可用时失败关闭。

官方资料：

- https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions/sandbox
- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md
- https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/containerization.md

## 3. 尚未在设计阶段锁定的部分

### 3.1 浏览器 Extension

Pi 生态存在 CDP/Playwright 类浏览器能力，但 V1 不在设计文档中指定一个尚未在目标环境审计的包。编码阶段比较：

1. 现成 Pi Package/Extension 是否可插入动作级审批；
2. 是否使用独立 Chrome Profile；
3. 是否能限制域名、上传、下载和最终提交；
4. 依赖和许可证是否可接受；
5. 失败时是否会绕过审计。

若无合适成品，使用 `playwright-core` 或 CDP 写薄适配层，不引入通用浏览器 Agent 平台。

### 3.2 第三方编排/Subagent Extension

V1 不依赖第三方 Subagent 或多 Agent 编排 Extension。Supervisor 和 Worker 都由控制服务通过独立 Pi Session 串行运行；Worker 不能创建子代理。这样可以由 Scheduler 强制唯一执行槽、差异化上下文和角色工具白名单。

### 3.3 Pi 内部类型

业务代码不能 deep import Pi 未公开的内部模块。若某个 RPC 类型未公开：

- 优先把边界定义成项目自己的 JSON schema；
- 对运行消息做验证；
- 等待或推动上游公开接口；
- 不把对 `dist/internal/...` 的导入作为稳定方案。

## 4. 编码前能力探针

| 编号 | 探针 | 通过标准 |
|---|---|---|
| PI-01 | 加载最小本地 Package | 不改 Pi 核心即可启停 |
| PI-02 | 注册自定义工具 | 参数、结果和错误可观测 |
| PI-03 | 覆盖/禁用内置工具 | 不存在未受控文件或 Shell 旁路 |
| PI-04 | context hook | 可修改发送副本且 Session 原文不变 |
| PI-05 | 关闭 auto compaction | 长会话中不会隐式压缩 |
| PI-06 | RPC prompt/state/events | JSONL framing 与关联 ID 稳定 |
| PI-07 | steer/follow-up/abort | 正在运行和空闲状态行为可区分 |
| PI-08 | 指定并恢复 Session | 重启后叶节点与工具协议完整 |
| PI-09 | RPC/TUI 单写交接 | 无并发写、无 Session 损坏 |
| PI-10 | Extension 事件写状态 | 异常也有可归因退出事件 |
| PI-11 | 沙箱 Extension | 工作区可写，未授权目录不可见/不可写 |
| PI-12 | Pi/Node 在 home 下运行 | 只开放精确运行路径即可工作 |
| PI-13 | Supervisor/Worker 不同工具集 | Supervisor 无项目工具，Worker 无管理工具 |
| PI-14 | 唯一 Agent 执行槽 | 第二个 RPC/Session Run 被控制服务拒绝 |
| PI-15 | 独立 Worker Session | Handoff 传递不需要拼接上一 Worker 全历史 |
| PI-16 | 角色专属管理工具 | Supervisor 有 `core_goal_read/process_stop`，Worker 无；Worker 按 Brief 才有 `process_start` |
| PI-17 | Worker 进程组清理 | Shell 后台化、双重 fork 等不能跨 Worker Run 留存 |
| PI-18 | 独立 Managed Process | 控制服务可在不占 Agent 槽的情况下启动、监控和终止一个独立进程组 |

## 5. 版本适配输出

能力探针生成：

```json
{
  "schemaVersion": 1,
  "pi": {
    "package": "@earendil-works/pi-coding-agent",
    "version": "<detected>",
    "executable": "<absolute-path>"
  },
  "node": "<version>",
  "capabilities": {
    "packageInstall": true,
    "contextHook": true,
    "disableAutoCompaction": true,
    "rpc": true,
    "steer": true,
    "followUp": true,
    "abort": true,
    "sessionResume": true,
    "toolOverride": true,
    "sandboxVerified": true,
    "roleToolProfiles": true,
    "singleActiveRun": true,
    "workerProcessGroupCleanup": true,
    "managedProcessIsolation": true
  },
  "warnings": [],
  "testedAt": "<rfc3339>"
}
```

缺失任何安全关键能力时，V1 不通过适配。优先调整公开配置或缩小功能；只有小而稳定的缺口才考虑精确版本补丁。

## 6. 设计结论

Pi 已提供构建本系统所需的主要基础件：Package、Extension、Session、RPC/SDK、上下文钩子和工具扩展点。因此无需先引入 n8n 或 LangGraph，也无需重写 Harness。

真正的开发难点不在“能否让模型调用工具”，而在 Core Goal 版本与只读门禁、Supervisor/Worker Handoff、可恢复上下文、双层权限、单 Agent 槽、唯一 Managed Process 槽和异步人机消息。这些层应保持为薄、明确、可测试的本地模块。
