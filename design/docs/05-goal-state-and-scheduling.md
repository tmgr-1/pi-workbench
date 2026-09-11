# Goal 状态、Direction 与单 Worker 调度

版本：0.3  
核心约束：任一时刻一个活动 Agent Run，任一时刻最多一个 Worker

## 1. 调度模型

系统只有两类Agent Run：

- Supervisor Run：Goal Design、Plan、Review或Recovery；
- Worker Run：执行一个Work Item。

两者共享唯一Agent执行槽。Scheduler是确定性程序，不使用模型决定队列、权限、租约和预算。

正常循环：

```text
SUPERVISOR_PLAN
→ WORKER_RUN
→ SUPERVISOR_REVIEW
→ SUPERVISOR_PLAN或WORKER_RUN
→ ...
```

Managed Process使用独立槽位，可以与Agent Run同时存在，但不会创建Direction或Work Item。

## 2. Goal实体

```json
{
  "schemaVersion": 3,
  "id": "goal_01J...",
  "title": "构建个人自主AI工作系统",
  "initialPrompt": "希望AI围绕抽象目标持续推进",
  "state": "DESIGNING",
  "priority": 50,
  "workspace": "/projects/pi-workbench",
  "coreGoal": {
    "activeRevision": null,
    "sha256": null
  },
  "goalStateRevision": 0,
  "currentDirectionId": null,
  "currentWorkItemId": null,
  "autoCycleCount": 0,
  "budget": {
    "tokensUsed": 0,
    "tokensHardLimit": 1000000
  },
  "revision": 1,
  "createdAt": "...",
  "updatedAt": "..."
}
```

## 3. Goal状态

```mermaid
stateDiagram-v2
    [*] --> DESIGNING
    DESIGNING --> ACTIVE: 用户激活 Core Goal
    ACTIVE --> WAITING_HUMAN: 没有可绕开的用户决定
    ACTIVE --> PAUSED: 用户暂停
    ACTIVE --> DORMANT: 暂无高价值方向
    ACTIVE --> SATISFIED: Supervisor提议且规则允许
    ACTIVE --> NEEDS_REVIEW: 状态不一致
    WAITING_HUMAN --> ACTIVE: 用户决定
    PAUSED --> ACTIVE: 用户恢复
    DORMANT --> ACTIVE: 用户或新信息唤醒
    NEEDS_REVIEW --> ACTIVE: 人工确认
    DESIGNING --> ABANDONED: 用户放弃
    ACTIVE --> ABANDONED: 用户放弃
    SATISFIED --> ACTIVE: 用户重新开启
```

| 状态 | 含义 | 自动Agent Run |
|---|---|---:|
| `DESIGNING` | 正在形成或修改Core Goal | 仅Goal Design Supervisor |
| `ACTIVE` | 可以Plan、Worker和Review | 是 |
| `WAITING_HUMAN` | 所有有效方向均依赖用户决定 | 否 |
| `PAUSED` | 用户暂停自动推进 | 否 |
| `DORMANT` | 当前没有高价值下一方向 | 否 |
| `SATISFIED` | 当前Core Goal下已有足够成果 | 否 |
| `ABANDONED` | 用户放弃 | 否 |
| `NEEDS_REVIEW` | 工作区、进程、副作用或状态不一致 | 否 |

Goal没有普通`FAILED`终态。单次失败属于Direction和Handoff历史。

## 4. Supervisor Cycle

### 4.1 类型

| 类型 | 触发 | 主要输出 |
|---|---|---|
| `GOAL_DESIGN` | 新Goal或用户修改候选目标 | Core Goal候选文本 |
| `PLAN` | Goal激活、恢复或无当前Work Item | 一个Work Item或Goal决定 |
| `REVIEW` | Worker提交Handoff、Approval决定或Process结束 | Goal State更新和下一决定 |
| `RECOVERY_REVIEW` | Agent或控制服务异常 | 恢复、询问或`NEEDS_REVIEW` |

### 4.2 Cycle实体

