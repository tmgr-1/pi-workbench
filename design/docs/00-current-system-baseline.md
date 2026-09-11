# 0.2 → 0.3 修改说明

版本：0.3  
用途：仅记录相对 0.2 的真实变化；其余文档均按 0.3 当前形态直接描述系统

## 1. 未改变的核心设计

0.3 没有重写 0.2 的总体架构。以下设计继续成立：

- 用户给出抽象 Goal，而不是预定义 Task 队列；
- Goal 激活前，用户与 Supervisor 通过多轮对话形成项目章程；
- Supervisor 是负责规划和复盘的 Agent，Scheduler 是确定性程序；
- Supervisor 围绕 Goal 自主创建开放的 Direction，再为一次 Worker 执行创建 Work Item；
- Worker 无论完成、失败、受阻或达到预算，都通过 Handoff 交回 Supervisor；
- Supervisor 根据 Handoff 继续当前 Direction、换方向、询问用户、休眠或提议目标已满足；
- 全局只有一个 Agent 执行槽，任一时刻最多一个 Worker；
- 每个 Work Item 默认使用独立 Worker Session，不共享其他 Worker 的完整历史；
- Pi 自动上下文压缩关闭，由本系统组装模型实际看到的上下文；
- 文件、Shell、浏览器仍受应用层权限与 Linux 沙箱双重约束；
- V1 仍为 Linux、单机、单用户，不引入 n8n、LangGraph、多 Worker 或自动合并。

## 2. Direction 与 Supervisor 输出精简

0.2 的 Direction、Work Item 和 Supervisor Plan 协议包含较多解释性字段，例如 `hypothesis`、`whyNow`、`goalRelation`、预计新增证据和继续投入理由。0.3 删除这些强制汇报字段。

Supervisor 创建 Direction 时只需说明：

1. 想做什么；
2. 预计对代码产生什么修改，若不修改则写“无”。

Direction 的 ID、状态、失败次数、时间和代码基线由程序记录。Work Item Brief 仍需向 Worker 交代执行范围、可用工具、相关上下文、停止条件和返回要求，但不要求写给用户看的立项论证。

## 3. Direction 失败上限统一由配置控制

0.2 已经存在 Direction 尝试次数上限。0.3 将其语义收敛为一个明确配置：

```yaml
direction:
  maxFailures: 3
```

Supervisor 不能为单个 Direction 提高上限。达到上限后，该 Direction 必须结束；等待用户、等待 Managed Process、用户主动暂停或中断不计作失败。

## 4. Approval 可以累计，Worker 不因单个 Approval 立即停止

0.2 已经有 Approval 对象、审批箱和审批决定接口，但未把连续工作行为写清楚。0.3 明确：

- 工具遇到需要审批的动作时创建 Approval，并把 `approvalId` 返回 Worker；
- Worker 跳过依赖该权限的动作，继续当前 Brief 中所有不依赖审批的工作；
- 同一 Worker 可以累计多个 Approval；不同 Work Item 产生的 Approval 也可以同时待处理；
- 只有剩余有效工作全部依赖用户决定时，Worker 才以 Handoff 结束本轮；
- Supervisor 在用户回来时展示所有未处理 Approval；
- 用户逐项决定，Supervisor 再创建新的后续 Work Item；旧 Worker Session 不接收回复；
- 只有没有其他可推进方向时，Goal 才进入 `WAITING_HUMAN`。

这项修改不引入“挂起的活 Worker”，也不把一个 Work Item 改成多个 Worker Run。

## 5. Core Goal 改为 Supervisor 专用只读入口

0.3 将激活后的项目章程称为 Core Goal，并收紧访问：

- Supervisor 只能通过 `core_goal_read` 读取当前 Goal 的已激活版本；
- Supervisor 没有 Core Goal 写入、编辑或补丁工具；
- Worker 不直接读取或修改 Core Goal，只接收当前 Brief 和任务相关约束；
- 用户通过 UI 或 CLI 创建并激活新 revision；
- 每个 Supervisor Plan、Review、Recovery Cycle 都必须读取 Core Goal；
- Scheduler 记录读取的 revision 和哈希；未读取或版本已变化时拒绝 Supervisor 决策。

