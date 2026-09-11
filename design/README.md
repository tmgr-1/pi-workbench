# Pi Workbench 完整设计文档包

版本：0.3-design  
状态：单用户、单 Worker、目标驱动基础可用版设计  
目标平台：Linux，优先 Ubuntu  
基础运行时：Pi Coding Agent

## 1. 系统定位

Pi Workbench 是建立在 Pi 之上的个人自主 AI 工作系统。

用户先给出一个抽象 Goal，并与 Supervisor 通过多轮对话形成 Core Goal。Core Goal 激活后，Supervisor 自主选择一个 Direction，并创建一个可由单次 Worker 执行的 Work Item。Worker 完成当前范围内的研究、实现、验证或操作后提交 Handoff；Supervisor 读取结果、更新 `goal-state.md`，再决定继续当前 Direction、换方向、等待用户、等待长期 Process、休眠或提议目标已满足。

系统不要求用户提前拆出完整任务列表，也不要求开放目标具有完美的结束条件。

一句话定义：

> Pi 负责 Agent 运行；Supervisor 负责决定下一步；Worker 负责一次执行；Scheduler 负责确定性控制；落盘文件负责跨轮次记忆；Core Goal 和硬权限负责限制自治边界。

## 2. 核心闭环

```mermaid
flowchart TD
    U["用户与 Supervisor 形成 Core Goal"] --> A["用户激活 revision"]
    A --> P["Supervisor 创建 Direction / Work Item"]
    P --> W["Scheduler 启动唯一 Worker"]
    W --> H["Worker 提交 Handoff"]
    H --> R["Supervisor Review 并更新 Goal State"]
    R --> D{"下一步"}
    D -->|继续或换向| P
    D -->|等待决定| U
    D -->|等待长期任务| M["Managed Process"]
    M --> R
    D -->|暂无高价值方向| Z["DORMANT"]
    D -->|成果已经足够| S["SATISFIED"]
```

## 3. 角色

| 角色 | 负责 | 不负责 |
|---|---|---|
| 用户 | 定义和激活 Core Goal、审批、纠偏、最终发布 | 日常逐项拆任务 |
| Supervisor Agent | 读取 Core Goal、维护 Goal State、创建 Direction 和 Work Item、Review Handoff | 直接修改项目、批准权限、修改 Core Goal |
| Worker Agent | 执行一个 Brief、使用受控工具、提交 Handoff | 创建后续任务、修改管理状态、自行批准权限 |
| Scheduler | 状态机、唯一租约、预算、消息、恢复和启动 | 语义规划与方向判断 |
| Managed Process Manager | 维护唯一长期 Process 槽位、日志、超时和恢复 | 多任务队列、优先级和任务推理 |

Supervisor 与 Worker 都使用 Pi，但不同时运行。全系统任一时刻只有一个 Agent Run；Managed Process 是受控后台进程，不占 Agent 槽。

## 4. 核心边界

- V1 只支持 Linux 单机单用户。
- 用户创建抽象 Goal，不维护预定义 Task 队列。
- Goal 激活前必须经过多轮设计并由用户确认 Core Goal。
- Core Goal 版本化保存；Supervisor 只能通过 `core_goal_read` 读取，Worker 不直接访问。
- Supervisor 每次最多创建一个 Work Item。
- 每个 Work Item 默认使用独立 Worker Session。
- Worker 通过 Brief、Handoff、Artifact 和 Context Ref 交接，不共享完整历史。
- Worker遇到 Approval 后继续不依赖审批的工作，直到剩余工作全部受阻。
- 未处理 Approval 可以跨 Work Item 累计，并在用户回来时统一展示。
- Pi 自动 compaction 在受管运行域关闭，由 Context Manager 构造模型输入。
- 工作区和 `/tmp` 默认可读写；其他路径按策略询问或拒绝。
- Shell 必须在 Linux OS 级沙箱中运行；sudo、容器 daemon socket 等高风险入口硬拒绝。
- 普通 Shell 子进程随 Worker 结束；跨 Worker 运行必须使用唯一 Managed Process Slot。
- 不修改 Pi 核心源码；第三方功能优先使用原生配置、Extension、npm 依赖或可复现补丁。
- 不引入 n8n、LangGraph、消息队列、向量数据库、多 Worker 或自动 Git 合并。

## 5. 数据与上下文

系统保留两类信息：

1. 原始事实：Pi Session、工具输出、Handoff、Artifact、Approval、事件和 Process 日志；
2. 模型视图：当前 Cycle 需要的有限内容与 Context Ref。

长内容落盘后在模型上下文中表示为摘要和稳定引用。Supervisor 或 Worker 可以按需检索、分块打开和临时固定引用。原始内容不因摘要而被覆盖。