```json
{
  "id": "cycle_01J...",
  "goalId": "goal_01J...",
  "type": "REVIEW",
  "state": "PENDING",
  "triggerRefs": ["handoff_..."],
  "coreGoalReadRevision": null,
  "coreGoalReadSha256": null,
  "goalStateRevision": 23,
  "decision": null,
  "createdAt": "..."
}
```

Cycle状态为`PENDING → RUNNING → DECIDED`。异常时进入`RECOVERING`或`FAILED_REVIEW`；后者不等于Goal失败。

### 4.3 Core Goal读取门禁

Plan、Review和Recovery Supervisor启动后必须调用`core_goal_read`。成功后Scheduler把revision和哈希写入Cycle。

最终决定提交时再次核对：

- 未读取：`CORE_GOAL_NOT_READ`；
- 当前revision不同：`CORE_GOAL_REVISION_CHANGED`；
- 哈希不同：Goal进入`NEEDS_REVIEW`。

## 5. Supervisor决定

Supervisor的机器输出保持紧凑：

```json
{
  "directionUpdate": {
    "directionId": "dir_...",
    "result": "CONTINUE"
  },
  "goalStatePatchRef": "ctx_...",
  "decision": "CREATE_WORK_ITEM",
  "workItemProposal": {},
  "humanRequest": null
}
```

`directionUpdate.result`允许：

- `UNCHANGED`
- `CONTINUE`
- `SUCCEEDED`
- `ATTEMPT_FAILED`
- `ABANDON`

`decision`允许：

- `CREATE_WORK_ITEM`
- `ASK_HUMAN`
- `DORMANT_GOAL`
- `PROPOSE_SATISFIED`
- `PROPOSE_ABANDON`
- `REQUIRE_MANUAL_REVIEW`
- `NO_ACTION`

一个Cycle最多创建一个Work Item。Scheduler拒绝包含多个提案或超过权限、预算的输出。

## 6. Direction

Direction不是任务队列，只记录当前方向：

```json
{
  "id": "dir_01J...",
  "goalId": "goal_01J...",
  "intent": "尝试使用Pi context hook构造模型输入",
  "expectedCodeChanges": "修改context adapter及相关测试",
  "status": "ACTIVE",
  "failureCount": 1,
  "baseCommit": "4d3c2b1",
  "createdAt": "...",
  "updatedAt": "..."
}
```

语义正文只有“要做什么”和“预计代码修改”。`failureCount`、时间和`baseCommit`由程序维护。

Direction状态：

- `ACTIVE`
- `SUCCEEDED`
- `ABANDONED`

## 7. Direction失败计数

上限读取：

```yaml
direction:
  maxFailures: 3
```

Supervisor Review返回`ATTEMPT_FAILED`时，Scheduler原子增加`failureCount`。以下情况不增加：

- Worker等待Approval；
- Worker等待Managed Process；
- 用户pause、abort或steer；
- 系统崩溃或沙箱故障；
- Worker已有有效进展但尚未完成Direction。

当计数达到上限：

1. Scheduler不再接受该Direction的普通Work Item；
2. Direction进入结束处理；
3. 若存在`baseCommit`，Supervisor安排Worker恢复到该基线；
4. 恢复成功后Direction标记`ABANDONED`；
5. Supervisor可以创建新Direction。

Supervisor不能通过输出改变上限或清零计数。

## 8. Work Item

### 8.1 实体

```json
{
  "id": "work_01J...",
  "goalId": "goal_01J...",
  "directionId": "dir_01J...",
  "createdByCycleId": "cycle_01J...",
  "role": "IMPLEMENTER",
  "purpose": "验证并实现指定接口",
  "state": "PROPOSED",
  "goalStateRevision": 23,
  "briefSha256": "...",
  "permissionSnapshot": 5,
  "allowManagedProcessStart": false,
  "budget": {
    "tokenLimit": 50000,
    "timeLimitSeconds": 1800,
    "maxTurns": 15
  },
  "sessionId": null,
  "runId": null,
  "revision": 1
}
```

