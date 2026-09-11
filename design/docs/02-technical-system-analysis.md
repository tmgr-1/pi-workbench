# Pi Workbench 技术系统分析

版本：0.3  
目标平台：Linux，优先 Ubuntu  
部署形态：单机、单用户、本地优先  
基础运行时：Pi Coding Agent

## 1. 技术目标

系统不重写 Pi 的模型调用、Agent loop、工具协议、Session 或 TUI。它在 Pi 之上增加一个薄控制层，用确定性状态机约束 Supervisor 和 Worker 的运行，并用文件状态保存跨 Session 的项目记忆。

V1必须满足：

1. 用户与Supervisor形成并激活版本化Core Goal；
2. Supervisor自主创建Direction和一次Worker可执行的Work Item；
3. Scheduler控制唯一Agent执行槽；
4. 每个Work Item使用独立Worker Session；
5. Worker通过Handoff交接，Supervisor决定下一步；
6. Context Manager完全控制每轮模型视图；
7. Supervisor每个Cycle通过只读工具读取Core Goal；
8. Approval可以累计，单个Approval不立即终止Worker；
9. 普通Shell子进程随Worker结束；唯一Managed Process可以跨Worker运行；
10. 工具同时受应用层权限和Linux OS沙箱控制；
11. 所有关键状态可落盘、审计和恢复；
12. 通过Pi公开Package、Extension、RPC和Session接口实现，不修改Pi核心。

## 2. 设计原则

### 2.1 认知控制与运行控制分离

- Supervisor负责理解语义、选择Direction、Review结果和创建Work Item；
- Scheduler负责schema、revision、租约、预算、权限、Process槽位和进程启动；
- Worker负责在Brief内执行，不负责项目调度；
- Agent只能提出动作，控制服务校验后才生效。

### 2.2 Core Goal与动态状态分离

Core Goal由用户控制revision，Supervisor只能读取。`goal-state.md`由Supervisor维护，用于记录当前认识。Direction、Work Item、Handoff和Approval各自保存，不混入Core Goal。

### 2.3 原始事实与模型视图分离

Pi Session、工具输出、文件、Handoff、Approval、事件和Process日志是事实来源。模型看到的是Context Manager构建的有限投影。投影可以摘要和卸载，原始事实不能被摘要覆盖。

### 2.4 单写者与单Agent槽

- 全系统任一时刻只有一个Supervisor或Worker Agent Run；
- Scheduler是唯一租约签发者；
- Supervisor是Goal State的唯一自动写者；
- Worker是项目工作区的唯一AI写者；
- 后台RPC和原生TUI不能同时写同一Pi Session；
- Managed Process独立运行，但不获得Agent工具或调度能力。

### 2.5 失败关闭

Core Goal未读取、revision冲突、沙箱不可用、权限不明、Session锁失败、预算不足或Process身份不确定时，不静默降低保护继续运行。

## 3. 总体架构

```mermaid
flowchart TB
    U["用户：Web / CLI / Pi TUI"] --> C["本地控制服务"]
    C --> S["Scheduler"]
    C --> A["消息与 Approval 中心"]
    S --> X["唯一 Agent 执行槽"]
    X --> P["Supervisor Pi Runtime"]
    X --> W["Worker Pi Runtime"]
    P --> D["文件状态库"]
    W --> T["受控工具层"]
    T --> B["Linux Sandbox"]
    C --> M["Managed Process Manager"]
    M --> MB["独立 Process Sandbox"]
    M --> D
```

## 4. 组件职责