Supervisor 的 Pi Session 可以长期保留，但每个 Plan、Review 和 Recovery Cycle 的实际模型输入都重新组装。每个 Cycle 必须读取当前 Core Goal revision；未读取或读取后版本发生变化的决策不会生效。

## 6. Approval 行为

工具遇到需要审批的动作时只阻断该动作，并返回 `approvalId`。Worker继续执行当前Brief中不依赖该决定的内容，可以累计多个Approval。Worker在没有其他有效工作后提交Handoff并退出。

用户回来时，Supervisor统一展示未处理Approval。用户逐项处理后，Supervisor按最新决定创建新的后续Work Item；系统不恢复或向旧Worker发送消息。

## 7. Managed Process

系统提供一个全局长期 Process 槽位，用于 fuzz、长测试和监控型命令：

- Worker在Brief授权后可启动；
- Worker和Supervisor可查看状态与日志；
- 只有Supervisor、用户和硬超时保护可以停止；
- 槽位占用时新的启动立即失败；
- Process使用独立沙箱和进程组，可跨Worker Session继续；
- 结束后持久化日志、退出原因和产物，并唤起后续Supervisor Review；
- 不提供队列、抢占、多个槽位或工具专用插件。

## 8. 文档目录

| 文档 | 内容 |
|---|---|
| `docs/00-current-system-baseline.md` | 0.2 → 0.3 修改说明 |
| `docs/01-product-system-analysis.md` | 产品定义、用户流程、对象和验收 |
| `docs/02-technical-system-analysis.md` | 总体架构、组件、目录、一致性和恢复 |
| `docs/03-context-management-design.md` | Core Goal、Supervisor/Worker 上下文、引用和恢复 |
| `docs/04-permission-sandbox-design.md` | 权限、沙箱、Approval 和工具边界 |
| `docs/05-goal-state-and-scheduling.md` | Goal、Direction、Work Item 与串行调度 |
| `docs/06-api-and-events.md` | REST API、Agent 工具、SSE 和错误协议 |
| `docs/07-installation-operations.md` | 构建、安装、启动、备份和诊断 |
| `docs/08-development-test-plan.md` | 开发阶段、故障注入和验收计划 |
| `docs/09-third-party-dependency-policy.md` | npm、补丁、许可证和供应链策略 |
| `docs/10-pi-integration-basis.md` | Pi Package、Extension、RPC、Session 与能力探针 |
| `docs/11-core-goal-supervisor-protocol.md` | Core Goal、Goal State、Direction、Brief、Handoff 协议 |
| `docs/12-managed-process-slot.md` | 唯一长期 Process 槽位详细设计 |
| `openapi/openapi.yaml` | 本地控制接口 OpenAPI 3.1 草案 |
| `examples/config.example.yaml` | 0.3 硬配置示例 |
| `examples/core-goal.example.md` | Core Goal 示例 |
| `examples/work-item-brief.example.md` | Work Item Brief 示例 |
| `examples/handoff.example.md` | Worker Handoff 示例 |

## 9. 基础可用场景

1. 用户创建抽象 Goal，与 Supervisor 形成并激活 Core Goal。
2. Supervisor读取Core Goal并产生第一个Direction和Work Item。
3. Scheduler启动唯一Worker；Worker执行并提交Handoff。
4. Supervisor Review Handoff，更新Goal State并继续或换向。
5. Worker遇到一个或多个Approval时继续其他工作，最终把未决事项交回。
6. 用户集中处理Approval，Supervisor创建后续Work Item。
7. Worker启动一个长期fuzz Process并退出；其他Worker仍可串行执行研究或检查任务。
8. Supervisor读取Process运行时间和日志尾部，决定继续、停止或安排结果分析。
9. 用户随时steer、pause或abort；消息在安全点生效并进入下一次Review。
10. 控制服务、Supervisor、Worker或Managed Process异常后，系统从文件、租约、PID和事件恢复且不盲目重放副作用。

## 10. 明确不解决的问题

- 多用户、团队、RBAC和远程控制面；
- 多Worker并行或Worker创建子代理；
- 多代码分支、Worktree池和自动合并；
- 多Managed Process、任务队列、优先级和抢占；
- 自动操作生产环境或自动发布；
- Windows和macOS；
- 通用低代码工作流画布；
- 无限自治、无限预算或结果绝对正确性。

## 11. 编码前置条件

正式编码前需要：

- 用户提供一个能够正常运行的干净 Pi 安装目录及精确版本；
- 确认 Linux 发行版、Node.js、npm、模型和浏览器环境；
- 运行 Pi Package、Extension、RPC、Session 和 context hook 能力探针；
- 验证 OS 沙箱能够失败关闭；
- 准备非生产 Git 工作区和长期 Process 测试目标；
- 将 OpenAPI、配置 schema、状态枚举和 Markdown 示例冻结为实现契约。