### 8.2 状态

```mermaid
stateDiagram-v2
    [*] --> PROPOSED
    PROPOSED --> READY: Scheduler校验
    PROPOSED --> REJECTED: 不合法
    READY --> RUNNING: 获得Agent租约
    RUNNING --> HANDOFF_READY: Worker提交Handoff
    RUNNING --> RECOVERING: Worker丢失
    RUNNING --> PAUSED: 用户暂停
    RUNNING --> CANCELED: Goal放弃
    RECOVERING --> NEEDS_REVIEW: 生成恢复报告
    PAUSED --> NEEDS_REVIEW: 交给Supervisor判断
    HANDOFF_READY --> REVIEWED: Supervisor完成Review
    NEEDS_REVIEW --> REVIEWED: 人工或Supervisor处理
```

一个Work Item对应一个Worker Session和一个最终Handoff。Approval决定后不恢复该Worker，而是由Supervisor创建新的后续Work Item。

## 9. Worker Handoff

```json
{
  "id": "handoff_01J...",
  "workItemId": "work_01J...",
  "outcome": "BLOCKED_PERMISSION",
  "progressSummary": "已完成不依赖额外权限的分析",
  "findings": [],
  "evidenceRefs": [],
  "failedAttempts": [],
  "blockers": [],
  "pendingApprovalIds": ["approval_..."],
  "managedProcessId": null,
  "artifactRefs": [],
  "workspaceBefore": {},
  "workspaceAfter": {},
  "sideEffects": [],
  "resourceUsage": {},
  "createdAt": "..."
}
```

Outcome允许：

- `LOCAL_OBJECTIVE_REACHED`
- `EVIDENCE_SUFFICIENT_FOR_REVIEW`
- `APPROACH_EXHAUSTED`
- `BLOCKED_PERMISSION`
- `BLOCKED_HUMAN_INPUT`
- `MANAGED_PROCESS_STARTED`
- `BUDGET_EXHAUSTED`
- `NO_PROGRESS`
- `USER_STEERED`
- `USER_PAUSED`
- `ABORTED`
- `ERROR_RECOVERABLE`
- `ERROR_UNCERTAIN_SIDE_EFFECT`

Worker推荐的方向只供Supervisor参考。只有Supervisor Cycle可以创建下一Work Item。

## 10. Approval累计与调度

Approval是独立对象，不占Agent槽，也不要求Goal立即等待。

工具动作返回`APPROVAL_REQUIRED`后：

1. 当前动作不执行；
2. Approval持久化；
3. Worker继续不依赖该决定的工作；
4. 剩余工作全部受阻时提交Handoff；
5. Supervisor可以创建不依赖这些Approval的下一Work Item；
6. 用户回来时，审批箱和Supervisor列出全部PENDING Approval；
7. 用户逐项决定；
8. Scheduler为相关Goal排入Review；
9. Supervisor按决定创建新的后续Work Item。

仅当Supervisor确认不存在其他可执行Direction时，才将Goal转为`WAITING_HUMAN`。

## 11. 调度队列

队列中可以有多条系统Job，但只运行一条Agent Job：

- Goal Design；
- Supervisor Plan；
- Worker Run；
- Supervisor Review；
- Recovery Review；
- Approval决定后的Review；
- Managed Process结束后的Review；
- 日报和维护。

优先级：

1. 用户pause、abort等控制动作；
2. 安全和恢复；
3. 已完成Worker的配对Review；
4. 用户消息或Approval决定；
5. Managed Process结束事件；
6. ACTIVE Goal的正常Plan或Worker；
7. 日报和低优先级维护。

多个Goal共享Agent槽。按用户priority、readySince和最大连续运行次数执行确定性公平调度；Supervisor不能操纵其他Goal顺序。

## 12. 唯一Agent租约

活动租约包含run类型、Goal、Work Item、Session、PID、进程启动时间、心跳和版本。