Goal Design 阶段 Supervisor 可以在对话中生成候选文本，但只有用户操作才能将其保存和激活为 Core Goal。

## 6. Supervisor 上下文重组进一步明确

0.3 保留“一个 Goal 一个长期 Supervisor Session”作为原始历史与 TUI 入口，但模型每次看到的内容仍由 Context Manager 重建。默认不注入完整 Supervisor 历史。

每个 Cycle 的常驻输入包括角色与硬规则、Cycle 类型、Core Goal revision 引用、最新 `goal-state.md`、当前 Direction、当前触发事件、用户消息、待审批摘要、Managed Process 状态卡、资源余量和输出协议。Core Goal 正文由 Supervisor 在本 Cycle 调用 `core_goal_read` 获取。

旧 Handoff、完整日志、代码内容、旧 Session 和浏览器记录继续以 Context Ref 按需展开。

## 7. 代码仅增加 Direction 基线语义

0.3 不增加独立代码现场、Workspace Manager、每 Worker 分支或自动合并。代码仍是 Direction 的普通执行内容。

最小规则为：

- 新代码 Direction 创建时记录当前 `baseCommit`；
- Direction 成功时将结果提交，新的提交自然成为后续代码 Direction 的基线；
- Direction 达到失败上限时，由 Supervisor 安排恢复到 `baseCommit`；
- 失败过程保存在 Direction、Work Item 和 Handoff 历史中。

## 8. 新增一个 Managed Process Slot

这是 0.3 唯一新增的主要运行组件。它用于 fuzz、长时间测试、监控型命令等需要跨 Worker Session 继续运行的任务。

- 全系统只有一个 Managed Process 槽位；
- 它不占 Agent 执行槽；
- Worker 仅在 Brief 授权时可以通过 `process_start` 启动；
- Worker 可以读取状态和日志，但不能停止；
- Supervisor 或用户可以停止；
- 槽位被占用时新的启动直接返回 `PROCESS_SLOT_OCCUPIED`；
- Process 使用独立沙箱、进程组、硬超时、持久日志和结果文件；
- 控制服务重启后核对 PID、启动时间和进程组，不自动重启任务；
- 不实现队列、优先级、抢占、多个槽位、日志触发器或 AFL 专用插件。

## 9. 明确不进入 0.3 的讨论方案

下列讨论过但被否决的设计不得出现在正式 0.3 方案中：

- 多 Worker 并行；
- Worker 创建子代理；
- 挂起并恢复多个活 Worker；
- Worker 间知识同步、知识水位和增量上下文同步；
- 每 Worker 独立目录、克隆、分支或 Worktree；
- Workspace Manager、自动 checkpoint commit、自动 merge/rebase；
- root 所有权或人工 `chmod` 保护 Core Goal；
- 额外 Governor、监督 Agent 或投票 Agent；
- 多 Managed Process、Process 队列、优先级和抢占；
- AFL 专用解析器和日志匹配唤醒器；
- Supervisor 为 Direction 编写面向用户的价值论证。

## 10. 实现影响

| 范围 | 0.3 处理 |
|---|---|
| Goal、Direction、Work Item 主循环 | 继续复用 0.2 |
| Supervisor/Worker 单执行槽 | 继续复用 0.2 |
| Context Ref 与 Pi context hook | 继续复用 0.2，更新投影内容 |
| Core Goal | 增加只读工具和 Cycle 读取校验 |
| Direction schema | 删除解释性字段，增加最小代码基线字段 |
| Approval | 增加 Worker 继续执行和统一展示规则 |
| Worker Session | 继续保持每 Work Item 一个独立 Session |
| Managed Process | 新增组件、工具、状态、API、存储与恢复测试 |
| Git | 只增加 `baseCommit` 语义，不建设独立编排系统 |

因此 0.3 是对 0.2 的收敛和一次有限扩展，而不是重新设计整个系统。