| 组件 | 负责 | 不负责 |
|---|---|---|
| `pi-work` CLI | 安装入口、启停、诊断、Goal和Process命令、TUI交接 | 语义规划 |
| 本地控制服务 | HTTP/SSE、Web UI、文件协调、鉴权 | 选择Direction |
| Scheduler | 单Agent槽、状态转换、租约、预算、revision和恢复 | 评价方案 |
| Supervisor Runtime | Goal Design对话、Plan、Review、Goal State | 项目代码和权限批准 |
| Worker Runtime | 执行一个Brief、调用工具、提交Handoff | 创建下一个Work Item |
| Pi Adapter | Package、RPC、Session、TUI和能力封装 | 业务状态机 |
| Pi Extension | context hook、受控工具、生命周期和审计 | Goal级调度 |
| Context Manager | 上下文投影、对象化、按需展开和预算 | 删除原始Session |
| Permission Broker | ALLOW/DENY/ASK、Approval和权限快照 | 替代OS沙箱 |
| Sandbox Adapter | 文件、网络、环境、进程和资源隔离 | 理解自然语言Goal |
| Managed Process Manager | 唯一槽位、独立进程组、日志、停止和重启识别 | 队列、抢占、多任务调度 |
| File State Store | 原子JSON/Markdown、JSONL事件、锁和哈希 | 多节点事务 |

## 5. 运行循环

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as 控制服务
    participant S as Scheduler
    participant P as Supervisor
    participant W as Worker
    participant F as 状态库

    U->>P: 多轮形成候选 Core Goal
    P-->>U: 候选文本
    U->>C: 保存并激活 revision
    S->>P: 启动 Plan Cycle
    P->>C: core_goal_read
    P->>F: Direction / Brief / 决策
    S->>W: 启动唯一 Worker
    W->>F: 工具结果、Approval、Artifact
    W->>F: 原子提交 Handoff
    S->>P: 启动 Review Cycle
    P->>C: core_goal_read
    P->>F: 更新 Goal State 和下一决策
```

## 6. Pi集成

### 6.1 Package

系统作为Pi Package交付，声明Extension和资源。安装器把构建产物加入用户提供的干净Pi环境，不直接改Pi核心文件。

### 6.2 Extension

Extension负责：

- 注册受控文件、Shell、浏览器、上下文、Handoff、Core Goal和Process工具；
- 在工具调用前进入Permission Broker；
- 在`context` hook中返回当前角色的模型视图；
- 接收模型与工具生命周期事件；
- 持久化事件、工具结果、Context Ref和Checkpoint；
- 接收steer、follow-up、pause和abort。

### 6.3 RPC与Session

Supervisor和Worker默认以Pi RPC子进程运行，以获得进程隔离、强制终止、事件流和Session锁。若锁定Pi版本的RPC缺少必要公开接口，才评估官方SDK；不能同时维护两套Agent loop。

Session策略：

- 每个Goal有一个长期Supervisor Session，保存原始历史；
- 每个Work Item创建一个独立Worker Session；
- 下一Work Item不继承上一Worker Session；
- Approval决定后由Supervisor创建新Work Item，不恢复旧Worker；
- 原始Session不因Context Manager的投影而被重写。

## 7. Core Goal存储与读取

每个Goal保存：

```text
core-goal/
  revisions/
    revision-0001.md
    revision-0002.md
  index.json
  active.json
```

`active.json`记录当前revision、SHA-256、激活者和时间。已激活内容不可原地覆盖。

Supervisor只能调用：

```text
core_goal_read()
```

工具不接受路径或任意Goal ID，从当前Cycle绑定中确定目标。返回当前内容、revision和哈希。Supervisor工具清单不包含Core Goal写入动作；Worker工具清单不包含任何Core Goal动作。

Scheduler为每个Supervisor Cycle维护`coreGoalReadRevision`。Supervisor提交最终决定时必须匹配当前active revision，否则返回`CORE_GOAL_NOT_READ`或`CORE_GOAL_REVISION_CHANGED`。

## 8. 数据目录

```text
<data-dir>/
  system.json
  scheduler/
    active-run.json
    queue.json
  process/
    active.json
    jobs/
      <process-id>/
        spec.json
        state.json
        stdout.log
        stderr.log
        result.json
        artifacts/
  goals/
    <goal-id>/
      state.json
      goal-state.md
      events.jsonl
      inbox.jsonl
      core-goal/
        index.json
        active.json
        revisions/
      approvals/
        <approval-id>.json
      directions/
        <direction-id>.md
        <direction-id>.json
      supervisor/
        session/
        cycles/
          <cycle-id>.json
      work-items/
        <work-item-id>/
          brief.md
          state.json
          handoff.md
          handoff.json
          events.jsonl
          session/
          contexts/
          artifacts/
          checkpoints/
      workspace.ref.json
  logs/
  browser-profiles/