- Scheduler是唯一签发者；
- 只能有一个未过期Agent租约；
- Supervisor和Worker使用同一协议；
- 同一Pi Session另有文件写锁；
- Managed Process不使用Agent租约，而使用全局Process Slot锁。

## 13. 安全点与消息

安全点包括模型一轮完成、工具结果已持久化、Handoff提交、Supervisor决定提交和Checkpoint完成。

用户消息先写入Goal inbox，再按类型路由。Steer同时面向当前Worker和下一Review；未确认消息在恢复后重投。修改Core Goal需要用户创建并激活新revision，普通消息不能直接改变当前Core Goal。

## 14. 普通Shell与Managed Process

普通Shell命令由Worker沙箱启动，受超时和进程数限制。Worker结束或被终止时清理整个命令进程组；`&`、`nohup`或双重fork不能形成受支持的后台任务。

需要跨Worker运行时，Worker必须在Brief授权后调用`process_start`。全局槽位被占用时返回`PROCESS_SLOT_OCCUPIED`。Process结束、失败、超时或被停止后产生事件，并使所属Goal可再次调度。

## 15. 代码Direction

新代码Direction创建时记录当前Git HEAD为`baseCommit`。Direction成功时Worker提交成果；后续代码Direction以新的HEAD为基线。Direction达到失败上限时，Supervisor创建恢复Work Item，把工作区恢复到`baseCommit`。

系统不定义每Worker分支、Worktree、自动merge/rebase、Workspace Manager或独立代码状态机。外部修改导致基线无法确认时进入`NEEDS_REVIEW`。

## 16. 故障恢复

### 16.1 控制服务

重启后读取Agent租约、Session锁、事件、消息、Approval和Process Slot。确认PID身份后再清理状态。

### 16.2 Supervisor

未提交结构化决定时Cycle不生效。恢复Cycle必须重新调用`core_goal_read`，不能复用旧读取标记。

### 16.3 Worker

Worker崩溃后生成机器恢复报告，记录工具结果、Checkpoint、工作区状态和可能副作用。Supervisor据此创建新的后续Work Item；未知副作用不得盲目重放。

### 16.4 Handoff

只有Markdown、JSON、引用和发布事件全部完成才视为`HANDOFF_READY`。临时文件不能驱动Supervisor。

### 16.5 Managed Process

恢复时核对PID、启动时间和PGID。身份一致则恢复监控；进程已退出则补全结果并释放槽位；身份无法确认则进入`NEEDS_REVIEW`，继续阻止新的Process启动，等待用户或Supervisor处理。

## 17. Goal满足、休眠与重开

Supervisor提议`SATISFIED`时引用Core Goal中的成功信号与证据。若Core Goal要求用户确认，先进入`WAITING_HUMAN`。

`DORMANT`表示当前没有高价值方向，不删除历史。重新开启时先运行Supervisor Plan，不直接重用旧Worker Brief。

## 18. 每日汇总

日报从事件和结构化记录生成：

- Goal和Direction状态；
- 当日Work Item和Handoff；
- 新证据、失败尝试和Artifact；
- 全部未处理Approval；
- Managed Process状态、运行时间和结果；
- token、时间、工具与磁盘使用；
- 下一Work Item或等待原因。

## 19. 调度验收

1. Supervisor和Worker不能同时获得Agent租约。
2. Core Goal未激活时只能运行Goal Design。
3. Supervisor未读取当前Core Goal不能提交决定。
4. 一个Cycle最多创建一个Work Item。
5. 一个Work Item只有一个Worker Session和一个最终Handoff。
6. 单个Approval不强制仍有工作可做的Worker退出。
7. 多个Approval能够累计并统一查询。
8. Approval决定后创建新Work Item，不恢复旧Worker。
9. Direction失败上限只读取配置。
10. 达到上限的Direction不能继续普通执行。
11. 普通Shell进程不能跨Worker存活。
12. 全局最多一个Managed Process。
13. Managed Process结束能触发后续Supervisor Review。
14. Worker崩溃不会自动重放未知副作用。
15. 多个ACTIVE Goal仍不会产生两个Agent Run。