```

工作区位于用户指定路径，不复制到数据目录。`workspace.ref.json`保存规范化路径、Git HEAD或文件指纹。

## 9. 文件一致性

- JSON和Markdown用同目录临时文件、同步和原子重命名发布；
- 事件、消息和上下文索引使用追加写JSONL；
- Markdown写入后计算SHA-256并在状态事件中记录；
- Handoff的Markdown、JSON、引用和发布事件必须形成一个提交协议；
- 大对象先写内容与哈希，再写元数据，最后追加索引；
- Scheduler、Session和Process Slot分别使用单写锁；
- 启动时只修复损坏的JSONL尾部，不重写已确认历史。

## 10. Supervisor决策边界

Supervisor可以调用：

- `core_goal_read`
- `goal_state_read` / `goal_state_update`
- `direction_record`
- `work_item_propose`
- `approval_list`
- `context_*`
- `process_status` / `process_log` / `process_stop`
- `goal_transition_propose`

它没有项目read/write/edit/bash、Core Goal写入、Approval决定或直接启动Worker的工具。

Supervisor每个Cycle只能提交一个最终决定。自由文本不驱动状态机，结构化输出经Scheduler校验后才生效。

## 11. Worker执行边界

Worker只处理当前Brief，可以使用批准的文件、Shell、浏览器、上下文和Process读写工具。它不能：

- 创建Direction或下一Work Item；
- 修改Core Goal或Goal State；
- 启动子代理或第二个Worker；
- 自行批准Approval；
- 调用`process_stop`；
- 将局部完成解释为Goal完成；
- 绕过沙箱访问宿主资源。

Worker正常结束前调用`handoff_submit`。如果Worker崩溃，恢复器生成机器恢复报告并交给Supervisor；不能伪造Worker的事实判断。

## 12. Approval执行方式

Permission Broker对工具动作返回`ALLOW`、`DENY`或`ASK`。`ASK`时：

1. 创建不可变Approval请求；
2. 工具不执行该动作；
3. 向Worker返回`APPROVAL_REQUIRED`和`approvalId`；
4. Worker继续其他不依赖该Approval的工作；
5. 当前Run不会动态扩大沙箱权限；
6. 用户决定后生成新权限快照；
7. Supervisor使用决定创建新Work Item。

Approval存储独立于Work Item终态，因此可以累计。Goal只在没有其他可推进方向时进入`WAITING_HUMAN`。

## 13. Scheduler与唯一租约

`active-run.json`包含run类型、Goal、Work Item、Session、PID、进程启动时间、心跳和revision。

- Scheduler是唯一签发者；
- 只能存在一个未过期Agent租约；
- Supervisor和Worker使用同一种租约协议；
- PID核对启动时间，防止复用；
- 租约过期先进入恢复判断，不立即重放；
- Managed Process使用独立的Process Slot记录，不占Agent租约。

## 14. Work Item准入与结束

准入顺序：读取Goal状态、检查Core Goal revision、验证Brief、冻结权限快照、冻结预算、创建Worker Session、获得Agent租约、构造上下文、启动Pi RPC。

Worker正常结束通过Handoff；异常结束通过Checkpoint、工具日志和工作区状态生成恢复报告。可能有外部副作用的动作不能自动重放。

## 15. Direction与代码

Direction只保存执行意图、预计代码修改、状态和失败计数。`direction.maxFailures`由配置决定。

若Direction会修改Git工作区，创建时记录`baseCommit`。成功时Worker提交成果，后续Direction从新的HEAD开始；达到失败上限时Supervisor安排恢复到`baseCommit`。系统不建设独立代码编排组件。

非Git工作区只能记录文件哈希和变更清单，不承诺同等级别的自动恢复。

## 16. Managed Process技术边界

Managed Process由控制服务创建独立沙箱和进程组，不是Worker Shell的后台子进程。它拥有全局唯一槽位、独立日志和权限快照。

提供四个动作：`process_start`、`process_status`、`process_log`、`process_stop`。Worker只能在Brief授权后启动，不能停止；Supervisor不能启动，但可以查看和停止；用户可以查看和停止。

Process结束后写事件并使对应Goal可调度。重启时核对PID、启动时间和PGID；身份不确定时进入`NEEDS_REVIEW`，不自动重启。

完整设计见`docs/12-managed-process-slot.md`。

## 17. 消息与中断

用户消息先落盘到Goal inbox，生成message ID和幂等键。Steer在安全点投递给当前Worker，并在下一Supervisor Review中再次出现。修改Core Goal的消息进入Goal Design或用户编辑流程，不直接改变已激活revision。

Pause要求Agent在安全点提交最小Checkpoint；Abort强制终止Agent进程组并进入Recovery Review。Managed Process不会因普通Agent Pause自动停止，用户或Supervisor需单独停止。

## 18. 恢复

### 18.1 控制服务

重启后依次核对文件锁、Agent租约、Session锁、事件尾部、未确认消息、Approval和Process Slot。确认原进程已停止后才释放旧Agent租约。

### 18.2 Supervisor

未原子提交结构化决定时，该Cycle不生效。重新运行时必须再次读取Core Goal。旧Supervisor Session保留，但模型输入从有效状态重新构造。

### 18.3 Worker

读取最后完整Session、工具结果、Checkpoint和工作区状态，生成Recovery Review输入。安全的只读工作可以重试；有副作用或状态不一致时由Supervisor或用户决定后续Work Item。

### 18.4 Managed Process

通过PID、启动时间和PGID识别原进程。仍存活则恢复监控；已结束则补全结果；身份不确定则阻塞新Process启动并请求检查；永不自动重启。

## 19. 可观测性

记录：

- Core Goal revision读取与决策绑定；
- Supervisor Cycle输入引用和结构化决定；
- Direction状态和失败次数；
- Work Item、Worker Session和Handoff；
- Approval创建与用户决定；
- Context Ref对象化和展开；
- 工具权限、退出码、耗时和副作用；
- Managed Process启动、状态、日志、停止和结果；
- token、模型轮数、磁盘和恢复事件。

敏感值脱敏；Web UI不从Agent自由文本猜测机器状态。

## 20. 已知取舍

- 单Agent槽降低吞吐，但显著简化一致性；
- 长期Supervisor Session保留审计连续性，实际模型视图仍受Context Manager控制；
- Approval后创建新Work Item，不保留活Worker，减少恢复复杂度；
- 一个Managed Process不适合高并发任务，但满足单用户V1；
- 文件状态库易查看和备份，但不适合未来多节点并发；
- 代码回退由Supervisor安排，不提供自动Workspace Manager。

## 21. 技术验收

1. Supervisor未调用`core_goal_read`不能提交有效决策。
2. Core Goal revision变化会使旧决策失效。
3. Supervisor和Worker不能同时获得Agent租约。
4. Worker不能读取Core Goal或修改Goal管理文件。
5. 单个Approval不会自动终止仍有可执行工作的Worker。
6. 多个Approval能够独立持久化和统一查询。
7. Worker结束后普通Shell进程组被清理。
8. Managed Process在Worker退出后继续运行。
9. 第二个Managed Process启动返回`PROCESS_SLOT_OCCUPIED`。
10. Worker不能停止Managed Process，Supervisor和用户可以停止。
11. Process超时终止整个进程组并保存结果。
12. 控制服务重启不重复外部副作用或自动重启Process。
13. Direction失败上限来自配置而非Agent输出。
14. 长上下文被引用化且原始事实保留。
15. 安装、升级和卸载不修改Pi核心源码。
